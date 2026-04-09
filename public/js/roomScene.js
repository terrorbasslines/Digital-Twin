import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { AvatarManager } from './avatarManager.js';
import { WebRTCManager } from './webrtc.js';
import { WebSocketClient } from './wsClient.js';

class RoomScene {
  constructor() {
    this.canvas = document.getElementById('room-canvas');
    this.scene = new THREE.Scene();
    this.clock = new THREE.Clock();
    this.avatarManager = null;

    // Get room ID from URL
    const pathParts = window.location.pathname.split('/');
    this.roomId = pathParts[pathParts.length - 1];
    this.isAIRoom = this.roomId.startsWith('ai-');

    this.token = localStorage.getItem('metaroom_token');
    if (!this.token) {
      window.location.href = '/';
      return;
    }

    this.setupRenderer();
    this.setupCamera();
    this.setupControls();
    this.buildRoom();
    this.setupLighting();

    // Avatar manager
    this.avatarManager = new AvatarManager(this.scene);

    // Connect WebSocket
    this.ws = new WebSocketClient(this.token, this.roomId);
    this.ws.onUserJoined = (userId, username) => this.onUserJoined(userId, username);
    this.ws.onUserLeft = (userId) => this.onUserLeft(userId);
    this.ws.onAvatarUpdate = (data) => this.avatarManager.updateRemoteAvatar(data);
    this.ws.onSpeakingState = (data) => this.avatarManager.setSpeaking(data.userId, data.isSpeaking);
    this.ws.onRoomUsers = (users) => this.onRoomUsers(users);

    // WebRTC
    this.rtc = new WebRTCManager(this.ws);
    this.rtc.onRemoteStream = (userId, stream) => this.addRemoteVideo(userId, stream);

    this.loadRoomInfo();
    this.setupControls3D();
    this.setupVideoControls();
    this.animate();

    window.addEventListener('resize', () => this.onResize());

    // Start local media
    this.rtc.startLocalMedia().then(() => {
      // Setup speaking detection
      this.setupSpeakingDetection(this.rtc.localStream);
    });
  }

  setupRenderer() {
    const container = this.canvas.parentElement;
    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true });
    this.renderer.setSize(container.clientWidth, container.clientHeight);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.2;
  }

  setupCamera() {
    const container = this.canvas.parentElement;
    this.camera = new THREE.PerspectiveCamera(55, container.clientWidth / container.clientHeight, 0.1, 100);
    // Third-person camera position
    this.camera.position.set(5, 4, 5);
  }

  setupControls() {
    this.orbitControls = new OrbitControls(this.camera, this.canvas);
    this.orbitControls.enableDamping = true;
    this.orbitControls.dampingFactor = 0.08;
    this.orbitControls.target.set(0, 1, 0);
    this.orbitControls.maxPolarAngle = Math.PI / 2.1;
    this.orbitControls.minDistance = 2;
    this.orbitControls.maxDistance = 15;
  }

  setupLighting() {
    // Ambient
    this.scene.add(new THREE.AmbientLight(0x404060, 0.5));

    // Main directional light
    const dirLight = new THREE.DirectionalLight(0xffffff, 0.9);
    dirLight.position.set(4, 8, 4);
    dirLight.castShadow = true;
    dirLight.shadow.mapSize.set(2048, 2048);
    dirLight.shadow.camera.near = 0.5;
    dirLight.shadow.camera.far = 20;
    dirLight.shadow.camera.left = -6;
    dirLight.shadow.camera.right = 6;
    dirLight.shadow.camera.top = 6;
    dirLight.shadow.camera.bottom = -6;
    this.scene.add(dirLight);

    // Warm overhead light
    const warmLight = new THREE.PointLight(0xffa95c, 0.6, 15);
    warmLight.position.set(0, 3.8, 0);
    warmLight.castShadow = true;
    this.scene.add(warmLight);

    // Cool fill light
    const fillLight = new THREE.PointLight(0x4f8cff, 0.3, 10);
    fillLight.position.set(-3, 2, 3);
    this.scene.add(fillLight);
  }

  buildRoom() {
    // Floor
    const floorGeo = new THREE.PlaneGeometry(10, 10);
    const floorMat = new THREE.MeshStandardMaterial({
      color: 0x2a2a3e,
      roughness: 0.8,
      metalness: 0.1
    });
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    this.scene.add(floor);

    // Ceiling
    const ceiling = new THREE.Mesh(
      new THREE.PlaneGeometry(10, 10),
      new THREE.MeshStandardMaterial({ color: 0x1a1a2e, roughness: 1 })
    );
    ceiling.rotation.x = Math.PI / 2;
    ceiling.position.y = 4;
    this.scene.add(ceiling);

    // Walls
    const wallMat = new THREE.MeshStandardMaterial({ color: 0x1e1e32, roughness: 0.9, side: THREE.DoubleSide });

    const wallData = [
      { pos: [0, 2, -5], rot: [0, 0, 0] },       // back
      { pos: [0, 2, 5], rot: [0, Math.PI, 0] },   // front
      { pos: [-5, 2, 0], rot: [0, Math.PI / 2, 0] },  // left
      { pos: [5, 2, 0], rot: [0, -Math.PI / 2, 0] }   // right
    ];

    wallData.forEach(w => {
      const wall = new THREE.Mesh(new THREE.PlaneGeometry(10, 4), wallMat);
      wall.position.set(...w.pos);
      wall.rotation.set(...w.rot);
      wall.receiveShadow = true;
      this.scene.add(wall);
    });

    // Table
    this.createTable();

    // 4 Chairs at table positions
    const chairPositions = [
      { x: 0, z: -1.5, ry: 0 },
      { x: 0, z: 1.5, ry: Math.PI },
      { x: -1.5, z: 0, ry: Math.PI / 2 },
      { x: 1.5, z: 0, ry: -Math.PI / 2 }
    ];

    chairPositions.forEach(p => this.createChair(p.x, 0, p.z, p.ry));

    // Decorative elements - whiteboard on back wall
    const boardGeo = new THREE.BoxGeometry(3, 1.5, 0.05);
    const boardMat = new THREE.MeshStandardMaterial({ color: 0xf0f0f0, roughness: 0.3 });
    const board = new THREE.Mesh(boardGeo, boardMat);
    board.position.set(0, 2.2, -4.95);
    this.scene.add(board);

    // Board frame
    const frameMat = new THREE.MeshStandardMaterial({ color: 0x3a3a3a, metalness: 0.5 });
    const frameTop = new THREE.Mesh(new THREE.BoxGeometry(3.1, 0.05, 0.08), frameMat);
    frameTop.position.set(0, 2.95, -4.93);
    this.scene.add(frameTop);
    const frameBottom = new THREE.Mesh(new THREE.BoxGeometry(3.1, 0.05, 0.08), frameMat);
    frameBottom.position.set(0, 1.45, -4.93);
    this.scene.add(frameBottom);
  }

  createTable() {
    const group = new THREE.Group();

    // Table top
    const topGeo = new THREE.BoxGeometry(2.5, 0.1, 1.8);
    const topMat = new THREE.MeshStandardMaterial({ color: 0x5c3a1e, roughness: 0.5, metalness: 0.1 });
    const top = new THREE.Mesh(topGeo, topMat);
    top.position.y = 0.8;
    top.castShadow = true;
    top.receiveShadow = true;
    group.add(top);

    // Legs
    const legGeo = new THREE.CylinderGeometry(0.05, 0.05, 0.8);
    const legMat = new THREE.MeshStandardMaterial({ color: 0x3a3a3a, metalness: 0.7, roughness: 0.3 });
    [[-1, -0.7], [1, -0.7], [-1, 0.7], [1, 0.7]].forEach(([x, z]) => {
      const leg = new THREE.Mesh(legGeo, legMat);
      leg.position.set(x, 0.4, z);
      leg.castShadow = true;
      group.add(leg);
    });

    this.scene.add(group);
  }

  createChair(x, y, z, rotY) {
    const group = new THREE.Group();
    const seatMat = new THREE.MeshStandardMaterial({ color: 0x1a5276, roughness: 0.6 });
    const frameMat = new THREE.MeshStandardMaterial({ color: 0x3a3a3a, metalness: 0.7, roughness: 0.3 });

    // Seat
    const seat = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.07, 0.55), seatMat);
    seat.position.y = 0.48;
    seat.castShadow = true;
    group.add(seat);

    // Backrest
    const back = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.55, 0.07), seatMat);
    back.position.set(0, 0.75, -0.24);
    back.castShadow = true;
    group.add(back);

    // Legs
    [[-0.22, -0.22], [0.22, -0.22], [-0.22, 0.22], [0.22, 0.22]].forEach(([lx, lz]) => {
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.48), frameMat);
      leg.position.set(lx, 0.24, lz);
      group.add(leg);
    });

    group.position.set(x, y, z);
    group.rotation.y = rotY;
    this.scene.add(group);

    return group;
  }

  async loadRoomInfo() {
    try {
      const res = await fetch(`/api/rooms/${this.roomId}`);
      if (res.ok) {
        const data = await res.json();
        document.getElementById('room-name-display').textContent = data.room.name;
      }
    } catch { /* ignore */ }
  }

  // User events from WebSocket
  onRoomUsers(users) {
    document.getElementById('participant-count').textContent = `${users.length + 1} participants`;
    users.forEach(u => {
      this.avatarManager.addAvatar(u.userId, u.username);
      this.rtc.createOffer(u.userId);
    });
  }

  onUserJoined(userId, username) {
    this.avatarManager.addAvatar(userId, username);
    this.addTranscriptMessage('System', `${username} joined the room`);
  }

  onUserLeft(userId) {
    this.avatarManager.removeAvatar(userId);
    this.removeRemoteVideo(userId);
  }

  // Video
  addRemoteVideo(userId, stream) {
    const grid = document.getElementById('video-grid');
    const existingTile = document.getElementById(`video-tile-${userId}`);
    if (existingTile) {
      existingTile.querySelector('video').srcObject = stream;
      return;
    }

    const tile = document.createElement('div');
    tile.className = 'video-tile';
    tile.id = `video-tile-${userId}`;

    const video = document.createElement('video');
    video.srcObject = stream;
    video.autoplay = true;
    video.playsInline = true;

    const label = document.createElement('span');
    label.className = 'video-tile-label';
    label.textContent = userId.slice(0, 8);

    tile.appendChild(video);
    tile.appendChild(label);
    grid.appendChild(tile);
  }

  removeRemoteVideo(userId) {
    const tile = document.getElementById(`video-tile-${userId}`);
    if (tile) tile.remove();
  }

  setupVideoControls() {
    let micOn = true;
    let camOn = true;

    document.getElementById('btn-toggle-mic').addEventListener('click', () => {
      micOn = !micOn;
      this.rtc.toggleAudio(micOn);
      document.getElementById('btn-toggle-mic').style.opacity = micOn ? 1 : 0.5;
    });

    document.getElementById('btn-toggle-cam').addEventListener('click', () => {
      camOn = !camOn;
      this.rtc.toggleVideo(camOn);
      document.getElementById('btn-toggle-cam').style.opacity = camOn ? 1 : 0.5;
    });

    document.getElementById('btn-share-screen').addEventListener('click', () => {
      this.rtc.shareScreen();
    });

    document.getElementById('btn-leave-call').addEventListener('click', () => {
      this.ws.leaveRoom();
      this.rtc.closeAll();
      window.location.href = '/';
    });
  }

  setupControls3D() {
    // WASD movement for the local avatar
    this.keys = {};
    this.localAvatarPos = new THREE.Vector3(0, 0, 2.5);

    window.addEventListener('keydown', (e) => { this.keys[e.key.toLowerCase()] = true; });
    window.addEventListener('keyup', (e) => { this.keys[e.key.toLowerCase()] = false; });
  }

  updateLocalMovement(delta) {
    const speed = 3 * delta;
    let moved = false;

    if (this.keys['w']) { this.localAvatarPos.z -= speed; moved = true; }
    if (this.keys['s']) { this.localAvatarPos.z += speed; moved = true; }
    if (this.keys['a']) { this.localAvatarPos.x -= speed; moved = true; }
    if (this.keys['d']) { this.localAvatarPos.x += speed; moved = true; }

    // Clamp to room bounds
    this.localAvatarPos.x = Math.max(-4.5, Math.min(4.5, this.localAvatarPos.x));
    this.localAvatarPos.z = Math.max(-4.5, Math.min(4.5, this.localAvatarPos.z));

    if (moved) {
      this.ws.sendAvatarUpdate(this.localAvatarPos, { y: 0 }, 'walk');
    }
  }

  setupSpeakingDetection(stream) {
    if (!stream) return;

    const audioCtx = new AudioContext();
    const source = audioCtx.createMediaStreamSource(stream);
    const analyser = audioCtx.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);

    const dataArray = new Uint8Array(analyser.frequencyBinCount);
    let wasSpeaking = false;

    const checkSpeaking = () => {
      analyser.getByteFrequencyData(dataArray);
      let sum = 0;
      for (let i = 0; i < dataArray.length; i++) sum += dataArray[i];
      const avg = sum / dataArray.length;

      const isSpeaking = avg > 20; // threshold
      if (isSpeaking !== wasSpeaking) {
        wasSpeaking = isSpeaking;
        this.ws.sendSpeakingState(isSpeaking);
      }

      requestAnimationFrame(checkSpeaking);
    };
    checkSpeaking();
  }

  addTranscriptMessage(sender, text) {
    const container = document.getElementById('chat-messages');
    const msg = document.createElement('div');
    msg.className = 'chat-message';
    msg.innerHTML = `<div class="sender">${this.escapeHtml(sender)}</div><div class="text">${this.escapeHtml(text)}</div>`;
    container.appendChild(msg);
    container.scrollTop = container.scrollHeight;
  }

  escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }

  animate() {
    requestAnimationFrame(() => this.animate());
    const delta = this.clock.getDelta();
    const elapsed = this.clock.getElapsedTime();

    this.orbitControls.update();
    this.updateLocalMovement(delta);
    this.avatarManager.update(delta, elapsed);
    this.renderer.render(this.scene, this.camera);
  }

  onResize() {
    const container = this.canvas.parentElement;
    const w = container.clientWidth;
    const h = container.clientHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }
}

// Start
new RoomScene();
