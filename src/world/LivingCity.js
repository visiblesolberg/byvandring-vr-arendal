import * as THREE from 'three';
import { llToXZ, WORLD_CONFIG } from '../config.js';

/**
 * Living Arendal Harbor & Streets:
 * Explicitly separates:
 *  1) SIMULATED city life (pedestrians, cyclists, summer cars, wooden Sørlandet boats, gliding seagulls)
 *  2) LIVE REAL-TIME ENTUR LAYER (optional toggleable real buses & passenger ferries from Entur GraphQL)
 */
export class LivingCity {
  constructor(scene, terrainEngine, sectorManager, qualityConfig) {
    this.scene = scene;
    this.terrain = terrainEngine;
    this.sectors = sectorManager;
    this.quality = qualityConfig;

    this.simGroup = new THREE.Group();
    this.simGroup.name = 'simulated_city_life';
    this.scene.add(this.simGroup);

    this.enturGroup = new THREE.Group();
    this.enturGroup.name = 'live_entur_vehicles';
    this.scene.add(this.enturGroup);

    this.pedestrians = [];
    this.cars = [];
    this.boats = [];
    this.seagulls = [];
    this.enturMarkers = new Map();
    this.enturVisible = true;
    this.time = 0;

    this._buildSimulatedLife();
  }

  applyQuality(qualityConfig) {
    this.quality = qualityConfig;
    // Adjust visible counts dynamically for Quest 2 72 Hz vs Desktop
    this.pedestrians.forEach((p, idx) => {
      p.mesh.visible = idx < qualityConfig.maxPedestrians;
    });
    this.cars.forEach((c, idx) => {
      c.mesh.visible = idx < qualityConfig.maxCars;
    });
    this.boats.forEach((b, idx) => {
      b.mesh.visible = idx < qualityConfig.maxBoats;
    });
    this.seagulls.forEach((g, idx) => {
      g.mesh.visible = idx < qualityConfig.maxSeagulls;
    });
  }

  setEnturVisible(visible) {
    this.enturVisible = visible;
    this.enturGroup.visible = visible;
  }

  _buildSimulatedLife() {
    this._createBoats();
    this._createSeagulls();
    this._createPedestrians();
    this._createCars();
    this.applyQuality(this.quality);
  }

  _createBoats() {
    const hullColors = [0xfbf9f4, 0x26547c, 0xc94c38, 0xf2b705, 0x2a7f62, 0xf4eee1];
    const cabinMat = new THREE.MeshStandardMaterial({ color: 0xfefcf7, roughness: 0.55 });
    const deckMat = new THREE.MeshStandardMaterial({ color: 0xb6814e, roughness: 0.8 });
    const sailMat = new THREE.MeshStandardMaterial({ color: 0xfffdf8, roughness: 0.7, side: THREE.DoubleSide });

    const makeBoatMesh = (idx, isSailboat) => {
      const g = new THREE.Group();
      const hullMat = new THREE.MeshStandardMaterial({
        color: hullColors[idx % hullColors.length],
        roughness: 0.45,
        metalness: 0.08,
      });

      const hull = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.9, 6.2), hullMat);
      hull.position.y = 0.28;
      // Tapered bow
      const bow = new THREE.Mesh(new THREE.ConeGeometry(1.55, 2.2, 4), hullMat);
      bow.rotation.x = Math.PI / 2;
      bow.rotation.y = Math.PI / 4;
      bow.scale.set(1.0, 1.0, 0.42);
      bow.position.set(0, 0.28, 4.15);

      const deck = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.14, 5.4), deckMat);
      deck.position.y = 0.75;

      const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.5, 1.05, 2.2), cabinMat);
      cabin.position.set(0, 1.25, -0.4);
      g.add(hull, bow, deck, cabin);

      if (isSailboat) {
        const mast = new THREE.Mesh(
          new THREE.CylinderGeometry(0.06, 0.08, 9.2, 6),
          new THREE.MeshStandardMaterial({ color: 0xd8dde2, metalness: 0.4 })
        );
        mast.position.set(0, 5.2, 0.4);
        const sail = new THREE.Mesh(new THREE.BufferGeometry(), sailMat);
        sail.geometry.setAttribute(
          'position',
          new THREE.Float32BufferAttribute([0, 1.8, 0.3, 0, 9.4, 0.3, 0, 1.9, -2.9], 3)
        );
        sail.geometry.computeVertexNormals();
        g.add(mast, sail);
      }
      return g;
    };

    // 1. Moored boats gently bobbing inside real Pollen inner harbor & along Langbryggen
    const pollenSpots = [
      [-95, 76, 0.3], [-78, 80, 0.1], [-62, 92, -0.4], [-98, 108, 1.4],
      [-72, 118, -0.2], [-86, 142, 0.5], [-66, 158, -0.3], [-108, 155, 1.1],
      [15, 205, 0.1], [65, 208, -0.1], [125, 205, -0.15], [190, 195, -0.2],
    ];
    pollenSpots.forEach(([bx, bz, rot], idx) => {
      const mesh = makeBoatMesh(idx, idx % 3 === 0);
      mesh.position.set(bx, 0, bz);
      mesh.rotation.y = rot;
      this.simGroup.add(mesh);
      this.boats.push({
        mesh,
        mode: 'moored',
        baseX: bx,
        baseZ: bz,
        baseRot: rot,
        phase: idx * 1.17,
      });
    });

    // 2. Cruising boats gliding smoothly across Byfjorden & Tromøysund (south of Pollen & Langbryggen)
    const cruisePaths = [
      { cx: 10, cz: 330, rx: 145, rz: 55, speed: 0.085, dir: 1 },
      { cx: 210, cz: 310, rx: 175, rz: 65, speed: 0.068, dir: -1 },
      { cx: -60, cz: 460, rx: 195, rz: 70, speed: 0.055, dir: 1 },
      { cx: 380, cz: 260, rx: 210, rz: 75, speed: 0.06, dir: -1 },
      { cx: 140, cz: 480, rx: 220, rz: 80, speed: 0.05, dir: 1 },
      { cx: -180, cz: 580, rx: 210, rz: 85, speed: 0.052, dir: -1 },
    ];
    for (let i = 0; i < 14; i++) {
      const cp = cruisePaths[i % cruisePaths.length];
      const mesh = makeBoatMesh(i + 2, i % 2 === 0);
      this.simGroup.add(mesh);
      this.boats.push({
        mesh,
        mode: 'cruise',
        cx: cp.cx,
        cz: cp.cz,
        rx: cp.rx * (0.85 + (i % 3) * 0.12),
        rz: cp.rz * (0.85 + (i % 3) * 0.12),
        speed: cp.speed * (0.85 + (i % 4) * 0.1) * cp.dir,
        angle: (i / 14) * Math.PI * 2,
        phase: i * 0.9,
      });
    }
  }

  _createSeagulls() {
    const bodyGeo = new THREE.ConeGeometry(0.14, 0.65, 5);
    bodyGeo.rotateX(Math.PI / 2);
    const wingGeo = new THREE.BoxGeometry(0.85, 0.04, 0.24);
    const whiteMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const tipMat = new THREE.MeshBasicMaterial({ color: 0x3b4854 });

    for (let i = 0; i < 16; i++) {
      const g = new THREE.Group();
      const body = new THREE.Mesh(bodyGeo, whiteMat);
      const wingL = new THREE.Mesh(wingGeo, whiteMat);
      wingL.position.x = -0.42;
      const wingR = new THREE.Mesh(wingGeo, whiteMat);
      wingR.position.x = 0.42;
      const tail = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.03, 0.18), tipMat);
      tail.position.z = -0.35;
      g.add(body, wingL, wingR, tail);
      this.simGroup.add(g);

      this.seagulls.push({
        mesh: g,
        wingL,
        wingR,
        cx: (i % 4 - 1.5) * 95,
        cz: (Math.floor(i / 4) - 1.5) * 85,
        radius: 36 + (i % 5) * 18,
        height: 22 + (i % 6) * 6.5,
        speed: 0.22 + (i % 4) * 0.055,
        angle: i * 1.1,
        flapSpeed: 5.5 + (i % 3) * 1.1,
      });
    }
  }

  _createPedestrians() {
    // Curated scenic stroll routes along verified real Pollen, Langbryggen, Tyholmen, and Torvet
    const routes = [
      // Pollen quay promenade -> Langbryggen
      [[-110, 52], [-76, 50], [-52, 72], [-38, 120], [-24, 174], [60, 176], [145, 174]],
      // Pollen -> Tyholmen -> Gamle Rådhus loop
      [[-112, 54], [-126, 110], [-136, 168], [-152, 226], [-198, 275], [-248, 326]],
      // Pollen -> Kanalplassen -> Torvet
      [[-78, 48], [-110, 12], [-138, -32], [-164, -76], [-172, -106]],
      // Langbryggen inner walk
      [[-10, 175], [75, 176], [155, 174], [245, 160]],
    ];

    const shirtColors = [0xe63946, 0x2a9d8f, 0xf4a261, 0x457b9d, 0xf2cc8f, 0x7b5ea7, 0x3a86ff, 0xe76f51];
    const pantsColors = [0x264653, 0x3b4d61, 0x4f5d75, 0x7c6a55];
    const skinMat = new THREE.MeshLambertMaterial({ color: 0xf2c6a0 });

    const headGeo = new THREE.SphereGeometry(0.18, 8, 8);
    const torsoGeo = new THREE.BoxGeometry(0.42, 0.58, 0.24);
    const legGeo = new THREE.BoxGeometry(0.14, 0.56, 0.16);
    const armGeo = new THREE.BoxGeometry(0.12, 0.48, 0.14);

    for (let i = 0; i < 48; i++) {
      const g = new THREE.Group();
      const shirtMat = new THREE.MeshLambertMaterial({ color: shirtColors[i % shirtColors.length] });
      const pantsMat = new THREE.MeshLambertMaterial({ color: pantsColors[i % pantsColors.length] });

      const head = new THREE.Mesh(headGeo, skinMat);
      head.position.y = 1.52;
      const torso = new THREE.Mesh(torsoGeo, shirtMat);
      torso.position.y = 1.04;
      const legL = new THREE.Mesh(legGeo, pantsMat);
      legL.position.set(-0.1, 0.45, 0);
      const legR = new THREE.Mesh(legGeo, pantsMat);
      legR.position.set(0.1, 0.45, 0);
      const armL = new THREE.Mesh(armGeo, shirtMat);
      armL.position.set(-0.28, 1.04, 0);
      const armR = new THREE.Mesh(armGeo, shirtMat);
      armR.position.set(0.28, 1.04, 0);

      // Every 7th person is a cyclist on a bright summer bike!
      const isCyclist = i % 7 === 0;
      if (isCyclist) {
        const frame = new THREE.Mesh(
          new THREE.BoxGeometry(0.12, 0.35, 1.3),
          new THREE.MeshLambertMaterial({ color: 0xffd166 })
        );
        frame.position.set(0, 0.52, 0);
        const wheelGeo = new THREE.TorusGeometry(0.28, 0.05, 6, 12);
        wheelGeo.rotateY(Math.PI / 2);
        const wMat = new THREE.MeshLambertMaterial({ color: 0x22262b });
        const wF = new THREE.Mesh(wheelGeo, wMat);
        wF.position.set(0, 0.28, 0.52);
        const wB = new THREE.Mesh(wheelGeo, wMat);
        wB.position.set(0, 0.28, -0.52);
        g.add(frame, wF, wB);
      }

      g.add(head, torso, legL, legR, armL, armR);
      this.simGroup.add(g);

      const route = routes[i % routes.length];
      this.pedestrians.push({
        mesh: g,
        legL,
        legR,
        armL,
        armR,
        route,
        t: (i * 0.137) % 1,
        dir: i % 2 === 0 ? 1 : -1,
        speed: isCyclist ? 0.016 : 0.0055 + (i % 5) * 0.0009,
        lateralOffset: ((i % 5) - 2) * 0.65,
        phase: i * 1.3,
        isCyclist,
      });
    }
  }

  _createCars() {
    const carColors = [0xe63946, 0x2b7cb3, 0xf4f1ea, 0x3b4856, 0xf2b705, 0x2a9d8f, 0xd97b48];
    const cabinMat = new THREE.MeshStandardMaterial({ color: 0x2f4858, roughness: 0.25, metalness: 0.3 });
    const wheelMat = new THREE.MeshLambertMaterial({ color: 0x1c2026 });

    const bodyGeo = new THREE.BoxGeometry(1.75, 0.72, 4.1);
    const topGeo = new THREE.BoxGeometry(1.48, 0.58, 2.05);
    const wheelGeo = new THREE.CylinderGeometry(0.32, 0.32, 0.24, 8);
    wheelGeo.rotateZ(Math.PI / 2);

    // Fallback road routes around Arendal sentrum (replaced/enriched dynamically by real loaded OSM roads!)
    const defaultCarRoutes = [
      [[-240, -140], [-140, -135], [-40, -110], [80, -115], [220, -135], [340, -140]],
      [[340, -140], [220, -135], [80, -115], [-40, -110], [-140, -135], [-240, -140]],
      [[-260, -60], [-210, -15], [-160, 40], [-125, 110], [-95, 170]],
    ];

    for (let i = 0; i < 22; i++) {
      const g = new THREE.Group();
      const bodyMat = new THREE.MeshStandardMaterial({
        color: carColors[i % carColors.length],
        roughness: 0.42,
        metalness: 0.2,
      });
      const body = new THREE.Mesh(bodyGeo, bodyMat);
      body.position.y = 0.62;
      const top = new THREE.Mesh(topGeo, cabinMat);
      top.position.set(0, 1.22, -0.15);
      g.add(body, top);

      for (const wx of [-0.85, 0.85]) {
        for (const wz of [-1.2, 1.2]) {
          const w = new THREE.Mesh(wheelGeo, wheelMat);
          w.position.set(wx, 0.32, wz);
          g.add(w);
        }
      }
      this.simGroup.add(g);

      this.cars.push({
        mesh: g,
        route: defaultCarRoutes[i % defaultCarRoutes.length],
        useOsmRoute: false,
        t: (i * 0.19) % 1,
        speed: 0.014 + (i % 5) * 0.003,
      });
    }
  }

  /**
   * Updates real-time Entur buses & passenger ferries on the dedicated live layer.
   */
  updateEnturVehicles(vehicles) {
    const activeIds = new Set();

    for (const v of vehicles) {
      if (!v || !v.location) continue;
      const { x, z } = llToXZ(v.location.latitude, v.location.longitude);
      if (Math.hypot(x, z) > WORLD_CONFIG.playableRadius) continue;

      const id = v.vehicleId || `${v.mode}_${v.line?.publicCode}_${Math.round(x)}`;
      activeIds.add(id);

      const isWater = v.mode === 'WATER' || v.mode === 'FERRY';
      const surf = this.terrain.sampleWalkableSurface(x, z);
      const targetY = isWater ? this.terrain.waterLevel + 0.1 : Math.max(0.4, surf.y);
      const bearingRad = ((v.bearing || 0) * Math.PI) / 180;

      let rec = this.enturMarkers.get(id);
      if (!rec) {
        const group = this._makeEnturVehicleMesh(isWater, v.line?.publicCode || (isWater ? 'FERGE' : 'BUSS'));
        group.position.set(x, targetY, z);
        group.rotation.y = Math.PI - bearingRad;
        this.enturGroup.add(group);
        rec = {
          group,
          targetPos: new THREE.Vector3(x, targetY, z),
          targetRot: Math.PI - bearingRad,
          meta: v,
        };
        this.enturMarkers.set(id, rec);
      } else {
        rec.targetPos.set(x, targetY, z);
        rec.targetRot = Math.PI - bearingRad;
        rec.meta = v;
      }
    }

    // Remove stale vehicles no longer reported by Entur
    for (const [id, rec] of this.enturMarkers.entries()) {
      if (!activeIds.has(id)) {
        this.enturGroup.remove(rec.group);
        this.enturMarkers.delete(id);
      }
    }
  }

  _makeEnturVehicleMesh(isWater, code) {
    const g = new THREE.Group();

    if (isWater) {
      // Glowing real-time Arendal passenger ferry marker (distinct cyan-emerald live look!)
      const hull = new THREE.Mesh(
        new THREE.BoxGeometry(4.2, 1.5, 11.5),
        new THREE.MeshStandardMaterial({ color: 0x0ea5e9, roughness: 0.35, metalness: 0.2 })
      );
      hull.position.y = 0.85;
      const cabin = new THREE.Mesh(
        new THREE.BoxGeometry(3.5, 2.0, 6.8),
        new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.4 })
      );
      cabin.position.set(0, 2.4, -0.5);
      g.add(hull, cabin);
    } else {
      // Glowing real-time AKT Agder bus
      const body = new THREE.Mesh(
        new THREE.BoxGeometry(2.5, 2.7, 10.2),
        new THREE.MeshStandardMaterial({ color: 0x00a896, roughness: 0.38, metalness: 0.15 })
      );
      body.position.y = 1.65;
      const stripe = new THREE.Mesh(
        new THREE.BoxGeometry(2.58, 0.38, 10.3),
        new THREE.MeshBasicMaterial({ color: 0xffe066 })
      );
      stripe.position.y = 1.1;
      g.add(body, stripe);
    }

    // Floating crisp route badge sprite (`SANNTID · <route>`)
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 84;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = isWater ? '#0369a1' : '#0f766e';
    ctx.beginPath();
    ctx.roundRect(6, 6, 244, 72, 18);
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 26px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(`${isWater ? '⛴' : '🚌'} ${code}`, 128, 40);
    ctx.font = '600 18px system-ui, sans-serif';
    ctx.fillStyle = '#bae6fd';
    ctx.fillText('SANNTID · ENTUR', 128, 65);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true }));
    sprite.scale.set(6.4, 2.1, 1);
    sprite.position.y = isWater ? 5.8 : 5.2;
    g.add(sprite);

    return g;
  }

  _samplePolyline(pts, t) {
    const n = pts.length;
    if (n < 2) return { x: 0, z: 0, angle: 0 };
    const scaled = Math.max(0, Math.min(1, t)) * (n - 1);
    const idx = Math.min(n - 2, Math.floor(scaled));
    const frac = scaled - idx;
    const a = pts[idx];
    const b = pts[idx + 1];
    const x = a[0] + (b[0] - a[0]) * frac;
    const z = a[1] + (b[1] - a[1]) * frac;
    const angle = Math.atan2(b[0] - a[0], b[1] - a[1]);
    return { x, z, angle };
  }

  update(dt) {
    this.time += dt;

    // Assign real loaded OSM roads to simulated cars once core sector is ready
    if (this.sectors.loadedRoadPaths.length >= 6) {
      for (let i = 0; i < this.cars.length; i++) {
        const c = this.cars[i];
        if (!c.useOsmRoute) {
          const osmPath = this.sectors.loadedRoadPaths[i % this.sectors.loadedRoadPaths.length];
          if (osmPath && osmPath.length >= 2) {
            c.route = osmPath;
            c.useOsmRoute = true;
          }
        }
      }
    }

    // 1. Boats (bobbing in Pollen & cruising Byfjorden)
    const waterY = this.terrain.waterLevel;
    for (let i = 0; i < this.boats.length; i++) {
      const b = this.boats[i];
      if (!b.mesh.visible) continue;
      if (b.mode === 'moored') {
        b.mesh.position.y = waterY + Math.sin(this.time * 1.6 + b.phase) * 0.08;
        b.mesh.rotation.z = Math.sin(this.time * 1.3 + b.phase) * 0.045;
        b.mesh.rotation.x = Math.cos(this.time * 1.1 + b.phase) * 0.025;
      } else {
        b.angle += b.speed * dt;
        const x = b.cx + Math.cos(b.angle) * b.rx;
        const z = b.cz + Math.sin(b.angle) * b.rz;
        const dx = -Math.sin(b.angle) * b.rx * b.speed;
        const dz = Math.cos(b.angle) * b.rz * b.speed;
        b.mesh.position.set(x, waterY + Math.sin(this.time * 1.8 + b.phase) * 0.09, z);
        b.mesh.rotation.y = Math.atan2(dx, dz);
        b.mesh.rotation.z = Math.sin(this.time * 1.5 + b.phase) * 0.04;
      }
    }

    // 2. Seagulls circling warmly over Pollen & Tyholmen
    for (let i = 0; i < this.seagulls.length; i++) {
      const s = this.seagulls[i];
      if (!s.mesh.visible) continue;
      s.angle += s.speed * dt;
      const x = s.cx + Math.cos(s.angle) * s.radius;
      const z = s.cz + Math.sin(s.angle) * s.radius;
      const y = s.height + Math.sin(this.time * 0.9 + i) * 2.2;
      const dx = -Math.sin(s.angle) * s.radius;
      const dz = Math.cos(s.angle) * s.radius;
      s.mesh.position.set(x, y, z);
      s.mesh.rotation.y = Math.atan2(dx, dz);
      const flap = Math.sin(this.time * s.flapSpeed + i) * 0.42;
      s.wingL.rotation.z = flap;
      s.wingR.rotation.z = -flap;
    }

    // 3. Strolling pedestrians & cyclists
    for (let i = 0; i < this.pedestrians.length; i++) {
      const p = this.pedestrians[i];
      if (!p.mesh.visible) continue;
      p.t += p.speed * p.dir * dt;
      if (p.t >= 1) {
        p.t = 1;
        p.dir = -1;
      } else if (p.t <= 0) {
        p.t = 0;
        p.dir = 1;
      }
      const pos = this._samplePolyline(p.route, p.t);
      const perpX = Math.cos(pos.angle) * p.lateralOffset;
      const perpZ = -Math.sin(pos.angle) * p.lateralOffset;
      const wx = pos.x + perpX;
      const wz = pos.z + perpZ;
      const surf = this.terrain.sampleWalkableSurface(wx, wz);
      if (!surf.isWater) {
        p.mesh.position.set(wx, surf.y, wz);
        p.mesh.rotation.y = p.dir > 0 ? pos.angle : pos.angle + Math.PI;
        const swing = Math.sin(this.time * (p.isCyclist ? 8 : 5.5) + p.phase) * 0.45;
        p.legL.rotation.x = swing;
        p.legR.rotation.x = -swing;
        p.armL.rotation.x = -swing * 0.7;
        p.armR.rotation.x = swing * 0.7;
      }
    }

    // 4. Simulated summer cars on real OSM streets
    for (let i = 0; i < this.cars.length; i++) {
      const c = this.cars[i];
      if (!c.mesh.visible) continue;
      c.t = (c.t + c.speed * dt) % 1;
      const pos = this._samplePolyline(c.route, c.t);
      const surf = this.terrain.sampleWalkableSurface(pos.x, pos.z);
      if (!surf.isWater) {
        c.mesh.position.set(pos.x, surf.y + 0.05, pos.z);
        c.mesh.rotation.y = pos.angle;
      }
    }

    // 5. Smoothly interpolate live Entur buses & ferries
    for (const rec of this.enturMarkers.values()) {
      rec.group.position.lerp(rec.targetPos, Math.min(1, dt * 2.5));
    }
  }
}
