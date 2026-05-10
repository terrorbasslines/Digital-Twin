export class WebSocketClient {
  constructor(token, roomId) {
    this.token = token;
    this.roomId = roomId;
    this.ws = null;
    this.reconnectAttempts = 0;
    this.maxReconnect = 5;
    this.authenticated = false;

    // Callbacks
    this.onUserJoined = null;
    this.onUserLeft = null;
    this.onRoomUsers = null;
    this.onAvatarUpdate = null;
    this.onSpeakingState = null;
    this.onPresenceUpdate = null;

    this.connect();
  }

  connect() {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/ws`;

    this.ws = new WebSocket(wsUrl);
    this.authenticated = false;

    this.ws.onopen = () => {
      console.log('[WS] Connected, authenticating...');
      this.reconnectAttempts = 0;
      // Send token as first message instead of in URL
      this.send({ type: 'auth', token: this.token });
    };

    this.ws.onmessage = (event) => {
      try {
        const message = JSON.parse(event.data);
        this.handleMessage(message);
      } catch (err) {
        console.error('[WS] Invalid message:', err);
      }
    };

    this.ws.onclose = () => {
      console.log('[WS] Disconnected');
      this.tryReconnect();
    };

    this.ws.onerror = (err) => {
      console.error('[WS] Error:', err);
    };
  }

  tryReconnect() {
    if (this.reconnectAttempts >= this.maxReconnect) {
      console.error('[WS] Max reconnection attempts reached');
      return;
    }

    this.reconnectAttempts++;
    const delay = Math.min(1000 * Math.pow(2, this.reconnectAttempts), 10000);
    console.log(`[WS] Reconnecting in ${delay}ms (attempt ${this.reconnectAttempts})`);

    setTimeout(() => this.connect(), delay);
  }

  handleMessage(message) {
    switch (message.type) {
      case 'auth-ok':
        console.log('[WS] Authenticated, joining room:', this.roomId);
        this.authenticated = true;
        this.send({ type: 'join-room', roomId: this.roomId });
        break;

      case 'auth-fail':
        console.error('[WS] Authentication failed');
        break;

      case 'room-users':
        if (this.onRoomUsers) this.onRoomUsers(message.users);
        break;

      // Pass the full message object for consistency with the rest of the
      // callback API (avatar-update, presence-update, speaking-state, ...).
      // Listeners can read whatever fields they need (userId, username, ...).
      case 'user-joined':
        if (this.onUserJoined) this.onUserJoined(message);
        break;

      case 'user-left':
        if (this.onUserLeft) this.onUserLeft(message);
        break;

      case 'avatar-update':
        if (this.onAvatarUpdate) this.onAvatarUpdate(message);
        break;

      case 'speaking-state':
        if (this.onSpeakingState) this.onSpeakingState(message);
        break;

      case 'presence-update':
        if (this.onPresenceUpdate) this.onPresenceUpdate(message);
        break;
    }
  }

  send(data) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(data));
    }
  }

  sendAvatarUpdate(position, rotation, animation) {
    this.send({
      type: 'avatar-update',
      position: { x: position.x, y: position.y, z: position.z },
      rotation: { y: rotation.y || 0 },
      animation: animation || 'idle'
    });
  }

  sendSpeakingState(isSpeaking) {
    this.send({ type: 'speaking-state', isSpeaking });
  }

  leaveRoom() {
    this.send({ type: 'leave-room' });
    if (this.ws) {
      this.ws.close();
    }
  }
}
