import { AuthManager } from './auth.js';
import { WebSocketClient } from './wsClient.js';
import { RoomPreview } from './roomPreview.js';

const API = '/api';

class SessionsPage {
  constructor() {
    this.auth = new AuthManager();
    this.preview = null;
    this.wsClient = null;
    this.init();
  }

  async init() {
    const loggedIn = await this.auth.checkSession();
    if (!loggedIn) {
      window.location.href = '/';
      return;
    }

    document.getElementById('user-display').textContent = this.auth.user.username;

    this.setupListeners();
    this.initPreview();
    this.connectLiveWS();
    this.pollStatus();
  }

  // ── 3D Preview ──
  initPreview() {
    const canvas = document.getElementById('live-preview-canvas');
    if (canvas) {
      this.preview = new RoomPreview(canvas);
    }
  }

  // ── Live WebSocket — watch the room in real-time ──
  connectLiveWS() {
    this.wsClient = new WebSocketClient(this.auth.token, 'live-metaroom');

    this.wsClient.onPresenceUpdate = (msg) => {
      const persons = msg.persons || [];
      // Feed to preview
      if (this.preview) {
        this.preview.updatePresence(persons);
      }
      // Update person list
      this.updateRoomUsers(persons);
    };

    this.wsClient.onRoomUsers = (users) => {
      // Initial user list — presence updates will follow
    };

    this.wsClient.onUserJoined = () => {};
    this.wsClient.onUserLeft = () => {};
  }

  // ── Poll both room users and camera status ──
  async pollStatus() {
    const update = async () => {
      try {
        const [roomRes, camRes] = await Promise.all([
          fetch(`${API}/live-room/users`),
          fetch(`${API}/camera/status`)
        ]);
        const roomData = await roomRes.json();
        const camData = await camRes.json();

        this.updateRoomUsers(roomData.users || []);
        this.updateCameraStatus(camData.connected, camData.running);
      } catch (e) { /* ignore */ }
    };
    await update();
    setInterval(update, 3000);
  }

  updateCameraStatus(connected, running) {
    // Camera UI removed — status tracked internally only
  }

  updateRoomUsers(persons) {
    // persons can be from presence-update (with source/x/z) or REST (with userId/username)
    const browserUsers = persons.filter(p => p.source === 'browser' || p.userId);
    const cameraUsers = persons.filter(p => p.source === 'camera');
    const total = persons.length;
    const known = persons.filter(p => p.isRegistered !== false).length;
    const unknown = total - known;

    document.getElementById('person-count').textContent = total;
    document.getElementById('known-count').textContent = known;
    document.getElementById('unknown-count').textContent = unknown;

    const grid = document.getElementById('persons-grid');
    if (persons.length === 0) {
      grid.innerHTML = `<div class="empty-state"><p>No one in the room</p><p>Enter the room or wait for others to join</p></div>`;
      return;
    }

    grid.innerHTML = persons.map(p => {
      const name = p.username || 'Unknown';
      const isRegistered = p.isRegistered !== false;
      const source = p.source === 'camera' ? 'Camera detected' : 'In the room';
      const badgeClass = isRegistered ? 'badge-known' : 'badge-unknown';
      const badgeText = p.source === 'camera' ? (isRegistered ? 'Recognized' : 'Unknown') : 'Online';
      const cardClass = isRegistered ? 'registered' : 'unknown';

      return `
        <div class="person-card ${cardClass}">
          <div class="person-avatar">
            <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M20 21v-2a4 4 0 00-4-4H8a4 4 0 00-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>
          </div>
          <div class="person-info">
            <span class="person-name">${this.esc(name)}</span>
            <span class="person-pos">${source}</span>
          </div>
          <span class="person-badge ${badgeClass}">${badgeText}</span>
        </div>
      `;
    }).join('');
  }

  // ── Listeners ──
  setupListeners() {
    // Logout
    document.getElementById('btn-logout').addEventListener('click', () => {
      this.auth.logout();
      window.location.href = '/';
    });

    // Enter room
    document.getElementById('btn-enter-room').addEventListener('click', () => {
      window.location.href = '/live';
    });

    // Enter 3D scan room
    document.getElementById('btn-enter-scan').addEventListener('click', () => {
      window.location.href = '/scan';
    });

  }

  esc(str) {
    const d = document.createElement('div');
    d.textContent = str;
    return d.innerHTML;
  }
}

new SessionsPage();
