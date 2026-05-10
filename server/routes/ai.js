const express = require('express');
const { v4: uuidv4 } = require('uuid');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const { run, get, all } = require('../db/setup');
const { authenticateToken } = require('../middleware/auth');

// Multer config for file uploads (temp storage)
const UPLOAD_TMP = path.join(__dirname, '..', '..', 'tmp_uploads');
if (!fs.existsSync(UPLOAD_TMP)) fs.mkdirSync(UPLOAD_TMP, { recursive: true });
const upload = multer({ dest: UPLOAD_TMP });

const router = express.Router();

const AI_SERVICE_URL = process.env.AI_SERVICE_URL || 'http://localhost:5000';

// GET /api/ai/avatars - List AI avatars
router.get('/avatars', (req, res) => {
  const avatars = all(`
    SELECT a.*, u.username as owner_name
    FROM ai_avatars a
    JOIN users u ON a.user_id = u.id
    WHERE a.is_available = 1
  `);

  res.json({ avatars });
});

// POST /api/ai/avatars - Create AI avatar for current user
router.post('/avatars', authenticateToken, (req, res) => {
  const { personaName, systemPrompt, voiceId } = req.body;

  if (!personaName || !systemPrompt) {
    return res.status(400).json({ error: 'personaName and systemPrompt are required' });
  }

  const id = uuidv4();

  run('INSERT INTO ai_avatars (id, user_id, persona_name, system_prompt, voice_id) VALUES (?, ?, ?, ?, ?)',
    [id, req.user.id, personaName, systemPrompt, voiceId || 'default']);

  const avatar = get('SELECT * FROM ai_avatars WHERE id = ?', [id]);
  res.status(201).json({ avatar });
});

// POST /api/ai/chat - Send message to AI avatar (DB-based)
router.post('/chat', authenticateToken, async (req, res) => {
  const { avatarId, message, conversationHistory } = req.body;

  if (!avatarId || !message) {
    return res.status(400).json({ error: 'avatarId and message are required' });
  }

  const avatar = get('SELECT * FROM ai_avatars WHERE id = ?', [avatarId]);

  if (!avatar) return res.status(404).json({ error: 'AI avatar not found' });

  try {
    const response = await fetch(`${AI_SERVICE_URL}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        system_prompt: avatar.system_prompt,
        message,
        conversation_history: conversationHistory || [],
        voice_id: avatar.voice_id
      })
    });

    if (!response.ok) {
      throw new Error(`AI service returned ${response.status}`);
    }

    const data = await response.json();
    res.json({
      text: data.text,
      audioUrl: data.audio_url
    });
  } catch (err) {
    console.error('AI service error:', err.message);
    res.status(503).json({
      error: 'AI service unavailable',
      fallbackText: 'I am currently unavailable. Please try again later.'
    });
  }
});

// POST /api/ai/chat-direct - Send message to AI avatar by name (uses persona + knowledge)
router.post('/chat-direct', authenticateToken, async (req, res) => {
  const { personaName, message, conversationHistory } = req.body;

  if (!message) {
    return res.status(400).json({ error: 'message is required' });
  }

  const name = personaName || 'AI Avatar';

  try {
    // Use knowledge-based chat endpoint
    const response = await fetch(`${AI_SERVICE_URL}/chat-with-knowledge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        avatar_name: name,
        message,
        conversation_history: conversationHistory || []
      })
    });

    if (!response.ok) {
      throw new Error(`AI service returned ${response.status}`);
    }

    const data = await response.json();
    // Prefix audio URL so it routes through our proxy
    const audioUrl = data.audio_url ? `/api/ai/tts-audio${data.audio_url}` : null;
    res.json({
      text: data.text,
      audioUrl
    });
  } catch (err) {
    console.error('AI service error:', err.message);
    res.status(503).json({
      error: 'AI service unavailable',
      fallbackText: `I'm ${name} and I'm currently unavailable. Please make sure Ollama is running.`
    });
  }
});

// GET /api/ai/tts-audio/audio/:filename - Proxy audio files from Python AI service
router.get('/tts-audio/audio/:filename', async (req, res) => {
  try {
    const response = await fetch(`${AI_SERVICE_URL}/audio/${req.params.filename}`);
    if (!response.ok) {
      return res.status(response.status).json({ error: 'Audio not found' });
    }
    res.set('Content-Type', 'audio/mpeg');
    const buffer = await response.arrayBuffer();
    res.send(Buffer.from(buffer));
  } catch (err) {
    res.status(503).json({ error: 'AI service unavailable' });
  }
});

// GET /api/ai/knowledge/:avatarId - Get avatar knowledge files
router.get('/knowledge/:avatarId', authenticateToken, async (req, res) => {
  try {
    const response = await fetch(`${AI_SERVICE_URL}/avatars/${req.params.avatarId}/knowledge`);
    const data = await response.json();
    res.json(data);
  } catch (err) {
    res.status(503).json({ error: 'AI service unavailable' });
  }
});

// POST /api/ai/knowledge/:avatarId - Upload knowledge file (file or JSON)
router.post('/knowledge/:avatarId', authenticateToken, upload.single('file'), async (req, res) => {
  try {
    if (req.file) {
      // Forward multipart file to Python service
      const filePath = req.file.path;
      const fileBuffer = fs.readFileSync(filePath);
      const boundary = '----MetaRoomBoundary' + Date.now();

      // Build multipart body manually
      const filename = req.file.originalname;
      const parts = [];
      parts.push(`--${boundary}\r\n`);
      parts.push(`Content-Disposition: form-data; name="file"; filename="${filename}"\r\n`);
      parts.push(`Content-Type: ${req.file.mimetype}\r\n\r\n`);

      const header = Buffer.from(parts.join(''));
      const footer = Buffer.from(`\r\n--${boundary}--\r\n`);
      const body = Buffer.concat([header, fileBuffer, footer]);

      const response = await fetch(`${AI_SERVICE_URL}/avatars/${req.params.avatarId}/knowledge`, {
        method: 'POST',
        headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` },
        body
      });

      // Cleanup temp file
      fs.unlinkSync(filePath);

      const data = await response.json();
      res.json(data);
    } else {
      // JSON body upload
      const response = await fetch(`${AI_SERVICE_URL}/avatars/${req.params.avatarId}/knowledge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(req.body)
      });
      const data = await response.json();
      res.json(data);
    }
  } catch (err) {
    console.error('Knowledge upload error:', err.message);
    res.status(503).json({ error: 'AI service unavailable' });
  }
});

// DELETE /api/ai/knowledge/:avatarId/:filename - Delete knowledge file
router.delete('/knowledge/:avatarId/:filename', authenticateToken, async (req, res) => {
  try {
    const response = await fetch(
      `${AI_SERVICE_URL}/avatars/${req.params.avatarId}/knowledge/${req.params.filename}`,
      { method: 'DELETE' }
    );
    const data = await response.json();
    res.json(data);
  } catch (err) {
    res.status(503).json({ error: 'AI service unavailable' });
  }
});

// POST /api/ai/persona/:avatarId - Update persona
router.post('/persona/:avatarId', authenticateToken, async (req, res) => {
  try {
    const response = await fetch(`${AI_SERVICE_URL}/avatars/${req.params.avatarId}/persona`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req.body)
    });
    const data = await response.json();
    res.json(data);
  } catch (err) {
    res.status(503).json({ error: 'AI service unavailable' });
  }
});

// POST /api/ai/speech-to-text - Convert audio to text
router.post('/speech-to-text', authenticateToken, async (req, res) => {
  try {
    const response = await fetch(`${AI_SERVICE_URL}/speech-to-text`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ audio: req.body.audio })
    });

    const data = await response.json();
    res.json({ text: data.text });
  } catch (err) {
    console.error('STT error:', err.message);
    res.status(503).json({ error: 'Speech-to-text service unavailable' });
  }
});

// GET /api/ai/status - Get AI service + Ollama status
router.get('/status', async (req, res) => {
  try {
    const response = await fetch(`${AI_SERVICE_URL}/health`);
    const data = await response.json();
    res.json(data);
  } catch (err) {
    res.status(503).json({ error: 'AI service unavailable' });
  }
});

module.exports = router;
