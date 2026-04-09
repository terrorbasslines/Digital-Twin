const express = require('express');
const { v4: uuidv4 } = require('uuid');
const { run, get, all } = require('../db/setup');
const { authenticateToken } = require('../middleware/auth');

const router = express.Router();

// GET /api/rooms - List all rooms
router.get('/', (req, res) => {
  const rooms = all(`
    SELECT r.*, u.username as creator_name,
      (SELECT COUNT(*) FROM room_participants WHERE room_id = r.id) as participant_count
    FROM rooms r
    JOIN users u ON r.created_by = u.id
    ORDER BY r.created_at DESC
  `);

  res.json({ rooms });
});

// POST /api/rooms - Create a room
router.post('/', authenticateToken, (req, res) => {
  const { name } = req.body;

  if (!name) {
    return res.status(400).json({ error: 'Room name is required' });
  }

  const id = uuidv4();

  run('INSERT INTO rooms (id, name, created_by) VALUES (?, ?, ?)',
    [id, name, req.user.id]);

  const room = get('SELECT * FROM rooms WHERE id = ?', [id]);
  res.status(201).json({ room });
});

// POST /api/rooms/:id/join
router.post('/:id/join', authenticateToken, (req, res) => {
  const room = get('SELECT * FROM rooms WHERE id = ?', [req.params.id]);

  if (!room) return res.status(404).json({ error: 'Room not found' });

  const countRow = get('SELECT COUNT(*) as count FROM room_participants WHERE room_id = ?',
    [req.params.id]);
  const participantCount = countRow ? countRow.count : 0;

  if (participantCount >= room.max_participants) {
    return res.status(400).json({ error: 'Room is full' });
  }

  // Check if already in room
  const existing = get('SELECT * FROM room_participants WHERE room_id = ? AND user_id = ?',
    [req.params.id, req.user.id]);

  if (!existing) {
    run('INSERT INTO room_participants (room_id, user_id) VALUES (?, ?)',
      [req.params.id, req.user.id]);
  }

  // Mark room as active
  run('UPDATE rooms SET is_active = 1 WHERE id = ?', [req.params.id]);

  res.json({ message: 'Joined room', roomId: req.params.id });
});

// POST /api/rooms/:id/leave
router.post('/:id/leave', authenticateToken, (req, res) => {
  run('DELETE FROM room_participants WHERE room_id = ? AND user_id = ?',
    [req.params.id, req.user.id]);

  // Check if room is now empty
  const remaining = get('SELECT COUNT(*) as count FROM room_participants WHERE room_id = ?',
    [req.params.id]);

  if (!remaining || remaining.count === 0) {
    run('UPDATE rooms SET is_active = 0 WHERE id = ?', [req.params.id]);
  }

  res.json({ message: 'Left room' });
});

// GET /api/rooms/:id - Get room details
router.get('/:id', (req, res) => {
  const room = get('SELECT * FROM rooms WHERE id = ?', [req.params.id]);

  if (!room) return res.status(404).json({ error: 'Room not found' });

  const participants = all(`
    SELECT u.id, u.username, u.avatar_url, u.avatar_model_url
    FROM room_participants rp
    JOIN users u ON rp.user_id = u.id
    WHERE rp.room_id = ?
  `, [req.params.id]);

  res.json({ room, participants });
});

// DELETE /api/rooms/:id - Delete a room
router.delete('/:id', authenticateToken, (req, res) => {
  const room = get('SELECT * FROM rooms WHERE id = ?', [req.params.id]);
  if (!room) return res.status(404).json({ error: 'Room not found' });

  // Only creator can delete
  if (room.created_by !== req.user.id) {
    return res.status(403).json({ error: 'Only room creator can delete' });
  }

  run('DELETE FROM room_participants WHERE room_id = ?', [req.params.id]);
  run('DELETE FROM rooms WHERE id = ?', [req.params.id]);

  res.json({ message: 'Room deleted' });
});

module.exports = router;
