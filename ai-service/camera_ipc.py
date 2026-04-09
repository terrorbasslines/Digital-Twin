"""
Camera detection service — IPC version.
Communicates with Node.js parent process via stdout (JSON lines).
Receives RTSP URL as command line argument.

Usage: python camera_ipc.py <rtsp_url>
  or:  python camera_ipc.py test   (for webcam/simulation test)
"""

import sys
import os
import json
import time
import math
import threading
import numpy as np
import cv2

from pathlib import Path

# Suppress ultralytics output
os.environ['YOLO_VERBOSE'] = 'false'

import mediapipe as mp
from ultralytics import YOLO

# ── Config ──
FACES_DIR = Path(__file__).parent / "faces"
FACES_DIR.mkdir(exist_ok=True)
DETECTION_INTERVAL = 0.5
FACE_MATCH_THRESHOLD = 0.55
PERSON_TIMEOUT = 5.0
ROOM_WIDTH = 10.0
ROOM_DEPTH = 7.0


def send_msg(msg):
    """Send JSON message to Node.js via stdout."""
    print(json.dumps(msg), flush=True)


def send_status(text):
    send_msg({"type": "status", "message": text})


# ── Face Database ──
class FaceDB:
    def __init__(self):
        self.embeddings = {}
        self.mp_face_mesh = mp.solutions.face_mesh.FaceMesh(
            static_image_mode=True, max_num_faces=1,
            refine_landmarks=True, min_detection_confidence=0.5
        )
        self.mp_face_detect = mp.solutions.face_detection.FaceDetection(
            model_selection=1, min_detection_confidence=0.5
        )

    def _get_embedding(self, face_img):
        rgb = cv2.cvtColor(face_img, cv2.COLOR_BGR2RGB)
        results = self.mp_face_mesh.process(rgb)
        if not results.multi_face_landmarks:
            return None
        landmarks = results.multi_face_landmarks[0]
        coords = []
        for lm in landmarks.landmark:
            coords.extend([lm.x, lm.y, lm.z])
        vec = np.array(coords, dtype=np.float32)
        vec = vec / (np.linalg.norm(vec) + 1e-8)
        return vec

    def _detect_face(self, img):
        rgb = cv2.cvtColor(img, cv2.COLOR_BGR2RGB)
        results = self.mp_face_detect.process(rgb)
        if not results.detections:
            return None
        det = results.detections[0]
        bbox = det.location_data.relative_bounding_box
        h, w = img.shape[:2]
        x1 = max(0, int(bbox.xmin * w))
        y1 = max(0, int(bbox.ymin * h))
        x2 = min(w, int((bbox.xmin + bbox.width) * w))
        y2 = min(h, int((bbox.ymin + bbox.height) * h))
        if x2 - x1 < 20 or y2 - y1 < 20:
            return None
        return img[y1:y2, x1:x2]

    def register(self, username, image_path):
        img = cv2.imread(str(image_path))
        if img is None:
            return False
        face = self._detect_face(img)
        if face is None:
            face = img
        emb = self._get_embedding(face)
        if emb is None:
            return False
        if username not in self.embeddings:
            self.embeddings[username] = []
        self.embeddings[username].append(emb)
        return True

    def load_all(self):
        if not FACES_DIR.exists():
            return
        for user_dir in FACES_DIR.iterdir():
            if not user_dir.is_dir():
                continue
            username = user_dir.name
            for img_file in user_dir.iterdir():
                if img_file.suffix.lower() in ('.jpg', '.jpeg', '.png', '.webp'):
                    self.register(username, img_file)
        send_status(f"Loaded {len(self.embeddings)} registered faces")

    def identify(self, face_img):
        emb = self._get_embedding(face_img)
        if emb is None:
            return None, 0.0
        best_user, best_score = None, 0.0
        for username, user_embs in self.embeddings.items():
            for ref in user_embs:
                score = float(np.dot(emb, ref))
                if score > best_score:
                    best_score = score
                    best_user = username
        if best_score >= FACE_MATCH_THRESHOLD:
            return best_user, best_score
        return None, best_score


# ── Camera Stream (threaded) ──
class CameraStream:
    def __init__(self, source):
        self.source = source
        self.frame = None
        self.running = False
        self.lock = threading.Lock()

    def start(self):
        self.running = True
        threading.Thread(target=self._reader, daemon=True).start()

    def _reader(self):
        cap = cv2.VideoCapture(self.source)
        cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)
        if not cap.isOpened():
            send_status(f"ERROR: Cannot open stream: {self.source}")
            self.running = False
            return
        send_status("Camera stream connected")
        while self.running:
            ret, frame = cap.read()
            if not ret:
                send_status("Stream lost, reconnecting...")
                cap.release()
                time.sleep(2)
                cap = cv2.VideoCapture(self.source)
                continue
            with self.lock:
                self.frame = frame
        cap.release()

    def get_frame(self):
        with self.lock:
            return self.frame.copy() if self.frame is not None else None

    def stop(self):
        self.running = False


# ── Person Tracker ──
class PersonTracker:
    def __init__(self):
        self.tracked = {}
        self.next_unknown = 1

    def pixel_to_room(self, cx, cy, fw, fh):
        return round((cx / fw) * ROOM_WIDTH, 2), round((cy / fh) * ROOM_DEPTH, 2)

    def update(self, detections, frame, face_db):
        now = time.time()
        fh, fw = frame.shape[:2]
        matched = set()

        for (x1, y1, x2, y2, conf) in detections:
            cx, cy = (x1 + x2) / 2, (y1 + y2) / 2
            rx, rz = self.pixel_to_room(cx, cy, fw, fh)

            best_id, best_dist = None, 999
            for tid, info in self.tracked.items():
                if tid in matched:
                    continue
                d = ((info['x'] - rx)**2 + (info['z'] - rz)**2)**0.5
                if d < best_dist and d < 2.0:
                    best_dist, best_id = d, tid

            if best_id:
                self.tracked[best_id]['x'] = rx
                self.tracked[best_id]['z'] = rz
                self.tracked[best_id]['last_seen'] = now
                matched.add(best_id)
            else:
                face_crop = self._face_crop(frame, x1, y1, x2, y2)
                username = None
                if face_crop is not None:
                    username, _ = face_db.identify(face_crop)
                if not username:
                    username = f"unknown_{self.next_unknown}"
                    self.next_unknown += 1

                tid = f"t_{int(now*1000)}"
                self.tracked[tid] = {
                    'username': username, 'x': rx, 'z': rz,
                    'last_seen': now, 'isRegistered': not username.startswith('unknown_')
                }
                matched.add(tid)

        expired = [t for t, i in self.tracked.items() if now - i['last_seen'] > PERSON_TIMEOUT]
        for t in expired:
            del self.tracked[t]

        return self.tracked

    def _face_crop(self, frame, x1, y1, x2, y2):
        fy2 = int(y1 + (y2 - y1) * 0.4)
        crop = frame[int(y1):fy2, int(x1):int(x2)]
        if crop.shape[0] < 30 or crop.shape[1] < 30:
            return None
        return crop


# ── Simulation mode (no camera needed) ──
def run_simulation():
    send_status("Running in SIMULATION mode (no camera)")
    SIM_PERSONS = [
        {"trackId": "sim_peter", "username": "peter", "isRegistered": True,
         "bx": 3.0, "bz": 3.5, "rx": 2.0, "rz": 1.5, "speed": 0.3},
        {"trackId": "sim_unknown1", "username": "unknown_1", "isRegistered": False,
         "bx": 7.0, "bz": 4.0, "rx": 1.5, "rz": 1.0, "speed": 0.5},
        {"trackId": "sim_unknown2", "username": "unknown_2", "isRegistered": False,
         "bx": 5.0, "bz": 2.0, "rx": 1.0, "rz": 2.0, "speed": 0.2},
    ]
    t = 0
    while True:
        persons = []
        for p in SIM_PERSONS:
            x = p["bx"] + math.sin(t * p["speed"]) * p["rx"]
            z = p["bz"] + math.cos(t * p["speed"] * 0.7) * p["rz"]
            x = max(0.5, min(9.5, x))
            z = max(0.5, min(6.5, z))
            persons.append({
                "trackId": p["trackId"], "username": p["username"],
                "x": round(x, 2), "z": round(z, 2), "isRegistered": p["isRegistered"]
            })
        send_msg({"type": "presence", "persons": persons})
        t += 0.5
        time.sleep(0.5)


# ── Real camera mode ──
def run_camera(rtsp_url):
    face_db = FaceDB()
    face_db.load_all()

    send_status("Loading YOLOv8...")
    yolo = YOLO("yolov8n.pt")

    send_status(f"Connecting to {rtsp_url}")
    camera = CameraStream(rtsp_url)
    camera.start()

    # Wait for first frame
    for _ in range(30):
        if camera.get_frame() is not None:
            break
        time.sleep(0.5)

    if camera.get_frame() is None:
        send_status("ERROR: No frames from camera")
        return

    send_status("Camera running, detecting persons...")
    tracker = PersonTracker()

    try:
        while True:
            frame = camera.get_frame()
            if frame is None:
                time.sleep(0.1)
                continue

            results = yolo(frame, classes=[0], conf=0.5, verbose=False)
            detections = []
            for r in results:
                for box in r.boxes:
                    x1, y1, x2, y2 = box.xyxy[0].tolist()
                    detections.append((x1, y1, x2, y2, float(box.conf[0])))

            tracked = tracker.update(detections, frame, face_db)

            persons = []
            for tid, info in tracked.items():
                persons.append({
                    "trackId": tid,
                    "username": info['username'],
                    "x": info['x'],
                    "z": info['z'],
                    "isRegistered": info['isRegistered']
                })

            send_msg({"type": "presence", "persons": persons})
            time.sleep(DETECTION_INTERVAL)

    except KeyboardInterrupt:
        pass
    finally:
        camera.stop()


# ── Entry point ──
if __name__ == "__main__":
    if len(sys.argv) < 2:
        send_status("Usage: python camera_ipc.py <rtsp_url|test>")
        sys.exit(1)

    arg = sys.argv[1]
    if arg.lower() == 'test':
        run_simulation()
    else:
        run_camera(arg)
