import { AuthManager } from './auth.js';
import { RoomManager } from './rooms.js';
import { RoomPreview } from './roomPreview.js';

class App {
  constructor() {
    this.auth = new AuthManager();
    this.rooms = new RoomManager();
    this.heroPreview = null;
    this.dashPreview = null;
    this.init();
  }

  async init() {
    const isLoggedIn = await this.auth.checkSession();

    if (isLoggedIn) {
      this.showDashboard();
    } else {
      this.showLanding();
    }

    this.setupEventListeners();
  }

  // ── Show landing page (not logged in) ──
  showLanding() {
    document.getElementById('landing-page').classList.remove('hidden');
    document.getElementById('dashboard').classList.add('hidden');
    document.getElementById('auth-modal').classList.add('hidden');

    // Init hero 3D preview
    if (!this.heroPreview) {
      const canvas = document.getElementById('preview-canvas');
      if (canvas) {
        this.heroPreview = new RoomPreview(canvas);
      }
    }
  }

  // ── Show dashboard (logged in) ──
  showDashboard() {
    document.getElementById('landing-page').classList.add('hidden');
    document.getElementById('dashboard').classList.remove('hidden');
    document.getElementById('auth-modal').classList.add('hidden');
    document.getElementById('user-display').textContent = this.auth.user.username;

    this.rooms.loadRooms();
    this.rooms.loadAIAvatars();

    // Init dashboard 3D preview
    if (!this.dashPreview) {
      const canvas = document.getElementById('dash-preview-canvas');
      if (canvas) {
        this.dashPreview = new RoomPreview(canvas);
      }
    }
  }

  // ── Open auth modal ──
  showAuth(mode = 'login') {
    document.getElementById('auth-modal').classList.remove('hidden');
    this.setAuthMode(mode === 'login');
  }

  hideAuth() {
    document.getElementById('auth-modal').classList.add('hidden');
  }

  setAuthMode(isLogin) {
    this._isLogin = isLogin;
    document.getElementById('auth-title').textContent = isLogin ? 'Log in' : 'Create account';
    document.getElementById('auth-subtitle').textContent = isLogin
      ? 'Welcome back to MetaRoom'
      : 'Get started with MetaRoom';
    document.getElementById('auth-submit').textContent = isLogin ? 'Log in' : 'Sign up';
    document.getElementById('auth-username').classList.toggle('hidden', isLogin);
    document.getElementById('auth-switch-text').textContent = isLogin
      ? "Don't have an account?"
      : 'Already have an account?';
    document.getElementById('auth-switch-link').textContent = isLogin ? 'Sign up' : 'Log in';
  }

  setupEventListeners() {
    this._isLogin = true;

    // ── Landing page buttons ──
    const loginBtn = document.getElementById('nav-login-btn');
    const signupBtn = document.getElementById('nav-signup-btn');
    const heroStartBtn = document.getElementById('hero-start-btn');
    const heroDemoBtn = document.getElementById('hero-demo-btn');

    if (loginBtn) loginBtn.addEventListener('click', () => this.showAuth('login'));
    if (signupBtn) signupBtn.addEventListener('click', () => this.showAuth('register'));
    if (heroStartBtn) heroStartBtn.addEventListener('click', () => this.showAuth('register'));
    if (heroDemoBtn) {
      heroDemoBtn.addEventListener('click', () => {
        document.getElementById('features').scrollIntoView({ behavior: 'smooth' });
      });
    }

    // ── Auth modal ──
    const authForm = document.getElementById('auth-form');
    const switchLink = document.getElementById('auth-switch-link');
    const closeBtn = document.getElementById('auth-close-btn');
    const overlay = document.getElementById('modal-overlay');

    if (closeBtn) closeBtn.addEventListener('click', () => this.hideAuth());
    if (overlay) overlay.addEventListener('click', () => this.hideAuth());

    if (switchLink) {
      switchLink.addEventListener('click', (e) => {
        e.preventDefault();
        this._isLogin = !this._isLogin;
        this.setAuthMode(this._isLogin);
      });
    }

    if (authForm) {
      authForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const email = document.getElementById('auth-email').value;
        const password = document.getElementById('auth-password').value;
        const username = document.getElementById('auth-username').value;

        try {
          if (this._isLogin) {
            await this.auth.login(email, password);
          } else {
            await this.auth.register(username, email, password);
          }
          this.showDashboard();
        } catch (err) {
          alert(err.message);
        }
      });
    }

    // ── Dashboard ──
    const logoutBtn = document.getElementById('btn-logout');
    if (logoutBtn) {
      logoutBtn.addEventListener('click', () => {
        this.auth.logout();
        this.showLanding();
      });
    }

    const createRoomBtn = document.getElementById('btn-create-room');
    if (createRoomBtn) {
      createRoomBtn.addEventListener('click', () => {
        document.getElementById('create-room-modal').classList.remove('hidden');
      });
    }

    const closeCreateRoom = document.getElementById('close-create-room');
    if (closeCreateRoom) {
      closeCreateRoom.addEventListener('click', () => {
        document.getElementById('create-room-modal').classList.add('hidden');
      });
    }

    const createRoomOverlay = document.getElementById('create-room-overlay');
    if (createRoomOverlay) {
      createRoomOverlay.addEventListener('click', () => {
        document.getElementById('create-room-modal').classList.add('hidden');
      });
    }

    const createRoomForm = document.getElementById('create-room-form');
    if (createRoomForm) {
      createRoomForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const name = document.getElementById('room-name-input').value;
        await this.rooms.createRoom(name);
        document.getElementById('create-room-modal').classList.add('hidden');
        document.getElementById('room-name-input').value = '';
      });
    }
  }
}

new App();
