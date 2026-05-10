import { AuthManager } from './auth.js';

class AvatarsPage {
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

    const display = document.getElementById('user-display');
    if (display && this.auth.user) {
      display.textContent = this.auth.user.username || this.auth.user.email || '';
    }

    // Logout
    const logoutBtn = document.getElementById('btn-logout');
    if (logoutBtn) {
      logoutBtn.addEventListener('click', () => {
        this.auth.logout();
        window.location.href = '/';
      });
    }

  }
}

new AvatarsPage();
