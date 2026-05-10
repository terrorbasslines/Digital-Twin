import { AuthManager } from './auth.js';
import { AvatarHeadRenderer } from './avatarHeadRenderer.js';

const INACTIVITY_TIMEOUT = 5 * 60 * 1000; // 5 minutes

class CallPage {
  constructor() {
    this.auth = new AuthManager();
    this.conversationHistory = [];
    this.sending = false;
    this.inactivityTimer = null;
    this.abortController = null;
    this.avatarName = 'AI Avatar';
    this.avatarId = '';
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

    // Get avatar info from URL params
    const params = new URLSearchParams(window.location.search);
    this.avatarName = params.get('name') || 'AI Avatar';
    this.avatarId = this.avatarName
      .toLowerCase().replace(/^mr\.?\s*/i, '').trim()
      .normalize('NFD').replace(/[̀-ͯ]/g, '')
      .replace(/\s+/g, '_');

    document.getElementById('call-avatar-name').textContent = this.avatarName;
    document.title = `MetaRoom - Call ${this.avatarName}`;

    // Start 3D head renderer
    const canvas = document.getElementById('avatar-canvas');
    this.headRenderer = new AvatarHeadRenderer(canvas, this.avatarId);

    // Update initial greeting
    const firstMsg = document.querySelector('.chat-msg.msg-ai .msg-sender');
    if (firstMsg) firstMsg.textContent = this.avatarName;

    this.setupTabs();
    this.setupControls();
    this.setupChat();
    this.setupKnowledge();
    this.resetInactivityTimer();

    document.addEventListener('click', () => this.resetInactivityTimer());
    document.addEventListener('keydown', () => this.resetInactivityTimer());
  }

  // ═══════════ TABS ═══════════
  setupTabs() {
    document.querySelectorAll('.sidebar-tab').forEach(tab => {
      tab.addEventListener('click', () => {
        document.querySelectorAll('.sidebar-tab').forEach(t => t.classList.remove('active'));
        document.querySelectorAll('.sidebar-panel').forEach(p => p.classList.remove('active'));
        tab.classList.add('active');
        document.getElementById(`panel-${tab.dataset.tab}`).classList.add('active');
      });
    });
  }

  // ═══════════ INACTIVITY ═══════════
  resetInactivityTimer() {
    if (this.inactivityTimer) clearTimeout(this.inactivityTimer);
    this.inactivityTimer = setTimeout(() => this.autoEndSession(), INACTIVITY_TIMEOUT);
  }

  autoEndSession() {
    this.endCall();
    this.addMessage('System', 'Session ended due to 5 minutes of inactivity.', 'msg-ai');
  }

  // ═══════════ CONTROLS ═══════════
  setupControls() {
    document.getElementById('btn-logout').addEventListener('click', () => {
      this.endCall();
      this.auth.logout();
      window.location.href = '/';
    });
  }

  endCall() {
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
    if (this.currentAudio) {
      this.currentAudio.pause();
      this.currentAudio = null;
    }
    if (this.headRenderer) this.headRenderer.isSpeaking = false;
    const typing = document.querySelector('[id^="typing-"]');
    if (typing) typing.remove();
    this.sending = false;
  }

  // ═══════════ CHAT ═══════════
  setupChat() {
    const input = document.getElementById('chat-input');
    const sendBtn = document.getElementById('btn-send');

    const sendMessage = () => {
      const text = input.value.trim();
      if (!text || this.sending) return;
      input.value = '';
      this.resetInactivityTimer();
      this.sendToAI(text);
    };

    sendBtn.addEventListener('click', sendMessage);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') sendMessage();
    });
  }

  async sendToAI(text) {
    this.sending = true;
    this.addMessage('You', text, 'msg-user');
    this.conversationHistory.push({ role: 'user', content: text });

    const typingId = this.addTypingIndicator();

    // Create abort controller so endCall can cancel this request
    this.abortController = new AbortController();

    try {
      const res = await fetch('/api/ai/chat-direct', {
        method: 'POST',
        headers: this.auth.getAuthHeaders(),
        body: JSON.stringify({
          personaName: this.avatarName,
          message: text,
          conversationHistory: this.conversationHistory.slice(-20)
        }),
        signal: this.abortController.signal
      });

      const data = await res.json();
      this.removeTypingIndicator(typingId);

      const reply = data.text || data.fallbackText || 'Sorry, I could not respond.';
      this.addMessage(this.avatarName, reply, 'msg-ai');
      this.conversationHistory.push({ role: 'assistant', content: reply });

      if (data.audioUrl) {
        this.currentAudio = new Audio(data.audioUrl);
        if (this.headRenderer) this.headRenderer.speakAudio(this.currentAudio);
        this.currentAudio.play().catch(() => {});
      }
    } catch (e) {
      this.removeTypingIndicator(typingId);
      if (e.name === 'AbortError') {
        // Call was ended, do nothing
      } else {
        this.addMessage(this.avatarName, 'Connection issue. Make sure the AI service is running.', 'msg-ai');
      }
    }

    this.abortController = null;
    this.sending = false;
  }

  addMessage(sender, text, cls) {
    const container = document.getElementById('chat-messages');
    const msg = document.createElement('div');
    msg.className = `chat-msg ${cls}`;
    msg.innerHTML = `<div class="msg-sender">${this.esc(sender)}</div><div class="msg-text">${this.esc(text)}</div>`;
    container.appendChild(msg);
    container.scrollTop = container.scrollHeight;
  }

  addTypingIndicator() {
    const container = document.getElementById('chat-messages');
    const id = 'typing-' + Date.now();
    const msg = document.createElement('div');
    msg.className = 'chat-msg msg-ai';
    msg.id = id;
    msg.innerHTML = `<div class="msg-sender">${this.esc(this.avatarName)}</div><div class="msg-text typing-dots">Typing...</div>`;
    container.appendChild(msg);
    container.scrollTop = container.scrollHeight;
    return id;
  }

  removeTypingIndicator(id) {
    const el = document.getElementById(id);
    if (el) el.remove();
  }

  // ═══════════ KNOWLEDGE PANEL ═══════════
  async setupKnowledge() {
    await this.loadKnowledge();

    // File upload
    const fileInput = document.getElementById('knowledge-file');
    document.getElementById('btn-upload-file').addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files[0];
      if (!file) return;

      const formData = new FormData();
      formData.append('file', file);

      try {
        const res = await fetch(`/api/ai/knowledge/${this.avatarId}`, {
          method: 'POST',
          headers: { 'Authorization': `Bearer ${this.auth.token}` },
          body: formData
        });
        const data = await res.json();
        this.addMessage('System', `Knowledge file uploaded: ${file.name}`, 'msg-ai');
        await this.loadKnowledge();
      } catch (e) {
        this.addMessage('System', 'Failed to upload file.', 'msg-ai');
      }
      fileInput.value = '';
    });

    // Quick note
    const noteInput = document.getElementById('quick-note-input');
    document.getElementById('btn-quick-note').addEventListener('click', async () => {
      const text = noteInput.value.trim();
      if (!text) return;

      const filename = `note_${Date.now()}.txt`;
      try {
        await fetch(`/api/ai/knowledge/${this.avatarId}`, {
          method: 'POST',
          headers: this.auth.getAuthHeaders(),
          body: JSON.stringify({ filename, content: text })
        });
        noteInput.value = '';
        this.addMessage('System', `Knowledge note added for ${this.avatarName}.`, 'msg-ai');
        await this.loadKnowledge();
      } catch (e) {
        this.addMessage('System', 'Failed to add note.', 'msg-ai');
      }
    });

    noteInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') document.getElementById('btn-quick-note').click();
    });
  }

  async loadKnowledge() {
    const personaEl = document.getElementById('persona-info');
    const listEl = document.getElementById('knowledge-list');

    try {
      const res = await fetch(`/api/ai/knowledge/${this.avatarId}`, {
        headers: this.auth.getAuthHeaders()
      });
      const data = await res.json();

      // Render persona
      if (data.persona) {
        const p = data.persona;
        personaEl.innerHTML = `
          <div class="persona-trait"><span class="persona-label">Role</span><br>${this.esc(p.role || '')}</div>
          <div class="persona-trait"><span class="persona-label">Personality</span><br>${this.esc(p.personality || '')}</div>
          <div class="persona-trait"><span class="persona-label">Speaking Style</span><br>${this.esc(p.speaking_style || '')}</div>
        `;
      } else {
        personaEl.innerHTML = '<span style="color:var(--text2)">No persona configured</span>';
      }

      // Render files
      if (data.files && data.files.length > 0) {
        listEl.innerHTML = data.files.map(f => `
          <div class="knowledge-file-item">
            <span class="kf-name">${this.esc(f.name)}</span>
            <span class="kf-meta">${this.formatSize(f.size)}</span>
            <button class="kf-delete" data-file="${this.esc(f.name)}" title="Delete">&times;</button>
          </div>
        `).join('');

        listEl.querySelectorAll('.kf-delete').forEach(btn => {
          btn.addEventListener('click', async () => {
            const fname = btn.dataset.file;
            try {
              await fetch(`/api/ai/knowledge/${this.avatarId}/${fname}`, {
                method: 'DELETE',
                headers: this.auth.getAuthHeaders()
              });
              await this.loadKnowledge();
            } catch (e) {
              console.error('Delete failed:', e);
            }
          });
        });
      } else {
        listEl.innerHTML = '<div class="knowledge-empty">No knowledge files yet. Upload files to teach this avatar.</div>';
      }
    } catch (e) {
      personaEl.innerHTML = '<span style="color:var(--text2)">Could not load persona</span>';
      listEl.innerHTML = '<div class="knowledge-empty">Could not load knowledge files</div>';
    }
  }

  formatSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  }

  esc(str) {
    const d = document.createElement('div');
    d.textContent = str;
    return d.innerHTML;
  }
}

new CallPage();
