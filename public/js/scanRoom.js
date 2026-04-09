import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { AuthManager } from './auth.js';
import { WebSocketClient } from './wsClient.js';

// ── Gaussian Splat Loader ──
// We load the splat PLY via the LumaSplatsThree approach — but since
// @mkkellogg/gaussian-splats-3d needs dynamic import, we load it at runtime.
let GaussianSplats3D = null;

class ScanRoom {
  constructor() {
    this.canvas = document.getElementById('room-canvas');
    this.clock = new THREE.Clock();
    this.keys = {};
    this.mouseLocked = false;

    // Player start position — inside the scanned room
    // Scan data with X+Y flipped: median ~(1.7, -1.6, 0.5)
    // Floor approx Y=-3.0, eye level = floor + 1.6
    this.playerPos = new THREE.Vector3(1.0, -1.4, 0.5);
    this.yaw = 0;
    this.pitch = 0;

    // Room bounds (generous — no wall colliders for now, just limits)
    this.roomMinX = -6.0;
    this.roomMaxX = 6.0;
    this.roomMinZ = -7.0;
    this.roomMaxZ = 7.0;
    this.floorY = -3.0;
    this.eyeHeight = 1.6;

    this.colliders = []; // AABB collision boxes

    // Multiplayer
    this.cameraAvatars = new Map();
    this.defaultAvatarColors = [0x4f8cff, 0xa855f7, 0x22c55e, 0xf97316, 0xec4899];
    this.gltfLoader = new GLTFLoader();
    this.loadedModels = new Map();
    this.auth = new AuthManager();
    this.wsClient = null;
    this.username = null;
    this.players = new Map();
    this.sendTimer = 0;

    this.setupRenderer();
    this.setupScene();
    this.buildColliders();
    this.setupInput();
    this.loadGaussianSplat();
    this.initMultiplayer();
    this.animate();
  }

  setupRenderer() {
    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: true
    });
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;

    this.camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.05, 100);

    window.addEventListener('resize', () => {
      this.camera.aspect = window.innerWidth / window.innerHeight;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(window.innerWidth, window.innerHeight);
    });
  }

  setupScene() {
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x888886);

    // Minimal lighting for avatars (splat provides its own colors)
    const ambient = new THREE.AmbientLight(0xffffff, 0.6);
    this.scene.add(ambient);
    const dirLight = new THREE.DirectionalLight(0xffffff, 0.4);
    dirLight.position.set(2, 4, 1);
    this.scene.add(dirLight);
  }

  // ── Gaussian Splat Loading ──
  async loadGaussianSplat() {
    const progressEl = document.getElementById('loading-progress');
    const fillEl = document.getElementById('loader-fill');

    progressEl.textContent = 'Loading Gaussian Splat library...';

    try {
      // Dynamic import of the splat library
      GaussianSplats3D = await import('/lib/gaussian-splats-3d.module.js');

      progressEl.textContent = 'Loading 3D room scan (40 MB)...';

      const viewer = new GaussianSplats3D.Viewer({
        selfDrivenMode: false,
        renderer: this.renderer,
        camera: this.camera,
        threeScene: this.scene,
        useBuiltInControls: false,
        sharedMemoryForWorkers: false,
        gpuAcceleratedSort: true
      });

      await viewer.addSplatScene('/models/room-scan.splat', {
        splatAlphaRemovalThreshold: 5,
        showLoadingUI: false,
        progressiveLoad: true,
        onProgress: (percent, label) => {
          const pct = Math.round(percent);
          fillEl.style.width = pct + '%';
          progressEl.textContent = `Loading scan... ${pct}%`;
        }
      });

      this.splatViewer = viewer;

      progressEl.textContent = 'Ready!';
      setTimeout(() => {
        document.getElementById('loading').style.display = 'none';
      }, 300);

    } catch (err) {
      console.error('Splat load error:', err);
      progressEl.textContent = 'Error loading scan: ' + err.message;

      // Still hide loading after a moment so user can see the room colliders
      setTimeout(() => {
        document.getElementById('loading').style.display = 'none';
      }, 3000);
    }
  }

  // ── Invisible Collision Geometry ──
  buildColliders() {
    // No furniture colliders for now — walk freely through the scan.
    // Wall bounds enforced by roomMin/Max in updateMovement.
    // TODO: add colliders after testing positions in the scan.

    // Optional: visualize colliders for debugging (uncomment to see them)
    // this.debugColliders();
  }

  debugColliders() {
    const mat = new THREE.MeshBasicMaterial({
      color: 0xff0000,
      wireframe: true,
      transparent: true,
      opacity: 0.3
    });
    for (const c of this.colliders) {
      const w = c.maxX - c.minX;
      const d = c.maxZ - c.minZ;
      const geo = new THREE.BoxGeometry(w, 2, d);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(
        (c.minX + c.maxX) / 2,
        this.floorY + 1,
        (c.minZ + c.maxZ) / 2
      );
      this.scene.add(mesh);
    }
  }

  checkCollision(x, z) {
    const r = 0.3; // player radius
    for (const c of this.colliders) {
      if (x + r > c.minX && x - r < c.maxX &&
          z + r > c.minZ && z - r < c.maxZ) {
        return true;
      }
    }
    return false;
  }

  // ── Input ──
  setupInput() {
    window.addEventListener('keydown', e => { this.keys[e.code] = true; });
    window.addEventListener('keyup', e => { this.keys[e.code] = false; });
    this.canvas.addEventListener('click', () => { this.canvas.requestPointerLock(); });
    document.addEventListener('pointerlockchange', () => {
      this.mouseLocked = (document.pointerLockElement === this.canvas);
    });
    document.addEventListener('mousemove', e => {
      if (!this.mouseLocked) return;
      this.yaw -= e.movementX * 0.002;
      this.pitch -= e.movementY * 0.002;
      this.pitch = Math.max(-Math.PI / 2.2, Math.min(Math.PI / 2.2, this.pitch));
    });
  }

  // ── Movement ──
  updateMovement(delta) {
    const speed = 3.0;
    const fX = -Math.sin(this.yaw), fZ = -Math.cos(this.yaw);
    const rX = Math.cos(this.yaw), rZ = -Math.sin(this.yaw);
    let dx = 0, dz = 0;

    if (this.keys['KeyW'] || this.keys['ArrowUp']) { dx += fX; dz += fZ; }
    if (this.keys['KeyS'] || this.keys['ArrowDown']) { dx -= fX; dz -= fZ; }
    if (this.keys['KeyA'] || this.keys['ArrowLeft']) { dx -= rX; dz -= rZ; }
    if (this.keys['KeyD'] || this.keys['ArrowRight']) { dx += rX; dz += rZ; }

    const len = Math.sqrt(dx * dx + dz * dz);
    if (len > 0) {
      dx = (dx / len) * speed * delta;
      dz = (dz / len) * speed * delta;

      const newX = this.playerPos.x + dx;
      if (!this.checkCollision(newX, this.playerPos.z)) {
        this.playerPos.x = newX;
      }
      const newZ = this.playerPos.z + dz;
      if (!this.checkCollision(this.playerPos.x, newZ)) {
        this.playerPos.z = newZ;
      }

      // Wall bounds
      this.playerPos.x = Math.max(this.roomMinX + 0.3, Math.min(this.roomMaxX - 0.3, this.playerPos.x));
      this.playerPos.z = Math.max(this.roomMinZ + 0.3, Math.min(this.roomMaxZ - 0.3, this.playerPos.z));
    }

    // Lock Y to floor + eye height
    this.playerPos.y = this.floorY + this.eyeHeight;
  }

  updateCamera() {
    this.camera.position.copy(this.playerPos);
    this.camera.lookAt(
      this.playerPos.x - Math.sin(this.yaw) * Math.cos(this.pitch),
      this.playerPos.y + Math.sin(this.pitch),
      this.playerPos.z - Math.cos(this.yaw) * Math.cos(this.pitch)
    );
  }

  // ── Main loop ──
  animate() {
    requestAnimationFrame(() => this.animate());
    const delta = Math.min(this.clock.getDelta(), 0.05);
    this.updateMovement(delta);
    this.updateCamera();
    this.updateOtherPlayers(delta);
    this.updatePresenceAvatars(delta);
    this.sendPositionThrottled(delta);

    if (this.splatViewer) {
      this.splatViewer.update();
      this.splatViewer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }
  }

  // ── Multiplayer ──
  async initMultiplayer() {
    const loggedIn = await this.auth.checkSession();
    if (!loggedIn) return;

    this.username = this.auth.user.username;

    this.wsClient = new WebSocketClient(this.auth.token, 'live-metaroom');

    this.wsClient.onPresenceUpdate = (msg) => {
      this.handlePresenceUpdate(msg.persons || []);
    };

    this.wsClient.onRoomUsers = () => {};

    this.wsClient.onUserJoined = (msg) => {
      console.log(`[Scan] ${msg.username} joined`);
    };

    this.wsClient.onUserLeft = (msg) => {
      const p = this.players.get(msg.userId);
      if (p) {
        this.scene.remove(p.wrapper);
        this.players.delete(msg.userId);
      }
    };

    this.wsClient.onAvatarUpdate = (msg) => {
      this.handlePlayerUpdate(msg);
    };
  }

  sendPositionThrottled(delta) {
    if (!this.wsClient) return;
    this.sendTimer += delta;
    if (this.sendTimer < 0.05) return; // 20 times/sec
    this.sendTimer = 0;
    this.wsClient.sendAvatarUpdate(
      { x: this.playerPos.x, y: this.playerPos.y, z: this.playerPos.z },
      { y: this.yaw }
    );
  }

  handlePlayerUpdate(msg) {
    if (msg.userId === this.auth.user?.id) return;
    if (this.players.has(msg.userId)) {
      const p = this.players.get(msg.userId);
      p.targetPos = msg.position;
      p.targetRotY = msg.rotation?.y || 0;
    } else {
      this.spawnPlayer(msg);
    }
  }

  spawnPlayer(msg) {
    const wrapper = new THREE.Group();
    wrapper.position.set(msg.position.x, this.floorY, msg.position.z);

    if (msg.username) {
      this.loadAvatarModel(msg.username, wrapper);
    } else {
      this.createDefaultAvatar(wrapper, 0x4f8cff);
    }

    const label = this.createNameLabel(msg.username || 'User', true);
    label.position.set(0, 2.0, 0);
    wrapper.add(label);

    this.scene.add(wrapper);
    this.players.set(msg.userId, {
      wrapper, username: msg.username,
      targetPos: msg.position,
      targetRotY: msg.rotation?.y || 0
    });
  }

  updateOtherPlayers(delta) {
    const lerpSpeed = 5.0;
    for (const [, p] of this.players) {
      if (!p.targetPos) continue;
      p.wrapper.position.x += (p.targetPos.x - p.wrapper.position.x) * lerpSpeed * delta;
      p.wrapper.position.z += (p.targetPos.z - p.wrapper.position.z) * lerpSpeed * delta;
      let dy = p.targetRotY + Math.PI - p.wrapper.rotation.y;
      while (dy > Math.PI) dy -= Math.PI * 2;
      while (dy < -Math.PI) dy += Math.PI * 2;
      p.wrapper.rotation.y += dy * lerpSpeed * delta;
    }
  }

  // ── Presence avatars (camera-detected people) ──
  handlePresenceUpdate(persons) {
    const activeKeys = new Set();

    for (const p of persons) {
      const key = p.source === 'camera' ? (p.trackId || p.username) : p.username;

      if (p.username === this.username && p.source === 'browser') {
        activeKeys.add(key);
        continue;
      }

      activeKeys.add(key);

      if (this.cameraAvatars.has(key)) {
        const av = this.cameraAvatars.get(key);
        if (p.source === 'camera') {
          // Camera coords are in the original room space (0..10, 0..7)
          // Map to scan space
          av.targetX = (p.x / 10) * (this.roomMaxX - this.roomMinX) + this.roomMinX;
          av.targetZ = (p.z / 7) * (this.roomMaxZ - this.roomMinZ) + this.roomMinZ;
        } else {
          av.targetX = p.x;
          av.targetZ = p.z;
          av.targetRotY = (p.rotY || 0) + Math.PI;
        }
      } else {
        this.spawnPresenceAvatar(key, p);
      }
    }

    for (const [key, av] of this.cameraAvatars) {
      if (!activeKeys.has(key)) {
        this.scene.remove(av.wrapper);
        this.cameraAvatars.delete(key);
      }
    }
  }

  spawnPresenceAvatar(key, person) {
    const wrapper = new THREE.Group();

    if (person.source === 'camera') {
      const rx = (person.x / 10) * (this.roomMaxX - this.roomMinX) + this.roomMinX;
      const rz = (person.z / 7) * (this.roomMaxZ - this.roomMinZ) + this.roomMinZ;
      wrapper.position.set(rx, this.floorY, rz);
    } else {
      wrapper.position.set(person.x, this.floorY, person.z);
      wrapper.rotation.y = (person.rotY || 0) + Math.PI;
    }

    const colorIdx = Math.abs(this.hashStr(key)) % this.defaultAvatarColors.length;
    const color = person.isRegistered ? 0x22c55e : this.defaultAvatarColors[colorIdx];

    if (person.isRegistered && !person.username.startsWith('unknown_')) {
      this.loadAvatarModel(person.username, wrapper);
    } else {
      this.createDefaultAvatar(wrapper, color);
    }

    const label = this.createNameLabel(person.username, person.isRegistered);
    label.position.set(0, 2.0, 0);
    wrapper.add(label);

    this.scene.add(wrapper);
    this.cameraAvatars.set(key, {
      wrapper, label,
      username: person.username,
      targetX: wrapper.position.x,
      targetZ: wrapper.position.z,
      targetRotY: wrapper.rotation.y,
      source: person.source
    });
  }

  updatePresenceAvatars(delta) {
    const lerpSpeed = 5.0;
    for (const [, av] of this.cameraAvatars) {
      if (av.targetX !== undefined) {
        av.wrapper.position.x += (av.targetX - av.wrapper.position.x) * lerpSpeed * delta;
        av.wrapper.position.z += (av.targetZ - av.wrapper.position.z) * lerpSpeed * delta;
      }
      if (av.targetRotY !== undefined && av.source === 'browser') {
        let dy = av.targetRotY - av.wrapper.rotation.y;
        while (dy > Math.PI) dy -= Math.PI * 2;
        while (dy < -Math.PI) dy += Math.PI * 2;
        av.wrapper.rotation.y += dy * lerpSpeed * delta;
      }
    }
  }

  // ── Avatar helpers ──
  loadAvatarModel(username, wrapper) {
    const url = `/models/${username}/${username}.glb`;
    const hideMats = ['M_Hide', 'MI_Face_EyeShell', 'MI_Face_LacrimalFluid', 'MI_Face_EyelashesHiLODs_Face'];

    if (this.loadedModels.has(username)) {
      wrapper.add(this.loadedModels.get(username).clone());
      return;
    }

    this.gltfLoader.load(url, (gltf) => {
      const model = gltf.scene;
      const box = new THREE.Box3().setFromObject(model);
      const size = box.getSize(new THREE.Vector3());
      model.scale.setScalar(1.7 / size.y);

      const scaledBox = new THREE.Box3().setFromObject(model);
      const center = scaledBox.getCenter(new THREE.Vector3());
      model.position.set(-center.x, -scaledBox.min.y, -center.z);

      model.traverse(c => {
        if (c.isMesh) {
          const matName = c.material?.name || '';
          if (hideMats.includes(matName)) { c.visible = false; return; }
          c.castShadow = true;
          c.material.envMapIntensity = 0.3;
        }
      });

      this.loadedModels.set(username, model);
      wrapper.add(model);
    }, undefined, () => {
      this.createDefaultAvatar(wrapper, 0x4f8cff);
    });
  }

  createDefaultAvatar(wrapper, color) {
    const bodyGeo = new THREE.CapsuleGeometry(0.25, 0.8, 8, 12);
    const bodyMat = new THREE.MeshStandardMaterial({ color, roughness: 0.6 });
    const body = new THREE.Mesh(bodyGeo, bodyMat);
    body.position.y = 0.9;
    wrapper.add(body);

    const headGeo = new THREE.SphereGeometry(0.2, 12, 8);
    const head = new THREE.Mesh(headGeo, bodyMat);
    head.position.y = 1.6;
    wrapper.add(head);
  }

  createNameLabel(name, isRegistered) {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');
    ctx.font = 'bold 28px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = isRegistered ? '#22c55e' : '#f97316';
    ctx.fillText(name, 128, 38);

    const tex = new THREE.CanvasTexture(canvas);
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
    const sprite = new THREE.Sprite(mat);
    sprite.scale.set(1.5, 0.375, 1);
    return sprite;
  }

  hashStr(s) {
    let h = 0;
    for (let i = 0; i < s.length; i++) {
      h = ((h << 5) - h + s.charCodeAt(i)) | 0;
    }
    return h;
  }
}

new ScanRoom();
