import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { WORLD_CONFIG } from '../config.js';
import { BuildingFactory } from './BuildingFactory.js';

/**
 * Streams Arendal's 9x9 spatial sectors (each 700m x 700m, covering full 3,000m radius)
 * seamlessly around the player:
 * - Loads Core Sector (4, 4) — Pollen, Tyholmen, Torvet, Trefoldighetskirken, Langbryggen — FIRST!
 * - Preloads neighboring sectors before the player crosses any border (zero holes, zero teleport reset).
 * - Keeps full terrain ring visible out to 3 km while loading/unloading detailed buildings, roads,
 *   bridges, piers, and instanced Sørlandet trees dynamically.
 */
export class SectorManager {
  constructor(scene, manifest, terrainEngine, textureFactory, qualityConfig) {
    this.scene = scene;
    this.manifest = manifest;
    this.terrain = terrainEngine;
    this.tex = textureFactory;
    this.quality = qualityConfig;
    this.buildingFactory = new BuildingFactory(textureFactory, terrainEngine);

    this.rootGroup = new THREE.Group();
    this.rootGroup.name = 'arendal_sectors';
    this.scene.add(this.rootGroup);

    // Terrain meshes live in a persistent ring around player so there are NEVER ground holes
    this.terrainMeshes = new Map();
    // Detail groups (buildings, roads, bridges, piers, trees) streamed dynamically
    this.detailGroups = new Map();
    this.sectorDataCache = new Map();
    this.inFlight = new Set();

    // Shared road paths from loaded sectors (for LivingCity simulated traffic & walkers)
    this.loadedRoadPaths = [];
    this.loadedFootPaths = [];

    this.currentSectorKey = null;
    this.onSectorChange = null;
  }

  applyQuality(qualityConfig) {
    this.quality = qualityConfig;
    // Trigger refresh on next update
    this.currentSectorKey = null;
  }

  /**
   * Loads the core Pollen–Tyholmen sector first, plus immediate surrounding terrain ring
   * so startup is super fast and visually complete on frame 1!
   */
  async loadInitialCore() {
    const [csx, csz] = this.manifest.coreSector || [4, 4];
    // Build terrain ring immediately (pure local memory, ~12ms!)
    this._ensureTerrainRing(csx, csz);
    // Load & build core sector (4,4) synchronously before entering game
    await this._loadAndBuildDetail(csx, csz, true);
    this.currentSectorKey = `${csx}_${csz}`;
    // Preload immediate neighbors asynchronously right after frame 1
    this._updateDetailRing(csx, csz);
  }

  /**
   * Preloads target sector before map fast-travel so player never lands in unloaded geometry.
   */
  async ensureLoadedAt(x, z) {
    const { sx, sz } = this.terrain.getSectorCoords(x, z);
    this._ensureTerrainRing(sx, sz);
    await this._loadAndBuildDetail(sx, sz, this._isCoreNear(sx, sz));
    this._updateDetailRing(sx, sz);
  }

  update(playerPos) {
    const { sx, sz } = this.terrain.getSectorCoords(playerPos.x, playerPos.z);
    const key = `${sx}_${sz}`;

    // Proactive preloading: check if player is within 180m of any neighboring sector border
    const sectorMinX = -this.terrain.worldHalf + sx * this.terrain.sectorSize;
    const sectorMinZ = -this.terrain.worldHalf + sz * this.terrain.sectorSize;
    const localX = playerPos.x - sectorMinX;
    const localZ = playerPos.z - sectorMinZ;

    if (localX < 180 && sx > 0) this._loadAndBuildDetail(sx - 1, sz, this._isCoreNear(sx - 1, sz));
    if (localX > this.terrain.sectorSize - 180 && sx < this.terrain.sectorCount - 1) {
      this._loadAndBuildDetail(sx + 1, sz, this._isCoreNear(sx + 1, sz));
    }
    if (localZ < 180 && sz > 0) this._loadAndBuildDetail(sx, sz - 1, this._isCoreNear(sx, sz - 1));
    if (localZ > this.terrain.sectorSize - 180 && sz < this.terrain.sectorCount - 1) {
      this._loadAndBuildDetail(sx, sz + 1, this._isCoreNear(sx, sz + 1));
    }

    if (key !== this.currentSectorKey) {
      this.currentSectorKey = key;
      this._ensureTerrainRing(sx, sz);
      this._updateDetailRing(sx, sz);
      if (this.onSectorChange) {
        this.onSectorChange({ sx, sz, key, loadedCount: this.detailGroups.size });
      }
    }
  }

  _isCoreNear(sx, sz) {
    // Center sector (4,4) + immediate historic neighbors get rich facade detail
    return Math.abs(sx - 4) <= 1 && Math.abs(sz - 4) <= 1;
  }

  _ensureTerrainRing(centerSX, centerSZ) {
    const r = this.quality.horizonRingRadius || 4;
    const keep = new Set();

    for (let sx = Math.max(0, centerSX - r); sx <= Math.min(this.terrain.sectorCount - 1, centerSX + r); sx++) {
      for (let sz = Math.max(0, centerSZ - r); sz <= Math.min(this.terrain.sectorCount - 1, centerSZ + r); sz++) {
        const key = `${sx}_${sz}`;
        keep.add(key);
        if (!this.terrainMeshes.has(key)) {
          const mesh = this.terrain.buildSectorTerrainMesh(sx, sz, this.tex.terrainMaterial);
          this.rootGroup.add(mesh);
          this.terrainMeshes.set(key, mesh);
        }
      }
    }

    for (const [key, mesh] of this.terrainMeshes.entries()) {
      if (!keep.has(key)) {
        this.rootGroup.remove(mesh);
        mesh.geometry.dispose();
        this.terrainMeshes.delete(key);
      }
    }
  }

  _updateDetailRing(centerSX, centerSZ) {
    const r = this.quality.activeSectorRadius || 1;
    const keep = new Set();

    // Load closest sectors first
    const toLoad = [];
    for (let sx = Math.max(0, centerSX - r); sx <= Math.min(this.terrain.sectorCount - 1, centerSX + r); sx++) {
      for (let sz = Math.max(0, centerSZ - r); sz <= Math.min(this.terrain.sectorCount - 1, centerSZ + r); sz++) {
        const key = `${sx}_${sz}`;
        keep.add(key);
        if (!this.detailGroups.has(key)) {
          toLoad.push({ sx, sz, d: Math.hypot(sx - centerSX, sz - centerSZ) });
        }
      }
    }

    toLoad.sort((a, b) => a.d - b.d);
    for (const item of toLoad) {
      this._loadAndBuildDetail(item.sx, item.sz, this._isCoreNear(item.sx, item.sz));
    }

    // Unload far sectors beyond r + 1 (hysteresis prevents thrashing on border walks!)
    for (const [key, group] of this.detailGroups.entries()) {
      const [sx, sz] = key.split('_').map(Number);
      if (Math.abs(sx - centerSX) > r + 1 || Math.abs(sz - centerSZ) > r + 1) {
        this._disposeGroup(group);
        this.rootGroup.remove(group);
        this.detailGroups.delete(key);
        this.terrain.clearSectorPhysics(key);
      }
    }
  }

  async _loadAndBuildDetail(sx, sz, isCore) {
    const key = `${sx}_${sz}`;
    if (this.detailGroups.has(key) || this.inFlight.has(key)) return;
    this.inFlight.add(key);

    try {
      let data = this.sectorDataCache.get(key);
      if (!data) {
        const resp = await fetch(`${WORLD_CONFIG.dataBaseUrl}/sectors/s_${key}.json`);
        if (!resp.ok) {
          this.inFlight.delete(key);
          return;
        }
        data = await resp.json();
        this.sectorDataCache.set(key, data);
      }

      // Guard if already created while fetching
      if (this.detailGroups.has(key)) {
        this.inFlight.delete(key);
        return;
      }

      const sectorGroup = new THREE.Group();
      sectorGroup.name = `sector_detail_${key}`;

      const walkableDecks = [];
      const surfaceZones = [];

      // 1. Piers & Quays (built FIRST so Pollen & Langbryggen decks register walkable heights!)
      this._buildPiersAndQuays(data, sectorGroup, walkableDecks, isCore);

      // 2. Roads, Cobblestone Streets, Pedestrian Squares, and Passable Bridges
      this._buildRoadsAndBridges(data, sectorGroup, walkableDecks, surfaceZones, isCore);

      // 3. Buildings (from real OSM footprints + Kartverket DOM measured roof heights)
      const { group: bGroup, colliders } = this.buildingFactory.buildSectorBuildings(data, isCore);
      sectorGroup.add(bGroup);

      // 4. Instanced Sørlandet Trees & Coastal Pines
      this._buildSectorTrees(data, sectorGroup, colliders);

      // Register physics for this sector
      this.terrain.setSectorPhysics(key, colliders, walkableDecks, surfaceZones);

      this.rootGroup.add(sectorGroup);
      this.detailGroups.set(key, sectorGroup);
    } catch (err) {
      console.warn(`Sector ${key} load error:`, err);
    } finally {
      this.inFlight.delete(key);
    }
  }

  _buildPiersAndQuays(data, sectorGroup, walkableDecks, isCore) {
    const piers = data.piers || [];
    const pierGeoms = [];
    const quayGeoms = [];

    // Also add iconic handcrafted Pollen & Langbryggen wooden bryggepromenade apron in core (4,4)
    if (data.sx === 4 && data.sz === 4) {
      // Pollen inner harbor boardwalk decks matching verified real OSM & Kartverket DTM coastline!
      const pollenDecks = [
        { ax: -112, az: 52, bx: -62, bz: 48, w: 7.5, y: 1.45, surface: 'wood' },   // North Pollen brygge (spawn!)
        { ax: -62, az: 48, bx: -38, bz: 118, w: 6.5, y: 1.45, surface: 'wood' },   // East Pollen brygge
        { ax: -112, az: 52, bx: -128, bz: 160, w: 6.5, y: 1.38, surface: 'wood' }, // West Pollen quay toward Tyholmen
        { ax: -38, az: 118, bx: -24, bz: 175, w: 6.5, y: 1.42, surface: 'wood' },  // Pollen -> Langbryggen corner
        { ax: -24, az: 175, bx: 145, bz: 176, w: 6.8, y: 1.48, surface: 'wood' },  // Langbryggen west
        { ax: 145, az: 176, bx: 265, bz: 158, w: 6.8, y: 1.48, surface: 'wood' },  // Langbryggen east
      ];

      for (const d of pollenDecks) {
        const segGeo = this._makeRibbonBox(d.ax, d.y, d.az, d.bx, d.y, d.bz, d.w, 1.5);
        if (segGeo) pierGeoms.push(segGeo);
        // Granite curb lip along pier edge
        walkableDecks.push({
          type: 'segment',
          ax: d.ax,
          az: d.az,
          ay: d.y,
          bx: d.bx,
          bz: d.bz,
          by: d.y,
          halfWidthSq: (d.w * 0.5 + 0.6) ** 2,
          minX: Math.min(d.ax, d.bx) - d.w,
          maxX: Math.max(d.ax, d.bx) + d.w,
          minZ: Math.min(d.az, d.bz) - d.w,
          maxZ: Math.max(d.az, d.bz) + d.w,
          surface: 'wood',
        });
      }
    }

    for (let i = 0; i < piers.length; i++) {
      const pier = piers[i];
      const pts = pier.p;
      if (!pts || pts.length < 2) continue;
      const w = pier.k === 'quay' ? 4.8 : 3.2;
      const deckY = 1.05;

      for (let j = 0; j < pts.length - 1; j++) {
        const a = pts[j];
        const b = pts[j + 1];
        const segLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (segLen < 0.8) continue;

        const ga = Math.max(deckY, this.terrain.getTerrainHeight(a[0], a[1]) + 0.12);
        const gb = Math.max(deckY, this.terrain.getTerrainHeight(b[0], b[1]) + 0.12);
        const y0 = Math.min(ga, 2.2);
        const y1 = Math.min(gb, 2.2);

        const g = this._makeRibbonBox(a[0], y0, a[1], b[0], y1, b[1], w, 1.35);
        if (g) {
          if (pier.k === 'quay') quayGeoms.push(g);
          else pierGeoms.push(g);
        }

        walkableDecks.push({
          type: 'segment',
          ax: a[0],
          az: a[1],
          ay: y0,
          bx: b[0],
          bz: b[1],
          by: y1,
          halfWidthSq: (w * 0.5 + 0.5) ** 2,
          minX: Math.min(a[0], b[0]) - w,
          maxX: Math.max(a[0], b[0]) + w,
          minZ: Math.min(a[1], b[1]) - w,
          maxZ: Math.max(a[1], b[1]) + w,
          surface: pier.k === 'quay' ? 'granite' : 'wood',
        });
      }
    }

    if (pierGeoms.length > 0) {
      const m = mergeGeometries(pierGeoms, false);
      pierGeoms.forEach((g) => g.dispose());
      if (m) {
        const mesh = new THREE.Mesh(m, this.tex.surfaces.woodPier);
        mesh.receiveShadow = true;
        mesh.castShadow = isCore;
        sectorGroup.add(mesh);
      }
    }
    if (quayGeoms.length > 0) {
      const m = mergeGeometries(quayGeoms, false);
      quayGeoms.forEach((g) => g.dispose());
      if (m) {
        const mesh = new THREE.Mesh(m, this.tex.surfaces.granite);
        mesh.receiveShadow = true;
        sectorGroup.add(mesh);
      }
    }
  }

  _buildRoadsAndBridges(data, sectorGroup, walkableDecks, surfaceZones, isCore) {
    const roads = data.roads || [];
    const asphaltGeoms = [];
    const cobbleGeoms = [];
    const bridgeGeoms = [];
    const railGeoms = [];

    for (let i = 0; i < roads.length; i++) {
      const road = roads[i];
      const pts = road.p;
      if (!pts || pts.length < 2) continue;

      const isBridge = Boolean(road.br);
      const isCobble =
        road.s === 'cobblestone' ||
        road.s === 'paving_stones' ||
        road.s === 'sett' ||
        (isCore && (road.k === 'pedestrian' || road.k === 'living_street'));
      const width = Math.min(road.w || 4.8, isCore ? 9.5 : 8.5);

      // Save road polyline for simulated cars & pedestrians
      if (isCore && !isBridge && pts.length >= 2) {
        if (['primary', 'secondary', 'tertiary', 'residential', 'unclassified'].includes(road.k)) {
          if (this.loadedRoadPaths.length < 180) this.loadedRoadPaths.push(pts);
        } else if (['pedestrian', 'footway', 'living_street', 'path'].includes(road.k)) {
          if (this.loadedFootPaths.length < 220) this.loadedFootPaths.push(pts);
        }
      }

      // Compute bridge endpoint heights smoothly above water so bridges are 100% passable!
      const startH = this.terrain.getTerrainHeight(pts[0][0], pts[0][1]);
      const endH = this.terrain.getTerrainHeight(pts[pts.length - 1][0], pts[pts.length - 1][1]);
      const bridgeMinY = Math.max(2.2, Math.min(startH, endH) + 0.5);

      for (let j = 0; j < pts.length - 1; j++) {
        const a = pts[j];
        const b = pts[j + 1];
        const segLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (segLen < 0.6) continue;

        let ya = this.terrain.getTerrainHeight(a[0], a[1]);
        let yb = this.terrain.getTerrainHeight(b[0], b[1]);

        if (isBridge) {
          const t0 = j / (pts.length - 1);
          const t1 = (j + 1) / (pts.length - 1);
          // Smooth arch connecting real terrain ends across water/channel
          const arch0 = Math.sin(t0 * Math.PI) * 1.4;
          const arch1 = Math.sin(t1 * Math.PI) * 1.4;
          const base0 = Math.max(0.8, startH) * (1 - t0) + Math.max(0.8, endH) * t0;
          const base1 = Math.max(0.8, startH) * (1 - t1) + Math.max(0.8, endH) * t1;
          ya = Math.max(ya + 0.35, base0 + arch0, bridgeMinY * 0.65);
          yb = Math.max(yb + 0.35, base1 + arch1, bridgeMinY * 0.65);

          const deckGeo = this._makeRibbonBox(a[0], ya, a[1], b[0], yb, b[1], width, 0.55);
          if (deckGeo) bridgeGeoms.push(deckGeo);

          // Side railings on bridges
          const dx = (b[0] - a[0]) / segLen;
          const dz = (b[1] - a[1]) / segLen;
          const px = -dz * (width * 0.48);
          const pz = dx * (width * 0.48);
          const rL = this._makeRibbonBox(a[0] + px, ya + 0.95, a[1] + pz, b[0] + px, yb + 0.95, b[1] + pz, 0.14, 0.95);
          const rR = this._makeRibbonBox(a[0] - px, ya + 0.95, a[1] - pz, b[0] - px, yb + 0.95, b[1] - pz, 0.14, 0.95);
          if (rL) railGeoms.push(rL);
          if (rR) railGeoms.push(rR);

          // Register passable walkable bridge deck!
          walkableDecks.push({
            type: 'segment',
            ax: a[0],
            az: a[1],
            ay: ya,
            bx: b[0],
            bz: b[1],
            by: yb,
            halfWidthSq: (width * 0.5 + 0.6) ** 2,
            minX: Math.min(a[0], b[0]) - width,
            maxX: Math.max(a[0], b[0]) + width,
            minZ: Math.min(a[1], b[1]) - width,
            maxZ: Math.max(a[1], b[1]) + width,
            surface: 'asphalt',
          });
        } else {
          // Skip submerged underwater road artifacts unless elevated
          if (ya < -0.1 && yb < -0.1) continue;
          const lift = isCobble ? 0.14 : 0.11;
          const ribbon = this._makeFlatRibbon(a[0], Math.max(0.25, ya) + lift, a[1], b[0], Math.max(0.25, yb) + lift, b[1], width);
          if (ribbon) {
            if (isCobble) cobbleGeoms.push(ribbon);
            else asphaltGeoms.push(ribbon);
          }
          if (isCore && j % 2 === 0) {
            surfaceZones.push({
              minX: Math.min(a[0], b[0]) - width * 0.5,
              maxX: Math.max(a[0], b[0]) + width * 0.5,
              minZ: Math.min(a[1], b[1]) - width * 0.5,
              maxZ: Math.max(a[1], b[1]) + width * 0.5,
              surface: isCobble ? 'cobble' : 'asphalt',
            });
          }
        }
      }
    }

    const emit = (geoms, mat, cast = false) => {
      if (!geoms.length) return;
      const merged = mergeGeometries(geoms, false);
      geoms.forEach((g) => g.dispose());
      if (merged) {
        const mesh = new THREE.Mesh(merged, mat);
        mesh.receiveShadow = true;
        mesh.castShadow = cast;
        sectorGroup.add(mesh);
      }
    };

    emit(asphaltGeoms, this.tex.surfaces.asphalt, false);
    emit(cobbleGeoms, this.tex.surfaces.cobble, false);
    emit(bridgeGeoms, this.tex.surfaces.bridgeDeck, isCore);
    emit(railGeoms, this.tex.surfaces.bridgeRail, false);
  }

  _buildSectorTrees(data, sectorGroup, colliders) {
    const maxTrees = this.quality.maxTreesPerSector || 90;
    const spots = [];

    // 1. Real OSM mapped trees
    const osmTrees = data.trees || [];
    for (let i = 0; i < osmTrees.length && spots.length < maxTrees; i++) {
      const [tx, tz] = osmTrees[i];
      const h = this.terrain.getTerrainHeight(tx, tz);
      if (h > 0.6) spots.push([tx, h, tz, 0.85 + ((i * 19) % 45) / 100]);
    }

    // 2. Seed coastal pines & summer deciduous trees inside OSM parks/forests & dry hillsides
    const secMinX = -this.terrain.worldHalf + data.sx * this.terrain.sectorSize;
    const secMinZ = -this.terrain.worldHalf + data.sz * this.terrain.sectorSize;
    let seed = (data.sx + 1) * 73856093 ^ (data.sz + 1) * 19349663;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    const attempts = maxTrees * 2;
    for (let k = 0; k < attempts && spots.length < maxTrees; k++) {
      const tx = secMinX + rand() * this.terrain.sectorSize;
      const tz = secMinZ + rand() * this.terrain.sectorSize;
      if (Math.hypot(tx, tz) > WORLD_CONFIG.playableRadius + 100) continue;
      // Keep town core streets/Pollen open; lush trees on hillsides (Fløyheia, Tromøy, Hisøy, parks)
      const h = this.terrain.getTerrainHeight(tx, tz);
      if (h < 2.2) continue;
      if (Math.hypot(tx, tz) < 340 && h < 12.0) continue;

      // Skip inside building footprints
      let hit = false;
      for (let b = 0; b < colliders.length; b++) {
        const c = colliders[b];
        if (tx >= c.minX - 2.5 && tx <= c.maxX + 2.5 && tz >= c.minZ - 2.5 && tz <= c.maxZ + 2.5) {
          hit = true;
          break;
        }
      }
      if (!hit) {
        spots.push([tx, h, tz, 0.8 + rand() * 0.75]);
      }
    }

    if (spots.length === 0) return;

    const trunkGeo = new THREE.CylinderGeometry(0.18, 0.28, 2.2, 5);
    trunkGeo.translate(0, 1.1, 0);
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x7c5838, roughness: 0.9 });

    const crownGeo = new THREE.IcosahedronGeometry(1.9, 1);
    crownGeo.scale(1.0, 1.25, 1.0);
    crownGeo.translate(0, 3.6, 0);
    // White base color so InstancedMesh instanceColor is NOT multiplied dark!
    const crownMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.82, metalness: 0.0 });

    const trunkInst = new THREE.InstancedMesh(trunkGeo, trunkMat, spots.length);
    const crownInst = new THREE.InstancedMesh(crownGeo, crownMat, spots.length);
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();

    for (let i = 0; i < spots.length; i++) {
      const [x, y, z, s] = spots[i];
      // Keep immediate Pollen spawn sightline clear of trees
      if (Math.hypot(x + 75.7, z - 50.1) < 12) {
        dummy.scale.set(0, 0, 0);
        dummy.updateMatrix();
        trunkInst.setMatrixAt(i, dummy.matrix);
        crownInst.setMatrixAt(i, dummy.matrix);
        continue;
      }
      dummy.position.set(x, y - 0.15, z);
      dummy.rotation.set(0, (i * 2.17) % (Math.PI * 2), 0);
      dummy.scale.set(s, s * (0.9 + (i % 3) * 0.15), s);
      dummy.updateMatrix();
      trunkInst.setMatrixAt(i, dummy.matrix);
      crownInst.setMatrixAt(i, dummy.matrix);

      // Vibrant sunlit summer Nordic foliage palette (birch green, pine green, sunlit olive)
      const shade = i % 3 === 0 ? 0x4ca64c : i % 3 === 1 ? 0x6abf59 : 0x559e48;
      color.setHex(shade);
      crownInst.setColorAt(i, color);
    }
    trunkInst.instanceMatrix.needsUpdate = true;
    crownInst.instanceMatrix.needsUpdate = true;
    if (crownInst.instanceColor) crownInst.instanceColor.needsUpdate = true;
    sectorGroup.add(trunkInst, crownInst);
  }

  _makeFlatRibbon(ax, ay, az, bx, by, bz, width) {
    const dx = bx - ax;
    const dz = bz - az;
    const len = Math.hypot(dx, dz);
    if (len < 0.05) return null;
    const hw = width * 0.5;
    const px = (-dz / len) * hw;
    const pz = (dx / len) * hw;

    const positions = new Float32Array([
      ax - px, ay, az - pz,
      ax + px, ay, az + pz,
      bx + px, by, bz + pz,
      ax - px, ay, az - pz,
      bx + px, by, bz + pz,
      bx - px, by, bz - pz,
    ]);
    const normals = new Float32Array([
      0, 1, 0, 0, 1, 0, 0, 1, 0,
      0, 1, 0, 0, 1, 0, 0, 1, 0,
    ]);
    const vLen = len / Math.max(3.5, width);
    const uvs = new Float32Array([
      0, 0, 1, 0, 1, vLen,
      0, 0, 1, vLen, 0, vLen,
    ]);

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    return geom;
  }

  _makeRibbonBox(ax, ay, az, bx, by, bz, width, thickness) {
    const dx = bx - ax;
    const dz = bz - az;
    const len = Math.hypot(dx, dz);
    if (len < 0.05) return null;
    const hw = width * 0.5;
    const px = (-dz / len) * hw;
    const pz = (dx / len) * hw;

    const aL = [ax - px, ay, az - pz];
    const aR = [ax + px, ay, az + pz];
    const bR = [bx + px, by, bz + pz];
    const bL = [bx - px, by, bz - pz];

    const aLb = [ax - px, ay - thickness, az - pz];
    const aRb = [ax + px, ay - thickness, az + pz];
    const bRb = [bx + px, by - thickness, bz + pz];
    const bLb = [bx - px, by - thickness, bz - pz];

    const pos = [];
    const uvs = [];
    const vLen = len / 4.0;
    const pushQuad = (p0, p1, p2, p3, uMax, vMax) => {
      pos.push(
        p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], p2[0], p2[1], p2[2],
        p0[0], p0[1], p0[2], p2[0], p2[1], p2[2], p3[0], p3[1], p3[2]
      );
      uvs.push(0, 0, uMax, 0, uMax, vMax, 0, 0, uMax, vMax, 0, vMax);
    };

    // Top deck + both vertical sides
    pushQuad(aL, aR, bR, bL, 1, vLen);
    pushQuad(aLb, aL, bL, bLb, 1, vLen);
    pushQuad(aR, aRb, bRb, bR, 1, vLen);

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geom.computeVertexNormals();
    return geom;
  }

  _disposeGroup(group) {
    group.traverse((obj) => {
      if (obj.isMesh && obj.geometry) {
        obj.geometry.dispose();
      }
    });
  }
}
