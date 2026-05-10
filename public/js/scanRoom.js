import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone as cloneSkinnedModel } from 'three/addons/utils/SkeletonUtils.js';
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

    // Spawn in front of the door, facing into the room
    this.playerPos = new THREE.Vector3(-3.0, -1.7, 3.0);
    this.yaw = -Math.PI / 2;  // face into the room
    this.pitch = 0;

    // Room bounds
    this.roomMinX = -6.0;
    this.roomMaxX = 6.0;
    this.roomMinZ = -7.0;
    this.roomMaxZ = 7.0;
    this.floorY = -4.0;
    this.eyeHeight = 2.55;  // eye level of a 2.8m avatar (~93% of height)

    this.colliders = []; // AABB collision boxes

    // Multiplayer
    this.cameraAvatars = new Map();
    this.defaultAvatarColors = [0x4f8cff, 0xa855f7, 0x22c55e, 0xf97316, 0xec4899];
    this.gltfLoader = new GLTFLoader();
    // Cache of loaded GLB sources: username -> { scene: cloneable mesh, clips: AnimationClip[] }
    this.loadedModels = new Map();
    this.auth = new AuthManager();
    this.wsClient = null;
    this.username = null;
    // players: Map<userId, { wrapper, username, mixer?, actions?, currentAction?, targetPos, targetRotY, animation }>
    this.players = new Map();
    this.sendTimer = 0;

    // Local player animation state machine
    //   idle | walking | walking_back | sit_down | sitting | sit_to_stand
    this.animState = 'idle';
    this.lastSentAnim = 'idle';
    this.isSitting = false;       // true while seated; blocks WASD movement
    this.isTransitioning = false; // true during sit_down / sit_to_stand (also blocks input)



    this.setupRenderer();
    this.setupScene();
    this.buildColliders();
    this.setupInput();
    this.setupSitToggle();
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
        gpuAcceleratedSort: true,
        dynamicScene: false,
        freeIntermediateSplatData: true
      });

      await viewer.addSplatScene('/models/room-scan.splat', {
        splatAlphaRemovalThreshold: 5,
        showLoadingUI: false,
        progressiveLoad: false,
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
    // Capture mouse only when clicking the canvas itself, not HUD elements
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
    // While the local player is in the seated state (or transitioning into/out
    // of it), keyboard movement is blocked. The animation state is preserved.
    if (this.isSitting || this.isTransitioning) {
      const targetEye = this.isSitting ? this.eyeHeight - 0.4 : this.eyeHeight;
      this.playerPos.y += (this.floorY + targetEye - this.playerPos.y) * 0.08;
      return;
    }

    const speed = 3.0;
    const fX = -Math.sin(this.yaw), fZ = -Math.cos(this.yaw);
    const rX = Math.cos(this.yaw), rZ = -Math.sin(this.yaw);
    let dx = 0, dz = 0;

    const fwd = this.keys['KeyW'] || this.keys['ArrowUp'];
    const back = this.keys['KeyS'] || this.keys['ArrowDown'];
    const left = this.keys['KeyA'] || this.keys['ArrowLeft'];
    const right = this.keys['KeyD'] || this.keys['ArrowRight'];

    if (fwd) { dx += fX; dz += fZ; }
    if (back) { dx -= fX; dz -= fZ; }
    if (left) { dx -= rX; dz -= rZ; }
    if (right) { dx += rX; dz += rZ; }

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

    // Pick the animation state based on input. Backward (S) wins over forward
    // when both are pressed; strafing alone counts as forward walk.
    let next;
    if (back && !fwd) next = 'walking_back';
    else if (fwd || left || right) next = 'walking';
    else next = 'idle';
    this.animState = next;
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
    if (!loggedIn) {
      window.location.href = '/';
      return;
    }

    this.username = this.auth.user.username;

    // Preload our own avatar GLB into the cache. This is needed even though
    // the local player is rendered in first-person (and so the model itself
    // isn't visible) — the AnimationClip durations are used to time the
    // sit-down / stand-up transitions in setupSitToggle().
    this.preloadOwnModel();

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

    // Welcome wave — once the local player has joined, briefly play the
    // waving clip so other people in the room see the new arrival greeting
    // them. Delayed slightly so the avatar has time to spawn on remote
    // clients (first avatar-update arrives within ~50 ms of WS auth).
    setTimeout(() => this.triggerWelcomeWave(), 1500);
  }

  // Plays the wave animation once. The local user doesn't see their own
  // avatar (first-person camera), but the animState is broadcast over WS so
  // remote clients pick it up and play the clip on their copy of this user.
  triggerWelcomeWave() {
    // Don't override an active sit/stand transition or movement
    if (this.isSitting || this.isTransitioning) return;
    if (this.animState === 'walking' || this.animState === 'walking_back') return;

    this.animState = 'waving';
    // After the wave clip finishes, return to idle — but only if no other
    // state was set in the meantime (e.g. the user started walking).
    this.scheduleAfterClip(['waving', 'wave', 'waving_001'], 2500, () => {
      if (this.animState === 'waving') {
        this.animState = 'idle';
      }
    });
  }

  sendPositionThrottled(delta) {
    if (!this.wsClient) return;
    this.sendTimer += delta;
    // Always send immediately when the animation state changes (so other clients
    // see sit/stand transitions without delay), otherwise throttle to 20 Hz.
    const animChanged = this.animState !== this.lastSentAnim;
    if (!animChanged && this.sendTimer < 0.05) return;
    this.sendTimer = 0;
    this.lastSentAnim = this.animState;
    this.wsClient.sendAvatarUpdate(
      { x: this.playerPos.x, y: this.playerPos.y, z: this.playerPos.z },
      { y: this.yaw },
      this.animState
    );
  }

  // ── Sit / Stand toggle (UI button) ──
  // Press once: play sit_down -> sitting (loop), block movement.
  // Press again: play sit_to_stand -> idle, unblock movement.
  setupSitToggle() {
    const btn = document.getElementById('btn-sit-toggle');
    if (!btn) return;

    const refresh = () => {
      btn.textContent = this.isSitting ? 'Stand up' : 'Sit';
      btn.disabled = this.isTransitioning;
    };
    refresh();

    btn.addEventListener('click', () => {
      if (this.isTransitioning) return;
      if (!this.isSitting) {
        this.beginSit(refresh);
      } else {
        this.beginStand(refresh);
      }
    });

    // Helper: schedule a callback after the source AnimationClip finishes.
    // Since the local player isn't rendered, we just look up the clip duration
    // from this.ownClips (populated by preloadOwnModel) — no mixer needed.
    this.scheduleAfterClip = (clipNameCandidates, fallbackMs, cb) => {
      if (this.ownClips && this.ownClips.length > 0) {
        for (const candName of clipNameCandidates) {
          const clip = this.ownClips.find(c => {
            const k = c.name.replace(/\./g, '_').replace(/\s+/g, '_').toLowerCase();
            return k === candName;
          });
          if (clip) {
            setTimeout(cb, clip.duration * 1000);
            return;
          }
        }
      }
      setTimeout(cb, fallbackMs);
    };
  }

  beginSit(refresh) {
    this.isTransitioning = true;
    this.animState = 'sit_down';
    refresh();
    // Wait for sit_down clip duration, then enter sitting loop
    this.scheduleAfterClip(['sit_down', 'sit'], 1500, () => {
      this.isSitting = true;
      this.isTransitioning = false;
      this.animState = 'sitting';
      refresh();
    });
  }

  beginStand(refresh) {
    this.isTransitioning = true;
    this.animState = 'sit_to_stand';
    refresh();
    this.scheduleAfterClip(['sit_to_stand', 'stand_up', 'stand'], 1500, () => {
      this.isSitting = false;
      this.isTransitioning = false;
      this.animState = 'idle';
      refresh();
    });
  }

  handlePlayerUpdate(msg) {
    if (msg.userId === this.auth.user?.id) return;
    if (this.players.has(msg.userId)) {
      const p = this.players.get(msg.userId);
      p.targetPos = msg.position;
      p.targetRotY = msg.rotation?.y || 0;
      const anim = msg.animation || 'idle';
      if (anim !== p.animation) {
        p.animation = anim;
        if (p.actions) this.applyAnimState(p, anim);
      }
    } else {
      this.spawnPlayer(msg);
    }
  }

  // Pre-fetch only the AnimationClips of the local player's model. We don't
  // need the rest-pose mesh in the local browser (the player sees first-person)
  // — only the clip durations are used to time sit/stand transitions in
  // setupSitToggle. Storing clips in a separate map (not loadedModels) avoids
  // poisoning the spawn-cache with an un-scaled, un-centred model.
  preloadOwnModel() {
    if (!this.username) return;
    if (this.ownClips) return;
    const url = `/models/${this.username}/${this.username}_blender.glb`;
    this.gltfLoader.load(url, (gltf) => {
      this.ownClips = gltf.animations || [];
      if (this.ownClips.length > 0) {
        console.log(`[Scan] Pre-cached own animation clips for "${this.username}":`,
          this.ownClips.map(c => c.name).join(', '));
      }
    }, undefined, () => {
      // _blender.glb not found — try plain {username}.glb for clips
      this.gltfLoader.load(`/models/${this.username}/${this.username}.glb`, (gltf) => {
        this.ownClips = gltf.animations || [];
      }, undefined, () => { this.ownClips = []; });
    });
  }

  spawnPlayer(msg) {
    const wrapper = new THREE.Group();
    wrapper.position.set(msg.position.x, this.floorY, msg.position.z);

    const player = {
      wrapper,
      username: msg.username,
      targetPos: msg.position,
      targetRotY: msg.rotation?.y || 0,
      mixer: null,
      actions: null,
      currentAction: null,
      currentActionName: null,
      animation: msg.animation || 'idle'
    };

    if (msg.username) {
      this.loadAvatarModel(msg.username, wrapper, ({ mixer, actions }) => {
        player.mixer = mixer;
        player.actions = actions;
        // Apply whatever animation state was last received for this player
        this.applyAnimState(player, player.animation);
      });
    } else {
      this.createDefaultAvatar(wrapper, 0x4f8cff);
    }

    const label = this.createNameLabel(msg.username || 'User', true);
    label.position.set(0, 3.0, 0);
    wrapper.add(label);

    this.scene.add(wrapper);
    this.players.set(msg.userId, player);
  }

  updateOtherPlayers(delta) {
    const lerpSpeed = 5.0;
    for (const [, p] of this.players) {
      if (p.targetPos) {
        p.wrapper.position.x += (p.targetPos.x - p.wrapper.position.x) * lerpSpeed * delta;
        p.wrapper.position.z += (p.targetPos.z - p.wrapper.position.z) * lerpSpeed * delta;
        let dy = p.targetRotY + Math.PI - p.wrapper.rotation.y;
        while (dy > Math.PI) dy -= Math.PI * 2;
        while (dy < -Math.PI) dy += Math.PI * 2;
        p.wrapper.rotation.y += dy * lerpSpeed * delta;
      }
      // Animation mixer must be ticked every frame for any animated player
      if (p.mixer) p.mixer.update(delta);
    }
  }

  // ── Presence avatars (camera-detected people only) ──
  //
  // Browser-controlled users are rendered via the avatar-update path
  // (handlePlayerUpdate / spawnPlayer) which carries the full animation
  // state. We intentionally skip them here so we don't end up with a second
  // static copy of the same person trailing behind the animated one.
  handlePresenceUpdate(persons) {
    const activeKeys = new Set();

    for (const p of persons) {
      if (p.source !== 'camera') continue; // browser users handled elsewhere

      const key = p.trackId || p.username;
      activeKeys.add(key);

      if (this.cameraAvatars.has(key)) {
        const av = this.cameraAvatars.get(key);
        // Camera coords are in the original room space (0..10, 0..7) — map to scan space
        av.targetX = (p.x / 10) * (this.roomMaxX - this.roomMinX) + this.roomMinX;
        av.targetZ = (p.z / 7) * (this.roomMaxZ - this.roomMinZ) + this.roomMinZ;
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

  // Spawn a presence avatar for a camera-detected person. Browser-controlled
  // users are rendered through spawnPlayer (avatar-update path), not this one.
  spawnPresenceAvatar(key, person) {
    const wrapper = new THREE.Group();

    // Camera coordinates use the original room space (0..10 wide, 0..7 deep)
    // and have to be mapped into the scan's world coordinates.
    const rx = (person.x / 10) * (this.roomMaxX - this.roomMinX) + this.roomMinX;
    const rz = (person.z / 7) * (this.roomMaxZ - this.roomMinZ) + this.roomMinZ;
    wrapper.position.set(rx, this.floorY, rz);

    // Pick avatar appearance:
    //   - registered user → load their GLB model (with default capsule fallback if not uploaded)
    //   - anonymous (face not recognized by camera) → neutral gray default avatar
    const ANON_GRAY = 0x9ca3af;
    const presenceEntry = {
      wrapper, label: null,
      username: person.username,
      targetX: wrapper.position.x,
      targetZ: wrapper.position.z,
      targetRotY: wrapper.rotation.y,
      source: person.source,
      mixer: null,
      actions: null,
      currentAction: null,
      currentActionName: null
    };

    if (person.isRegistered) {
      this.loadAvatarModel(person.username, wrapper, ({ mixer, actions }) => {
        presenceEntry.mixer = mixer;
        presenceEntry.actions = actions;
        this.applyAnimState(presenceEntry, 'idle');
      });
    } else {
      this.createDefaultAvatar(wrapper, ANON_GRAY);
    }

    // Friendly label: registered names as-is, anonymous always shown as "Anonymous"
    const labelText = person.isRegistered ? person.username : 'Anonymous';
    const label = this.createNameLabel(labelText, person.isRegistered);
    label.position.set(0, 3.0, 0);
    wrapper.add(label);
    presenceEntry.label = label;

    this.scene.add(wrapper);
    this.cameraAvatars.set(key, presenceEntry);
  }

  updatePresenceAvatars(delta) {
    const lerpSpeed = 5.0;
    for (const [, av] of this.cameraAvatars) {
      if (av.targetX !== undefined) {
        av.wrapper.position.x += (av.targetX - av.wrapper.position.x) * lerpSpeed * delta;
        av.wrapper.position.z += (av.targetZ - av.wrapper.position.z) * lerpSpeed * delta;
      }
      // Camera-source avatars don't carry a rotation, so the wrapper's rotY
      // simply stays at the spawn default (facing into the room).
      if (av.mixer) av.mixer.update(delta);
    }
  }

  // ── Avatar helpers ──
  //
  // Loads the GLB for `username` (or uses the cached source) and attaches a
  // skinned-clone of the mesh to `wrapper`. If the GLB ships animation clips
  // (e.g. stano_blender.glb), an AnimationMixer + per-action map is created and
  // returned via the optional `onReady` callback so that the caller can drive
  // animations on this specific player instance.
  loadAvatarModel(username, wrapper, onReady) {
    const filename = `${username}_blender.glb`;
    const url = `/models/${username}/${filename}`;
    const hideMats = ['M_Hide', 'MI_Face_EyeShell', 'MI_Face_LacrimalFluid', 'MI_Face_EyelashesHiLODs_Face'];

    const attachClone = (cached) => {
      // SkeletonUtils.clone preserves a fresh bone hierarchy, which is required
      // when each player drives its own AnimationMixer on the same source GLB.
      const hasSkinned = cached.clips && cached.clips.length > 0;
      const cloned = hasSkinned ? cloneSkinnedModel(cached.scene) : cached.scene.clone(true);
      wrapper.add(cloned);

      if (cached.clips && cached.clips.length > 0 && onReady) {
        const mixer = new THREE.AnimationMixer(cloned);
        const actions = {};
        for (const clip of cached.clips) {
          // Normalise clip names: "walking.001" → "walking_001", spaces → "_"
          const key = clip.name.replace(/\./g, '_').replace(/\s+/g, '_').toLowerCase();
          actions[key] = mixer.clipAction(clip);
        }
        onReady({ mixer, actions, clipNames: cached.clips.map(c => c.name) });
      }
    };

    if (this.loadedModels.has(username)) {
      attachClone(this.loadedModels.get(username));
      return;
    }

    this.gltfLoader.load(url, (gltf) => {
      const model = gltf.scene;

      // Defensive check: a GLB exported from Blender with only the armature
      // selected has 0 meshes (just bones + animations). Three.js will load
      // it without complaint but render nothing. We detect that here and try
      // the un-suffixed fallback (e.g. peter.glb instead of peter_blender.glb)
      // so the user at least sees a static avatar until they re-export.
      let meshCount = 0;
      model.traverse(c => { if (c.isMesh) meshCount++; });
      if (meshCount === 0) {
        console.error(`[Scan] ${username}: ${filename} contains no mesh data ` +
          `(${(gltf.animations || []).length} animations, but 0 meshes). ` +
          `Re-export from Blender with mesh objects included in the export selection.`);
        const fallbackFilename = `${username}.glb`;
        if (filename !== fallbackFilename) {
          console.warn(`[Scan] ${username}: falling back to ${fallbackFilename} (no animations)`);
          const fallbackUrl = `/models/${username}/${fallbackFilename}`;
          this.gltfLoader.load(fallbackUrl, (gltf2) => {
            this._finalizeModelLoad(username, gltf2, hideMats, attachClone);
          }, undefined, (err) => {
            console.error(`[Scan] Fallback ${fallbackUrl} also failed:`, err);
            this.createDefaultAvatar(wrapper, 0x4f8cff);
          });
          return;
        }
        this.createDefaultAvatar(wrapper, 0x4f8cff);
        return;
      }

      this._finalizeModelLoad(username, gltf, hideMats, attachClone);
    }, undefined, () => {
      // _blender.glb not uploaded yet — fall back to plain {username}.glb
      const fallbackUrl = `/models/${username}/${username}.glb`;
      this.gltfLoader.load(fallbackUrl, (gltf) => {
        this._finalizeModelLoad(username, gltf, hideMats, attachClone);
      }, undefined, () => {
        this.createDefaultAvatar(wrapper, 0x4f8cff);
      });
    });
  }

  // Extracted from loadAvatarModel so the empty-mesh fallback path can reuse it.
  // Applies scale + centring + material tweaks to a freshly loaded GLB and
  // commits the result to loadedModels, then attaches a clone to the wrapper.
  _finalizeModelLoad(username, gltf, hideMats, attachClone) {
    const model = gltf.scene;

    // Compute scale so the avatar ends up roughly TARGET_HEIGHT meters tall.
    // Skinned-mesh exports sometimes report unusual rest-pose bounds (e.g.
    // Blender re-rigs from Mixamo can come out at ~1.0m instead of ~1.7m),
    // which would otherwise blow the avatar up to giant size. We clamp the
    // computed scale to a sane range as a defensive measure.
    //
    // IMPORTANT: Box3.setFromObject(model) traverses all descendants — including
    // bones, helpers, light/camera nodes that some Blender exports embed in
    // the gltf scene. Those non-mesh nodes can extend the bounding box well
    // above the visible character, making size.y artificially large and the
    // resulting avatar smaller than intended. We compute bounds from mesh
    // objects only.
    const TARGET_HEIGHT = 2.8;            // metres — calibrated to match the splat's apparent room scale
    const MIN_SCALE = 0.3;
    const MAX_SCALE = 5.0;
    const box = this._computeMeshBounds(model);
    const size = box.getSize(new THREE.Vector3());
    let scale = TARGET_HEIGHT / Math.max(size.y, 0.0001);
    if (!isFinite(scale) || scale < MIN_SCALE || scale > MAX_SCALE) {
      console.warn(`[Scan] ${username}: computed scale ${scale.toFixed(2)} ` +
        `out of range (mesh size.y=${size.y.toFixed(3)}). Falling back to 1.0.`);
      scale = 1.0;
    }
    console.log(`[Scan] ${username}: mesh-only size.y=${size.y.toFixed(3)} ` +
      `→ scale=${scale.toFixed(2)} (target ${TARGET_HEIGHT}m, expected rendered height ` +
      `${(size.y * scale).toFixed(2)}m)`);
    model.scale.setScalar(scale);

    const scaledBox = this._computeMeshBounds(model);
    const center = scaledBox.getCenter(new THREE.Vector3());
    // Place feet on wrapper origin; horizontally centre the model.
    model.position.set(-center.x, -scaledBox.min.y, -center.z);

    model.traverse(c => {
      if (c.isMesh) {
        const matName = c.material?.name || '';
        if (hideMats.includes(matName)) { c.visible = false; return; }
        c.castShadow = true;
        if (c.material) c.material.envMapIntensity = 0.3;
      }
    });

    // Strip horizontal root motion from locomotion clips so the character
    // doesn't snap back when the loop restarts. Vertical bobbing is kept.
    const clips = gltf.animations || [];
    this.stripRootMotionFromLocomotion(clips, username);

    const cached = { scene: model, clips };
    this.loadedModels.set(username, cached);

    if (clips.length > 0) {
      console.log(`[Scan] Loaded ${username} with ${clips.length} animations:`,
        clips.map(c => c.name).join(', '));
    } else {
      console.warn(`[Scan] ${username}: GLB has no animations`);
    }

    attachClone(cached);
  }

  // Compute a Box3 that contains only Mesh and SkinnedMesh descendants of the
  // given object, ignoring bones, cameras, lights and other helper nodes that
  // can otherwise inflate the bounding box. Useful for reliable scale/centre
  // calculations on Blender-exported GLBs where the scene graph carries more
  // than just visual geometry.
  _computeMeshBounds(model) {
    const box = new THREE.Box3();
    let hasMesh = false;
    const tmp = new THREE.Box3();
    model.updateMatrixWorld(true);
    model.traverse(c => {
      if (!c.isMesh) return;
      // Use geometry's bounding box transformed to world space — this gives
      // the actual visible mesh bounds even for SkinnedMesh in rest pose.
      if (!c.geometry.boundingBox) c.geometry.computeBoundingBox();
      tmp.copy(c.geometry.boundingBox).applyMatrix4(c.matrixWorld);
      if (!hasMesh) {
        box.copy(tmp);
        hasMesh = true;
      } else {
        box.union(tmp);
      }
    });
    if (!hasMesh) {
      // Fallback to the full-object bounds (shouldn't happen because the
      // empty-mesh path is handled earlier in loadAvatarModel).
      box.setFromObject(model);
    }
    return box;
  }

  // Mixamo animations bake forward translation onto the Hips bone. When the
  // clip loops, the bone snaps back to the start position — the visual mesh
  // drifts backward relative to the wrapper. We zero out the X/Z components
  // of any Hips position track on locomotion clips, leaving Y intact for the
  // natural up-down bobbing motion.
  stripRootMotionFromLocomotion(clips, username) {
    const LOCOMOTION_KEYS = new Set([
      'walking', 'walking_001', 'walk',
      'walking_back', 'walk_back', 'walking_backward'
    ]);
    let strippedClips = 0;
    for (const clip of clips) {
      const key = clip.name.replace(/\./g, '_').replace(/\s+/g, '_').toLowerCase();
      if (!LOCOMOTION_KEYS.has(key)) continue;

      let strippedTracks = 0;
      for (const track of clip.tracks) {
        const lname = track.name.toLowerCase();
        const isPosition = track.name.endsWith('.position');
        const isRoot = lname.includes('hips') || lname.includes('mixamorig');
        if (!isPosition || !isRoot) continue;

        // Position tracks are stored as flat [x,y,z, x,y,z, ...] arrays.
        const values = track.values;
        for (let i = 0; i < values.length; i += 3) {
          values[i] = 0;     // X
          values[i + 2] = 0; // Z
        }
        strippedTracks++;
      }
      if (strippedTracks > 0) strippedClips++;
    }
    if (strippedClips > 0) {
      console.log(`[Scan] ${username}: stripped horizontal root motion from ${strippedClips} locomotion clip(s)`);
    }
  }

  // Smooth crossfade between named animation actions on a given player object.
  // `name` is the normalised key (e.g. "walking_001", "sit_down").
  playAnimation(player, name, fadeTime = 0.25) {
    if (!player || !player.actions) return false;
    const next = player.actions[name];
    if (!next) return false;
    if (player.currentAction === next) return true;

    next.reset();
    next.enabled = true;
    next.setEffectiveTimeScale(1);
    next.setEffectiveWeight(1);

    if (player.currentAction) {
      next.crossFadeFrom(player.currentAction, fadeTime, false);
    }
    next.play();
    player.currentAction = next;
    player.currentActionName = name;
    return true;
  }

  // Higher-level: pick the best clip name available in `player.actions` from
  // an ordered list of candidates (handles slight Blender naming variations).
  resolveAnimation(player, candidates) {
    if (!player || !player.actions) return null;
    for (const c of candidates) {
      if (player.actions[c]) return c;
    }
    return null;
  }

  // Map a logical animation state (sent over the network) to a concrete clip on
  // the given player, then play it. Fallbacks handle missing clips gracefully.
  applyAnimState(player, state) {
    if (!player || !player.actions) return;
    let candidates;
    let loop = THREE.LoopRepeat;
    let clamp = false;
    switch (state) {
      case 'walking':
        candidates = ['walking_001', 'walking', 'walk'];
        break;
      case 'walking_back':
        candidates = ['walking_back', 'walk_back', 'walking_001'];
        break;
      case 'sit_down':
        candidates = ['sit_down', 'sit'];
        loop = THREE.LoopOnce;
        clamp = true;
        break;
      case 'sitting':
        candidates = ['sitting', 'sit_idle'];
        break;
      case 'sit_to_stand':
        candidates = ['sit_to_stand', 'stand_up', 'stand'];
        loop = THREE.LoopOnce;
        clamp = true;
        break;
      case 'waving':
        candidates = ['waving_001', 'waving', 'wave'];
        loop = THREE.LoopOnce;
        clamp = true;
        break;
      case 'idle':
      default: {
        // If the avatar's GLB ships a dedicated standing-still clip, use it.
        // Otherwise fade out the current action and leave the model in its
        // bind pose (which for Mixamo-rigged Avaturn models is T-pose — not
        // ideal but unavoidable without an idle clip).
        const idleCandidates = [
          'idle', 'standing', 'standing_still', 'standing_idle',
          'stand', 'breathing_idle'
        ];
        const idleName = this.resolveAnimation(player, idleCandidates);
        if (idleName) {
          const action = player.actions[idleName];
          action.setLoop(THREE.LoopRepeat, Infinity);
          action.clampWhenFinished = false;
          this.playAnimation(player, idleName);
        } else if (player.currentAction) {
          player.currentAction.fadeOut(0.2);
          player.currentAction = null;
          player.currentActionName = 'idle';
        }
        return;
      }
    }
    const name = this.resolveAnimation(player, candidates);
    if (!name) return;
    const action = player.actions[name];
    action.setLoop(loop, loop === THREE.LoopOnce ? 1 : Infinity);
    action.clampWhenFinished = clamp;
    this.playAnimation(player, name);
  }

  createDefaultAvatar(wrapper, color) {
    const bodyGeo = new THREE.CapsuleGeometry(0.375, 1.2, 8, 12);
    const bodyMat = new THREE.MeshStandardMaterial({ color, roughness: 0.6 });
    const body = new THREE.Mesh(bodyGeo, bodyMat);
    body.position.y = 1.35;
    wrapper.add(body);

    const headGeo = new THREE.SphereGeometry(0.3, 12, 8);
    const head = new THREE.Mesh(headGeo, bodyMat);
    head.position.y = 2.4;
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
