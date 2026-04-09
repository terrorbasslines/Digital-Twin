import * as THREE from 'three';

// Chair positions where avatars sit
const SEAT_POSITIONS = [
  { x: 0, y: 0, z: -1.5, ry: Math.PI },
  { x: 0, y: 0, z: 1.5, ry: 0 },
  { x: -1.5, y: 0, z: 0, ry: -Math.PI / 2 },
  { x: 1.5, y: 0, z: 0, ry: Math.PI / 2 }
];

export class AvatarManager {
  constructor(scene) {
    this.scene = scene;
    this.avatars = new Map(); // userId -> { group, head, body, seatIndex, isSpeaking, animTime }
    this.nextSeatIndex = 0;
  }

  addAvatar(userId, username) {
    if (this.avatars.has(userId)) return;

    const seatIndex = this.nextSeatIndex % SEAT_POSITIONS.length;
    this.nextSeatIndex++;

    const seat = SEAT_POSITIONS[seatIndex];
    const group = new THREE.Group();

    // Body (torso) - simple capsule-like shape
    const bodyGeo = new THREE.CylinderGeometry(0.2, 0.22, 0.6, 8);
    const bodyMat = new THREE.MeshStandardMaterial({
      color: this.getUserColor(userId),
      roughness: 0.6,
      metalness: 0.2
    });
    const body = new THREE.Mesh(bodyGeo, bodyMat);
    body.position.y = 0.78;
    body.castShadow = true;
    group.add(body);

    // Head
    const headGeo = new THREE.SphereGeometry(0.16, 16, 16);
    const headMat = new THREE.MeshStandardMaterial({ color: 0xf5c6a0, roughness: 0.7 });
    const head = new THREE.Mesh(headGeo, headMat);
    head.position.y = 1.25;
    head.castShadow = true;
    group.add(head);

    // Eyes
    const eyeGeo = new THREE.SphereGeometry(0.03, 8, 8);
    const eyeMat = new THREE.MeshStandardMaterial({ color: 0x222222 });

    const leftEye = new THREE.Mesh(eyeGeo, eyeMat);
    leftEye.position.set(-0.06, 1.28, 0.13);
    group.add(leftEye);

    const rightEye = new THREE.Mesh(eyeGeo, eyeMat);
    rightEye.position.set(0.06, 1.28, 0.13);
    group.add(rightEye);

    // Mouth (for speaking animation)
    const mouthGeo = new THREE.BoxGeometry(0.08, 0.02, 0.04);
    const mouthMat = new THREE.MeshStandardMaterial({ color: 0xcc4444 });
    const mouth = new THREE.Mesh(mouthGeo, mouthMat);
    mouth.position.set(0, 1.2, 0.14);
    group.add(mouth);

    // Name label (using sprite)
    const nameSprite = this.createTextSprite(username);
    nameSprite.position.y = 1.55;
    group.add(nameSprite);

    // Arms
    const armGeo = new THREE.CylinderGeometry(0.06, 0.05, 0.4, 6);
    const armMat = bodyMat.clone();

    const leftArm = new THREE.Mesh(armGeo, armMat);
    leftArm.position.set(-0.3, 0.75, 0);
    leftArm.rotation.z = 0.15;
    group.add(leftArm);

    const rightArm = new THREE.Mesh(armGeo, armMat);
    rightArm.position.set(0.3, 0.75, 0);
    rightArm.rotation.z = -0.15;
    group.add(rightArm);

    // Position at seat
    group.position.set(seat.x, seat.y, seat.z);
    group.rotation.y = seat.ry;

    this.scene.add(group);

    this.avatars.set(userId, {
      group,
      head,
      body,
      mouth,
      leftArm,
      rightArm,
      seatIndex,
      isSpeaking: false,
      animTime: Math.random() * 30 // offset animation start
    });
  }

  removeAvatar(userId) {
    const avatar = this.avatars.get(userId);
    if (!avatar) return;

    this.scene.remove(avatar.group);
    // Dispose geometries and materials
    avatar.group.traverse(child => {
      if (child.geometry) child.geometry.dispose();
      if (child.material) {
        if (Array.isArray(child.material)) {
          child.material.forEach(m => m.dispose());
        } else {
          child.material.dispose();
        }
      }
    });

    this.avatars.delete(userId);
  }

  updateRemoteAvatar(data) {
    const avatar = this.avatars.get(data.userId);
    if (!avatar) return;

    // Smoothly interpolate position if provided
    if (data.position) {
      avatar.group.position.lerp(
        new THREE.Vector3(data.position.x, data.position.y || 0, data.position.z),
        0.1
      );
    }
    if (data.rotation) {
      avatar.group.rotation.y = data.rotation.y || 0;
    }
  }

  setSpeaking(userId, isSpeaking) {
    const avatar = this.avatars.get(userId);
    if (avatar) {
      avatar.isSpeaking = isSpeaking;
    }
  }

  update(delta, elapsed) {
    this.avatars.forEach((avatar) => {
      const t = elapsed + avatar.animTime;

      // 30-second looping idle animation
      const loopT = t % 30;

      // Subtle body sway
      avatar.body.rotation.z = Math.sin(loopT * 0.5) * 0.03;

      // Head look around animation
      avatar.head.rotation.y = Math.sin(loopT * 0.3) * 0.15;
      avatar.head.rotation.x = Math.sin(loopT * 0.2) * 0.05;

      // Arm subtle movement
      avatar.leftArm.rotation.z = 0.15 + Math.sin(loopT * 0.4) * 0.05;
      avatar.rightArm.rotation.z = -0.15 + Math.sin(loopT * 0.4 + 1) * 0.05;

      // Breathing effect
      const breathScale = 1 + Math.sin(loopT * 1.5) * 0.015;
      avatar.body.scale.set(breathScale, 1, breathScale);

      // Speaking animation - mouth opens and closes rapidly
      if (avatar.isSpeaking) {
        const mouthOpen = Math.abs(Math.sin(elapsed * 12)) * 0.06 + 0.02;
        avatar.mouth.scale.set(1, mouthOpen / 0.02, 1);
        avatar.mouth.position.y = 1.2 - (mouthOpen - 0.02) * 0.5;

        // Head bobs slightly when speaking
        avatar.head.position.y = 1.25 + Math.sin(elapsed * 6) * 0.01;
      } else {
        avatar.mouth.scale.set(1, 1, 1);
        avatar.head.position.y = 1.25;
      }
    });
  }

  createTextSprite(text) {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    canvas.width = 256;
    canvas.height = 64;

    ctx.fillStyle = 'rgba(0, 0, 0, 0.6)';
    ctx.roundRect(8, 8, canvas.width - 16, canvas.height - 16, 8);
    ctx.fill();

    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 24px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, canvas.width / 2, canvas.height / 2);

    const texture = new THREE.CanvasTexture(canvas);
    const spriteMat = new THREE.SpriteMaterial({ map: texture, transparent: true });
    const sprite = new THREE.Sprite(spriteMat);
    sprite.scale.set(1.2, 0.3, 1);
    return sprite;
  }

  getUserColor(userId) {
    // Generate consistent color from userId
    let hash = 0;
    for (let i = 0; i < userId.length; i++) {
      hash = userId.charCodeAt(i) + ((hash << 5) - hash);
    }
    const hue = Math.abs(hash) % 360;
    const color = new THREE.Color();
    color.setHSL(hue / 360, 0.6, 0.4);
    return color;
  }
}
