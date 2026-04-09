import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { AuthManager } from './auth.js';
import { WebSocketClient } from './wsClient.js';

class WalkRoom {
  constructor() {
    this.canvas = document.getElementById('room-canvas');
    this.clock = new THREE.Clock();
    this.keys = {};
    this.mouseLocked = false;
    this.playerPos = new THREE.Vector3(3.0, 1.6, 2.5);
    this.yaw = 0;
    this.pitch = 0;

    // Room: longer along wood-slat wall, shorter on TV walls
    this.W = 10;    // width (x) — long walls (wood slat + door/couch)
    this.D = 7;     // depth (z) — short walls (big TVs)
    this.H = 3.2;

    this.colliders = []; // AABB collision boxes [{minX, maxX, minZ, maxZ}]

    // Camera-tracked avatars
    this.cameraAvatars = new Map(); // trackId -> { wrapper, label, username }
    this.defaultAvatarColors = [0x4f8cff, 0xa855f7, 0x22c55e, 0xf97316, 0xec4899];
    this.gltfLoader = new GLTFLoader();
    this.loadedModels = new Map(); // username -> cloneable scene

    // Multiplayer
    this.auth = new AuthManager();
    this.wsClient = null;
    this.username = null;
    this.myAvatar = null;       // own avatar wrapper (visible at feet)
    this.players = new Map();   // userId -> { wrapper, label, username, targetPos, targetRotY }
    this.sendTimer = 0;         // throttle position sends

    this.setupRenderer();
    this.setupScene();
    this.setupLighting();
    this.buildRoom();
    this.buildColliders();
    // Static avatars removed — only live presence avatars shown
    this.setupInput();
    this.initMultiplayer();
    this.animate();

    const id = window.location.pathname.split('/').pop();
    const isLive = window.location.pathname === '/live';
    document.getElementById('room-title').textContent = isLive ? 'Live MetaRoom' : `Room: ${id.slice(0, 12)}`;
  }

  setupRenderer() {
    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true });
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.1;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.05, 100);
    this.camera.position.copy(this.playerPos);

    window.addEventListener('resize', () => {
      this.camera.aspect = window.innerWidth / window.innerHeight;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(window.innerWidth, window.innerHeight);
    });
  }

  setupScene() {
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x2a2a2e);
    this.scene.fog = new THREE.Fog(0x2a2a2e, 14, 28);
  }

  setupLighting() {
    this.scene.add(new THREE.AmbientLight(0xf0eee6, 0.65));

    const sun = new THREE.DirectionalLight(0xfff8f0, 0.8);
    sun.position.set(2, this.H - 0.2, 0);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.near = 0.5; sun.shadow.camera.far = 20;
    sun.shadow.camera.left = -7; sun.shadow.camera.right = 7;
    sun.shadow.camera.top = 5; sun.shadow.camera.bottom = -5;
    sun.shadow.bias = -0.001;
    this.scene.add(sun);

    // Ceiling lights
    [[-2, 0], [2, 0]].forEach(([x, z]) => {
      const pl = new THREE.PointLight(0xfff5e0, 0.5, 8);
      pl.position.set(x, this.H - 0.15, z);
      this.scene.add(pl);
    });

    // Fill from window side
    const fill = new THREE.PointLight(0xddeeff, 0.3, 10);
    fill.position.set(-3, 2.8, -2);
    this.scene.add(fill);
  }

  buildRoom() {
    const W = this.W, D = this.D, H = this.H;
    const HW = W / 2, HD = D / 2;

    // ── Floor — gray concrete ──
    this.addMesh(new THREE.PlaneGeometry(W, D), { color: 0x8a8880, roughness: 0.75 },
      [0, 0, 0], [-Math.PI / 2, 0, 0], true);

    // ── Ceiling — white ──
    this.addMesh(new THREE.PlaneGeometry(W, D), { color: 0xf0efeb, roughness: 0.9 },
      [0, H, 0], [Math.PI / 2, 0, 0]);

    // Ceiling light fixtures
    this.addBox(3.5, 0.03, 0.15, [- 1.5, H - 0.015, 0], { color: 0xfff8f0, emissive: 0xfff8f0, emissiveIntensity: 0.5 });
    this.addBox(3.5, 0.03, 0.15, [1.5, H - 0.015, 0], { color: 0xfff8f0, emissive: 0xfff8f0, emissiveIntensity: 0.5 });

    // ═══ WALLS ═══
    const whiteMat = { color: 0xf0ede5, roughness: 0.85 };

    // ── BACK WALL (z = -HD): Wood slat acoustic panel + 4 monitors ──
    this.buildWoodSlatWall(0, 0, -HD, W, H);

    // 3 monitors on wood slat wall (tight together)
    this.createMonitor(-1.25, 1.65, -HD + 0.08, 0, 1.15, 0.7);
    this.createMonitor(0, 1.65, -HD + 0.08, 0, 1.15, 0.7);
    this.createMonitor(1.25, 1.65, -HD + 0.08, 0, 1.15, 0.7);

    // ── FRONT WALL (z = +HD): White — door, couch, whiteboard, coat rack ──
    this.addMesh(new THREE.PlaneGeometry(W, H), whiteMat,
      [0, H / 2, HD], [0, Math.PI, 0], true);

    // ── LEFT WALL (x = -HW): White — 1 big TV + curtain ──
    this.addMesh(new THREE.PlaneGeometry(D, H), whiteMat,
      [-HW, H / 2, 0], [0, Math.PI / 2, 0], true);

    // ── RIGHT WALL (x = +HW): White — 2 big TVs + equipment desk ──
    this.addMesh(new THREE.PlaneGeometry(D, H), whiteMat,
      [HW, H / 2, 0], [0, -Math.PI / 2, 0], true);

    // ═══ LEFT WALL: Big TV ═══
    this.createMonitor(-HW + 0.06, 1.5, -0.5, Math.PI / 2, 2.0, 1.3);

    // ═══ RIGHT WALL: 2 large TVs close together + cupboards underneath ═══
    this.createMonitor(HW - 0.06, 1.5, -0.6, -Math.PI / 2, 2.0, 1.2);
    this.createMonitor(HW - 0.06, 1.5, 1.5, -Math.PI / 2, 2.0, 1.2);
    // Cupboards/cabinets under TVs along right wall
    this.createCupboard(HW - 0.3, 0, -0.6, 0.5, 0.55, 2.2, -Math.PI / 2);
    this.createCupboard(HW - 0.3, 0, 1.5, 0.5, 0.55, 2.2, -Math.PI / 2);

    // ═══ FRONT WALL: Door + couch + whiteboard + coat rack ═══
    // Door (right side of front wall)
    this.createDoor(3.0, 0, HD - 0.03);
    // Couch (facing into room)
    this.createCouch(0.5, 0, HD - 0.6, Math.PI);
    // Coat rack near door (against wall)
    this.createCoatRack(3.8, 0, HD - 0.25);
    // Whiteboard / projector screen above couch
    this.createWhiteboard(0.5, 2.0, HD - 0.04, 2.5, 1.4);
    // Dark desk next to couch, rotated 90° (perpendicular to wall)
    this.createDesk(-1.2, 0, HD - 0.45, 0.9, 0.65, 0.45, Math.PI / 2);

    // Divider wall — floor to ceiling, full depth to back wall
    this.addBox(0.15, H, 1.2, [-2.2, H / 2, HD - 0.6], whiteMat, false);

    // Sink with cabinet (left of bookshelf, against divider wall)
    this.createSink(-2.6, 0, HD - 0.5);

    // Bookshelf in corner (to the right of sink)
    this.createBookshelf(-3.8, 0, HD - 0.5, Math.PI);

    // ═══ CONFERENCE TABLE ═══
    this.createConferenceTable(0, 0, -0.3);

    // ═══ CHAIRS — 10 gray chairs around table ═══
    // Back row (facing wood slat wall)
    [-2.8, -1.6, -0.4, 0.8, 2.0].forEach(x => {
      this.createChair(x, 0, -2.0, 0);
    });
    // Front row (facing front wall)
    [-2.0, -0.8, 0.4, 1.6, 2.8].forEach(x => {
      this.createChair(x, 0, 1.4, Math.PI);
    });

    // Gaming chair at head of table (near big TV on left wall)
    this.createGamingChair(-3.8, 0, -0.3, Math.PI / 2);
  }

  // ═══ HELPER: add simple mesh ═══
  addMesh(geo, matProps, pos, rot, receiveShadow) {
    const mat = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, ...matProps });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(...pos);
    if (rot) mesh.rotation.set(...rot);
    if (receiveShadow) mesh.receiveShadow = true;
    this.scene.add(mesh);
    return mesh;
  }

  addBox(w, h, d, pos, matProps, castShadow) {
    const mat = new THREE.MeshStandardMaterial(matProps);
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    mesh.position.set(...pos);
    if (castShadow) mesh.castShadow = true;
    this.scene.add(mesh);
    return mesh;
  }

  // ═══ WOOD SLAT WALL ═══
  buildWoodSlatWall(cx, cy, cz, width, height) {
    const g = new THREE.Group();
    // Dark backing
    const back = new THREE.Mesh(
      new THREE.PlaneGeometry(width, height),
      new THREE.MeshStandardMaterial({ color: 0x1a1510, roughness: 0.95 })
    );
    back.position.set(0, height / 2, 0);
    g.add(back);

    // Vertical wood slats
    const slatMat = new THREE.MeshStandardMaterial({ color: 0xb08050, roughness: 0.55 });
    const slatW = 0.022, gap = 0.035, slatD = 0.025;
    const numSlats = Math.floor(width / (slatW + gap));
    const startX = -width / 2 + gap;

    for (let i = 0; i < numSlats; i++) {
      const slat = new THREE.Mesh(new THREE.BoxGeometry(slatW, height, slatD), slatMat);
      slat.position.set(startX + i * (slatW + gap), height / 2, slatD / 2 + 0.01);
      slat.castShadow = true;
      g.add(slat);
    }

    g.position.set(cx, cy, cz);
    this.scene.add(g);
  }

  // ═══ MONITOR / TV ═══
  createMonitor(x, y, z, rotY, w, h) {
    const g = new THREE.Group();

    // Frame
    const frame = new THREE.Mesh(
      new THREE.BoxGeometry(w + 0.06, h + 0.06, 0.05),
      new THREE.MeshStandardMaterial({ color: 0x0a0a0a, roughness: 0.3, metalness: 0.7 })
    );
    frame.castShadow = true;
    g.add(frame);

    // Screen — lit up with desktop-like color
    const screen = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshStandardMaterial({
        color: 0x334488,
        emissive: 0x223366,
        emissiveIntensity: 0.4,
        roughness: 0.05,
        metalness: 0.8
      })
    );
    screen.position.z = 0.026;
    g.add(screen);

    // Soft glow from screen
    const glow = new THREE.PointLight(0x4466aa, 0.15, 3);
    glow.position.set(0, 0, 0.3);
    g.add(glow);

    g.position.set(x, y, z);
    g.rotation.y = rotY || 0;
    this.scene.add(g);
  }

  // ═══ CONFERENCE TABLE — large oval with cable channel ═══
  createConferenceTable(x, y, z) {
    const g = new THREE.Group();
    const tableMat = new THREE.MeshStandardMaterial({ color: 0xc8864a, roughness: 0.35, metalness: 0.05 });

    const tableW = 5.5, tableD = 2.2, tableH = 0.06, tableY = 0.74;

    // Oval top
    const shape = new THREE.Shape();
    const r = tableD / 2;
    shape.moveTo(-tableW / 2 + r, -r);
    shape.lineTo(tableW / 2 - r, -r);
    shape.absarc(tableW / 2 - r, 0, r, -Math.PI / 2, Math.PI / 2, false);
    shape.lineTo(-tableW / 2 + r, r);
    shape.absarc(-tableW / 2 + r, 0, r, Math.PI / 2, -Math.PI / 2, false);

    // Cable channel hole
    const hole = new THREE.Path();
    hole.moveTo(-1.2, -0.07);
    hole.lineTo(1.2, -0.07);
    hole.lineTo(1.2, 0.07);
    hole.lineTo(-1.2, 0.07);
    shape.holes.push(hole);

    const tableGeo = new THREE.ExtrudeGeometry(shape, { steps: 1, depth: tableH, bevelEnabled: false });
    const tableTop = new THREE.Mesh(tableGeo, tableMat);
    tableTop.rotation.x = -Math.PI / 2;
    tableTop.position.y = tableY;
    tableTop.castShadow = true;
    tableTop.receiveShadow = true;
    g.add(tableTop);

    // Cable channel dark insert
    const channelMat = new THREE.MeshStandardMaterial({ color: 0x1a1510, roughness: 0.8 });
    const channel = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.04, 0.14), channelMat);
    channel.position.set(0, tableY - 0.02, 0);
    g.add(channel);

    // Two sturdy center supports
    const legMat = new THREE.MeshStandardMaterial({ color: 0x2a2a2a, metalness: 0.6, roughness: 0.3 });
    [-1.8, 1.8].forEach(lx => {
      const support = new THREE.Mesh(new THREE.BoxGeometry(0.1, tableY - 0.04, 1.6), legMat);
      support.position.set(lx, (tableY - 0.04) / 2, 0);
      support.castShadow = true;
      g.add(support);

      const foot = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.03, 1.8), legMat);
      foot.position.set(lx, 0.015, 0);
      g.add(foot);
    });

    // Keyboards & mice
    [[-1.0, -0.5], [1.0, -0.5], [0, 0.5]].forEach(([kx, kz]) => {
      this.createKeyboard(g, kx, tableY + 0.035, kz);
    });

    g.position.set(x, y, z);
    this.scene.add(g);
  }

  createKeyboard(parent, x, y, z) {
    const kb = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.012, 0.11),
      new THREE.MeshStandardMaterial({ color: 0xe0ddd5, roughness: 0.5 }));
    kb.position.set(x, y, z);
    kb.castShadow = true;
    parent.add(kb);

    const mouse = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.015, 0.09),
      new THREE.MeshStandardMaterial({ color: 0x1a1a1a, roughness: 0.5 }));
    mouse.position.set(x + 0.25, y, z);
    mouse.castShadow = true;
    parent.add(mouse);
  }

  // ═══ GRAY OFFICE CHAIR ═══
  createChair(x, y, z, ry) {
    const g = new THREE.Group();
    const gray = new THREE.MeshStandardMaterial({ color: 0x4a4a50, roughness: 0.7 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x222222, metalness: 0.5, roughness: 0.3 });

    // Seat
    g.add(this._box(0.42, 0.06, 0.42, 0, 0.44, 0, gray, true));
    // Backrest
    g.add(this._box(0.40, 0.45, 0.04, 0, 0.70, -0.19, gray, true));
    // Central post
    g.add(this._cyl(0.025, 0.32, 0, 0.27, 0, dark));

    // 5-star base — individual boxes placed along each spoke
    const R = 0.22;
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2;
      const sx = Math.sin(a), sz = Math.cos(a);
      // Place 3 small segments per arm to form a line from center to tip
      for (let s = 1; s <= 3; s++) {
        const t = s / 3;
        g.add(this._box(0.025, 0.012, 0.025, sx * R * t, 0.05, sz * R * t, dark));
      }
      // Caster at tip
      g.add(this._cyl(0.013, 0.03, sx * R, 0.015, sz * R, dark));
    }

    g.position.set(x, y, z);
    g.rotation.y = ry;
    this.scene.add(g);
  }

  // ═══ GAMING CHAIR (red/black) ═══
  createGamingChair(x, y, z, ry) {
    const g = new THREE.Group();
    const black = new THREE.MeshStandardMaterial({ color: 0x1a1a1a, roughness: 0.6 });
    const red = new THREE.MeshStandardMaterial({ color: 0xcc2233, roughness: 0.5 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x222222, metalness: 0.5, roughness: 0.3 });

    // Seat
    g.add(this._box(0.46, 0.07, 0.46, 0, 0.46, 0, black, true));
    // Backrest (taller, with red accents)
    g.add(this._box(0.44, 0.6, 0.05, 0, 0.78, -0.21, black, true));
    // Red side bolsters
    g.add(this._box(0.06, 0.55, 0.04, -0.2, 0.78, -0.21, red, true));
    g.add(this._box(0.06, 0.55, 0.04, 0.2, 0.78, -0.21, red, true));
    // Headrest
    g.add(this._box(0.25, 0.12, 0.04, 0, 1.12, -0.22, red, true));
    // Post
    g.add(this._cyl(0.03, 0.24, 0, 0.32, 0, dark));

    // 5-star base
    const R = 0.25;
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2;
      const sx = Math.sin(a), sz = Math.cos(a);
      for (let s = 1; s <= 3; s++) {
        const t = s / 3;
        g.add(this._box(0.028, 0.014, 0.028, sx * R * t, 0.05, sz * R * t, dark));
      }
      g.add(this._cyl(0.015, 0.035, sx * R, 0.018, sz * R, dark));
    }

    // Armrests
    [-0.24, 0.24].forEach(ax => {
      g.add(this._box(0.05, 0.02, 0.2, ax, 0.62, -0.05, dark));
      g.add(this._cyl(0.015, 0.14, ax, 0.55, -0.05, dark));
    });

    g.position.set(x, y, z);
    g.rotation.y = ry;
    this.scene.add(g);
  }

  // ═══ COUCH ═══
  createCouch(x, y, z, ry) {
    const g = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial({ color: 0xa08060, roughness: 0.8 });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x4a3828, roughness: 0.7 });

    // Base/frame
    g.add(this._box(1.6, 0.15, 0.7, 0, 0.2, 0, darkMat, true));
    // Seat cushion
    g.add(this._box(1.5, 0.12, 0.6, 0, 0.34, 0.02, mat, true));
    // Backrest
    g.add(this._box(1.5, 0.5, 0.12, 0, 0.55, -0.3, mat, true));
    // Arms
    g.add(this._box(0.12, 0.35, 0.65, -0.75, 0.4, 0, mat, true));
    g.add(this._box(0.12, 0.35, 0.65, 0.75, 0.4, 0, mat, true));
    // Pillows
    g.add(this._box(0.35, 0.25, 0.08, -0.4, 0.52, -0.2, mat, true));
    g.add(this._box(0.35, 0.25, 0.08, 0.4, 0.52, -0.2, mat, true));
    // Legs
    [[-0.65, -0.25], [0.65, -0.25], [-0.65, 0.25], [0.65, 0.25]].forEach(([lx, lz]) => {
      g.add(this._box(0.06, 0.12, 0.06, lx, 0.06, lz, darkMat));
    });

    g.position.set(x, y, z);
    g.rotation.y = ry || 0;
    this.scene.add(g);
  }

  // ═══ DARK CURTAIN ═══
  createCurtain(x, y, z, width, height) {
    const g = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial({ color: 0x3a3845, roughness: 0.9, side: THREE.DoubleSide });

    // Curtain rod
    const rodMat = new THREE.MeshStandardMaterial({ color: 0x888888, metalness: 0.5, roughness: 0.3 });
    g.add(this._cyl(0.01, width, 0, height, 0, rodMat));
    // Rotate rod to be horizontal along z
    g.children[0].rotation.z = Math.PI / 2;
    g.children[0].rotation.y = Math.PI / 2;

    // Fabric panels with slight folds
    const panels = 8;
    for (let i = 0; i < panels; i++) {
      const pz = -width / 2 + (i + 0.5) * (width / panels);
      const fold = new THREE.Mesh(new THREE.PlaneGeometry(width / panels + 0.02, height), mat);
      fold.position.set(0.02, height / 2, pz);
      fold.rotation.y = Math.PI / 2 + Math.sin(i * 1.2) * 0.06;
      g.add(fold);
    }

    g.position.set(x, y, z);
    this.scene.add(g);
  }

  // ═══ DOOR ═══
  createDoor(x, y, z) {
    const g = new THREE.Group();
    const doorW = 0.85, doorH = 2.15;

    // Frame
    const frameMat = new THREE.MeshStandardMaterial({ color: 0xd0ccc0, roughness: 0.7 });
    g.add(this._box(0.06, doorH, 0.1, -doorW / 2 - 0.03, doorH / 2, 0, frameMat));
    g.add(this._box(0.06, doorH, 0.1, doorW / 2 + 0.03, doorH / 2, 0, frameMat));
    g.add(this._box(doorW + 0.12, 0.06, 0.1, 0, doorH + 0.03, 0, frameMat));

    // Door panel — white with small window
    const doorMat = new THREE.MeshStandardMaterial({ color: 0xe8e5e0, roughness: 0.6 });
    g.add(this._box(doorW, doorH, 0.05, 0, doorH / 2, 0, doorMat, true));

    // Small window in door
    const glassMat = new THREE.MeshStandardMaterial({ color: 0x889daa, roughness: 0.1, metalness: 0.3, transparent: true, opacity: 0.5 });
    g.add(this._box(0.25, 0.3, 0.06, 0, doorH * 0.72, 0.01, glassMat));

    // Handle
    const handleMat = new THREE.MeshStandardMaterial({ color: 0x999999, metalness: 0.8, roughness: 0.2 });
    g.add(this._box(0.1, 0.025, 0.035, doorW / 2 - 0.1, doorH / 2, 0.04, handleMat));

    g.position.set(x, y, z);
    g.rotation.y = Math.PI;
    this.scene.add(g);
  }

  // ═══ WHITEBOARD / PROJECTOR SCREEN ═══
  createWhiteboard(x, y, z, w, h) {
    const g = new THREE.Group();
    // White board
    const boardMat = new THREE.MeshStandardMaterial({ color: 0xfafafa, roughness: 0.3, metalness: 0.05 });
    g.add(this._box(w, h, 0.015, 0, 0, 0, boardMat));
    // Thin frame
    const frameMat = new THREE.MeshStandardMaterial({ color: 0x666666, metalness: 0.4, roughness: 0.3 });
    g.add(this._box(w + 0.02, 0.015, 0.02, 0, -h / 2, 0.008, frameMat));
    g.add(this._box(w + 0.02, 0.015, 0.02, 0, h / 2, 0.008, frameMat));
    g.add(this._box(0.015, h, 0.02, -w / 2, 0, 0.008, frameMat));
    g.add(this._box(0.015, h, 0.02, w / 2, 0, 0.008, frameMat));

    g.position.set(x, y, z);
    g.rotation.y = Math.PI;
    this.scene.add(g);
  }

  // ═══ EQUIPMENT DESK ═══
  createDesk(x, y, z, w, d, h, ry) {
    const g = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial({ color: 0x3a2820, roughness: 0.6 });
    // Top
    g.add(this._box(w, 0.03, d, 0, h, 0, mat, true));
    // Sides
    g.add(this._box(0.03, h, d, -w / 2, h / 2, 0, mat));
    g.add(this._box(0.03, h, d, w / 2, h / 2, 0, mat));
    // Back
    g.add(this._box(w, h, 0.02, 0, h / 2, -d / 2 + 0.01, mat));
    // Shelf
    g.add(this._box(w - 0.06, 0.02, d - 0.04, 0, h * 0.4, 0, mat));

    g.position.set(x, y, z);
    g.rotation.y = ry || 0;
    this.scene.add(g);
  }

  // ═══ CUPBOARD / CABINET ═══
  createCupboard(x, y, z, depth, height, width, ry) {
    const g = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial({ color: 0x3a3a3a, roughness: 0.6 });
    const topMat = new THREE.MeshStandardMaterial({ color: 0x2a2a2a, roughness: 0.5, metalness: 0.2 });

    // Main body
    g.add(this._box(width, height, depth, 0, height / 2, 0, mat, true));
    // Top surface (slightly lighter)
    g.add(this._box(width, 0.02, depth, 0, height + 0.01, 0, topMat));
    // Door lines (visual detail)
    const doorW = width / 3;
    for (let i = 0; i < 3; i++) {
      const dx = -width / 2 + doorW / 2 + i * doorW;
      // Door outline
      g.add(this._box(doorW - 0.03, height - 0.06, 0.005, dx, height / 2, depth / 2 + 0.003,
        new THREE.MeshStandardMaterial({ color: 0x444444, roughness: 0.5 })));
      // Handle
      g.add(this._box(0.02, 0.08, 0.02, dx + doorW / 4, height / 2, depth / 2 + 0.015,
        new THREE.MeshStandardMaterial({ color: 0x888888, metalness: 0.7, roughness: 0.2 })));
    }

    g.position.set(x, y, z);
    g.rotation.y = ry || 0;
    this.scene.add(g);
  }

  // ═══ COAT RACK ═══
  createCoatRack(x, y, z) {
    const g = new THREE.Group();
    const metal = new THREE.MeshStandardMaterial({ color: 0x999999, metalness: 0.6, roughness: 0.3 });

    // Main pole
    g.add(this._cyl(0.015, 1.7, 0, 0.85, 0, metal));
    // Heavy round base
    g.add(this._cyl(0.12, 0.025, 0, 0.012, 0, metal));
    // Top knob
    g.add(this._cyl(0.02, 0.03, 0, 1.71, 0, metal));

    // 4 small hooks near top
    [0, Math.PI / 2, Math.PI, Math.PI * 1.5].forEach(a => {
      const hx = Math.sin(a) * 0.015, hz = Math.cos(a) * 0.015;
      g.add(this._box(0.006, 0.006, 0.06, hx + Math.sin(a) * 0.03, 1.62, hz + Math.cos(a) * 0.03, metal));
    });

    g.position.set(x, y, z);
    this.scene.add(g);
  }

  // ═══ BOOKSHELF ═══
  createBookshelf(x, y, z, ry) {
    const g = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial({ color: 0x8b5e3c, roughness: 0.6 });
    const shelfW = 0.65, shelfD = 0.35, shelfH = 1.8;

    // Sides
    g.add(this._box(0.02, shelfH, shelfD, -shelfW / 2, shelfH / 2, 0, mat));
    g.add(this._box(0.02, shelfH, shelfD, shelfW / 2, shelfH / 2, 0, mat));
    // Back
    g.add(this._box(shelfW, shelfH, 0.01, 0, shelfH / 2, -shelfD / 2, mat));
    // Shelves (5 levels)
    [0.01, 0.36, 0.72, 1.08, 1.44, 1.78].forEach(sy => {
      g.add(this._box(shelfW, 0.02, shelfD, 0, sy, 0, mat));
    });

    // Some items on shelves (boxes)
    const boxMat = new THREE.MeshStandardMaterial({ color: 0xc8b090, roughness: 0.8 });
    g.add(this._box(0.2, 0.2, 0.2, -0.1, 0.48, 0, boxMat));
    g.add(this._box(0.25, 0.15, 0.18, 0.1, 1.16, 0, boxMat));

    g.position.set(x, y, z);
    g.rotation.y = ry || 0;
    this.scene.add(g);
  }

  // ═══ SINK WITH CABINET ═══
  createSink(x, y, z) {
    const g = new THREE.Group();
    const white = new THREE.MeshStandardMaterial({ color: 0xf0f0f0, roughness: 0.3, metalness: 0.1 });
    const cabinetMat = new THREE.MeshStandardMaterial({ color: 0xe8e4de, roughness: 0.6 });
    const chrome = new THREE.MeshStandardMaterial({ color: 0xcccccc, metalness: 0.8, roughness: 0.15 });

    // Cabinet body (under sink)
    g.add(this._box(0.5, 0.65, 0.38, 0, 0.325, 0, cabinetMat, true));
    // Cabinet doors — two side by side
    const doorMat = new THREE.MeshStandardMaterial({ color: 0xeae6e0, roughness: 0.5 });
    g.add(this._box(0.23, 0.58, 0.01, -0.12, 0.34, 0.195, doorMat));
    g.add(this._box(0.23, 0.58, 0.01, 0.12, 0.34, 0.195, doorMat));
    // Door handles
    g.add(this._box(0.06, 0.012, 0.015, -0.12, 0.45, 0.21, chrome));
    g.add(this._box(0.06, 0.012, 0.015, 0.12, 0.45, 0.21, chrome));

    // Countertop / basin rim
    g.add(this._box(0.52, 0.04, 0.4, 0, 0.67, 0, white, true));
    // Basin bowl (recessed, darker)
    g.add(this._box(0.36, 0.03, 0.26, 0, 0.66, 0.02,
      new THREE.MeshStandardMaterial({ color: 0xd8d8d8, roughness: 0.15 })));

    // Faucet post
    g.add(this._cyl(0.012, 0.18, 0, 0.78, -0.14, chrome));
    // Faucet spout
    g.add(this._box(0.012, 0.012, 0.1, 0, 0.86, -0.09, chrome));

    g.position.set(x, y, z);
    g.rotation.y = Math.PI;
    this.scene.add(g);
  }

  // ═══ Geometry helpers ═══
  _box(w, h, d, x, y, z, mat, castShadow) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z);
    if (castShadow) m.castShadow = true;
    return m;
  }

  _cyl(r, h, x, y, z, mat) {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, 12), mat);
    m.position.set(x, y, z);
    return m;
  }

  // ───────────── Collision boxes ─────────────
  buildColliders() {
    const HW = this.W / 2, HD = this.D / 2;
    const pad = 0.25; // player radius

    // Conference table (center at 0, 0, -0.3 — oval 5.5 x 2.2)
    this.colliders.push({ minX: -2.75 - pad, maxX: 2.75 + pad, minZ: -1.4 - pad, maxZ: 0.8 + pad });

    // Couch (at 0.5, HD-0.6, rotated 180)
    this.colliders.push({ minX: 0.5 - 0.8 - pad, maxX: 0.5 + 0.8 + pad, minZ: HD - 1.0 - pad, maxZ: HD - 0.1 });

    // Gaming chair (at -3.8, -0.3)
    this.colliders.push({ minX: -3.8 - 0.35 - pad, maxX: -3.8 + 0.35 + pad, minZ: -0.3 - 0.35 - pad, maxZ: -0.3 + 0.35 + pad });

    // Dark desk (at -1.2, HD-0.45, rotated 90°)
    this.colliders.push({ minX: -1.2 - 0.35 - pad, maxX: -1.2 + 0.35 + pad, minZ: HD - 0.7 - pad, maxZ: HD });

    // Divider wall (at -2.2, full height, 1.2m deep)
    this.colliders.push({ minX: -2.2 - 0.1 - pad, maxX: -2.2 + 0.1 + pad, minZ: HD - 1.2 - pad, maxZ: HD });

    // Sink (at -2.6, HD-0.5)
    this.colliders.push({ minX: -2.6 - 0.3 - pad, maxX: -2.6 + 0.3 + pad, minZ: HD - 0.7 - pad, maxZ: HD });

    // Bookshelf in corner (at -3.8, HD-0.5)
    this.colliders.push({ minX: -3.8 - 0.4 - pad, maxX: -3.8 + 0.4 + pad, minZ: HD - 0.9 - pad, maxZ: HD });

    // Coat rack (at 3.8, HD-0.25)
    this.colliders.push({ minX: 3.8 - 0.15 - pad, maxX: 3.8 + 0.15 + pad, minZ: HD - 0.4 - pad, maxZ: HD });

    // Right wall cupboards (at HW-0.3)
    this.colliders.push({ minX: HW - 0.6, maxX: HW, minZ: -0.6 - 1.2 - pad, maxZ: -0.6 + 1.2 + pad });
    this.colliders.push({ minX: HW - 0.6, maxX: HW, minZ: 1.5 - 1.2 - pad, maxZ: 1.5 + 1.2 + pad });

    // Chairs around table (approximate as small blockers)
    // Back row
    [-2.8, -1.6, -0.4, 0.8, 2.0].forEach(cx => {
      this.colliders.push({ minX: cx - 0.3, maxX: cx + 0.3, minZ: -2.0 - 0.3, maxZ: -2.0 + 0.3 });
    });
    // Front row
    [-2.0, -0.8, 0.4, 1.6, 2.8].forEach(cx => {
      this.colliders.push({ minX: cx - 0.3, maxX: cx + 0.3, minZ: 1.4 - 0.3, maxZ: 1.4 + 0.3 });
    });
  }

  checkCollision(x, z) {
    for (const c of this.colliders) {
      if (x > c.minX && x < c.maxX && z > c.minZ && z < c.maxZ) return true;
    }
    return false;
  }

  // ───────────── Multiplayer ─────────────
  async initMultiplayer() {
    const loggedIn = await this.auth.checkSession();
    if (!loggedIn) {
      console.log('[MP] Not logged in — multiplayer disabled');
      document.getElementById('loading').style.display = 'none';
      return;
    }

    this.username = this.auth.user.username;
    this.userId = this.auth.user.id;
    console.log(`[MP] Logged in as: ${this.username} (id: ${this.userId})`);

    // Load own avatar (visible at feet, T-pose)
    this.loadMyAvatar();

    // Get room ID from URL
    const path = window.location.pathname;
    const roomId = path === '/live' ? 'live-metaroom' : path.split('/').pop();
    console.log(`[MP] Joining room: ${roomId}`);

    // Connect WebSocket for multiplayer
    this.wsClient = new WebSocketClient(this.auth.token, roomId);

    this.wsClient.onRoomUsers = (users) => {
      console.log(`[MP] Room users:`, users);
    };

    this.wsClient.onUserJoined = (userId, username) => {
      console.log(`[MP] ${username} (${userId}) joined`);
    };

    this.wsClient.onUserLeft = (userId) => {
      console.log(`[MP] User ${userId} left`);
      this.removePlayer(userId);
    };

    this.wsClient.onAvatarUpdate = (msg) => {
      this.handlePlayerUpdate(msg);
    };

    // Unified presence updates (live room: browser + camera merged)
    this.wsClient.onPresenceUpdate = (msg) => {
      this.handlePresenceUpdate(msg.persons || []);
    };
  }

  loadMyAvatar() {
    // Own avatar is NOT rendered locally (you'd be inside your own head).
    // Other players see you via the presence system instead.
    // Just pre-cache the model so it loads fast for others.
    const username = this.username;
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
      document.getElementById('loading').style.display = 'none';
    }, undefined, () => {
      document.getElementById('loading').style.display = 'none';
    });
  }

  // ── Other players ──
  handlePlayerUpdate(msg) {
    const { userId, username, position, rotation } = msg;

    // Skip own updates (shouldn't happen but just in case)
    if (userId === this.userId) return;

    if (this.players.has(userId)) {
      // Update existing player target
      const p = this.players.get(userId);
      p.targetPos = position;
      p.targetRotY = rotation.y;
    } else {
      // Spawn new player
      console.log(`[MP] First update from ${username} (${userId}) — spawning avatar`);
      this.spawnPlayer(userId, username, position, rotation);
    }
  }

  spawnPlayer(userId, username, position, rotation) {
    const wrapper = new THREE.Group();
    wrapper.position.set(position.x, 0, position.z);
    wrapper.rotation.y = (rotation.y || 0) + Math.PI;

    // Try loading their GLB model
    this.loadAvatarModel(username, wrapper);

    // Name label above head
    const label = this.createNameLabel(username, true);
    label.position.set(0, 2.0, 0);
    wrapper.add(label);

    this.scene.add(wrapper);
    this.players.set(userId, {
      wrapper,
      label,
      username,
      targetPos: position,
      targetRotY: rotation.y || 0
    });

    console.log(`[MP] Spawned avatar for ${username} at (${position.x.toFixed(1)}, ${position.z.toFixed(1)})`);
  }

  removePlayer(userId) {
    const p = this.players.get(userId);
    if (p) {
      this.scene.remove(p.wrapper);
      this.players.delete(userId);
      console.log(`Removed avatar for ${p.username}`);
    }
  }

  sendMyPosition() {
    if (!this.wsClient) return;
    this.wsClient.sendAvatarUpdate(
      { x: this.playerPos.x, y: this.playerPos.y, z: this.playerPos.z },
      { y: this.yaw },
      'idle'
    );
  }

  // ───────────── Static avatars (decoration) ─────────────
  loadStaticAvatars() {
    const avatars = [
      { url: '/models/peter/peter.glb', x: -1.5, z: 1.4, rotY: Math.PI },
      { url: '/models/stano/stano.glb', x: 0.4, z: 1.4, rotY: Math.PI }
    ];

    const loader = new GLTFLoader();
    const hideMaterials = ['M_Hide', 'MI_Face_EyeShell', 'MI_Face_LacrimalFluid', 'MI_Face_EyelashesHiLODs_Face'];

    for (const av of avatars) {
      loader.load(av.url, (gltf) => {
        const model = gltf.scene;
        const box = new THREE.Box3().setFromObject(model);
        const size = box.getSize(new THREE.Vector3());
        model.scale.setScalar(1.7 / size.y);

        const scaledBox = new THREE.Box3().setFromObject(model);
        const center = scaledBox.getCenter(new THREE.Vector3());
        model.position.set(-center.x, -scaledBox.min.y, -center.z);

        const wrapper = new THREE.Group();
        wrapper.add(model);
        wrapper.position.set(av.x, 0, av.z);
        wrapper.rotation.y = av.rotY || 0;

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

        this.scene.add(wrapper);
      });
    }
  }

  // ───────────── Unified Presence (browser + camera merged) ─────────────
  handlePresenceUpdate(persons) {
    const activeKeys = new Set();

    for (const p of persons) {
      // Use username as key for browser source, trackId for camera
      const key = p.source === 'camera' ? (p.trackId || p.username) : p.username;

      // Skip own avatar from presence (we render it ourselves)
      if (p.username === this.username && p.source === 'browser') {
        activeKeys.add(key);
        continue;
      }

      activeKeys.add(key);

      if (this.cameraAvatars.has(key)) {
        // Update position
        const av = this.cameraAvatars.get(key);
        if (p.source === 'camera') {
          av.targetX = p.x - this.W / 2;
          av.targetZ = p.z - this.D / 2;
        } else {
          av.targetX = p.x;
          av.targetZ = p.z;
          av.targetRotY = (p.rotY || 0) + Math.PI;
        }
      } else {
        // Spawn new
        this.spawnPresenceAvatar(key, p);
      }
    }

    // Remove avatars no longer in presence
    for (const [key, av] of this.cameraAvatars) {
      if (!activeKeys.has(key)) {
        this.scene.remove(av.wrapper);
        this.cameraAvatars.delete(key);
      }
    }
  }

  spawnPresenceAvatar(key, person) {
    const wrapper = new THREE.Group();

    // Camera source: coords are room-space 0..10, 0..7 → scene centered
    // Browser source: coords are already scene-space
    if (person.source === 'camera') {
      wrapper.position.set(person.x - this.W / 2, 0, person.z - this.D / 2);
    } else {
      wrapper.position.set(person.x, 0, person.z);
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

    console.log(`[Presence] Spawned ${person.username} (${person.source})`);
  }

  createDefaultAvatar(wrapper, color) {
    // Body capsule
    const body = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.25, 0.8, 8, 16),
      new THREE.MeshStandardMaterial({ color, roughness: 0.5, metalness: 0.1 })
    );
    body.position.y = 1.0;
    body.castShadow = true;
    wrapper.add(body);

    // Head sphere
    const head = new THREE.Mesh(
      new THREE.SphereGeometry(0.2, 16, 12),
      new THREE.MeshStandardMaterial({ color: 0xf0d0b0, roughness: 0.6 })
    );
    head.position.y = 1.65;
    head.castShadow = true;
    wrapper.add(head);
  }

  loadAvatarModel(username, wrapper) {
    // Check if we already loaded this model
    if (this.loadedModels.has(username)) {
      const clone = this.loadedModels.get(username).clone();
      wrapper.add(clone);
      return;
    }

    // Try loading from /models/{username}/{username}.glb
    const path = `/models/${username}/${username}.glb`;
    this.gltfLoader.load(path, (gltf) => {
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
      // Model not found — fallback to default
      this.createDefaultAvatar(wrapper, 0x22c55e);
    });
  }

  createNameLabel(name, isRegistered) {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = isRegistered ? 'rgba(34,197,94,0.8)' : 'rgba(249,115,22,0.8)';
    const pad = 10;
    const textW = Math.min(ctx.measureText(name).width + 20, 240);
    ctx.beginPath();
    ctx.roundRect((256 - textW) / 2, 8, textW, 40, 8);
    ctx.fill();

    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 20px Segoe UI, sans-serif';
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

  hashStr(s) {
    let h = 0;
    for (let i = 0; i < s.length; i++) {
      h = ((h << 5) - h + s.charCodeAt(i)) | 0;
    }
    return h;
  }

  // ───────────── Input ─────────────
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

  // ───────────── Movement ─────────────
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

      // Try X movement
      const newX = this.playerPos.x + dx;
      if (!this.checkCollision(newX, this.playerPos.z)) {
        this.playerPos.x = newX;
      }
      // Try Z movement
      const newZ = this.playerPos.z + dz;
      if (!this.checkCollision(this.playerPos.x, newZ)) {
        this.playerPos.z = newZ;
      }

      // Wall bounds
      const bx = this.W / 2 - 0.3, bz = this.D / 2 - 0.3;
      this.playerPos.x = Math.max(-bx, Math.min(bx, this.playerPos.x));
      this.playerPos.z = Math.max(-bz, Math.min(bz, this.playerPos.z));
    }
  }

  updateCamera() {
    this.camera.position.copy(this.playerPos);
    this.camera.lookAt(
      this.playerPos.x - Math.sin(this.yaw) * Math.cos(this.pitch),
      this.playerPos.y + Math.sin(this.pitch),
      this.playerPos.z - Math.cos(this.yaw) * Math.cos(this.pitch)
    );
  }

  animate() {
    requestAnimationFrame(() => this.animate());
    const delta = Math.min(this.clock.getDelta(), 0.05);
    this.updateMovement(delta);
    this.updateCamera();
    this.updateOtherPlayers(delta);
    this.updatePresenceAvatars(delta);
    this.sendPositionThrottled(delta);
    this.renderer.render(this.scene, this.camera);
  }

  updateOtherPlayers(delta) {
    const lerpSpeed = 5.0;
    for (const [, p] of this.players) {
      if (!p.targetPos) continue;
      // Smooth position lerp
      p.wrapper.position.x += (p.targetPos.x - p.wrapper.position.x) * lerpSpeed * delta;
      p.wrapper.position.z += (p.targetPos.z - p.wrapper.position.z) * lerpSpeed * delta;
      // Smooth rotation lerp
      let dy = p.targetRotY + Math.PI - p.wrapper.rotation.y;
      // Normalize angle difference to [-PI, PI]
      while (dy > Math.PI) dy -= Math.PI * 2;
      while (dy < -Math.PI) dy += Math.PI * 2;
      p.wrapper.rotation.y += dy * lerpSpeed * delta;
    }
  }

  sendPositionThrottled(delta) {
    this.sendTimer += delta;
    if (this.sendTimer >= 0.05) { // 20 times per second
      this.sendTimer = 0;
      this.sendMyPosition();
    }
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
}

new WalkRoom();
