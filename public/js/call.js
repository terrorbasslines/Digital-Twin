import { AuthManager } from './auth.js';

const INACTIVITY_TIMEOUT = 5 * 60 * 1000; // 5 minutes

class CallPage {
  constructor() {
    this.auth = new AuthManager();
    this.conversationHistory = [];
    this.stream = null;
    this.sending = false;
    this.callActive = false;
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
    this.avatarId = this.avatarName.toLowerCase().replace('mr. ', '').replace('mr.', '').trim().replace(/\s+/g, '_');
    // Handle special chars
    if (this.avatarId === 'vančo') this.avatarId = 'vanco';

    document.getElementById('call-avatar-name').textContent = this.avatarName;
    document.title = `MetaRoom - Call ${this.avatarName}`;

    const img = params.get('img');
    if (img) {
      document.getElementById('avatar-face').src = img;
    }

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

    document.getElementById('btn-start').addEventListener('click', async () => {
      if (this.callActive) return;

      // Check permission state before requesting
      let camState = 'prompt';
      let micState = 'prompt';
      try {
        const camPerm = await navigator.permissions.query({ name: 'camera' });
        const micPerm = await navigator.permissions.query({ name: 'microphone' });
        camState = camPerm.state;
        micState = micPerm.state;
      } catch (e) { /* permissions API not supported, proceed anyway */ }

      if (camState === 'denied' || micState === 'denied') {
        this.addMessage('System',
          'Camera or microphone access is blocked. Click the camera/lock icon in the address bar (left of the URL), set Camera and Microphone to "Allow", then reload the page.',
          'msg-ai');
        return;
      }

      // Try video+audio, then audio-only, then start without devices (text-only)
      let stream = null;
      let mode = 'none';

      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
        mode = 'video+audio';
      } catch (e1) {
        if (e1.name === 'NotAllowedError') {
          this.addMessage('System',
            'Permission denied. Click the camera/lock icon in the address bar, set Camera and Microphone to "Allow", then reload the page.',
            'msg-ai');
          return;
        }
        // Try audio only
        try {
          stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          mode = 'audio';
        } catch (e2) {
          // No devices at all — start in text-only mode
          mode = 'none';
        }
      }

      if (stream) {
        this.stream = stream;
        document.getElementById('self-video').srcObject = stream;
        stream.getAudioTracks().forEach(t => { t.enabled = false; });
        stream.getVideoTracks().forEach(t => { t.enabled = false; });
        document.getElementById('btn-mic').classList.add('off');
        document.getElementById('btn-cam').classList.add('off');
      }

      document.getElementById('call-status-dot').classList.add('active');
      this.callActive = true;

      if (mode === 'video+audio') {
        this.addMessage('System', 'Call started. Mic and camera are off — use the buttons to enable them.', 'msg-ai');
      } else if (mode === 'audio') {
        this.addMessage('System', 'Call started (no camera found). Mic is available, use the button to enable it.', 'msg-ai');
      } else {
        this.addMessage('System', 'Call started in text-only mode (no camera or microphone found). You can still chat with the AI.', 'msg-ai');
      }
    });

    document.getElementById('btn-end').addEventListener('click', () => {
      this.endCall();
      this.addMessage('System', 'Call ended.', 'msg-ai');
    });

    document.getElementById('btn-mic').addEventListener('click', () => {
      if (!this.stream) {
        this.addMessage('System', 'Start the call first before toggling mic.', 'msg-ai');
        return;
      }
      const btn = document.getElementById('btn-mic');
      btn.classList.toggle('off');
      const micOn = !btn.classList.contains('off');
      this.stream.getAudioTracks().forEach(t => { t.enabled = micOn; });

      // Start/stop speech recognition with mic toggle
      if (micOn) {
        this.startSpeechRecognition();
      } else {
        this.stopSpeechRecognition();
      }
    });

    document.getElementById('btn-cam').addEventListener('click', () => {
      if (!this.stream) {
        this.addMessage('System', 'Start the call first before toggling camera.', 'msg-ai');
        return;
      }
      const btn = document.getElementById('btn-cam');
      btn.classList.toggle('off');
      this.stream.getVideoTracks().forEach(t => { t.enabled = !btn.classList.contains('off'); });
    });
  }

  endCall() {
    // Stop speech recognition
    this.stopSpeechRecognition();
    // Abort any pending AI request
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
    // Stop any playing AI audio
    if (this.currentAudio) {
      this.currentAudio.pause();
      this.currentAudio = null;
    }
    // Remove typing indicator if visible
    const typing = document.querySelector('[id^="typing-"]');
    if (typing) typing.remove();

    if (this.stream) {
      this.stream.getTracks().forEach(t => t.stop());
      this.stream = null;
    }
    document.getElementById('self-video').srcObject = null;
    document.getElementById('call-status-dot').classList.remove('active');
    document.getElementById('btn-mic').classList.remove('off');
    document.getElementById('btn-cam').classList.remove('off');
    this.callActive = false;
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

    // Speech recognition state
    this.speechActive = false;
    this.recognition = null;
    this.useFallbackSTT = false;
  }

  // ═══════════ SPEECH RECOGNITION ═══════════
  startSpeechRecognition() {
    if (this.speechActive) return;

    // If Brave/fallback needed, use server-side STT
    if (this.useFallbackSTT) {
      this._startFallbackSTT();
      return;
    }

    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (SpeechRecognition) {
      const recognition = new SpeechRecognition();
      recognition.lang = 'sk-SK';
      recognition.interimResults = false;
      recognition.continuous = true;

      recognition.onresult = (event) => {
        for (let i = event.resultIndex; i < event.results.length; i++) {
          if (event.results[i].isFinal) {
            const text = event.results[i][0].transcript.trim();
            if (text) this.sendToAI(text);
          }
        }
        this.resetInactivityTimer();
      };

      recognition.onerror = (event) => {
        if (event.error === 'network') {
          this.useFallbackSTT = true;
          this.stopSpeechRecognition();
          this._startFallbackSTT();
        } else if (event.error === 'no-speech') {
          // Silence — keep listening
        } else if (event.error !== 'aborted') {
          this.addMessage('System', `Speech error: ${event.error}`, 'msg-ai');
        }
      };

      recognition.onend = () => {
        if (this.speechActive && !this.useFallbackSTT) {
          try { recognition.start(); } catch (e) { /* ignore */ }
        }
      };

      try {
        recognition.start();
        this.recognition = recognition;
        this.speechActive = true;
      } catch (e) {
        this._startFallbackSTT();
      }
    } else {
      this._startFallbackSTT();
    }
  }

  stopSpeechRecognition() {
    this.speechActive = false;
    if (this.recognition) {
      this.recognition.abort();
      this.recognition = null;
    }
    if (this._sttStream) {
      this._sttStream.getTracks().forEach(t => t.stop());
      this._sttStream = null;
    }
    if (this._recorder && this._recorder.state === 'recording') {
      this._recorder.stop();
    }
    this._recorder = null;
  }

  _startFallbackSTT() {
    // Fallback for Brave: record 5-second chunks, send to server for transcription
    navigator.mediaDevices.getUserMedia({ audio: true }).then(micStream => {
      this._sttStream = micStream;
      this.speechActive = true;

      const recordAndSend = () => {
        if (!this.speechActive) return;

        const recorder = new MediaRecorder(micStream);
        const chunks = [];
        this._recorder = recorder;

        recorder.ondataavailable = (e) => {
          if (e.data.size > 0) chunks.push(e.data);
        };

        recorder.onstop = async () => {
          if (chunks.length === 0) return;
          const blob = new Blob(chunks, { type: 'audio/webm' });
          if (blob.size < 1000) {
            if (this.speechActive) recordAndSend();
            return;
          }

          const reader = new FileReader();
          reader.onloadend = async () => {
            const base64 = reader.result.split(',')[1];
            try {
              const res = await fetch('/api/ai/speech-to-text', {
                method: 'POST',
                headers: this.auth.getAuthHeaders(),
                body: JSON.stringify({ audio: base64 })
              });
              const data = await res.json();
              if (data.text && data.text.trim()) {
                this.sendToAI(data.text.trim());
              }
            } catch (e) { /* ignore */ }
            if (this.speechActive) recordAndSend();
          };
          reader.readAsDataURL(blob);
        };

        recorder.start();
        setTimeout(() => {
          if (recorder.state === 'recording') recorder.stop();
        }, 5000);
      };

      recordAndSend();
    }).catch(() => {
      this.addMessage('System', 'Could not access microphone.', 'msg-ai');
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
