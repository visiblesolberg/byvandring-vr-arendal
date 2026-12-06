import * as THREE from 'three';
import { loadProgress, saveProgress } from '../config.js';

/**
 * «Oppdag Arendal» Landmark Discovery System:
 * Renders warm, inviting 3D beacons & ground rings at the 6 iconic Arendal landmarks,
 * detects visits on foot or via VR pointer/click, opens Norwegian place cards,
 * and persists collected visitor stamps (besøksmerker) in localStorage.
 */
export class LandmarksSystem {
  constructor(scene, terrainEngine, manifest) {
    this.scene = scene;
    this.terrain = terrainEngine;
    this.landmarks = (manifest.landmarks || []).map((lm) => ({ ...lm }));
    this.progress = loadProgress();
    this.visitedSet = new Set(this.progress.visited);

    this.group = new THREE.Group();
    this.group.name = 'arendal_landmarks';
    this.scene.add(this.group);

    this.beacons = [];
    this.interactableMeshes = [];
    this.time = 0;

    this.onDiscover = null; // (landmark, isFirstTime) => void
    this.onOpenCard = null; // (landmark) => void

    this._buildBeacons();
  }

  _buildBeacons() {
    const ringGeo = new THREE.RingGeometry(2.0, 2.65, 32);
    ringGeo.rotateX(-Math.PI / 2);
    const gemGeo = new THREE.OctahedronGeometry(0.95, 0);
    const beamGeo = new THREE.CylinderGeometry(0.18, 0.75, 22, 12, 1, true);
    beamGeo.translate(0, 11, 0);

    for (const lm of this.landmarks) {
      // Offset Pollen beacon slightly down the sunny quay from exact spawn so player walks up to it!
      if (lm.id === 'pollen') {
        lm.x = -61.5;
        lm.z = 64.0;
      }
      const surf = this.terrain.sampleWalkableSurface(lm.x, lm.z);
      const baseY = Math.max(0.9, surf.y);
      lm.y = baseY;

      const visited = this.visitedSet.has(lm.id);
      const color = visited ? 0x2ec4b6 : 0xffb703;

      const holder = new THREE.Group();
      holder.position.set(lm.x, baseY, lm.z);

      const ringMat = new THREE.MeshBasicMaterial({
        color,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.82,
      });
      const ring = new THREE.Mesh(ringGeo, ringMat);
      ring.position.y = 0.22;

      const gemMat = new THREE.MeshStandardMaterial({
        color,
        emissive: color,
        emissiveIntensity: 0.35,
        roughness: 0.25,
        metalness: 0.3,
      });
      const gem = new THREE.Mesh(gemGeo, gemMat);
      gem.position.y = 2.6;
      gem.userData.landmarkId = lm.id;

      const beamMat = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: visited ? 0.1 : 0.22,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const beam = new THREE.Mesh(beamGeo, beamMat);

      // Floating name label
      const label = this._makeLabelSprite(lm.name, visited);
      label.position.y = 4.6;
      label.userData.landmarkId = lm.id;

      // Larger invisible hit volume for easy clicking / Quest trigger pointing
      const hitMesh = new THREE.Mesh(
        new THREE.CylinderGeometry(2.4, 2.4, 5.2, 8),
        new THREE.MeshBasicMaterial({ visible: false })
      );
      hitMesh.position.y = 2.6;
      hitMesh.userData.landmarkId = lm.id;

      holder.add(ring, gem, beam, label, hitMesh);
      this.group.add(holder);

      this.interactableMeshes.push(gem, hitMesh);
      this.beacons.push({ lm, holder, ring, ringMat, gem, gemMat, beam, beamMat, label });
    }
  }

  _makeLabelSprite(title, visited) {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 112;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = visited ? 'rgba(15, 118, 110, 0.92)' : 'rgba(25, 42, 68, 0.90)';
    ctx.beginPath();
    ctx.roundRect(8, 8, 496, 96, 24);
    ctx.fill();
    ctx.strokeStyle = visited ? '#5eead4' : '#ffd166';
    ctx.lineWidth = 5;
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 34px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(visited ? `✓ ${title}` : `★ ${title}`, 256, 68);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: true });
    const sprite = new THREE.Sprite(mat);
    sprite.scale.set(4.2, 0.92, 1);
    return sprite;
  }

  getLandmarkById(id) {
    return this.landmarks.find((l) => l.id === id) || null;
  }

  isVisited(id) {
    return this.visitedSet.has(id);
  }

  getVisitedCount() {
    return this.visitedSet.size;
  }

  markVisited(id, openCard = true) {
    const lm = this.getLandmarkById(id);
    if (!lm) return false;
    const isFirstTime = !this.visitedSet.has(id);
    if (isFirstTime) {
      this.visitedSet.add(id);
      this.progress.visited = Array.from(this.visitedSet);
      saveProgress(this.progress);
      this._refreshBeaconVisual(id);
    }
    if (this.onDiscover) this.onDiscover(lm, isFirstTime);
    if (openCard && this.onOpenCard) this.onOpenCard(lm);
    return isFirstTime;
  }

  _refreshBeaconVisual(id) {
    const b = this.beacons.find((item) => item.lm.id === id);
    if (!b) return;
    const col = 0x2ec4b6;
    b.ringMat.color.setHex(col);
    b.gemMat.color.setHex(col);
    b.gemMat.emissive.setHex(col);
    b.beamMat.color.setHex(col);
    b.beamMat.opacity = 0.1;

    // Update label texture
    const nextLabel = this._makeLabelSprite(b.lm.name, true);
    nextLabel.position.copy(b.label.position);
    nextLabel.userData.landmarkId = id;
    b.holder.remove(b.label);
    b.label.material.map?.dispose();
    b.label.material.dispose();
    b.holder.add(nextLabel);
    b.label = nextLabel;
  }

  /**
   * Checks proximity discovery & animates beacons smoothly.
   * Returns nearest landmark within interaction range (16m) for quick E / tap prompt.
   */
  update(dt, playerPos) {
    this.time += dt;
    let nearestInRange = null;
    let nearestDist = Infinity;

    for (let i = 0; i < this.beacons.length; i++) {
      const b = this.beacons[i];
      // Keep beacon snapped to real deck/terrain once core sector loads
      const surf = this.terrain.sampleWalkableSurface(b.lm.x, b.lm.z);
      if (!surf.isWater) {
        b.holder.position.y = surf.y;
        b.lm.y = surf.y;
      }

      b.gem.rotation.y += dt * 1.4;
      b.gem.position.y = 2.6 + Math.sin(this.time * 2.2 + i) * 0.28;
      const pulse = 1.0 + Math.sin(this.time * 2.6 + i) * 0.08;
      b.ring.scale.set(pulse, pulse, 1);

      if (playerPos) {
        const d = Math.hypot(playerPos.x - b.lm.x, playerPos.z - b.lm.z);
        // Hide label cleanly if standing right under the beacon so it never obstructs camera
        b.label.visible = d > 5.5 && d < 220;
        const labelScale = Math.min(1.5, Math.max(0.75, d / 24));
        b.label.scale.set(4.2 * labelScale, 0.92 * labelScale, 1);

        if (d < 15 && d < nearestDist) {
          nearestDist = d;
          nearestInRange = b.lm;
        }
        // Auto-stamp when walking right up to an unvisited landmark (within 10m)
        if (d < 10.5 && !this.visitedSet.has(b.lm.id)) {
          this.markVisited(b.lm.id, false);
        }
      }
    }

    return nearestInRange;
  }
}
