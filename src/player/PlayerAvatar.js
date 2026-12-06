import * as THREE from 'three';

/**
 * Stylized third-person player avatar with a crisp, readable silhouette
 * inspired by colorful coastal 3D city exploration games:
 * - Warm terracotta/coral summer windbreaker, cream t-shirt, navy coastal trousers,
 *   tan explorer backpack, sneakers, and natural articulated stride animation.
 * - Hidden automatically in first-person VR mode; visible in browser mode.
 */
export class PlayerAvatar {
  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'player_avatar';

    this.animPhase = 0;
    this.facingYaw = 0;

    this._buildMesh();
  }

  _buildMesh() {
    const jacketMat = new THREE.MeshStandardMaterial({ color: 0xe65f44, roughness: 0.65 });
    const shirtMat = new THREE.MeshStandardMaterial({ color: 0xfbf7ee, roughness: 0.72 });
    const pantsMat = new THREE.MeshStandardMaterial({ color: 0x26415c, roughness: 0.78 });
    const shoeMat = new THREE.MeshStandardMaterial({ color: 0xf4f1e8, roughness: 0.6 });
    const skinMat = new THREE.MeshStandardMaterial({ color: 0xf2c6a0, roughness: 0.75 });
    const hairMat = new THREE.MeshStandardMaterial({ color: 0x3b2a1e, roughness: 0.8 });
    const packMat = new THREE.MeshStandardMaterial({ color: 0xd9a13b, roughness: 0.72 });
    const strapMat = new THREE.MeshStandardMaterial({ color: 0x4d3a27, roughness: 0.8 });

    // Ground contact shadow disc (helps visual grounding on bridges/cobblestones even when shadow maps are off)
    const shadowDisc = new THREE.Mesh(
      new THREE.CircleGeometry(0.42, 16),
      new THREE.MeshBasicMaterial({ color: 0x0f1d2e, transparent: true, opacity: 0.28, depthWrite: false })
    );
    shadowDisc.rotation.x = -Math.PI / 2;
    shadowDisc.position.y = 0.04;
    this.group.add(shadowDisc);

    this.bodyRoot = new THREE.Group();
    this.group.add(this.bodyRoot);

    // Legs (pivoted at hip y = 0.82)
    this.legLPivot = new THREE.Group();
    this.legLPivot.position.set(-0.13, 0.82, 0);
    const legL = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.72, 0.18), pantsMat);
    legL.position.y = -0.36;
    legL.castShadow = true;
    const shoeL = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.12, 0.27), shoeMat);
    shoeL.position.set(0, -0.76, 0.04);
    this.legLPivot.add(legL, shoeL);

    this.legRPivot = new THREE.Group();
    this.legRPivot.position.set(0.13, 0.82, 0);
    const legR = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.72, 0.18), pantsMat);
    legR.position.y = -0.36;
    legR.castShadow = true;
    const shoeR = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.12, 0.27), shoeMat);
    shoeR.position.set(0, -0.76, 0.04);
    this.legRPivot.add(legR, shoeR);

    // Torso (jacket over cream shirt)
    this.torso = new THREE.Group();
    this.torso.position.y = 1.14;
    const chest = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.62, 0.26), jacketMat);
    chest.castShadow = true;
    const frontShirt = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.56, 0.275), shirtMat);
    const collar = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.08, 0.28), jacketMat);
    collar.position.y = 0.32;

    // Explorer backpack (iconic clear back silhouette in third-person!)
    const backpack = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.44, 0.18), packMat);
    backpack.position.set(0, 0.02, -0.2);
    backpack.castShadow = true;
    const packTop = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.09, 0.19), strapMat);
    packTop.position.set(0, 0.21, -0.2);

    this.torso.add(chest, frontShirt, collar, backpack, packTop);

    // Arms (pivoted at shoulders)
    this.armLPivot = new THREE.Group();
    this.armLPivot.position.set(-0.31, 1.38, 0);
    const armL = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.54, 0.15), jacketMat);
    armL.position.y = -0.25;
    armL.castShadow = true;
    const handL = new THREE.Mesh(new THREE.SphereGeometry(0.075, 8, 8), skinMat);
    handL.position.y = -0.54;
    this.armLPivot.add(armL, handL);

    this.armRPivot = new THREE.Group();
    this.armRPivot.position.set(0.31, 1.38, 0);
    const armR = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.54, 0.15), jacketMat);
    armR.position.y = -0.25;
    armR.castShadow = true;
    const handR = new THREE.Mesh(new THREE.SphereGeometry(0.075, 8, 8), skinMat);
    handR.position.y = -0.54;
    this.armRPivot.add(armR, handR);

    // Head + stylized hair/cap
    this.headGroup = new THREE.Group();
    this.headGroup.position.y = 1.62;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.19, 12, 10), skinMat);
    head.castShadow = true;
    const hair = new THREE.Mesh(new THREE.SphereGeometry(0.205, 12, 10, 0, Math.PI * 2, 0, Math.PI * 0.62), hairMat);
    hair.position.set(0, 0.03, -0.02);
    const hairBack = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.16, 0.14), hairMat);
    hairBack.position.set(0, -0.03, -0.14);
    this.headGroup.add(head, hair, hairBack);

    this.bodyRoot.add(this.legLPivot, this.legRPivot, this.torso, this.armLPivot, this.armRPivot, this.headGroup);
  }

  setVisible(visible) {
    this.group.visible = visible;
  }

  update(dt, pos, moveSpeed, targetYaw) {
    this.group.position.copy(pos);

    if (moveSpeed > 0.15) {
      // Smoothly rotate avatar toward movement direction
      let diff = targetYaw - this.facingYaw;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      this.facingYaw += diff * Math.min(1, dt * 11);
      this.group.rotation.y = this.facingYaw;

      const sprintFactor = Math.min(1.6, moveSpeed / 4.2);
      this.animPhase += dt * 7.8 * sprintFactor;
      const swing = Math.sin(this.animPhase) * (0.52 + 0.25 * (sprintFactor - 1));
      this.legLPivot.rotation.x = swing;
      this.legRPivot.rotation.x = -swing;
      this.armLPivot.rotation.x = -swing * 0.85;
      this.armRPivot.rotation.x = swing * 0.85;
      // Subtle athletic forward lean when running (avatar only — zero camera bob!)
      this.torso.rotation.x = Math.min(0.14, (moveSpeed / 8.5) * 0.14);
      this.bodyRoot.position.y = Math.abs(Math.sin(this.animPhase)) * 0.045;
    } else {
      // Relax smoothly into idle stance
      const relax = Math.min(1, dt * 10);
      this.legLPivot.rotation.x *= 1 - relax;
      this.legRPivot.rotation.x *= 1 - relax;
      this.armLPivot.rotation.x *= 1 - relax;
      this.armRPivot.rotation.x *= 1 - relax;
      this.torso.rotation.x *= 1 - relax;
      this.bodyRoot.position.y *= 1 - relax;
      this.group.rotation.y = this.facingYaw;
    }
  }
}
