const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { verifyToken } = require('../middleware/auth');

const router = express.Router();

// Face photos storage directory (inside ai-service/faces/{username}/)
const FACES_BASE = path.join(__dirname, '..', '..', 'ai-service', 'faces');

// Ensure base directory exists
if (!fs.existsSync(FACES_BASE)) {
  fs.mkdirSync(FACES_BASE, { recursive: true });
}

// Multer storage: save to ai-service/faces/{username}/
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const userDir = path.join(FACES_BASE, req.user.username);
    if (!fs.existsSync(userDir)) {
      fs.mkdirSync(userDir, { recursive: true });
    }
    cb(null, userDir);
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname) || '.jpg';
    cb(null, `face_${Date.now()}${ext}`);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB max
  fileFilter: (req, file, cb) => {
    const allowed = ['.jpg', '.jpeg', '.png', '.webp'];
    const ext = path.extname(file.originalname).toLowerCase();
    if (allowed.includes(ext)) {
      cb(null, true);
    } else {
      cb(new Error('Only image files (jpg, png, webp) are allowed'));
    }
  }
});

// Auth middleware
function authMiddleware(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'No token provided' });
  }
  const token = authHeader.split(' ')[1];
  const user = verifyToken(token);
  if (!user) {
    return res.status(401).json({ error: 'Invalid token' });
  }
  req.user = user;
  next();
}

// Upload face photos
router.post('/face-upload', authMiddleware, upload.array('photos', 10), (req, res) => {
  if (!req.files || req.files.length === 0) {
    return res.status(400).json({ error: 'No files uploaded' });
  }
  res.json({
    count: req.files.length,
    message: `${req.files.length} face photo(s) uploaded for ${req.user.username}`
  });
});

// List face photos for current user
router.get('/face-photos', authMiddleware, (req, res) => {
  const userDir = path.join(FACES_BASE, req.user.username);
  if (!fs.existsSync(userDir)) {
    return res.json({ photos: [] });
  }
  const photos = fs.readdirSync(userDir)
    .filter(f => /\.(jpg|jpeg|png|webp)$/i.test(f));
  res.json({ photos });
});

// Serve a face photo
router.get('/face-photo/:filename', authMiddleware, (req, res) => {
  const filePath = path.join(FACES_BASE, req.user.username, req.params.filename);
  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ error: 'Photo not found' });
  }
  res.sendFile(filePath);
});

// Delete a face photo
router.delete('/face-photo/:filename', authMiddleware, (req, res) => {
  const filePath = path.join(FACES_BASE, req.user.username, req.params.filename);
  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ error: 'Photo not found' });
  }
  fs.unlinkSync(filePath);
  res.json({ message: 'Photo deleted' });
});

// ═══════════════════════════════════════════════════════
//  Avatar Model Upload (.glb)
// ═══════════════════════════════════════════════════════
const MODELS_BASE = path.join(__dirname, '..', '..', 'public', 'models');

const avatarStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    const userDir = path.join(MODELS_BASE, req.user.username);
    if (!fs.existsSync(userDir)) {
      fs.mkdirSync(userDir, { recursive: true });
    }
    cb(null, userDir);
  },
  filename: (req, file, cb) => {
    // Always save as {username}.glb so the room can find it
    cb(null, `${req.user.username}.glb`);
  }
});

const avatarUpload = multer({
  storage: avatarStorage,
  limits: { fileSize: 50 * 1024 * 1024 }, // 50MB max for 3D models
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (ext === '.glb' || ext === '.gltf') {
      cb(null, true);
    } else {
      cb(new Error('Only .glb or .gltf files are allowed'));
    }
  }
});

// Upload avatar model
router.post('/avatar-upload', authMiddleware, avatarUpload.single('avatar'), (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'No file uploaded' });
  }
  const publicPath = `/models/${req.user.username}/${req.user.username}.glb`;
  res.json({
    message: `Avatar model uploaded for ${req.user.username}`,
    path: publicPath,
    size: (req.file.size / 1024 / 1024).toFixed(1) + ' MB'
  });
});

// Check if user has an avatar model
router.get('/avatar-model', authMiddleware, (req, res) => {
  const modelPath = path.join(MODELS_BASE, req.user.username, `${req.user.username}.glb`);
  const exists = fs.existsSync(modelPath);
  let size = null;
  if (exists) {
    const stats = fs.statSync(modelPath);
    size = (stats.size / 1024 / 1024).toFixed(1) + ' MB';
  }
  res.json({
    hasModel: exists,
    path: exists ? `/models/${req.user.username}/${req.user.username}.glb` : null,
    size
  });
});

// Delete avatar model
router.delete('/avatar-model', authMiddleware, (req, res) => {
  const modelPath = path.join(MODELS_BASE, req.user.username, `${req.user.username}.glb`);
  if (!fs.existsSync(modelPath)) {
    return res.status(404).json({ error: 'No avatar model found' });
  }
  fs.unlinkSync(modelPath);
  res.json({ message: 'Avatar model deleted' });
});

module.exports = router;
