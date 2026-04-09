const API_BASE = '/api';

export class AuthManager {
  constructor() {
    this.token = localStorage.getItem('metaroom_token');
    this.user = null;
  }

  async login(email, password) {
    const res = await fetch(`${API_BASE}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password })
    });

    const data = await res.json();
    if (!res.ok) throw new Error(data.error);

    this.token = data.token;
    this.user = data.user;
    localStorage.setItem('metaroom_token', this.token);
    return data;
  }

  async register(username, email, password) {
    const res = await fetch(`${API_BASE}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, email, password })
    });

    const data = await res.json();
    if (!res.ok) throw new Error(data.error);

    this.token = data.token;
    this.user = data.user;
    localStorage.setItem('metaroom_token', this.token);
    return data;
  }

  async checkSession() {
    if (!this.token) return false;

    try {
      const res = await fetch(`${API_BASE}/auth/me`, {
        headers: { 'Authorization': `Bearer ${this.token}` }
      });

      if (!res.ok) {
        this.logout();
        return false;
      }

      const data = await res.json();
      this.user = data.user;
      return true;
    } catch {
      return false;
    }
  }

  logout() {
    this.token = null;
    this.user = null;
    localStorage.removeItem('metaroom_token');
  }

  getAuthHeaders() {
    return {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${this.token}`
    };
  }
}
