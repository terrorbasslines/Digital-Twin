require('dotenv').config();
const express = require('express');
const http = require('http');
const path = require('path');
const cors = require('cors');
const { setupWebSocket, getRoomUsers, getCameraStatus, startCamera, stopCamera, initAutoCamera, LIVE_ROOM_ID } = require('./ws/socketServer');
const authRoutes = require('./routes/auth');
const roomRoutes = require('./routes/rooms');
const aiRoutes = require('./routes/ai');
const cameraRoutes = require('./routes/camera');
const { initDB } = require('./db/setup');

const app = express();
const server = http.createServer(app);

// Middleware
app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.static(path.join(__dirname, '..', 'public')));

// API routes
app.use('/api/auth', authRoutes);
app.use('/api/rooms', roomRoutes);
app.use('/api/ai', aiRoutes);
app.use('/api/camera', cameraRoutes);

// Serve frontend pages
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
});

app.get('/dashboard', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'dashboard.html'));
});

app.get('/sessions', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'sessions.html'));
});

app.get('/avatars', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'avatars.html'));
});

app.get('/call', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'call.html'));
});

app.get('/status', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'status.html'));
});

// Serve 3D scan room
app.get('/scan', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'scan-room.html'));
});

// ── Camera & Live Room API ──
app.get('/api/camera/status', (req, res) => {
  res.json(getCameraStatus());
});

app.get('/api/camera/live-room', (req, res) => {
  res.json({ roomId: LIVE_ROOM_ID });
});

app.get('/api/live-room/users', (req, res) => {
  const users = getRoomUsers(LIVE_ROOM_ID);
  res.json({ users, count: users.length });
});

// Start camera via REST (alternative to WebSocket message)
app.post('/api/camera/start', express.json(), (req, res) => {
  const { rtspUrl } = req.body;
  if (!rtspUrl) return res.status(400).json({ error: 'rtspUrl required' });
  startCamera(rtspUrl);
  res.json({ message: 'Camera starting...', rtspUrl: rtspUrl.replace(/:[^:@]+@/, ':***@') });
});

app.post('/api/camera/start-test', (req, res) => {
  startCamera('test');
  res.json({ message: 'Camera simulation starting...' });
});

app.post('/api/camera/stop', (req, res) => {
  stopCamera();
  res.json({ message: 'Camera stopped' });
});

// Setup unified WebSocket server
setupWebSocket(server);

// Initialize database then start server
const PORT = process.env.PORT || 3000;

initDB().then(() => {
  server.listen(PORT, () => {
    console.log(`MetaRoom server running on http://localhost:${PORT}`);
    // Auto-start camera detection if CAMERA_RTSP_URL is set
    initAutoCamera();
  });
}).catch(err => {
  console.error('Failed to initialize database:', err);
  process.exit(1);
});

// Graceful shutdown — stop camera child process before exit
function gracefulShutdown(signal) {
  console.log(`\n[server] Received ${signal}, shutting down...`);
  stopCamera();
  server.close(() => process.exit(0));
  // Force exit after 5s if server doesn't close
  setTimeout(() => process.exit(1), 5000).unref();
}
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
