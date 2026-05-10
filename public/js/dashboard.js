import { AuthManager } from './auth.js';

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

    // Logout
    document.getElementById('btn-logout').addEventListener('click', () => {
      this.auth.logout();
      window.location.href = '/';
    });
  }

}

new DashboardPage();
