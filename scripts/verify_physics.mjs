import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { TerrainEngine } from '../src/world/TerrainEngine.js';
import { WORLD_CONFIG } from '../src/config.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(__dirname, '../public/data/arendal-v1');

const manifest = JSON.parse(fs.readFileSync(path.join(dataDir, 'manifest.json'), 'utf8'));
const dtmBuf = fs.readFileSync(path.join(dataDir, 'terrain-dtm-505.bin'));
const ab = dtmBuf.buffer.slice(dtmBuf.byteOffset, dtmBuf.byteOffset + dtmBuf.byteLength);

const terrain = new TerrainEngine(manifest, ab);

// Load core sector (4,4) + neighbor sectors (5,4), (3,4), (4,5) physics identically to SectorManager
function loadSectorPhysics(sx, sz) {
  const key = `${sx}_${sz}`;
  const data = JSON.parse(fs.readFileSync(path.join(dataDir, 'sectors', `s_${key}.json`), 'utf8'));
  const colliders = [];
  const decks = [];

  if (sx === 4 && sz === 4) {
    const pollenDecks = [
      { ax: -112, az: 52, bx: -62, bz: 48, w: 7.5, y: 1.45, surface: 'wood' },
      { ax: -62, az: 48, bx: -38, bz: 118, w: 6.5, y: 1.45, surface: 'wood' },
      { ax: -112, az: 52, bx: -128, bz: 160, w: 6.5, y: 1.38, surface: 'wood' },
      { ax: -38, az: 118, bx: -24, bz: 175, w: 6.5, y: 1.42, surface: 'wood' },
      { ax: -24, az: 175, bx: 145, bz: 176, w: 6.8, y: 1.48, surface: 'wood' },
      { ax: 145, az: 176, bx: 265, bz: 158, w: 6.8, y: 1.48, surface: 'wood' },
    ];
    for (const d of pollenDecks) {
      decks.push({
        type: 'segment',
        ax: d.ax, az: d.az, ay: d.y,
        bx: d.bx, bz: d.bz, by: d.y,
        halfWidthSq: (d.w * 0.5 + 0.6) ** 2,
        minX: Math.min(d.ax, d.bx) - d.w, maxX: Math.max(d.ax, d.bx) + d.w,
        minZ: Math.min(d.az, d.bz) - d.w, maxZ: Math.max(d.az, d.bz) + d.w,
        surface: 'wood',
      });
    }
  }

  for (const r of data.roads || []) {
    if (!r.br || !r.p || r.p.length < 2) continue;
    const pts = r.p;
    const w = r.w || 4.8;
    const startH = terrain.getTerrainHeight(pts[0][0], pts[0][1]);
    const endH = terrain.getTerrainHeight(pts[pts.length - 1][0], pts[pts.length - 1][1]);
    const bridgeMinY = Math.max(2.2, Math.min(startH, endH) + 0.5);
    for (let j = 0; j < pts.length - 1; j++) {
      const a = pts[j], b = pts[j + 1];
      const t0 = j / (pts.length - 1), t1 = (j + 1) / (pts.length - 1);
      const ya = Math.max(terrain.getTerrainHeight(a[0], a[1]) + 0.35, Math.max(0.8, startH) * (1 - t0) + Math.max(0.8, endH) * t0 + Math.sin(t0 * Math.PI) * 1.4, bridgeMinY * 0.65);
      const yb = Math.max(terrain.getTerrainHeight(b[0], b[1]) + 0.35, Math.max(0.8, startH) * (1 - t1) + Math.max(0.8, endH) * t1 + Math.sin(t1 * Math.PI) * 1.4, bridgeMinY * 0.65);
      decks.push({
        type: 'segment',
        ax: a[0], az: a[1], ay: ya,
        bx: b[0], bz: b[1], by: yb,
        halfWidthSq: (w * 0.5 + 0.6) ** 2,
        minX: Math.min(a[0], b[0]) - w, maxX: Math.max(a[0], b[0]) + w,
        minZ: Math.min(a[1], b[1]) - w, maxZ: Math.max(a[1], b[1]) + w,
        surface: 'asphalt',
      });
    }
  }

  for (const b of data.buildings || []) {
    const pts = b.p;
    if (!pts || pts.length < 3) continue;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const [px, pz] of pts) {
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (pz < minZ) minZ = pz;
      if (pz > maxZ) maxZ = pz;
    }
    const g = terrain.getTerrainHeight((minX + maxX) * 0.5, (minZ + maxZ) * 0.5);
    colliders.push({ id: b.id, pts, minX, maxX, minZ, maxZ, minY: g - 1.2, maxY: g + (b.h || 6) + (b.r || 0) });
  }

  terrain.setSectorPhysics(key, colliders, decks);
  return { colliders, decks, data };
}

const core = loadSectorPhysics(4, 4);
loadSectorPhysics(3, 4);
loadSectorPhysics(5, 4);
loadSectorPhysics(4, 5);
loadSectorPhysics(4, 3);

const results = {};

// 1. Check Spawn & Pollen -> Tyholmen & Pollen -> Torvet dry continuity
const sp = manifest.spawn;
const spSurf = terrain.sampleWalkableSurface(sp.x, sp.z);
results.check1_spawn = {
  x: sp.x, z: sp.z, y: +spSurf.y.toFixed(2),
  dry: !spSurf.isWater,
  surface: spSurf.surface,
  notInsideBuilding: !terrain.isInsideBuilding(sp.x, sp.z, 0.3),
};

// Walkable waypoints from Pollen -> Tyholmen and Pollen -> Torvet
const routeTyholmen = [[-75.7, 50.1], [-112, 52], [-125, 110], [-128, 160], [-154.3, 228.2]];
const routeTorvet = [[-75.7, 50.1], [-105, 25], [-135, -20], [-155, -65], [-167.7, -105.8]];
function testRouteDry(waypoints) {
  let drySteps = 0, totalSteps = 0;
  for (let i = 0; i < waypoints.length - 1; i++) {
    const [ax, az] = waypoints[i], [bx, bz] = waypoints[i + 1];
    for (let s = 0; s <= 10; s++) {
      const t = s / 10;
      const x = ax + (bx - ax) * t, z = az + (bz - az) * t;
      const surf = terrain.sampleWalkableSurface(x, z);
      totalSteps++;
      if (!surf.isWater) drySteps++;
    }
  }
  return { drySteps, totalSteps, pass: drySteps === totalSteps };
}
results.check1_routes = {
  pollenToTyholmen: testRouteDry(routeTyholmen),
  pollenToTorvet: testRouteDry(routeTorvet),
};

// 2. Check 3,000 m radius (6,000 m diameter) & 81 sectors covering full disk
const sectorFiles = fs.readdirSync(path.join(dataDir, 'sectors')).filter((f) => f.endsWith('.json'));
results.check2_radius = {
  playableRadiusMeters: WORLD_CONFIG.playableRadius,
  diameterMeters: WORLD_CONFIG.playableRadius * 2,
  worldSpanMeters: manifest.worldHalf * 2,
  warningRadiusMeters: WORLD_CONFIG.warningRadius,
  sectorFileCount: sectorFiles.length,
  pass: WORLD_CONFIG.playableRadius === 3000 && manifest.worldHalf * 2 >= 6000 && sectorFiles.length === 81,
};

// 3. Check building collision, bridge deck passability, and water/wall teleport rejection
const sampleBldg = core.colliders[0];
const bCx = (sampleBldg.minX + sampleBldg.maxX) * 0.5;
const bCz = (sampleBldg.minZ + sampleBldg.maxZ) * 0.5;
const pushed = terrain.resolveBuildingCollision(bCx, bCz, WORLD_CONFIG.playerRadius);
const rayHit = terrain.raycastBuildings(
  new THREE.Vector3(sampleBldg.minX - 6, sampleBldg.minY + 3, bCz),
  new THREE.Vector3(sampleBldg.maxX + 6, sampleBldg.minY + 3, bCz)
);
const waterCheck = terrain.sampleWalkableSurface(-85, 115); // middle of Pollen harbor basin
const bridgeDeck = core.decks.find((d) => d.surface === 'asphalt');
const bridgeMid = bridgeDeck
  ? terrain.sampleWalkableSurface((bridgeDeck.ax + bridgeDeck.bx) * 0.5, (bridgeDeck.az + bridgeDeck.bz) * 0.5)
  : null;

results.check3_physics = {
  buildingPushOutWorked: pushed.hitBuilding && !terrain.isInsideBuilding(pushed.x, pushed.z, 0.1),
  wallRaycastBlockedTeleport: rayHit !== null && rayHit > 0 && rayHit < 1,
  pollenHarborWaterRejected: waterCheck.isWater === true && waterCheck.walkable === false,
  bridgeDeckPassable: Boolean(bridgeMid && bridgeMid.onDeck && !bridgeMid.isWater),
  totalRealBridgesInDataset: manifest.stats.bridges,
};

// 4. Check zero terrain seams across sector boundaries (4,4) <-> (5,4) and (4,4) <-> (4,5)
const mat = new THREE.MeshBasicMaterial();
const m44 = terrain.buildSectorTerrainMesh(4, 4, mat);
const m54 = terrain.buildSectorTerrainMesh(5, 4, mat);
const m45 = terrain.buildSectorTerrainMesh(4, 5, mat);
const N = manifest.cellsPerSector;
const stride = N + 1;
let maxEdgeDiff = 0;
const pos44 = m44.geometry.attributes.position;
const pos54 = m54.geometry.attributes.position;
const pos45 = m45.geometry.attributes.position;
for (let i = 0; i <= N; i++) {
  // East edge of (4,4) vs West edge of (5,4)
  const yA = pos44.getY(i * stride + N);
  const yB = pos54.getY(i * stride + 0);
  maxEdgeDiff = Math.max(maxEdgeDiff, Math.abs(yA - yB));
  // South edge of (4,4) vs North edge of (4,5)
  const yC = pos44.getY(N * stride + i);
  const yD = pos45.getY(0 * stride + i);
  maxEdgeDiff = Math.max(maxEdgeDiff, Math.abs(yC - yD));
}
results.check4_seamlessTerrain = {
  maxBorderVertexDiffMeters: maxEdgeDiff,
  pass: maxEdgeDiff === 0,
};

console.log(JSON.stringify(results, null, 2));
const allPass =
  results.check1_spawn.dry &&
  results.check1_routes.pollenToTyholmen.pass &&
  results.check1_routes.pollenToTorvet.pass &&
  results.check2_radius.pass &&
  results.check3_physics.buildingPushOutWorked &&
  results.check3_physics.wallRaycastBlockedTeleport &&
  results.check3_physics.pollenHarborWaterRejected &&
  results.check3_physics.bridgeDeckPassable &&
  results.check4_seamlessTerrain.pass;

if (!allPass) {
  console.error('SOME CHECKS FAILED!');
  process.exit(1);
}
console.log('ALL PHYSICS & GEOMETRY CHECKS PASSED!');
