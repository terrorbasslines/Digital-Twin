"""
MetaRoom camera detection service — multi-camera edition.

Reads frames from up to 3 RTSP IP cameras (or test simulation), detects
people with YOLOv8, identifies them via MediaPipe face embeddings against
registered users in ai-service/faces/<username>/, and emits JSON presence
updates to stdout. The Node.js parent process consumes these updates and
broadcasts them over WebSocket to all clients in the metaroom.

Multi-camera support:
  - Pass 1–3 RTSP URLs as positional arguments.
  - Each camera has an optional zone config in camera_zones.json that maps
    camera pixel space to a sub-region of the room (useful when cameras cover
    different parts of the room). If no config exists, every camera defaults
    to the full room (0..ROOM_WIDTH × 0..ROOM_DEPTH).
  - Detections from all cameras are deduplicated (same person seen by two
    cameras at similar room coordinates → one avatar) before tracking.

Lifecycle:
  - Spawned by server/ws/socketServer.js (startCamera) with 1–3 URL args.
  - Auto-restarted by the parent on crash (exponential backoff) when
    CAMERA_AUTO_RESTART=true in .env.
  - Killed cleanly when the parent server shuts down (SIGTERM).

Output JSON (one line per message on stdout):
  {"type": "status",   "message": "..."}
  {"type": "presence", "persons": [
       {"trackId": "t_...", "username": "peter",     "x": 3.2, "z": 2.1, "isRegistered": true},
       {"trackId": "t_...", "username": "anonymous", "x": 5.0, "z": 4.5, "isRegistered": false}
  ]}

CLI usage:
  python3 camera_ipc.py test                           # simulation, no camera
  python3 camera_ipc.py rtsp://user:pass@192.168.68.52:2020/onvif/stream1
  python3 camera_ipc.py rtsp://...52.../stream1 rtsp://...55.../stream1 rtsp://...61.../stream1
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

os.environ['YOLO_VERBOSE'] = 'false'

import mediapipe as mp
from ultralytics import YOLO

# ── Config ──
FACES_DIR          = Path(__file__).parent / "faces"
CAMERA_ZONES_FILE  = Path(__file__).parent / "camera_zones.json"
FACES_DIR.mkdir(exist_ok=True)

DETECTION_INTERVAL  = 0.5    # seconds between detection cycles
FACE_MATCH_THRESHOLD = 0.55  # cosine similarity threshold for face recognition
PERSON_TIMEOUT      = 5.0    # seconds before a lost track is removed
ROOM_WIDTH          = 10.0   # camera coordinate space width
ROOM_DEPTH          = 7.0    # camera coordinate space depth
CROSSCAM_DEDUP_DIST = 0.8    # metres — same person in two cameras if closer than this
ANONYMOUS_USERNAME  = "anonymous"


def send_msg(msg):
    print(json.dumps(msg), flush=True)

def send_status(text):
    send_msg({"type": "status", "message": text})


# ── Camera zone config ──────────────────────────────────────────────────────
# Maps each camera's pixel space to a sub-region of the room.
# Defaults to the full room if camera_zones.json is absent or has fewer entries.

DEFAULT_ZONE = {"x_min": 0, "x_max": ROOM_WIDTH, "z_min": 0, "z_max": ROOM_DEPTH}

def load_camera_zones(n_cameras):
    if CAMERA_ZONES_FILE.exists():
        try:
            with open(CAMERA_ZONES_FILE) as f:
                zones = json.load(f)
            while len(zones) < n_cameras:
                zones.append(DEFAULT_ZONE.copy())
            return zones[:n_cameras]
        except Exception as e:
            send_status(f"Warning: could not read camera_zones.json ({e}), using defaults")
    return [DEFAULT_ZONE.copy() for _ in range(n_cameras)]


# ── Face Database ──────────────────────────────────────────────────────────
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
        lms = results.multi_face_landmarks[0]
        vec = np.array([v for lm in lms.landmark for v in (lm.x, lm.y, lm.z)], dtype=np.float32)
        vec /= (np.linalg.norm(vec) + 1e-8)
        return vec

    def _detect_face(self, img):
        rgb = cv2.cvtColor(img, cv2.COLOR_BGR2RGB)
        results = self.mp_face_detect.process(rgb)
        if not results.detections:
            return None
        det = results.detections[0]
        bb = det.location_data.relative_bounding_box
        h, w = img.shape[:2]
        x1 = max(0, int(bb.xmin * w))
        y1 = max(0, int(bb.ymin * h))
        x2 = min(w, int((bb.xmin + bb.width) * w))
        y2 = min(h, int((bb.ymin + bb.height) * h))
        if x2 - x1 < 20 or y2 - y1 < 20:
            return None
        return img[y1:y2, x1:x2]

    def register(self, username, image_path):
        img = cv2.imread(str(image_path))
        if img is None:
            return False
        face = self._detect_face(img) or img
        emb = self._get_embedding(face)
        if emb is None:
            return False
        self.embeddings.setdefault(username, []).append(emb)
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
        send_status(f"Loaded {len(self.embeddings)} registered face(s)")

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


# ── Threaded camera stream ─────────────────────────────────────────────────
class CameraStream:
    def __init__(self, source, cam_index=0):
        self.source    = source
        self.cam_index = cam_index
        self.frame     = None
        self.running   = False
        self.lock      = threading.Lock()

    def start(self):
        self.running = True
        threading.Thread(target=self._reader, daemon=True).start()

    def _reader(self):
        cap = cv2.VideoCapture(self.source)
        cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)
        if not cap.isOpened():
            send_status(f"ERROR: Cannot open camera {self.cam_index + 1}: {self.source}")
            self.running = False
            return
        send_status(f"Camera {self.cam_index + 1} connected")
        while self.running:
            ret, frame = cap.read()
            if not ret:
                send_status(f"Camera {self.cam_index + 1}: stream lost, reconnecting...")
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


# ── Person Tracker (multi-camera aware) ───────────────────────────────────
class PersonTracker:
    def __init__(self):
        self.tracked = {}

    @staticmethod
    def _room_coords(cx, cy, fw, fh, zone):
        rx = zone['x_min'] + (cx / fw) * (zone['x_max'] - zone['x_min'])
        rz = zone['z_min'] + (cy / fh) * (zone['z_max'] - zone['z_min'])
        return round(rx, 2), round(rz, 2)

    @staticmethod
    def _face_crop(frame, x1, y1, x2, y2):
        fy2 = int(y1 + (y2 - y1) * 0.4)
        crop = frame[int(y1):fy2, int(x1):int(x2)]
        if crop.shape[0] < 30 or crop.shape[1] < 30:
            return None
        return crop

    def update_multi(self, camera_data, face_db):
        """
        camera_data: list of (detections, frame, zone) — one entry per camera.
          detections: [(x1, y1, x2, y2, conf), ...]  pixel coordinates
          frame:      the camera frame (for face cropping)
          zone:       {"x_min","x_max","z_min","z_max"}
        """
        now = time.time()

        # 1. Convert every detection to room coords and attach its frame.
        all_dets = []
        for (detections, frame, zone) in camera_data:
            if frame is None:
                continue
            fh, fw = frame.shape[:2]
            for (x1, y1, x2, y2, conf) in detections:
                cx, cy = (x1 + x2) / 2, (y1 + y2) / 2
                rx, rz = self._room_coords(cx, cy, fw, fh, zone)
                all_dets.append((x1, y1, x2, y2, conf, rx, rz, frame))

        # 2. Cross-camera deduplication: if two detections are within
        #    CROSSCAM_DEDUP_DIST metres, keep the one with higher confidence.
        used = set()
        deduped = []
        for i, di in enumerate(all_dets):
            if i in used:
                continue
            best = di
            for j in range(i + 1, len(all_dets)):
                if j in used:
                    continue
                dj = all_dets[j]
                dist = math.hypot(di[5] - dj[5], di[6] - dj[6])
                if dist < CROSSCAM_DEDUP_DIST:
                    used.add(j)
                    if dj[4] > best[4]:
                        best = dj
            deduped.append(best)
            used.add(i)

        # 3. Match deduplicated detections to existing tracks (or create new).
        matched = set()
        for (x1, y1, x2, y2, conf, rx, rz, frame) in deduped:
            best_id, best_dist = None, 999.0
            for tid, info in self.tracked.items():
                if tid in matched:
                    continue
                d = math.hypot(info['x'] - rx, info['z'] - rz)
                if d < best_dist and d < 2.0:
                    best_dist, best_id = d, tid

            if best_id:
                track = self.tracked[best_id]
                track['x'] = rx
                track['z'] = rz
                track['last_seen'] = now
                if not track['isRegistered']:
                    crop = self._face_crop(frame, x1, y1, x2, y2)
                    if crop is not None:
                        username, _ = face_db.identify(crop)
                        if username:
                            track['username'] = username
                            track['isRegistered'] = True
                matched.add(best_id)
            else:
                crop = self._face_crop(frame, x1, y1, x2, y2)
                username = None
                if crop is not None:
                    username, _ = face_db.identify(crop)
                is_registered = bool(username)
                tid = f"t_{int(now * 1000)}_{len(self.tracked)}"
                self.tracked[tid] = {
                    'username':     username or ANONYMOUS_USERNAME,
                    'x':            rx,
                    'z':            rz,
                    'last_seen':    now,
                    'isRegistered': is_registered,
                }
                matched.add(tid)

        # 4. Remove stale tracks.
        for t in [t for t, i in self.tracked.items() if now - i['last_seen'] > PERSON_TIMEOUT]:
            del self.tracked[t]

        return self.tracked

    def update(self, detections, frame, face_db):
        """Single-camera convenience wrapper."""
        return self.update_multi([(detections, frame, DEFAULT_ZONE)], face_db)


# ── Simulation mode ────────────────────────────────────────────────────────
def run_simulation():
    send_status("Running in SIMULATION mode (no camera)")
    SIM_PERSONS = [
        {"trackId": "sim_peter",  "username": "peter",          "isRegistered": True,
         "bx": 3.0, "bz": 3.5, "rx": 2.0, "rz": 1.5, "speed": 0.3},
        {"trackId": "sim_anon_a", "username": ANONYMOUS_USERNAME, "isRegistered": False,
         "bx": 7.0, "bz": 4.0, "rx": 1.5, "rz": 1.0, "speed": 0.5},
        {"trackId": "sim_anon_b", "username": ANONYMOUS_USERNAME, "isRegistered": False,
         "bx": 5.0, "bz": 2.0, "rx": 1.0, "rz": 2.0, "speed": 0.2},
    ]
    t = 0
    while True:
        persons = []
        for p in SIM_PERSONS:
            x = max(0.5, min(9.5, p["bx"] + math.sin(t * p["speed"]) * p["rx"]))
            z = max(0.5, min(6.5, p["bz"] + math.cos(t * p["speed"] * 0.7) * p["rz"]))
            persons.append({
                "trackId": p["trackId"], "username": p["username"],
                "x": round(x, 2), "z": round(z, 2), "isRegistered": p["isRegistered"]
            })
        send_msg({"type": "presence", "persons": persons})
        t += 0.5
        time.sleep(DETECTION_INTERVAL)


# ── Real camera mode (1–3 cameras) ────────────────────────────────────────
def run_cameras(rtsp_urls):
    face_db = FaceDB()
    face_db.load_all()

    send_status("Loading YOLOv8n...")
    yolo = YOLO("yolov8n.pt")

    zones = load_camera_zones(len(rtsp_urls))

    cameras = []
    for i, url in enumerate(rtsp_urls):
        send_status(f"Connecting to camera {i + 1}/{len(rtsp_urls)}: {url}")
        cam = CameraStream(url, cam_index=i)
        cam.start()
        cameras.append((cam, zones[i]))

    # Wait up to 15 s for at least one camera to deliver a frame.
    send_status("Waiting for first frame...")
    for _ in range(30):
        if any(cam.get_frame() is not None for cam, _ in cameras):
            break
        time.sleep(0.5)
    else:
        send_status("ERROR: No frames received from any camera")
        return

    send_status(f"Detection running — {len(rtsp_urls)} camera(s) active")
    tracker = PersonTracker()

    try:
        while True:
            camera_data = []
            for (cam, zone) in cameras:
                frame = cam.get_frame()
                if frame is None:
                    continue
                results = yolo(frame, classes=[0], conf=0.5, verbose=False)
                detections = [
                    (x1, y1, x2, y2, float(box.conf[0]))
                    for r in results
                    for box in r.boxes
                    for x1, y1, x2, y2 in [box.xyxy[0].tolist()]
                ]
                camera_data.append((detections, frame, zone))

            tracked = tracker.update_multi(camera_data, face_db)

            persons = [
                {
                    "trackId":      tid,
                    "username":     info['username'],
                    "x":            info['x'],
                    "z":            info['z'],
                    "isRegistered": info['isRegistered'],
                }
                for tid, info in tracked.items()
            ]
            send_msg({"type": "presence", "persons": persons})
            time.sleep(DETECTION_INTERVAL)

    except KeyboardInterrupt:
        pass
    finally:
        for cam, _ in cameras:
            cam.stop()


# ── Entry point ────────────────────────────────────────────────────────────
if __name__ == "__main__":
    if len(sys.argv) < 2:
        send_status("Usage: python camera_ipc.py <rtsp_url1> [rtsp_url2] [rtsp_url3] | test")
        sys.exit(1)

    args = sys.argv[1:]
    if len(args) == 1 and args[0].lower() == 'test':
        run_simulation()
    else:
        run_cameras(args)
