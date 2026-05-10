const { WebSocketServer } = require('ws');
const { verifyToken } = require('../middleware/auth');
const { run } = require('../db/setup');
const { spawn } = require('child_process');
const path = require('path');

const INACTIVITY_TIMEOUT = 5 * 60 * 1000;
const LIVE_ROOM_ID = 'live-metaroom';

// ═══════════════════════════════════════════════════════
//  Room tracking
// ═══════════════════════════════════════════════════════
const rooms = new Map();          // roomId -> Map(userId -> { ws, username })
const roomActivity = new Map();
const roomTimers = new Map();

// ═══════════════════════════════════════════════════════
//  Presence Manager — merges browser + camera sources
// ═══════════════════════════════════════════════════════
const browserPositions = new Map();  // username -> { x, y, z, rotY, userId }
const cameraPersons = new Map();     // trackId  -> { username, x, z, isRegistered }
let cameraConnected = false;

function getMergedPresence() {
  const merged = [];
  const seenUsernames = new Set();

  // 1) Browser users take priority
  for (const [username, data] of browserPositions) {
    merged.push({
      username,
      x: data.x,
      z: data.z,
      rotY: data.rotY || 0,
      source: 'browser',
      isRegistered: true,
      userId: data.userId
    });
    seenUsernames.add(username.toLowerCase());
  }

  // 2) Camera persons — skip if already in browser
  for (const [trackId, data] of cameraPersons) {
    if (seenUsernames.has(data.username.toLowerCase())) continue;
    merged.push({
      username: data.username,
      x: data.x,
      z: data.z,
      rotY: 0,
      source: 'camera',
      isRegistered: data.isRegistered,
      trackId
    });
  }

  return merged;
}

function broadcastPresence() {
  const presence = getMergedPresence();
  const room = rooms.get(LIVE_ROOM_ID);
  if (!room) return;

  room.forEach((participant) => {
    sendJSON(participant.ws, {
      type: 'presence-update',
      persons: presence,
      cameraConnected
    });
  });
}

// Throttle presence broadcasts to ~10/sec max
let presenceTimer = null;
function scheduleBroadcast() {
  if (presenceTimer) return;
  presenceTimer = setTimeout(() => {
    presenceTimer = null;
    broadcastPresence();
  }, 100);
}

// ═══════════════════════════════════════════════════════
//  Camera child process (Python)
//
//  Lifecycle:
//   - On server boot, if CAMERA_RTSP_URL is set in .env, the camera
//     auto-starts via initAutoCamera(). Otherwise it stays stopped
//     and can be started via WebSocket admin message.
//   - When the Python process crashes, it is auto-restarted with
//     exponential backoff (capped at 30s) if CAMERA_AUTO_RESTART=true.
//   - Each presence update from the Python process is merged with
//     browser-controlled positions and broadcast to all room clients.
// ═══════════════════════════════════════════════════════
let cameraProcess = null;
let cameraRtspUrls = [];   // array of active RTSP URLs (1–3)
let cameraRestartTimer = null;
let cameraRestartDelayMs = 1000;
const CAMERA_RESTART_MAX_MS = 30000;
const CAMERA_AUTO_RESTART = (process.env.CAMERA_AUTO_RESTART || 'true').toLowerCase() === 'true';

// ── Camera process ───────────────────────────────────────────────────────

function startCamera(rtspUrlOrArray) {
  if (cameraProcess) {
    console.log('[Camera] Already running, stopping first...');
    stopCamera({ keepAutoRestart: false });
  }
  cameraRtspUrls = Array.isArray(rtspUrlOrArray) ? rtspUrlOrArray : [rtspUrlOrArray];

  const scriptPath = path.join(__dirname, '..', '..', 'ai-service', 'camera_ipc.py');
  const venvPython = path.join(__dirname, '..', '..', 'ai-service', 'venv', 'bin', 'python3');
  const fs = require('fs');
  const pythonCmd = fs.existsSync(venvPython) ? venvPython : (process.platform === 'win32' ? 'python' : 'python3');
  console.log(`[Camera] Starting: ${pythonCmd} ${scriptPath}  (${cameraRtspUrls.length} camera(s))`);
  cameraRtspUrls.forEach((u, i) => console.log(`  Camera ${i + 1}: ${u}`));

  cameraProcess = spawn(pythonCmd, [scriptPath, ...cameraRtspUrls], {
    stdio: ['pipe', 'pipe', 'pipe']
  });

  cameraConnected = true;

  cameraProcess.stdout.on('data', (data) => {
    // Each line from Python is a JSON message
    const lines = data.toString().split('\n').filter(l => l.trim());
    for (const line of lines) {
      try {
        const msg = JSON.parse(line);
        handleCameraMessage(msg);
        // Reset restart backoff on successful message
        cameraRestartDelayMs = 1000;
      } catch (e) {
        // Not JSON — log as plain text
        console.log(`[Camera] ${line}`);
      }
    }
  });

  cameraProcess.stderr.on('data', (data) => {
    const text = data.toString().trim();
    if (text) console.log(`[Camera:err] ${text}`);
  });

  cameraProcess.on('close', (code) => {
    console.log(`[Camera] Process exited (code ${code})`);
    cameraProcess = null;
    cameraConnected = false;
    cameraPersons.clear();
    scheduleBroadcast();

    // Auto-restart if it crashed (non-zero exit) and we still have URLs
    if (CAMERA_AUTO_RESTART && cameraRtspUrls.length > 0 && code !== 0) {
      const delay = cameraRestartDelayMs;
      console.log(`[Camera] Auto-restart scheduled in ${delay}ms`);
      const urlsToRestart = [...cameraRtspUrls];
      cameraRestartTimer = setTimeout(() => startCamera(urlsToRestart), delay);
      cameraRestartDelayMs = Math.min(cameraRestartDelayMs * 2, CAMERA_RESTART_MAX_MS);
    }
  });

  cameraProcess.on('error', (err) => {
    console.error(`[Camera] Failed to start: ${err.message}`);
    cameraProcess = null;
    cameraConnected = false;
  });
}

function stopCamera({ keepAutoRestart = false } = {}) {
  if (!keepAutoRestart) {
    cameraRtspUrls = [];
    if (cameraRestartTimer) {
      clearTimeout(cameraRestartTimer);
      cameraRestartTimer = null;
    }
  }
  if (cameraProcess) {
    cameraProcess.kill('SIGTERM');
    cameraProcess = null;
    cameraConnected = false;
    cameraPersons.clear();
    scheduleBroadcast();
    console.log('[Camera] Stopped');
  }
}

function initAutoCamera() {
  const urls = [
    process.env.CAMERA_RTSP_URL,
    process.env.CAMERA_RTSP_URL_2,
    process.env.CAMERA_RTSP_URL_3,
  ].map(u => u && u.trim()).filter(Boolean);

  if (urls.length > 0) {
    console.log(`[Camera] ${urls.length} RTSP URL(s) set, auto-starting...`);
    startCamera(urls);
  } else {
    console.log('[Camera] No CAMERA_RTSP_URL set — camera will not auto-start');
  }
}

function handleCameraMessage(msg) {
  if (msg.type === 'presence') {
    // Full update of camera-detected persons
    cameraPersons.clear();
    for (const p of (msg.persons || [])) {
      cameraPersons.set(p.trackId, {
        username: p.username,
        x: p.x,
        z: p.z,
        isRegistered: p.isRegistered
      });
    }
    scheduleBroadcast();
  } else if (msg.type === 'status') {
    console.log(`[Camera] ${msg.message}`);
  }
}

// ═══════════════════════════════════════════════════════
//  WebSocket Server (unified)
// ═══════════════════════════════════════════════════════
function setupWebSocket(server) {
  const wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', (ws) => {
    ws.isAlive = true;
    ws.authenticated = false;

    ws.on('pong', () => { ws.isAlive = true; });

    ws.on('message', (data) => {
      try {
        const message = JSON.parse(data);

        if (!ws.authenticated) {
          if (message.type === 'auth' && message.token) {
            const user = verifyToken(message.token);
            if (user) {
              ws.userId = user.id;
              ws.username = user.username;
              ws.authenticated = true;
              sendJSON(ws, { type: 'auth-ok', userId: user.id, username: user.username });
              console.log(`[WS] Authenticated: ${user.username}`);
            } else {
              sendJSON(ws, { type: 'auth-fail' });
              ws.close(4001, 'Unauthorized');
            }
          } else {
            sendJSON(ws, { type: 'auth-fail' });
            ws.close(4001, 'Must authenticate first');
          }
          return;
        }

        handleMessage(ws, message);
      } catch (err) {
        console.error('[WS] Invalid message:', err);
      }
    });

    ws.on('close', () => {
      if (ws.authenticated) handleDisconnect(ws);
    });
  });

  // Heartbeat
  const interval = setInterval(() => {
    wss.clients.forEach((ws) => {
      if (!ws.isAlive) {
        handleDisconnect(ws);
        return ws.terminate();
      }
      ws.isAlive = false;
      ws.ping();
    });
  }, 30000);

  wss.on('close', () => {
    clearInterval(interval);
    roomTimers.forEach(t => clearTimeout(t));
  });
}

function handleMessage(ws, message) {
  switch (message.type) {
    case 'join-room':
      handleJoinRoom(ws, message);
      break;

    case 'leave-room':
      handleLeaveRoom(ws);
      break;

    case 'offer':
    case 'answer':
    case 'ice-candidate':
      forwardToUser(ws, message);
      break;

    // Player position update — goes into Presence Manager
    case 'avatar-update':
      if (ws.roomId) touchRoomActivity(ws.roomId);

      // Store in browser positions for merging
      if (ws.roomId === LIVE_ROOM_ID && message.position) {
        browserPositions.set(ws.username, {
          x: message.position.x,
          y: message.position.y,
          z: message.position.z,
          rotY: message.rotation?.y || 0,
          userId: ws.userId
        });
        scheduleBroadcast();
      }

      // Also broadcast directly to room (for non-live rooms)
      broadcastToRoom(ws, {
        type: 'avatar-update',
        userId: ws.userId,
        username: ws.username,
        position: message.position,
        rotation: message.rotation,
        animation: message.animation
      });
      break;

    case 'speaking-state':
      if (ws.roomId) touchRoomActivity(ws.roomId);
      broadcastToRoom(ws, {
        type: 'speaking-state',
        userId: ws.userId,
        isSpeaking: message.isSpeaking
      });
      break;

    // Camera control from browser
    case 'start-camera':
      if (message.rtspUrl) {
        startCamera(message.rtspUrl);
        sendJSON(ws, { type: 'camera-started' });
      }
      break;

    case 'stop-camera':
      stopCamera();
      sendJSON(ws, { type: 'camera-stopped' });
      break;

    default:
      break;
  }
}

// ═══════════════════════════════════════════════════════
//  Room management
// ═══════════════════════════════════════════════════════
function touchRoomActivity(roomId) {
  roomActivity.set(roomId, Date.now());
  if (roomTimers.has(roomId)) clearTimeout(roomTimers.get(roomId));

  const timer = setTimeout(() => {
    const room = rooms.get(roomId);
    if (!room || room.size === 0) return;

    console.log(`Room ${roomId} auto-closing due to inactivity`);
    room.forEach((participant) => {
      sendJSON(participant.ws, {
        type: 'session-expired',
        reason: 'Session ended due to 5 minutes of inactivity.'
      });
      participant.ws.roomId = null;
    });

    rooms.delete(roomId);
    roomActivity.delete(roomId);
    roomTimers.delete(roomId);

    try {
      run('UPDATE rooms SET is_active = 0 WHERE id = ?', [roomId]);
      run('DELETE FROM room_participants WHERE room_id = ?', [roomId]);
    } catch (e) { /* ignore */ }
  }, INACTIVITY_TIMEOUT);

  roomTimers.set(roomId, timer);
}

function handleJoinRoom(ws, message) {
  const { roomId } = message;
  if (!rooms.has(roomId)) rooms.set(roomId, new Map());

  const room = rooms.get(roomId);
  touchRoomActivity(roomId);

  // Notify existing users
  room.forEach((participant) => {
    sendJSON(participant.ws, {
      type: 'user-joined',
      userId: ws.userId,
      username: ws.username
    });
  });

  // Send existing users to new participant
  const existingUsers = [];
  room.forEach((participant, id) => {
    existingUsers.push({ userId: id, username: participant.username });
  });
  sendJSON(ws, { type: 'room-users', users: existingUsers });

  // Add to room
  room.set(ws.userId, { ws, username: ws.username });
  ws.roomId = roomId;

  // If joining live room, send current merged presence immediately
  if (roomId === LIVE_ROOM_ID) {
    sendJSON(ws, {
      type: 'presence-update',
      persons: getMergedPresence(),
      cameraConnected
    });
  }

  console.log(`${ws.username} joined ${roomId} (${room.size} users)`);
}

function handleLeaveRoom(ws) {
  if (!ws.roomId) return;
  const room = rooms.get(ws.roomId);
  if (!room) return;

  room.delete(ws.userId);

  // Remove from browser positions
  browserPositions.delete(ws.username);
  scheduleBroadcast();

  room.forEach((participant) => {
    sendJSON(participant.ws, {
      type: 'user-left',
      userId: ws.userId,
      username: ws.username
    });
  });

  if (room.size === 0) {
    rooms.delete(ws.roomId);
    roomActivity.delete(ws.roomId);
    if (roomTimers.has(ws.roomId)) {
      clearTimeout(roomTimers.get(ws.roomId));
      roomTimers.delete(ws.roomId);
    }
    try {
      run('UPDATE rooms SET is_active = 0 WHERE id = ?', [ws.roomId]);
      run('DELETE FROM room_participants WHERE room_id = ?', [ws.roomId]);
    } catch (e) { /* ignore */ }
  }

  console.log(`${ws.username} left ${ws.roomId}`);
  ws.roomId = null;
}

function handleDisconnect(ws) {
  handleLeaveRoom(ws);
}

function broadcastToRoom(senderWs, message) {
  if (!senderWs.roomId) return;
  const room = rooms.get(senderWs.roomId);
  if (!room) return;

  room.forEach((participant, userId) => {
    if (userId !== senderWs.userId) {
      sendJSON(participant.ws, message);
    }
  });
}

function forwardToUser(senderWs, message) {
  if (!senderWs.roomId) return;
  const room = rooms.get(senderWs.roomId);
  if (!room) return;

  const target = room.get(message.targetUserId);
  if (target) {
    sendJSON(target.ws, {
      ...message,
      fromUserId: senderWs.userId,
      fromUsername: senderWs.username
    });
  }
}

function sendJSON(ws, data) {
  if (ws.readyState === 1) ws.send(JSON.stringify(data));
}

// ═══════════════════════════════════════════════════════
//  Exports
// ═══════════════════════════════════════════════════════
function getRoomUsers(roomId) {
  const room = rooms.get(roomId);
  if (!room) return [];
  const users = [];
  room.forEach((p, id) => users.push({ userId: id, username: p.username }));
  return users;
}

function getCameraStatus() {
  return {
    connected: cameraConnected,
    persons: Array.from(cameraPersons.values()),
    running: cameraProcess !== null
  };
}

module.exports = {
  setupWebSocket,
  getRoomUsers,
  getCameraStatus,
  startCamera,
  stopCamera,
  initAutoCamera,
  LIVE_ROOM_ID
};
