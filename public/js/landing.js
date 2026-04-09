import { AuthManager } from './auth.js';
import { RoomPreview } from './roomPreview.js';

class LandingPage {
  constructor() {
    this.auth = new AuthManager();
    this.init();
  }

  async init() {
    // If already logged in, redirect to dashboard
    const loggedIn = await this.auth.checkSession();
    if (loggedIn) {
      window.location.href = '/dashboard';
      return;
    }

    // Init 3D preview
    const canvas = document.getElementById('preview-canvas');
    if (canvas) new RoomPreview(canvas);

    this.setupAuth();
  }

  setupAuth() {
    let isLogin = true;

    const show = (mode) => {
      isLogin = mode === 'login';
      document.getElementById('auth-modal').classList.remove('hidden');
      document.getElementById('auth-title').textContent = isLogin ? 'Log in' : 'Create account';
      document.getElementById('auth-subtitle').textContent = isLogin ? 'Welcome back to MetaRoom' : 'Get started with MetaRoom';
      document.getElementById('auth-submit').textContent = isLogin ? 'Log in' : 'Sign up';
      document.getElementById('auth-username').classList.toggle('hidden', isLogin);
      document.getElementById('auth-switch-text').textContent = isLogin ? "Don't have an account?" : 'Already have an account?';
      document.getElementById('auth-switch-link').textContent = isLogin ? 'Sign up' : 'Log in';
    };

    const hide = () => document.getElementById('auth-modal').classList.add('hidden');

    // Buttons
    document.getElementById('nav-login-btn').addEventListener('click', () => show('login'));
    document.getElementById('nav-signup-btn').addEventListener('click', () => show('register'));
    document.getElementById('hero-signup-btn').addEventListener('click', () => show('register'));
    document.getElementById('auth-close-btn').addEventListener('click', hide);
    document.getElementById('modal-overlay').addEventListener('click', hide);

    document.getElementById('auth-switch-link').addEventListener('click', (e) => {
      e.preventDefault();
      show(isLogin ? 'register' : 'login');
    });

    document.getElementById('auth-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = document.getElementById('auth-email').value;
      const password = document.getElementById('auth-password').value;
      const username = document.getElementById('auth-username').value;

      try {
        if (isLogin) {
          await this.auth.login(email, password);
        } else {
          await this.auth.register(username, email, password);
        }
        window.location.href = '/dashboard';
      } catch (err) {
        alert(err.message);
      }
    });
  }
}

new LandingPage();
