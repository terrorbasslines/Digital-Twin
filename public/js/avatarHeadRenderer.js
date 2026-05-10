import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

/**
 * AvatarHeadRenderer
 * Renders a 3D portrait of an AI avatar inside a <canvas> element.
 * Loads a GLB model, frames it on the face/head area, applies
 * portrait lighting, and animates a gentle idle head sway.
 */
export class AvatarHeadRenderer {
  constructor(canvas, avatarId) {
    this.canvas    = canvas;
    this.avatarId  = avatarId;
    this.headBone      = null;
    this.headRestQuat  = null;
    this.isSpeaking    = false;   // set externally by call.js
    this.clock         = new THREE.Clock();
    this.modelLoaded   = false;
    this.modelFailed   = false;

    this._setup();
  }

  // ─── Three.js scene setup ────────────────────────────────────────────────

  _setup() {
    const w = this.canvas.clientWidth  || 640;
    const h = this.canvas.clientHeight || 360;

    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, alpha: false });
    this.renderer.setSize(w, h, false);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.outputColorSpace  = THREE.SRGBColorSpace;
    this.renderer.toneMapping       = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.2;
    this.renderer.setClearColor(0x0d0820, 1);

    this.scene  = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(28, w / h, 0.01, 10);

    // Portrait lighting: warm key + cool fill + back rim + purple accent
    this.scene.add(new THREE.AmbientLight(0xffffff, 0.55));

    const key = new THREE.DirectionalLight(0xfff5e6, 1.1);
    key.position.set(1.2, 2, 2.5);
    this.scene.add(key);

    const fill = new THREE.DirectionalLight(0xc0ccff, 0.4);
    fill.position.set(-2, 1, 1);
    this.scene.add(fill);

    const rim = new THREE.DirectionalLight(0xffffff, 0.25);
    rim.position.set(0, 0.5, -2);
    this.scene.add(rim);

    const accent = new THREE.PointLight(0xa855f7, 0.3, 3);
    accent.position.set(0, -1, 1);
    this.scene.add(accent);

    window.addEventListener('resize', () => this._onResize());
    this._loadModel();
    this._animate();
  }

  // ─── Model loading ────────────────────────────────────────────────────────

  _loadModel() {
    const loader   = new GLTFLoader();
    const primary  = `/models/${this.avatarId}/${this.avatarId}_blender.glb`;
    const fallback = `/models/${this.avatarId}/${this.avatarId}.glb`;

    const onLoaded = (gltf) => this._onModelLoaded(gltf);
    const onFallbackError = () => this._onModelFailed();
    const onError  = () => loader.load(fallback, onLoaded, undefined, onFallbackError);

    loader.load(primary, onLoaded, undefined, onError);
  }

  _onModelLoaded(gltf) {
    const model = gltf.scene;

    // Must be in scene before computing bounding box (matrixWorld needs to be valid)
    this.scene.add(model);
    model.updateMatrixWorld(true);

    // Measure raw (unscaled) height from mesh geometry only
    const rawBox = new THREE.Box3();
    model.traverse(c => { if (c.isMesh) rawBox.expandByObject(c); });
    const rawSize = rawBox.getSize(new THREE.Vector3());
    if (rawSize.y === 0) return;

    // Normalise: scale model so total height = 2 units
    const scale = 2.0 / rawSize.y;
    model.scale.setScalar(scale);
    model.updateMatrixWorld(true);

    // Recalculate bounding box at new scale
    const sBox = new THREE.Box3();
    model.traverse(c => { if (c.isMesh) sBox.expandByObject(c); });
    const sSize   = sBox.getSize(new THREE.Vector3());
    const sCenter = sBox.getCenter(new THREE.Vector3());

    // Frame camera on face: top of head sits ~12 % below sBox.max.y viewport centre
    const faceTop  = sBox.max.y;
    const faceView = faceTop - sSize.y * 0.12;
    model.position.set(-sCenter.x, -faceView, -sCenter.z);
    model.updateMatrixWorld(true);

    // Hide internal / transparent Avaturn materials
    const hideMats = ['M_Hide', 'MI_Face_EyeShell', 'MI_Face_LacrimalFluid', 'MI_Face_EyelashesHiLODs_Face'];
    model.traverse(c => {
      if (c.isMesh) {
        if (hideMats.includes(c.material?.name || '')) c.visible = false;
        if (c.material.envMapIntensity !== undefined)   c.material.envMapIntensity = 0.4;
      }
    });

    // Locate Head bone for idle sway
    model.traverse(obj => {
      if ((obj.isBone || obj.type === 'Bone') && obj.name === 'Head') {
        this.headBone     = obj;
        this.headRestQuat = obj.quaternion.clone();
      }
    });

    // Camera: close portrait shot — head + top of shoulders visible
    this.camera.position.set(0, 0, 1.1);
    this.camera.lookAt(0, 0, 0);

    this.modelLoaded = true;
  }

  // ─── No-model fallback ───────────────────────────────────────────────────

  _onModelFailed() {
    this.modelFailed = true;
    // Render a simple placeholder: gradient sphere so the canvas isn't blank
    const geo = new THREE.SphereGeometry(0.55, 32, 32);
    const mat = new THREE.MeshStandardMaterial({ color: 0x4c1d95, roughness: 0.7, metalness: 0.2 });
    const sphere = new THREE.Mesh(geo, mat);
    this.scene.add(sphere);
    this.camera.position.set(0, 0, 1.6);
    this.camera.lookAt(0, 0, 0);
    this.modelLoaded = true; // allow render loop to run
  }

  // ─── Animation loop ───────────────────────────────────────────────────────

  _animate() {
    requestAnimationFrame(() => this._animate());
    if (!this.modelLoaded) return;

    // Head sway — larger amplitude while speaking
    if (this.headBone && this.headRestQuat) {
      const t  = this.clock.getElapsedTime();
      const s  = this.isSpeaking ? 1.0 : 0.15;
      const rx = (Math.sin(t * 1.8) * 0.055 + Math.sin(t * 2.9 + 0.7) * 0.025) * s
               + Math.sin(t * 0.40) * 0.012 + Math.sin(t * 0.17) * 0.006;
      const ry = (Math.sin(t * 1.3 + 1.1) * 0.040 + Math.sin(t * 2.1 + 0.3) * 0.020) * s
               + Math.sin(t * 0.30 + 1.2) * 0.010 + Math.sin(t * 0.13 + 0.5) * 0.005;
      const rz = (Math.sin(t * 1.5 + 2.0) * 0.020) * s
               + Math.sin(t * 0.25 + 2.1) * 0.006;
      const q  = new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'XYZ'));
      this.headBone.quaternion.copy(this.headRestQuat).multiply(q);
    }

    this.renderer.render(this.scene, this.camera);
  }

  // ─── Public API ───────────────────────────────────────────────────────────

  /** Called by call.js when TTS audio starts playing. */
  speakAudio(audioElement) {
    this.isSpeaking = true;
    audioElement.addEventListener('ended', () => { this.isSpeaking = false; }, { once: true });
    audioElement.addEventListener('error', () => { this.isSpeaking = false; }, { once: true });
  }

  // ─── Internals ────────────────────────────────────────────────────────────

  _onResize() {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  destroy() {
    this.renderer.dispose();
  }
}
