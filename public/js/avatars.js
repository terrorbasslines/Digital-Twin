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

    this.setupFaceUpload();
    this.loadFacePhotos();
    this.setupAvatarUpload();
    this.loadAvatarModel();
  }

  // ═══════════════════════════════════════
  //  Face Photo Upload
  // ═══════════════════════════════════════
  setupFaceUpload() {
    const fileInput = document.getElementById('face-upload');
    const btn = document.getElementById('btn-face-upload');
    if (!btn || !fileInput) return;

    btn.addEventListener('click', () => fileInput.click());

    fileInput.addEventListener('change', async () => {
      const files = fileInput.files;
      if (!files.length) return;

      const status = document.getElementById('face-upload-status');
      status.textContent = `Uploading ${files.length} photo(s)...`;
      status.style.color = 'var(--text2)';

      const formData = new FormData();
      for (const f of files) formData.append('photos', f);

      try {
        const res = await fetch('/api/camera/face-upload', {
          method: 'POST',
          headers: { 'Authorization': `Bearer ${this.auth.token}` },
          body: formData
        });
        const data = await res.json();
        if (res.ok) {
          status.textContent = `Uploaded ${data.count} photo(s) successfully!`;
          status.style.color = '#22c55e';
          this.loadFacePhotos();
        } else {
          status.textContent = `Error: ${data.error}`;
          status.style.color = '#ef4444';
        }
      } catch (e) {
        status.textContent = `Upload failed: ${e.message}`;
        status.style.color = '#ef4444';
      }
      fileInput.value = '';
    });
  }

  async loadFacePhotos() {
    const list = document.getElementById('face-list');
    if (!list) return;

    try {
      const res = await fetch('/api/camera/face-photos', {
        headers: { 'Authorization': `Bearer ${this.auth.token}` }
      });
      const data = await res.json();
      const photos = data.photos || [];

      if (photos.length === 0) {
        list.innerHTML = '<p style="color:var(--text2); font-size:13px;">No face photos registered yet.</p>';
        return;
      }

      list.innerHTML = photos.map(p => `
        <div class="face-thumb">
          <img src="/api/camera/face-photo/${encodeURIComponent(p)}" alt="Face photo">
          <button class="face-delete" data-file="${p}" title="Delete">&times;</button>
        </div>
      `).join('');

      list.querySelectorAll('.face-delete').forEach(btn => {
        btn.addEventListener('click', async () => {
          await this.deleteFacePhoto(btn.dataset.file);
        });
      });
    } catch (e) {
      list.innerHTML = '<p style="color:var(--text2);">Could not load photos.</p>';
    }
  }

  async deleteFacePhoto(filename) {
    try {
      await fetch(`/api/camera/face-photo/${encodeURIComponent(filename)}`, {
        method: 'DELETE',
        headers: { 'Authorization': `Bearer ${this.auth.token}` }
      });
      this.loadFacePhotos();
    } catch (e) {
      console.error('Delete failed:', e);
    }
  }

  // ═══════════════════════════════════════
  //  Avatar Model Upload (.glb)
  // ═══════════════════════════════════════
  setupAvatarUpload() {
    const fileInput = document.getElementById('avatar-model-upload');
    const btn = document.getElementById('btn-avatar-upload');
    if (!btn || !fileInput) return;

    btn.addEventListener('click', () => fileInput.click());

    fileInput.addEventListener('change', async () => {
      const file = fileInput.files[0];
      if (!file) return;

      const status = document.getElementById('avatar-upload-status');
      status.textContent = `Uploading ${file.name} (${(file.size / 1024 / 1024).toFixed(1)} MB)...`;
      status.style.color = 'var(--text2)';

      const formData = new FormData();
      formData.append('avatar', file);

      try {
        const res = await fetch('/api/camera/avatar-upload', {
          method: 'POST',
          headers: { 'Authorization': `Bearer ${this.auth.token}` },
          body: formData
        });
        const data = await res.json();
        if (res.ok) {
          status.textContent = `Avatar uploaded! (${data.size})`;
          status.style.color = '#22c55e';
          this.loadAvatarModel();
        } else {
          status.textContent = `Error: ${data.error}`;
          status.style.color = '#ef4444';
        }
      } catch (e) {
        status.textContent = `Upload failed: ${e.message}`;
        status.style.color = '#ef4444';
      }
      fileInput.value = '';
    });
  }

  async loadAvatarModel() {
    const info = document.getElementById('avatar-model-info');
    if (!info) return;

    try {
      const res = await fetch('/api/camera/avatar-model', {
        headers: { 'Authorization': `Bearer ${this.auth.token}` }
      });
      const data = await res.json();

      if (data.hasModel) {
        info.innerHTML = `
          <div class="avatar-model-card">
            <div class="avatar-model-icon">
              <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M21 16V8a2 2 0 00-1-1.73l-7-4a2 2 0 00-2 0l-7 4A2 2 0 002 8v8a2 2 0 001 1.73l7 4a2 2 0 002 0l7-4A2 2 0 0022 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/></svg>
            </div>
            <div>
              <p class="avatar-model-name">${this.auth.user.username}.glb</p>
              <p class="avatar-model-size">${data.size}</p>
              <p class="avatar-model-path">${data.path}</p>
            </div>
            <button class="btn-delete-model" id="btn-delete-model">Delete Model</button>
          </div>
        `;

        document.getElementById('btn-delete-model').addEventListener('click', async () => {
          if (confirm('Delete your avatar model? You will appear as a default capsule in the metaroom.')) {
            await this.deleteAvatarModel();
          }
        });
      } else {
        info.innerHTML = `<p style="color:var(--text2); font-size:13px;">No avatar model uploaded yet. You will appear as a default capsule in the metaroom.</p>`;
      }
    } catch (e) {
      info.innerHTML = '<p style="color:var(--text2);">Could not check avatar model.</p>';
    }
  }

  async deleteAvatarModel() {
    try {
      await fetch('/api/camera/avatar-model', {
        method: 'DELETE',
        headers: { 'Authorization': `Bearer ${this.auth.token}` }
      });
      this.loadAvatarModel();
    } catch (e) {
      console.error('Delete failed:', e);
    }
  }
}

new AvatarsPage();
