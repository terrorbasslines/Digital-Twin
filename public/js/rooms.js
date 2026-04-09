const API_BASE = '/api';

export class RoomManager {
  constructor() {
    this.rooms = [];
    this.token = localStorage.getItem('metaroom_token');
  }

  getHeaders() {
    return {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${this.token}`
    };
  }

  async loadRooms() {
    try {
      const res = await fetch(`${API_BASE}/rooms`);
      const data = await res.json();
      this.rooms = data.rooms;
      this.renderRooms();
    } catch (err) {
      console.error('Failed to load rooms:', err);
    }
  }

  async createRoom(name) {
    try {
      const res = await fetch(`${API_BASE}/rooms`, {
        method: 'POST',
        headers: this.getHeaders(),
        body: JSON.stringify({ name })
      });

      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error);
      }

      await this.loadRooms();
    } catch (err) {
      alert('Failed to create room: ' + err.message);
    }
  }

  async deleteRoom(roomId) {
    try {
      const res = await fetch(`${API_BASE}/rooms/${roomId}`, {
        method: 'DELETE',
        headers: this.getHeaders()
      });

      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error);
      }

      await this.loadRooms();
    } catch (err) {
      alert('Failed to delete room: ' + err.message);
    }
  }

  renderRooms() {
    const container = document.getElementById('room-list');
    if (!container) return;

    if (this.rooms.length === 0) {
      container.innerHTML = '<p style="color:var(--text2);font-size:13px;padding:8px;">No rooms yet. Create one!</p>';
      return;
    }

    container.innerHTML = this.rooms.map(room => `
      <div class="room-card" data-room-id="${room.id}">
        <div class="room-card-info" style="cursor:pointer;flex:1;" data-navigate="/room/${room.id}">
          <h3>${this.escapeHtml(room.name)}</h3>
          <p>by ${this.escapeHtml(room.creator_name)} · ${room.participant_count || 0} users</p>
        </div>
        <div class="room-status">
          <span class="status-dot ${room.is_active ? 'active' : ''}"></span>
          ${room.is_active ? 'Live' : 'Empty'}
        </div>
        <button class="room-delete-btn" data-delete-id="${room.id}" title="Delete room">&times;</button>
      </div>
    `).join('');

    // Click room name → navigate to room
    container.querySelectorAll('[data-navigate]').forEach(el => {
      el.addEventListener('click', () => {
        window.location.href = el.dataset.navigate;
      });
    });

    // Click X → delete room
    container.querySelectorAll('.room-delete-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.deleteRoom(btn.dataset.deleteId);
      });
    });

    // Hover → update preview info
    const previewInfo = document.getElementById('preview-info');
    if (previewInfo) {
      container.querySelectorAll('.room-card').forEach(card => {
        card.addEventListener('mouseenter', () => {
          const room = this.rooms.find(r => r.id === card.dataset.roomId);
          if (room) {
            previewInfo.innerHTML = `
              <strong>${this.escapeHtml(room.name)}</strong> ·
              ${room.is_active ? '<span style="color:#00d97e">Live</span>' : 'Empty'} ·
              ${room.participant_count || 0} in room
            `;
          }
        });
      });
    }
  }

  async loadAIAvatars() {
    try {
      const res = await fetch(`${API_BASE}/ai/avatars`);
      const data = await res.json();
      this.renderAIAvatars(data.avatars);
    } catch (err) {
      console.error('Failed to load AI avatars:', err);
    }
  }

  renderAIAvatars(avatars) {
    const container = document.getElementById('ai-avatar-list');
    if (!container) return;

    if (!avatars || avatars.length === 0) {
      container.innerHTML = '<p style="color:var(--text2);font-size:13px;padding:8px;">No AI avatars available</p>';
      return;
    }

    container.innerHTML = avatars.map(avatar => `
      <div class="room-card" style="cursor:pointer;" onclick="window.location.href='/room/ai-${avatar.id}'">
        <div class="room-card-info">
          <h3>${this.escapeHtml(avatar.persona_name)} <span class="ai-badge">AI</span></h3>
          <p>by ${this.escapeHtml(avatar.owner_name)}</p>
        </div>
        <div class="room-status">
          <span class="status-dot active"></span>
          Available
        </div>
      </div>
    `).join('');
  }

  escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }
}
