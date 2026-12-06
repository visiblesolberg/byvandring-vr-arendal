import * as THREE from 'three';
import { WORLD_CONFIG } from '../config.js';
import { PlayerAvatar } from './PlayerAvatar.js';
import { VRMenu3D } from './VRMenu3D.js';

/**
 * Unified Player Controller for BOTH modes sharing the exact same world, terrain, bridges & collisions:
 *  1) Browser Mode (Third-Person):
 *     - Visible animated avatar, WASD / Arrows + Shift sprint
 *     - Mouse drag or pointer-lock camera orbit + scroll zoom
 *     - Camera collision pull-in when a building wall comes between avatar and camera
 *     - Touch controls support on mobile (virtual joystick + look swipe + sprint)
 *     - Optional Utsiktsmodus (aerial overview)
 *  2) Meta Quest 2 WebXR Mode (First-Person):
 *     - Free 6DoF head tracking, zero forced head-bob or shake
 *     - Left thumbstick: smooth locomotion in gaze direction
 *     - Right thumbstick: 30° snap turn default (configurable)
 *     - Trigger: parabolic teleport to valid walkable ground/piers/bridges (REJECTS walls, roofs, sea!)
 *       or interact with landmarks / 3D VR menu
 *     - B button (and X fallback): toggles 3D VR Menu (Fortsett, Kart, Innstillinger, Tilbake til Pollen)
 *     - Optional Comfort Vignette easing during locomotion/turning
 */
export class PlayerController {
  constructor(renderer, scene, camera, terrainEngine, sectorManager, landmarksSystem, settings, callbacks) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.terrain = terrainEngine;
    this.sectors = sectorManager;
    this.landmarks = landmarksSystem;
    this.settings = settings;
    this.callbacks = callbacks;

    // Player rig holds the VR camera (in VR) and tracks feet position (x, y, z)
    this.rig = new THREE.Group();
    this.rig.name = 'player_rig';
    this.rig.add(camera);
    this.scene.add(this.rig);

    this.avatar = new PlayerAvatar();
    this.scene.add(this.avatar.group);

    this.position = new THREE.Vector3();
    this.yaw = 0; // Camera orbit yaw (radians)
    this.pitch = 0.24; // Slight downward third-person look angle
    this.cameraDistance = 6.2;
    this.currentSurface = 'wood';
    this.moveSpeed = 0;

    this.isVR = false;
    this.overviewMode = false;
    this.overviewAngle = 0;

    // Input state
    this.keys = new Set();
    this.isPointerDragging = false;
    this.lastPointer = { x: 0, y: 0 };
    this.touchMove = { x: 0, y: 0 };
    this.touchSprint = false;

    // VR state
    this.vrSnapCooldown = 0;
    this.vrMenuButtonPrev = false;
    this.vrActiveAimHand = null;
    this.teleportValid = false;
    this.teleportTarget = new THREE.Vector3();
    this.raycaster = new THREE.Raycaster();

    this.vrMenu = new VRMenu3D(scene, {
      getState: () => ({
        visitedCount: this.landmarks.getVisitedCount(),
        landmarks: this.landmarks.landmarks,
        isVisited: (id) => this.landmarks.isVisited(id),
        settings: this.settings,
      }),
      returnToPollen: () => this.returnToPollen(),
      travelToLandmark: (lm) => this.travelTo(lm.x, lm.z),
      toggleSetting: (key) => this.callbacks.toggleSetting(key),
      cycleSnapTurn: () => this.callbacks.cycleSnapTurn(),
    });

    this._setupDesktopInputs();
    this._setupVRControllers();
    this._setupComfortVignette();
  }

  async spawnAt(x, z, yaw = 0.45) {
    await this.sectors.ensureLoadedAt(x, z);
    // Ensure spawn is dry & outside buildings
    let sx = x;
    let sz = z;
    const col = this.terrain.resolveBuildingCollision(sx, sz, WORLD_CONFIG.playerRadius + 0.5);
    sx = col.x;
    sz = col.z;
    const surf = this.terrain.sampleWalkableSurface(sx, sz);
    const sy = Math.max(0.95, surf.y);

    this.position.set(sx, sy, sz);
    this.yaw = yaw;
    this.avatar.facingYaw = yaw + Math.PI;
    if (this.isVR) {
      this.rig.position.copy(this.position);
      this.rig.rotation.set(0, yaw, 0);
    } else {
      this.rig.position.set(0, 0, 0);
      this.rig.rotation.set(0, 0, 0);
    }
    this.currentSurface = surf.surface;
    this.avatar.update(0.016, this.position, 0, this.avatar.facingYaw);
    this._updateThirdPersonCamera(1.0, true);
  }

  async returnToPollen() {
    const sp = this.terrain.manifest.spawn || { x: -75.7, z: 50.1 };
    await this.travelTo(sp.x, sp.z, 3.08);
  }

  async travelTo(x, z, yaw = null) {
    // Clamp strictly inside Arendal 3 km radius
    const dist = Math.hypot(x, z);
    if (dist > WORLD_CONFIG.playableRadius - 25) {
      const scale = (WORLD_CONFIG.playableRadius - 25) / dist;
      x *= scale;
      z *= scale;
    }

    await this.sectors.ensureLoadedAt(x, z);

    // Find nearest dry, collision-free point around target
    let tx = x;
    let tz = z;
    let surf = this.terrain.sampleWalkableSurface(tx, tz);
    if (surf.isWater || this.terrain.isInsideBuilding(tx, tz, 0.6)) {
      for (let r = 3; r <= 30; r += 3) {
        let found = false;
        for (let a = 0; a < 12; a++) {
          const ang = (a / 12) * Math.PI * 2;
          const cx = x + Math.cos(ang) * r;
          const cz = z + Math.sin(ang) * r;
          const s = this.terrain.sampleWalkableSurface(cx, cz);
          if (!s.isWater && !this.terrain.isInsideBuilding(cx, cz, 0.6)) {
            tx = cx;
            tz = cz;
            surf = s;
            found = true;
            break;
          }
        }
        if (found) break;
      }
    }

    this.position.set(tx, Math.max(0.4, surf.y), tz);
    if (this.isVR) {
      this.rig.position.copy(this.position);
      if (yaw !== null) {
        this.yaw = yaw;
        this.rig.rotation.y = yaw;
      }
    } else {
      this.rig.position.set(0, 0, 0);
      this.rig.rotation.set(0, 0, 0);
      if (yaw !== null) {
        this.yaw = yaw;
        this.avatar.facingYaw = yaw + Math.PI;
      }
    }
    this.overviewMode = false;
    this.sectors.update(this.position);
    if (!this.isVR) {
      this.avatar.update(0.016, this.position, 0, this.avatar.facingYaw);
      this._updateThirdPersonCamera(1.0, true);
    }
    if (this.callbacks.onOverviewChanged) this.callbacks.onOverviewChanged(false);
  }

  setOverviewMode(enabled) {
    if (this.isVR) return; // Overview camera only in browser mode (no forced camera motion in VR!)
    this.overviewMode = enabled;
    if (this.callbacks.onOverviewChanged) this.callbacks.onOverviewChanged(enabled);
  }

  onEnterVR() {
    this.isVR = true;
    this.overviewMode = false;
    this.avatar.setVisible(false);
    // Reset local camera transform inside rig (WebXR owns camera pose!)
    this.camera.position.set(0, 0, 0);
    this.camera.rotation.set(0, 0, 0);
    this.rig.position.copy(this.position);
    this.rig.rotation.set(0, this.yaw, 0);
    this.vrMenu.hide();
  }

  onExitVR() {
    this.isVR = false;
    this.avatar.setVisible(true);
    this.vrMenu.hide();
    this.vignetteMesh.visible = false;
    this.teleportArcLine.visible = false;
    this.teleportReticle.visible = false;
    this.rig.position.set(0, 0, 0);
    this.rig.rotation.set(0, 0, 0);
    this._updateThirdPersonCamera(1.0);
  }

  _setupDesktopInputs() {
    const dom = this.renderer.domElement;

    window.addEventListener('keydown', (e) => {
      if (e.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
      this.keys.add(e.code);
      if (e.code === 'KeyV') {
        this.setOverviewMode(!this.overviewMode);
      }
      if (e.code === 'KeyE' && this.callbacks.onInteractKey) {
        this.callbacks.onInteractKey();
      }
    });

    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });

    window.addEventListener('blur', () => this.keys.clear());

    // Mouse orbit (drag on canvas, or pointer lock if active)
    let downPos = { x: 0, y: 0 };
    dom.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'touch') return;
      this.isPointerDragging = true;
      this.lastPointer = { x: e.clientX, y: e.clientY };
      downPos = { x: e.clientX, y: e.clientY };
    });

    window.addEventListener('pointermove', (e) => {
      if (this.isVR) return;
      if (document.pointerLockElement === dom) {
        this.yaw -= e.movementX * 0.0028;
        this.pitch = Math.max(-0.18, Math.min(1.05, this.pitch + e.movementY * 0.0024));
      } else if (this.isPointerDragging && e.pointerType !== 'touch') {
        const dx = e.clientX - this.lastPointer.x;
        const dy = e.clientY - this.lastPointer.y;
        this.lastPointer = { x: e.clientX, y: e.clientY };
        this.yaw -= dx * 0.0052;
        this.pitch = Math.max(-0.18, Math.min(1.05, this.pitch + dy * 0.0045));
      }
    });

    window.addEventListener('pointerup', (e) => {
      if (e.pointerType === 'touch') return;
      if (this.isPointerDragging) {
        const moved = Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y);
        if (moved < 6 && !this.isVR) {
          this._tryClickLandmark(e.clientX, e.clientY);
        }
      }
      this.isPointerDragging = false;
    });

    dom.addEventListener(
      'wheel',
      (e) => {
        if (this.isVR) return;
        this.cameraDistance = Math.max(3.2, Math.min(14.0, this.cameraDistance + e.deltaY * 0.005));
      },
      { passive: true }
    );
  }

  _tryClickLandmark(clientX, clientY) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1
    );
    this.raycaster.setFromCamera(ndc, this.camera);
    const hits = this.raycaster.intersectObjects(this.landmarks.interactableMeshes, false);
    if (hits.length > 0 && hits[0].distance < 120) {
      const lmId = hits[0].object.userData.landmarkId;
      if (lmId) this.landmarks.markVisited(lmId, true);
    }
  }

  /**
   * Hooks for mobile touch controls UI.
   */
  setTouchMove(nx, ny) {
    this.touchMove.x = nx;
    this.touchMove.y = ny;
  }

  applyTouchLook(dx, dy) {
    this.yaw -= dx * 0.0055;
    this.pitch = Math.max(-0.18, Math.min(1.05, this.pitch + dy * 0.0048));
  }

  setTouchSprint(flag) {
    this.touchSprint = flag;
  }

  _setupVRControllers() {
    this.controllers = [];
    const gripGeo = new THREE.CylinderGeometry(0.018, 0.024, 0.13, 10);
    gripGeo.rotateX(Math.PI / 2);
    const gripMat = new THREE.MeshStandardMaterial({ color: 0xe8edf2, roughness: 0.45 });
    const ringGeo = new THREE.TorusGeometry(0.042, 0.007, 8, 18);
    const laserGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 0, -4.5),
    ]);
    const laserMat = new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.85 });

    for (let i = 0; i < 2; i++) {
      const ctrl = this.renderer.xr.getController(i);
      const model = new THREE.Group();
      const grip = new THREE.Mesh(gripGeo, gripMat);
      const ring = new THREE.Mesh(ringGeo, gripMat);
      ring.position.set(0, 0.02, -0.055);
      ring.rotation.x = Math.PI / 3;
      const laser = new THREE.Line(laserGeo, laserMat);
      model.add(grip, ring, laser);
      ctrl.add(model);

      ctrl.addEventListener('connected', (ev) => {
        ctrl.userData.handedness = ev.data.handedness;
        ctrl.userData.gamepad = ev.data.gamepad;
      });
      ctrl.addEventListener('disconnected', () => {
        ctrl.userData.handedness = null;
        ctrl.userData.gamepad = null;
      });

      ctrl.addEventListener('selectstart', () => {
        if (!this.isVR) return;
        // 1. Check 3D VR Menu first
        if (this.vrMenu.visible) {
          const uv = this._raycastVRMenu(ctrl);
          if (uv && this.vrMenu.handleSelectUV(uv)) return;
        }
        // 2. Check Landmark beacon selection
        const lmHit = this._raycastLandmarkFromController(ctrl);
        if (lmHit) {
          this.landmarks.markVisited(lmHit, true);
          return;
        }
        // 3. Otherwise begin parabolic teleport aim!
        this.vrActiveAimHand = ctrl;
      });

      ctrl.addEventListener('selectend', () => {
        if (!this.isVR) return;
        if (this.vrActiveAimHand === ctrl) {
          if (this.teleportValid) {
            this.position.copy(this.teleportTarget);
            this.rig.position.copy(this.position);
            this.sectors.update(this.position);
          }
          this.vrActiveAimHand = null;
          this.teleportArcLine.visible = false;
          this.teleportReticle.visible = false;
        }
      });

      this.rig.add(ctrl);
      this.controllers.push(ctrl);
    }

    // Parabolic teleport arc visual
    this.arcPoints = new Float32Array(30 * 3);
    const arcGeo = new THREE.BufferGeometry();
    arcGeo.setAttribute('position', new THREE.BufferAttribute(this.arcPoints, 3));
    this.arcMat = new THREE.LineBasicMaterial({ color: 0x2ec4b6, linewidth: 2 });
    this.teleportArcLine = new THREE.Line(arcGeo, this.arcMat);
    this.teleportArcLine.visible = false;
    this.teleportArcLine.frustumCulled = false;
    this.scene.add(this.teleportArcLine);

    // Teleport target reticle ring
    const retGeo = new THREE.RingGeometry(0.28, 0.44, 24);
    retGeo.rotateX(-Math.PI / 2);
    this.reticleMat = new THREE.MeshBasicMaterial({ color: 0x2ec4b6, side: THREE.DoubleSide, transparent: true, opacity: 0.9 });
    this.teleportReticle = new THREE.Mesh(retGeo, this.reticleMat);
    this.teleportReticle.visible = false;
    this.scene.add(this.teleportReticle);
  }

  _setupComfortVignette() {
    // Peripheral comfort vignette attached to camera during VR locomotion/turning
    const geo = new THREE.PlaneGeometry(2.2, 2.2);
    this.vignetteMat = new THREE.ShaderMaterial({
      transparent: true,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        uStrength: { value: 0.0 },
      },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uStrength;
        varying vec2 vUv;
        void main() {
          float d = length(vUv - 0.5) * 2.0;
          float edge = smoothstep(0.45, 0.96, d);
          gl_FragColor = vec4(0.02, 0.05, 0.09, edge * uStrength * 0.85);
        }
      `,
    });
    this.vignetteMesh = new THREE.Mesh(geo, this.vignetteMat);
    this.vignetteMesh.position.z = -0.35;
    this.vignetteMesh.renderOrder = 9999;
    this.vignetteMesh.visible = false;
    this.camera.add(this.vignetteMesh);
  }

  _getControllerRay(ctrl) {
    const origin = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    ctrl.getWorldPosition(origin);
    ctrl.getWorldQuaternion(quat);
    const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(quat).normalize();
    return { origin, dir };
  }

  _raycastVRMenu(ctrl) {
    if (!this.vrMenu.visible) return null;
    const { origin, dir } = this._getControllerRay(ctrl);
    this.raycaster.set(origin, dir);
    const hits = this.raycaster.intersectObject(this.vrMenu.mesh, false);
    return hits.length > 0 ? hits[0].uv : null;
  }

  _raycastLandmarkFromController(ctrl) {
    const { origin, dir } = this._getControllerRay(ctrl);
    this.raycaster.set(origin, dir);
    const hits = this.raycaster.intersectObjects(this.landmarks.interactableMeshes, false);
    if (hits.length > 0 && hits[0].distance < 90) {
      return hits[0].object.userData.landmarkId || null;
    }
    return null;
  }

  /**
   * Computes parabolic teleport trajectory and STRICTLY rejects:
   * - Building walls / roofs (raycastBuildings check per arc segment!)
   * - Water / sea (surf.isWater)
   * - Steep unwalkable cliffs
   * - Outside Arendal 3,000 m playable radius
   */
  _updateTeleportArc(ctrl) {
    const { origin, dir } = this._getControllerRay(ctrl);
    const speed = 13.5;
    const gravity = -15.5;
    const steps = 30;
    const dtStep = 0.065;

    let prev = origin.clone();
    let hitValid = false;
    let blocked = false;
    let landing = prev.clone();
    let endStep = steps - 1;

    for (let i = 0; i < steps; i++) {
      const t = i * dtStep;
      const px = origin.x + dir.x * speed * t;
      const py = origin.y + dir.y * speed * t + 0.5 * gravity * t * t;
      const pz = origin.z + dir.z * speed * t;
      const curr = new THREE.Vector3(px, py, pz);

      if (i > 0 && !blocked && !hitValid) {
        // 1. Check wall hit along arc segment (prevents teleporting through walls or onto roofs!)
        const wallT = this.terrain.raycastBuildings(prev, curr);
        if (wallT !== null) {
          landing.lerpVectors(prev, curr, wallT);
          blocked = true;
          endStep = i;
        } else {
          // 2. Check intersection with ground / pier / bridge / sea
          const surf = this.terrain.sampleWalkableSurface(curr.x, curr.z, this.position.y);
          const surfaceY = surf.isWater ? this.terrain.waterLevel : surf.y;
          if (curr.y <= surfaceY + 0.05) {
            landing.set(curr.x, surfaceY, curr.z);
            endStep = i;
            const distFromCenter = Math.hypot(landing.x, landing.z);
            const normal = this.terrain.getTerrainNormal(landing.x, landing.z);
            const slopeOk = surf.onDeck || normal.y > 0.72;
            const notInsideBldg = !this.terrain.isInsideBuilding(landing.x, landing.z, WORLD_CONFIG.playerRadius + 0.15);

            if (!surf.isWater && slopeOk && notInsideBldg && distFromCenter <= WORLD_CONFIG.playableRadius - 8) {
              hitValid = true;
            } else {
              blocked = true;
            }
          }
        }
      }

      const pt = i <= endStep ? curr : landing;
      this.arcPoints[i * 3] = pt.x;
      this.arcPoints[i * 3 + 1] = pt.y;
      this.arcPoints[i * 3 + 2] = pt.z;
      prev.copy(curr);
    }

    this.teleportArcLine.geometry.attributes.position.needsUpdate = true;
    this.teleportArcLine.visible = true;
    this.teleportValid = hitValid;
    this.teleportTarget.copy(landing);

    const col = hitValid ? 0x2ec4b6 : 0xef4444;
    this.arcMat.color.setHex(col);
    this.reticleMat.color.setHex(col);
    this.teleportReticle.visible = hitValid || blocked;
    this.teleportReticle.position.set(landing.x, landing.y + 0.08, landing.z);
  }

  /**
   * Moves player horizontally with unified building collision, water edge blocking,
   * passable bridge/pier deck height tracking, and 3,000 m radius clamping.
   */
  _movePlayer(dx, dz, dt) {
    const moveLen = Math.hypot(dx, dz);
    if (moveLen < 1e-5) {
      this.moveSpeed = 0;
      return;
    }

    let nextX = this.position.x + dx;
    let nextZ = this.position.z + dz;

    // 1. Soft 3,000 m radius boundary clamp (never crosses out of Arendal!)
    const distFromPollen = Math.hypot(nextX, nextZ);
    if (distFromPollen > WORLD_CONFIG.playableRadius) {
      const s = WORLD_CONFIG.playableRadius / distFromPollen;
      nextX *= s;
      nextZ *= s;
    }

    // 2. Building collision resolution (works identically in VR and Browser!)
    const col = this.terrain.resolveBuildingCollision(nextX, nextZ, WORLD_CONFIG.playerRadius);
    nextX = col.x;
    nextZ = col.z;

    // 3. Walkable surface & sea edge check (prevents walking down into the sea; allows crossing bridges & piers!)
    const nextSurf = this.terrain.sampleWalkableSurface(nextX, nextZ, this.position.y);
    if (nextSurf.isWater) {
      // Allow sliding along X or Z along quay edge instead of getting stuck
      const tryX = this.terrain.sampleWalkableSurface(nextX, this.position.z, this.position.y);
      const tryZ = this.terrain.sampleWalkableSurface(this.position.x, nextZ, this.position.y);
      if (!tryX.isWater) {
        nextZ = this.position.z;
      } else if (!tryZ.isWater) {
        nextX = this.position.x;
      } else {
        this.moveSpeed = 0;
        return;
      }
    }

    const finalSurf = this.terrain.sampleWalkableSurface(nextX, nextZ, this.position.y);
    // Prevent climbing sheer vertical cliffs (> 2.2m step in one frame)
    if (!finalSurf.onDeck && finalSurf.y - this.position.y > 2.2) {
      this.moveSpeed = 0;
      return;
    }

    const actualDist = Math.hypot(nextX - this.position.x, nextZ - this.position.z);
    this.moveSpeed = actualDist / Math.max(dt, 0.001);

    this.position.x = nextX;
    this.position.z = nextZ;
    // Smooth height following without any camera bob
    this.position.y += (finalSurf.y - this.position.y) * Math.min(1, dt * 16);
    this.currentSurface = finalSurf.surface;
  }

  _updateThirdPersonCamera(dt, snap = false) {
    if (this.overviewMode) {
      // Optional panoramic Utsiktsmodus orbiting gently above player's neighborhood
      this.overviewAngle += dt * 0.14;
      const rad = 82;
      const cx = this.position.x + Math.sin(this.overviewAngle) * rad;
      const cz = this.position.z + Math.cos(this.overviewAngle) * rad;
      const cy = Math.max(this.position.y + 52, 58);
      this.camera.position.lerp(new THREE.Vector3(cx, cy, cz), Math.min(1, dt * 4));
      this.camera.lookAt(this.position.x, this.position.y + 4, this.position.z);
      return;
    }

    const pivot = new THREE.Vector3(this.position.x, this.position.y + 1.58, this.position.z);
    const horizDist = Math.cos(this.pitch) * this.cameraDistance;
    const vertOffset = Math.sin(this.pitch) * this.cameraDistance;

    const desired = new THREE.Vector3(
      pivot.x + Math.sin(this.yaw) * horizDist,
      pivot.y + Math.max(0.45, vertOffset),
      pivot.z + Math.cos(this.yaw) * horizDist
    );

    // Camera wall-collision pull-in! If a building stands between avatar and camera, pull camera smoothly inward.
    const hitT = this.terrain.raycastBuildings(pivot, desired);
    if (hitT !== null && hitT < 1.0) {
      const safeT = Math.max(0.22, hitT - 0.12);
      desired.lerpVectors(pivot, desired, safeT);
    }

    // Keep camera above ground & water
    const camGround = Math.max(this.terrain.waterLevel + 0.5, this.terrain.getTerrainHeight(desired.x, desired.z));
    if (desired.y < camGround + 0.65) {
      desired.y = camGround + 0.65;
    }

    if (snap) {
      this.camera.position.copy(desired);
    } else {
      this.camera.position.lerp(desired, Math.min(1, dt * 14));
    }
    this.camera.lookAt(pivot);
  }

  _updateVR(dt) {
    const session = this.renderer.xr.getSession();
    if (!session) return;

    if (this.vrSnapCooldown > 0) this.vrSnapCooldown -= dt;

    let moveForward = 0;
    let moveStrafe = 0;
    let turnAxis = 0;
    let bPressed = false;

    for (const source of session.inputSources) {
      const gp = source.gamepad;
      if (!gp) continue;

      // Standard xr-standard thumbsticks live at axes[2] (X) and axes[3] (Y)
      const axX = Math.abs(gp.axes[2] || 0) > 0.14 ? gp.axes[2] : 0;
      const axY = Math.abs(gp.axes[3] || 0) > 0.14 ? gp.axes[3] : 0;

      if (source.handedness === 'left') {
        moveStrafe = axX;
        moveForward = -axY; // push forward = negative Y
        // X button (index 5) as backup menu toggle
        if (gp.buttons[5]?.pressed) bPressed = true;
      } else if (source.handedness === 'right') {
        turnAxis = axX;
        // B button (index 5 on Quest Touch right controller) opens 3D VR Menu!
        if (gp.buttons[5]?.pressed) bPressed = true;
      }
    }

    // Edge-triggered B-button menu toggle
    if (bPressed && !this.vrMenuButtonPrev) {
      this.vrMenu.toggle(this.renderer.xr.getCamera());
    }
    this.vrMenuButtonPrev = bPressed;

    // Hover feedback on 3D VR menu
    if (this.vrMenu.visible) {
      let anyHover = false;
      for (const ctrl of this.controllers) {
        const uv = this._raycastVRMenu(ctrl);
        if (uv) {
          this.vrMenu.handleHoverUV(uv);
          anyHover = true;
          break;
        }
      }
      if (!anyHover) this.vrMenu.handleHoverUV(null);
    }

    // Smooth locomotion in head gaze direction (left thumbstick)
    let isMovingOrTurning = false;
    if (!this.vrMenu.visible && (Math.abs(moveForward) > 0.01 || Math.abs(moveStrafe) > 0.01)) {
      const xrCam = this.renderer.xr.getCamera();
      const headForward = new THREE.Vector3(0, 0, -1).applyQuaternion(xrCam.quaternion);
      headForward.y = 0;
      if (headForward.lengthSq() > 1e-4) headForward.normalize();
      const headRight = new THREE.Vector3().crossVectors(headForward, new THREE.Vector3(0, 1, 0)).normalize();

      const speed = WORLD_CONFIG.vrWalkSpeed;
      const dx = (headForward.x * moveForward + headRight.x * moveStrafe) * speed * dt;
      const dz = (headForward.z * moveForward + headRight.z * moveStrafe) * speed * dt;
      this._movePlayer(dx, dz, dt);
      isMovingOrTurning = true;
    } else {
      this.moveSpeed = 0;
    }

    // Right thumbstick turning: 30° snap turn default (or 45° / smooth per settings)
    if (Math.abs(turnAxis) > 0.55) {
      if (this.settings.snapTurnDeg > 0) {
        if (this.vrSnapCooldown <= 0) {
          const rad = (this.settings.snapTurnDeg * Math.PI) / 180;
          this.yaw -= Math.sign(turnAxis) * rad;
          this.rig.rotation.y = this.yaw;
          this.vrSnapCooldown = 0.28;
          isMovingOrTurning = true;
        }
      } else {
        this.yaw -= turnAxis * 1.8 * dt;
        this.rig.rotation.y = this.yaw;
        isMovingOrTurning = true;
      }
    }

    // Keep rig synced to ground/bridge height cleanly (no bobbing!)
    this.rig.position.copy(this.position);

    // Update parabolic teleport arc if trigger is held
    if (this.vrActiveAimHand && !this.vrMenu.visible) {
      this._updateTeleportArc(this.vrActiveAimHand);
    } else {
      this.teleportArcLine.visible = false;
      this.teleportReticle.visible = false;
    }

    // Comfort vignette gently fades in during locomotion/turning when enabled
    const targetVig = this.settings.comfortVignette && isMovingOrTurning ? 1.0 : 0.0;
    const curVig = this.vignetteMat.uniforms.uStrength.value;
    const nextVig = curVig + (targetVig - curVig) * Math.min(1, dt * 10);
    this.vignetteMat.uniforms.uStrength.value = nextVig;
    this.vignetteMesh.visible = nextVig > 0.02;
  }

  update(dt) {
    if (this.isVR) {
      this._updateVR(dt);
      return;
    }

    // Browser Mode (Third-Person): WASD + Arrows + Touch Joystick
    let forward = 0;
    let strafe = 0;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) forward += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) forward -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) strafe += 1;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) strafe -= 1;

    forward += this.touchMove.y;
    strafe += this.touchMove.x;

    const mag = Math.hypot(forward, strafe);
    let targetAvatarYaw = this.avatar.facingYaw;

    if (mag > 0.05) {
      const nf = forward / Math.max(1, mag);
      const ns = strafe / Math.max(1, mag);
      const sprinting = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') || this.touchSprint;
      const speed = sprinting ? WORLD_CONFIG.runSpeed : WORLD_CONFIG.walkSpeed;

      // Forward direction relative to camera yaw
      const fwdX = -Math.sin(this.yaw);
      const fwdZ = -Math.cos(this.yaw);
      const rightX = Math.cos(this.yaw);
      const rightZ = -Math.sin(this.yaw);

      const moveX = (fwdX * nf + rightX * ns) * speed * dt;
      const moveZ = (fwdZ * nf + rightZ * ns) * speed * dt;
      targetAvatarYaw = Math.atan2(moveX, moveZ);
      this._movePlayer(moveX, moveZ, dt);
    } else {
      this.moveSpeed = 0;
    }

    this.avatar.update(dt, this.position, this.moveSpeed, targetAvatarYaw);
    this._updateThirdPersonCamera(dt);
  }
}
