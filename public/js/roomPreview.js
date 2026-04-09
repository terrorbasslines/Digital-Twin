import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

export class RoomPreview {
  constructor(canvas) {
    this.canvas = canvas;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x1a1a22);

    const container = canvas.parentElement;
    const w = container.clientWidth;
    const h = container.clientHeight;

    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setSize(w, h);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.1;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.camera = new THREE.PerspectiveCamera(40, w / h, 0.1, 100);
    this.camera.position.set(7, 5, 7);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.06;
    this.controls.autoRotate = true;
    this.controls.autoRotateSpeed = 0.6;
    this.controls.maxPolarAngle = Math.PI / 2.2;
    this.controls.minDistance = 4;
    this.controls.maxDistance = 14;
    this.controls.target.set(0, 0.8, 0);
    this.controls.update();

    // Live avatar tracking
    this.W = 10;
    this.D = 7;
    this.liveAvatars = new Map(); // key -> { wrapper, targetX, targetZ, targetRotY }
    this.loadedModels = new Map();
    this.gltfLoader = new GLTFLoader();
    this.clock = new THREE.Clock();

    this.buildScene();
    this.animate();
    window.addEventListener('resize', () => this.onResize());
  }

  buildScene() {
    const W = 10, D = 7, H = 3.2;
    const HW = W / 2, HD = D / 2;

    // Lighting
    this.scene.add(new THREE.AmbientLight(0xf0eee6, 0.5));
    const sun = new THREE.DirectionalLight(0xfff8f0, 0.8);
    sun.position.set(2, H, 1);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    sun.shadow.camera.left = -7; sun.shadow.camera.right = 7;
    sun.shadow.camera.top = 5; sun.shadow.camera.bottom = -5;
    this.scene.add(sun);

    [[-2, 0], [2, 0]].forEach(([x, z]) => {
      const pl = new THREE.PointLight(0xfff5e0, 0.4, 8);
      pl.position.set(x, H - 0.15, z);
      this.scene.add(pl);
    });

    // Floor
    this._addMesh(new THREE.PlaneGeometry(W, D), { color: 0x8a8880, roughness: 0.75 },
      [0, 0, 0], [-Math.PI / 2, 0, 0], true);

    // (no ceiling — removed for preview visibility)

    const whiteMat = { color: 0xf0ede5, roughness: 0.85 };

    // Back wall — wood slat
    this._buildWoodSlatWall(0, 0, -HD, W, H);

    // 3 monitors on wood slat wall
    this._createMonitor(-1.25, 1.65, -HD + 0.08, 0, 1.15, 0.7);
    this._createMonitor(0, 1.65, -HD + 0.08, 0, 1.15, 0.7);
    this._createMonitor(1.25, 1.65, -HD + 0.08, 0, 1.15, 0.7);

    // (only back wall with 3 TVs kept — other walls removed for preview visibility)

    // Left wall TV
    this._createMonitor(-HW + 0.06, 1.5, -0.5, Math.PI / 2, 2.0, 1.3);

    // Right wall — 2 TVs + cupboards
    this._createMonitor(HW - 0.06, 1.5, -0.6, -Math.PI / 2, 2.0, 1.2);
    this._createMonitor(HW - 0.06, 1.5, 1.5, -Math.PI / 2, 2.0, 1.2);
    this._addBox(0.5, 0.55, 2.2, [HW - 0.3, 0.275, -0.6], { color: 0x3a3a3a, roughness: 0.6 });
    this._addBox(0.5, 0.55, 2.2, [HW - 0.3, 0.275, 1.5], { color: 0x3a3a3a, roughness: 0.6 });

    // Front wall items
    // Door
    this._addBox(0.85, 2.15, 0.05, [3.0, 1.075, HD - 0.03], { color: 0xe8e5e0, roughness: 0.6 });
    // Door frame
    this._addBox(0.06, 2.15, 0.1, [3.0 - 0.45, 1.075, HD - 0.03], { color: 0xd0ccc0, roughness: 0.7 });
    this._addBox(0.06, 2.15, 0.1, [3.0 + 0.45, 1.075, HD - 0.03], { color: 0xd0ccc0, roughness: 0.7 });

    // Whiteboard
    this._addBox(2.5, 1.4, 0.015, [0.5, 2.0, HD - 0.04], { color: 0xfafafa, roughness: 0.3 });

    // Couch
    this._createCouch(0.5, 0, HD - 0.6);

    // Divider wall
    this._addBox(0.12, H, 1.2, [-2.2, H / 2, HD - 0.6], whiteMat);

    // Bookshelf
    this._addBox(0.65, 1.8, 0.35, [-3.5, 0.9, HD - 0.5], { color: 0x8b5e3c, roughness: 0.6 });

    // Sink
    this._createSink(-2.6, 0, HD - 0.5);

    // Conference table (oval)
    this._createTable(0, 0, -0.3);

    // Chairs — back row
    [-2.8, -1.6, -0.4, 0.8, 2.0].forEach(x => this._createChair(x, 0, -2.0, 0));
    // Front row
    [-2.0, -0.8, 0.4, 1.6, 2.8].forEach(x => this._createChair(x, 0, 1.4, Math.PI));
    // Gaming chair
    this._createGamingChair(-3.8, 0, -0.3, Math.PI / 2);

    this.scene.fog = new THREE.Fog(0x1a1a22, 12, 22);
    // Live avatars added dynamically via updatePresence()
  }

  // ── Live avatar presence (called from sessions.js) ──
  updatePresence(persons) {
    const activeKeys = new Set();

    for (const p of persons) {
      const key = p.source === 'camera' ? (p.trackId || p.username) : p.username;
      activeKeys.add(key);

      if (this.liveAvatars.has(key)) {
        // Update target position
        const av = this.liveAvatars.get(key);
        if (p.source === 'camera') {
          av.targetX = p.x - this.W / 2;
          av.targetZ = p.z - this.D / 2;
        } else {
          av.targetX = p.x;
          av.targetZ = p.z;
          av.targetRotY = (p.rotY || 0) + Math.PI;
        }
      } else {
        // Spawn avatar
        this._spawnLiveAvatar(key, p);
      }
    }

    // Remove avatars no longer present
    for (const [key, av] of this.liveAvatars) {
      if (!activeKeys.has(key)) {
        this.scene.remove(av.wrapper);
        this.liveAvatars.delete(key);
      }
    }
  }

  _spawnLiveAvatar(key, person) {
    const wrapper = new THREE.Group();

    if (person.source === 'camera') {
      wrapper.position.set(person.x - this.W / 2, 0, person.z - this.D / 2);
    } else {
      wrapper.position.set(person.x, 0, person.z);
      wrapper.rotation.y = (person.rotY || 0) + Math.PI;
    }

    // Try GLB model for registered users
    if (person.isRegistered && !person.username.startsWith('unknown_')) {
      this._loadAvatarModel(person.username, wrapper);
    } else {
      this._createCapsule(wrapper, person.isRegistered ? 0x22c55e : 0xf97316);
    }

    // Name label
    const label = this._createLabel(person.username, person.isRegistered);
    label.position.set(0, 2.0, 0);
    wrapper.add(label);

    this.scene.add(wrapper);
    this.liveAvatars.set(key, {
      wrapper,
      targetX: wrapper.position.x,
      targetZ: wrapper.position.z,
      targetRotY: wrapper.rotation.y,
      source: person.source
    });
  }

  _loadAvatarModel(username, wrapper) {
    if (this.loadedModels.has(username)) {
      wrapper.add(this.loadedModels.get(username).clone());
      return;
    }

    this.gltfLoader.load(`/models/${username}/${username}.glb`, (gltf) => {
      const model = gltf.scene;
      const box = new THREE.Box3().setFromObject(model);
      const size = box.getSize(new THREE.Vector3());
      model.scale.setScalar(1.7 / size.y);

      const scaledBox = new THREE.Box3().setFromObject(model);
      const center = scaledBox.getCenter(new THREE.Vector3());
      model.position.set(-center.x, -scaledBox.min.y, -center.z);

      const hideMaterials = ['M_Hide', 'MI_Face_EyeShell', 'MI_Face_LacrimalFluid', 'MI_Face_EyelashesHiLODs_Face'];
      model.traverse(c => {
        if (c.isMesh) {
          const matName = c.material?.name || '';
          if (hideMaterials.includes(matName)) { c.visible = false; return; }
          c.castShadow = true;
          c.receiveShadow = true;
          c.material.envMapIntensity = 0.3;
          if (c.material.map && !matName.includes('hair')) {
            c.material.map.generateMipmaps = false;
          }
        }
      });

      this.loadedModels.set(username, model.clone());
      wrapper.add(model);
    }, undefined, () => {
      this._createCapsule(wrapper, 0x22c55e);
    });
  }

  _createCapsule(wrapper, color) {
    const body = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.25, 0.8, 8, 16),
      new THREE.MeshStandardMaterial({ color, roughness: 0.5 })
    );
    body.position.y = 1.0;
    body.castShadow = true;
    wrapper.add(body);

    const head = new THREE.Mesh(
      new THREE.SphereGeometry(0.2, 16, 12),
      new THREE.MeshStandardMaterial({ color: 0xf0d0b0, roughness: 0.6 })
    );
    head.position.y = 1.65;
    head.castShadow = true;
    wrapper.add(head);
  }

  _createLabel(name, isRegistered) {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');

    ctx.font = 'bold 20px Segoe UI, sans-serif';
    const textW = Math.min(ctx.measureText(name).width + 24, 240);

    ctx.fillStyle = isRegistered ? 'rgba(34,197,94,0.85)' : 'rgba(249,115,22,0.85)';
    ctx.beginPath();
    ctx.roundRect((256 - textW) / 2, 8, textW, 40, 8);
    ctx.fill();

    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(name.length > 16 ? name.slice(0, 15) + '...' : name, 128, 28);

    const texture = new THREE.CanvasTexture(canvas);
    const sprite = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false })
    );
    sprite.scale.set(1.2, 0.3, 1);
    return sprite;
  }

  // ── Helpers ──
  _addMesh(geo, matProps, pos, rot, receiveShadow) {
    const mat = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, ...matProps });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(...pos);
    if (rot) mesh.rotation.set(...rot);
    if (receiveShadow) mesh.receiveShadow = true;
    this.scene.add(mesh);
  }

  _addBox(w, h, d, pos, matProps) {
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(w, h, d),
      new THREE.MeshStandardMaterial(matProps)
    );
    mesh.position.set(...pos);
    mesh.castShadow = true;
    this.scene.add(mesh);
  }

  _buildWoodSlatWall(cx, cy, cz, width, height) {
    const g = new THREE.Group();
    g.add(new THREE.Mesh(
      new THREE.PlaneGeometry(width, height),
      new THREE.MeshStandardMaterial({ color: 0x1a1510, roughness: 0.95 })
    ));
    g.children[0].position.y = height / 2;

    const slatMat = new THREE.MeshStandardMaterial({ color: 0xb08050, roughness: 0.55 });
    const slatW = 0.04, gap = 0.06, slatD = 0.025;
    const numSlats = Math.floor(width / (slatW + gap));
    const startX = -width / 2 + gap;
    for (let i = 0; i < numSlats; i++) {
      const slat = new THREE.Mesh(new THREE.BoxGeometry(slatW, height, slatD), slatMat);
      slat.position.set(startX + i * (slatW + gap), height / 2, slatD / 2 + 0.01);
      g.add(slat);
    }
    g.position.set(cx, cy, cz);
    this.scene.add(g);
  }

  _createMonitor(x, y, z, rotY, w, h) {
    const g = new THREE.Group();
    g.add(new THREE.Mesh(
      new THREE.BoxGeometry(w + 0.06, h + 0.06, 0.05),
      new THREE.MeshStandardMaterial({ color: 0x0a0a0a, roughness: 0.3, metalness: 0.7 })
    ));
    const screen = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshStandardMaterial({ color: 0x334488, emissive: 0x223366, emissiveIntensity: 0.4, roughness: 0.05, metalness: 0.8 })
    );
    screen.position.z = 0.026;
    g.add(screen);
    g.position.set(x, y, z);
    g.rotation.y = rotY || 0;
    this.scene.add(g);
  }

  _createTable(x, y, z) {
    const g = new THREE.Group();
    const tableMat = new THREE.MeshStandardMaterial({ color: 0xc8864a, roughness: 0.35 });
    const shape = new THREE.Shape();
    const tableW = 5.5, tableD = 2.2, tableH = 0.06, tableY = 0.74;
    const r = tableD / 2;
    shape.moveTo(-tableW / 2 + r, -r);
    shape.lineTo(tableW / 2 - r, -r);
    shape.absarc(tableW / 2 - r, 0, r, -Math.PI / 2, Math.PI / 2, false);
    shape.lineTo(-tableW / 2 + r, r);
    shape.absarc(-tableW / 2 + r, 0, r, Math.PI / 2, -Math.PI / 2, false);

    const tableGeo = new THREE.ExtrudeGeometry(shape, { steps: 1, depth: tableH, bevelEnabled: false });
    const tableTop = new THREE.Mesh(tableGeo, tableMat);
    tableTop.rotation.x = -Math.PI / 2;
    tableTop.position.y = tableY;
    tableTop.castShadow = true;
    tableTop.receiveShadow = true;
    g.add(tableTop);

    // Cable channel
    g.add(new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.04, 0.14),
      new THREE.MeshStandardMaterial({ color: 0x1a1510, roughness: 0.8 })));
    g.children[1].position.set(0, tableY - 0.02, 0);

    // Supports
    const legMat = new THREE.MeshStandardMaterial({ color: 0x2a2a2a, metalness: 0.6, roughness: 0.3 });
    [-1.8, 1.8].forEach(lx => {
      const support = new THREE.Mesh(new THREE.BoxGeometry(0.1, tableY - 0.04, 1.6), legMat);
      support.position.set(lx, (tableY - 0.04) / 2, 0);
      g.add(support);
      const foot = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.03, 1.8), legMat);
      foot.position.set(lx, 0.015, 0);
      g.add(foot);
    });

    g.position.set(x, y, z);
    this.scene.add(g);
  }

  _createChair(x, y, z, ry) {
    const g = new THREE.Group();
    const gray = new THREE.MeshStandardMaterial({ color: 0x4a4a50, roughness: 0.7 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x222222, metalness: 0.5, roughness: 0.3 });
    // Seat + backrest + post
    const seat = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.06, 0.42), gray);
    seat.position.y = 0.44; seat.castShadow = true; g.add(seat);
    const back = new THREE.Mesh(new THREE.BoxGeometry(0.40, 0.45, 0.04), gray);
    back.position.set(0, 0.70, -0.19); back.castShadow = true; g.add(back);
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.32, 8), dark);
    post.position.y = 0.27; g.add(post);
    // Simple base disc
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.02, 12), dark);
    base.position.y = 0.05; g.add(base);

    g.position.set(x, y, z);
    g.rotation.y = ry;
    this.scene.add(g);
  }

  _createGamingChair(x, y, z, ry) {
    const g = new THREE.Group();
    const black = new THREE.MeshStandardMaterial({ color: 0x1a1a1a, roughness: 0.6 });
    const red = new THREE.MeshStandardMaterial({ color: 0xcc2233, roughness: 0.5 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x222222, metalness: 0.5, roughness: 0.3 });

    const seat = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.07, 0.46), black);
    seat.position.y = 0.46; seat.castShadow = true; g.add(seat);
    const back = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.6, 0.05), black);
    back.position.set(0, 0.78, -0.21); back.castShadow = true; g.add(back);
    // Red bolsters
    [-.2, .2].forEach(bx => {
      const b = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.55, 0.04), red);
      b.position.set(bx, 0.78, -0.21); g.add(b);
    });
    // Headrest
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.12, 0.04), red);
    head.position.set(0, 1.12, -0.22); g.add(head);
    // Post + base
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.24, 8), dark);
    post.position.y = 0.32; g.add(post);
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 0.02, 12), dark);
    base.position.y = 0.05; g.add(base);

    g.position.set(x, y, z);
    g.rotation.y = ry;
    this.scene.add(g);
  }

  _createSink(x, y, z) {
    const g = new THREE.Group();
    const white = new THREE.MeshStandardMaterial({ color: 0xf0f0f0, roughness: 0.3, metalness: 0.1 });
    const cabinetMat = new THREE.MeshStandardMaterial({ color: 0xe8e4de, roughness: 0.6 });
    const chrome = new THREE.MeshStandardMaterial({ color: 0xcccccc, metalness: 0.8, roughness: 0.15 });
    const doorMat = new THREE.MeshStandardMaterial({ color: 0xeae6e0, roughness: 0.5 });

    // Cabinet body
    const cab = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.65, 0.38), cabinetMat);
    cab.position.set(0, 0.325, 0); cab.castShadow = true; g.add(cab);
    // Cabinet doors
    g.add(this._makeBox(0.23, 0.58, 0.01, -0.12, 0.34, 0.195, doorMat));
    g.add(this._makeBox(0.23, 0.58, 0.01, 0.12, 0.34, 0.195, doorMat));
    // Door handles
    g.add(this._makeBox(0.06, 0.012, 0.015, -0.12, 0.45, 0.21, chrome));
    g.add(this._makeBox(0.06, 0.012, 0.015, 0.12, 0.45, 0.21, chrome));
    // Countertop
    const top = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.04, 0.4), white);
    top.position.set(0, 0.67, 0); top.castShadow = true; g.add(top);
    // Basin
    g.add(this._makeBox(0.36, 0.03, 0.26, 0, 0.66, 0.02,
      new THREE.MeshStandardMaterial({ color: 0xd8d8d8, roughness: 0.15 })));
    // Faucet post
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.18, 8), chrome);
    post.position.set(0, 0.78, -0.14); g.add(post);
    // Faucet spout
    g.add(this._makeBox(0.012, 0.012, 0.1, 0, 0.86, -0.09, chrome));

    g.position.set(x, y, z);
    g.rotation.y = Math.PI;
    this.scene.add(g);
  }

  _makeBox(w, h, d, x, y, z, mat) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z);
    return m;
  }

  _createCouch(x, y, z) {
    const g = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial({ color: 0xa08060, roughness: 0.8 });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x4a3828, roughness: 0.7 });

    g.add(new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.15, 0.7), darkMat));
    g.children[0].position.y = 0.2;
    const cushion = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.12, 0.6), mat);
    cushion.position.set(0, 0.34, 0.02); g.add(cushion);
    const backr = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.5, 0.12), mat);
    backr.position.set(0, 0.55, -0.3); g.add(backr);
    [-0.75, 0.75].forEach(ax => {
      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.35, 0.65), mat);
      arm.position.set(ax, 0.4, 0); g.add(arm);
    });

    g.position.set(x, y, z);
    g.rotation.y = Math.PI;
    this.scene.add(g);
  }

  animate() {
    requestAnimationFrame(() => this.animate());
    const delta = Math.min(this.clock.getDelta(), 0.05);

    // Smooth lerp live avatars
    const speed = 5.0;
    for (const [, av] of this.liveAvatars) {
      if (av.targetX !== undefined) {
        av.wrapper.position.x += (av.targetX - av.wrapper.position.x) * speed * delta;
        av.wrapper.position.z += (av.targetZ - av.wrapper.position.z) * speed * delta;
      }
      if (av.targetRotY !== undefined && av.source === 'browser') {
        let dy = av.targetRotY - av.wrapper.rotation.y;
        while (dy > Math.PI) dy -= Math.PI * 2;
        while (dy < -Math.PI) dy += Math.PI * 2;
        av.wrapper.rotation.y += dy * speed * delta;
      }
    }

    this.controls.update();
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
