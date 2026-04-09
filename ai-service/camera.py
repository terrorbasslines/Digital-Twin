"""
Camera-based person detection and face recognition service.
Uses RTSP stream from Tapo C520WS, YOLOv8 for person detection,
and MediaPipe + cosine similarity for face recognition.
Pushes results via WebSocket to the Node.js server.
"""

import asyncio
import json
import os
import time
import threading
import numpy as np
import cv2
from pathlib import Path

import mediapipe as mp
from ultralytics import YOLO
import websockets

# ── Config ──────────────────────────────────────────────────────────
FACES_DIR = Path(__file__).parent / "faces"       # registered face images
FACES_DIR.mkdir(exist_ok=True)

WS_SERVER_URL = os.getenv("WS_BRIDGE_URL", "ws://localhost:3000/ws-camera")
DETECTION_INTERVAL = 0.5        # seconds between detection cycles
FACE_MATCH_THRESHOLD = 0.55     # cosine similarity threshold
PERSON_TIMEOUT = 5.0            # seconds before person considered "left"

# Room dimensions for coordinate mapping (camera FOV → 3D room)
ROOM_WIDTH = 10.0   # meters (X axis in Three.js)
ROOM_DEPTH = 7.0    # meters (Z axis in Three.js)


# ── Face Embedding Database ─────────────────────────────────────────
class FaceDB:
    """Stores face embeddings for registered users."""

    def __init__(self):
        self.embeddings = {}   # username -> list of embedding vectors
        self.mp_face_mesh = mp.solutions.face_mesh.FaceMesh(
            static_image_mode=True,
            max_num_faces=1,
            refine_landmarks=True,
            min_detection_confidence=0.5
        )
        self.mp_face_detect = mp.solutions.face_detection.FaceDetection(
            model_selection=1,
            min_detection_confidence=0.5
        )

    def _get_face_embedding(self, face_img):
        """Extract a landmark-based embedding from a face crop."""
        rgb = cv2.cvtColor(face_img, cv2.COLOR_BGR2RGB)
        results = self.mp_face_mesh.process(rgb)
        if not results.multi_face_landmarks:
            return None

        landmarks = results.multi_face_landmarks[0]
        # Use all 478 landmarks as a flattened vector (x, y, z)
        coords = []
        for lm in landmarks.landmark:
            coords.extend([lm.x, lm.y, lm.z])
        vec = np.array(coords, dtype=np.float32)
        # Normalize
        vec = vec / (np.linalg.norm(vec) + 1e-8)
        return vec

    def _detect_face_crop(self, img):
        """Detect and crop the largest face from an image."""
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

    def register_from_file(self, username, image_path):
        """Register a user's face from an image file."""
        img = cv2.imread(str(image_path))
        if img is None:
            return False

        face_crop = self._detect_face_crop(img)
        if face_crop is None:
            # Try using the whole image as a face
            face_crop = img

        emb = self._get_face_embedding(face_crop)
        if emb is None:
            return False

        if username not in self.embeddings:
            self.embeddings[username] = []
        self.embeddings[username].append(emb)
        print(f"[FaceDB] Registered face for '{username}' ({len(self.embeddings[username])} samples)")
        return True

    def load_all(self):
        """Load all registered faces from the faces directory."""
        if not FACES_DIR.exists():
            return
        for user_dir in FACES_DIR.iterdir():
            if not user_dir.is_dir():
                continue
            username = user_dir.name
            for img_file in user_dir.iterdir():
                if img_file.suffix.lower() in ('.jpg', '.jpeg', '.png', '.webp'):
                    self.register_from_file(username, img_file)
        print(f"[FaceDB] Loaded {len(self.embeddings)} registered users")

    def identify(self, face_img):
        """Try to identify a face. Returns (username, confidence) or (None, 0)."""
        emb = self._get_face_embedding(face_img)
        if emb is None:
            return None, 0.0

        best_user = None
        best_score = 0.0

        for username, user_embs in self.embeddings.items():
            for ref_emb in user_embs:
                score = float(np.dot(emb, ref_emb))
                if score > best_score:
                    best_score = score
                    best_user = username

        if best_score >= FACE_MATCH_THRESHOLD:
            return best_user, best_score
        return None, best_score


# ── Camera Stream ───────────────────────────────────────────────────
class CameraStream:
    """Threaded RTSP stream reader for low-latency frame grabbing."""

    def __init__(self, rtsp_url):
        self.rtsp_url = rtsp_url
        self.frame = None
        self.running = False
        self.lock = threading.Lock()
        self.thread = None

    def start(self):
        self.running = True
        self.thread = threading.Thread(target=self._reader, daemon=True)
        self.thread.start()

    def _reader(self):
        cap = cv2.VideoCapture(self.rtsp_url)
        cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)

        if not cap.isOpened():
            print(f"[Camera] Failed to open RTSP stream: {self.rtsp_url}")
            self.running = False
            return

        print(f"[Camera] Connected to RTSP stream")
        while self.running:
            ret, frame = cap.read()
            if not ret:
                print("[Camera] Lost connection, reconnecting...")
                cap.release()
                time.sleep(2)
                cap = cv2.VideoCapture(self.rtsp_url)
                continue
            with self.lock:
                self.frame = frame

        cap.release()

    def get_frame(self):
        with self.lock:
            return self.frame.copy() if self.frame is not None else None

    def stop(self):
        self.running = False
        if self.thread:
            self.thread.join(timeout=3)


# ── Person Tracker ──────────────────────────────────────────────────
class PersonTracker:
    """Tracks detected persons across frames, maps to 3D positions."""

    def __init__(self):
        self.tracked = {}   # track_id -> { username, x, z, last_seen, bbox }
        self.next_unknown_id = 1

    def pixel_to_room(self, cx, cy, frame_w, frame_h):
        """Map camera pixel center to approximate room coordinates."""
        # Simple linear mapping (camera top-down or angled view)
        # X: left-right in camera → X in room
        # Y: top-bottom in camera → Z in room (depth)
        room_x = (cx / frame_w) * ROOM_WIDTH
        room_z = (cy / frame_h) * ROOM_DEPTH
        return round(room_x, 2), round(room_z, 2)

    def update(self, detections, frame, face_db):
        """
        Update tracked persons with new detections.
        detections: list of (x1, y1, x2, y2, conf) bounding boxes
        Returns: dict of currently present persons
        """
        now = time.time()
        frame_h, frame_w = frame.shape[:2]

        matched_ids = set()

        for (x1, y1, x2, y2, conf) in detections:
            cx = (x1 + x2) / 2
            cy = (y1 + y2) / 2
            room_x, room_z = self.pixel_to_room(cx, cy, frame_w, frame_h)

            # Try to match with existing tracked person by proximity
            best_id = None
            best_dist = 999
            for tid, info in self.tracked.items():
                if tid in matched_ids:
                    continue
                dist = ((info['x'] - room_x) ** 2 + (info['z'] - room_z) ** 2) ** 0.5
                if dist < best_dist and dist < 2.0:
                    best_dist = dist
                    best_id = tid

            if best_id:
                # Update existing track
                self.tracked[best_id]['x'] = room_x
                self.tracked[best_id]['z'] = room_z
                self.tracked[best_id]['last_seen'] = now
                self.tracked[best_id]['bbox'] = (x1, y1, x2, y2)
                matched_ids.add(best_id)
            else:
                # New person — try face recognition
                face_crop = self._extract_face(frame, x1, y1, x2, y2)
                username = None
                if face_crop is not None:
                    username, score = face_db.identify(face_crop)
                    if username:
                        print(f"[Tracker] Recognized: {username} (score={score:.2f})")

                if not username:
                    username = f"unknown_{self.next_unknown_id}"
                    self.next_unknown_id += 1

                track_id = f"track_{int(now*1000)}"
                self.tracked[track_id] = {
                    'username': username,
                    'x': room_x,
                    'z': room_z,
                    'last_seen': now,
                    'bbox': (x1, y1, x2, y2)
                }
                matched_ids.add(track_id)
                print(f"[Tracker] New person: {username} at ({room_x}, {room_z})")

        # Remove persons not seen for PERSON_TIMEOUT seconds
        expired = [tid for tid, info in self.tracked.items()
                   if now - info['last_seen'] > PERSON_TIMEOUT]
        for tid in expired:
            print(f"[Tracker] Lost: {self.tracked[tid]['username']}")
            del self.tracked[tid]

        return self.tracked

    def _extract_face(self, frame, x1, y1, x2, y2):
        """Extract face region from person bounding box (upper portion)."""
        # Face is in upper ~40% of person bbox
        face_y2 = int(y1 + (y2 - y1) * 0.4)
        face_crop = frame[int(y1):face_y2, int(x1):int(x2)]
        if face_crop.shape[0] < 30 or face_crop.shape[1] < 30:
            return None
        return face_crop


# ── Main Detection Loop ─────────────────────────────────────────────
class CameraDetectionService:
    """Main service: captures frames, detects persons, pushes updates."""

    def __init__(self, rtsp_url, ws_url=WS_SERVER_URL):
        self.rtsp_url = rtsp_url
        self.ws_url = ws_url
        self.camera = CameraStream(rtsp_url)
        self.face_db = FaceDB()
        self.tracker = PersonTracker()
        self.yolo = YOLO("yolov8n.pt")  # nano model for speed
        self.running = False
        self.ws = None

    async def start(self):
        """Start the detection service."""
        print("[Service] Loading face database...")
        self.face_db.load_all()

        print("[Service] Starting camera stream...")
        self.camera.start()

        # Wait for first frame
        for _ in range(30):
            if self.camera.get_frame() is not None:
                break
            await asyncio.sleep(0.5)

        if self.camera.get_frame() is None:
            print("[Service] ERROR: No frames from camera. Check RTSP URL and credentials.")
            return

        print("[Service] Camera connected, starting detection loop...")
        self.running = True

        # Connect to Node.js WebSocket bridge
        await self._connect_ws()

        try:
            while self.running:
                await self._detect_cycle()
                await asyncio.sleep(DETECTION_INTERVAL)
        except KeyboardInterrupt:
            print("[Service] Shutting down...")
        finally:
            self.camera.stop()
            if self.ws:
                await self.ws.close()

    async def _connect_ws(self):
        """Connect to the Node.js WebSocket bridge."""
        try:
            self.ws = await websockets.connect(self.ws_url)
            # Authenticate as camera service
            await self.ws.send(json.dumps({
                "type": "camera-auth",
                "secret": os.getenv("CAMERA_SECRET", "metaroom-camera-2024")
            }))
            print(f"[Service] Connected to WebSocket bridge: {self.ws_url}")
        except Exception as e:
            print(f"[Service] WebSocket connection failed: {e}")
            self.ws = None

    async def _detect_cycle(self):
        """Run one detection cycle."""
        frame = self.camera.get_frame()
        if frame is None:
            return

        # Run YOLOv8 person detection (class 0 = person)
        results = self.yolo(frame, classes=[0], conf=0.5, verbose=False)

        detections = []
        for r in results:
            for box in r.boxes:
                x1, y1, x2, y2 = box.xyxy[0].tolist()
                conf = float(box.conf[0])
                detections.append((x1, y1, x2, y2, conf))

        # Update tracker
        tracked = self.tracker.update(detections, frame, self.face_db)

        # Build presence data
        persons = []
        for tid, info in tracked.items():
            persons.append({
                "trackId": tid,
                "username": info['username'],
                "x": info['x'],
                "z": info['z'],
                "isRegistered": not info['username'].startswith("unknown_")
            })

        # Push to WebSocket
        await self._send_update(persons)

    async def _send_update(self, persons):
        """Send person presence update to Node.js."""
        if not self.ws:
            return
        try:
            await self.ws.send(json.dumps({
                "type": "camera-presence",
                "persons": persons,
                "timestamp": time.time()
            }))
        except websockets.exceptions.ConnectionClosed:
            print("[Service] WebSocket disconnected, reconnecting...")
            await self._connect_ws()
        except Exception as e:
            print(f"[Service] Send error: {e}")


# ── CLI Entry Point ─────────────────────────────────────────────────
if __name__ == "__main__":
    import sys

    if len(sys.argv) < 2:
        print("Usage: python camera.py <rtsp_url>")
        print("  e.g. python camera.py rtsp://user:pass@192.168.68.52:2020/onvif/stream1")
        sys.exit(1)

    rtsp_url = sys.argv[1]
    service = CameraDetectionService(rtsp_url)
    asyncio.run(service.start())
