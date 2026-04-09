import { AuthManager } from './auth.js';
import { RoomPreview } from './roomPreview.js';

class DashboardPage {
  constructor() {
    this.auth = new AuthManager();
    this.init();
  }

  async init() {
    const loggedIn = await this.auth.checkSession();
    if (!loggedIn) {
      window.location.href = '/';
      return;
    }

    document.getElementById('user-display').textContent = this.auth.user.username;
    document.getElementById('welcome-name').textContent = this.auth.user.username;

    // Load stats
    this.loadStats();

    // 3D preview
    const canvas = document.getElementById('dash-preview-canvas');
    if (canvas) new RoomPreview(canvas);

    // Logout
    document.getElementById('btn-logout').addEventListener('click', () => {
      this.auth.logout();
      window.location.href = '/';
    });
  }

  async loadStats() {
    try {
      const roomsRes = await fetch('/api/rooms');
      const roomsData = await roomsRes.json();
      const rooms = roomsData.rooms || [];

      document.getElementById('stat-rooms').textContent = rooms.length;
      document.getElementById('stat-sessions').textContent = rooms.filter(r => r.is_active).length;

      const avatarsRes = await fetch('/api/ai/avatars');
      const avatarsData = await avatarsRes.json();
      document.getElementById('stat-avatars').textContent = (avatarsData.avatars || []).length;
    } catch (e) {
      console.error('Failed to load stats:', e);
    }
  }
}

new DashboardPage();
