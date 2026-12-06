import * as THREE from 'three';
import { WORLD_CONFIG } from '../config.js';

/**
 * Continuous Kartverket DTM Terrain Engine + Walkable Decks (Bridges & Piers) + Building Colliders.
 *
 * Guarantees ZERO holes or seams across sector borders because every sector terrain mesh
 * samples the exact same 505x505 Int16 DTM grid with shared border vertices and identical
 * triangle diagonal splits.
 */
export class TerrainEngine {
  constructor(manifest, dtmBuffer) {
    this.manifest = manifest;
    this.gridN = manifest.gridN || WORLD_CONFIG.gridN;
    this.worldHalf = manifest.worldHalf || WORLD_CONFIG.worldHalf;
    this.sectorCount = manifest.sectorCount || WORLD_CONFIG.sectorCount;
    this.sectorSize = manifest.sectorSize || WORLD_CONFIG.sectorSize;
    this.cellsPerSector = manifest.cellsPerSector || WORLD_CONFIG.cellsPerSector;
    this.heightScale = manifest.heightScale || WORLD_CONFIG.heightScale;

    this.heights = new Int16Array(dtmBuffer);
    this.cellSize = (this.worldHalf * 2) / (this.gridN - 1);

    // Spatial hash of building colliders by sector key
    this.buildingCollidersBySector = new Map();
    // Walkable decks (bridges, wooden piers, Pollen quays) by sector key
    this.walkableDecksBySector = new Map();
    // Surface zones for audio footstep feedback (wood/cobble/asphalt)
    this.surfaceZonesBySector = new Map();
    this.waterLevel = WORLD_CONFIG.waterLevelBase;
  }

  getHeightAtGrid(ix, iz) {
    const cx = Math.max(0, Math.min(this.gridN - 1, ix));
    const cz = Math.max(0, Math.min(this.gridN - 1, iz));
    return this.heights[cz * this.gridN + cx] / this.heightScale;
  }

  /**
   * Exact barycentric interpolation matching the Three.js terrain mesh triangle split,
   * so player feet, roads, and teleport markers never float or sink.
   */
  getTerrainHeight(x, z) {
    const gx = (x + this.worldHalf) / this.cellSize;
    const gz = (z + this.worldHalf) / this.cellSize;
    const ix = Math.max(0, Math.min(this.gridN - 2, Math.floor(gx)));
    const iz = Math.max(0, Math.min(this.gridN - 2, Math.floor(gz)));
    const fx = Math.max(0, Math.min(1, gx - ix));
    const fz = Math.max(0, Math.min(1, gz - iz));

    const h00 = this.getHeightAtGrid(ix, iz);
    const h10 = this.getHeightAtGrid(ix + 1, iz);
    const h01 = this.getHeightAtGrid(ix, iz + 1);
    const h11 = this.getHeightAtGrid(ix + 1, iz + 1);

    // Diagonal from (0,1) to (1,0) matches our sector index buffer
    if (fx + fz <= 1) {
      return h00 + fx * (h10 - h00) + fz * (h01 - h00);
    }
    return h11 + (1 - fx) * (h01 - h11) + (1 - fz) * (h10 - h11);
  }

  getTerrainNormal(x, z) {
    const e = 1.5;
    const hL = this.getTerrainHeight(x - e, z);
    const hR = this.getTerrainHeight(x + e, z);
    const hD = this.getTerrainHeight(x, z - e);
    const hU = this.getTerrainHeight(x, z + e);
    return new THREE.Vector3(hL - hR, 2 * e, hD - hU).normalize();
  }

  getSectorCoords(x, z) {
    const sx = Math.floor((x + this.worldHalf) / this.sectorSize);
    const sz = Math.floor((z + this.worldHalf) / this.sectorSize);
    return {
      sx: Math.max(0, Math.min(this.sectorCount - 1, sx)),
      sz: Math.max(0, Math.min(this.sectorCount - 1, sz)),
    };
  }

  setSectorPhysics(sectorKey, buildingColliders, walkableDecks, surfaceZones = []) {
    this.buildingCollidersBySector.set(sectorKey, buildingColliders);
    this.walkableDecksBySector.set(sectorKey, walkableDecks);
    this.surfaceZonesBySector.set(sectorKey, surfaceZones);
  }

  clearSectorPhysics(sectorKey) {
    this.buildingCollidersBySector.delete(sectorKey);
    this.walkableDecksBySector.delete(sectorKey);
    this.surfaceZonesBySector.delete(sectorKey);
  }

  /**
   * Returns { y, onDeck, surface, isWater, walkable } at (x, z).
   * Bridges and piers override submerged terrain cleanly so player can cross bridges
   * and walk out onto Pollen & Langbryggen wooden piers without falling into the sea.
   */
  sampleWalkableSurface(x, z, referenceY = null) {
    const terrainY = this.getTerrainHeight(x, z);
    let bestDeckY = -Infinity;
    let bestSurface = null;

    const { sx, sz } = this.getSectorCoords(x, z);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const key = `${sx + dx}_${sz + dz}`;
        const decks = this.walkableDecksBySector.get(key);
        if (!decks) continue;
        for (let i = 0; i < decks.length; i++) {
          const d = decks[i];
          if (x < d.minX || x > d.maxX || z < d.minZ || z > d.maxZ) continue;
          const h = this._sampleDeck(d, x, z);
          if (h !== null && h > bestDeckY) {
            // If referenceY is provided and there's a bridge way above/below, still prefer reasonable deck
            if (referenceY === null || Math.abs(h - referenceY) < 4.8 || h >= terrainY - 0.5) {
              bestDeckY = h;
              bestSurface = d.surface || 'wood';
            }
          }
        }
      }
    }

    if (bestDeckY > -Infinity && bestDeckY >= terrainY - 0.25) {
      return {
        y: bestDeckY,
        onDeck: true,
        surface: bestSurface || 'wood',
        isWater: false,
        walkable: true,
      };
    }

    const isWater = terrainY <= this.waterLevel + 0.08;
    let surface = isWater ? 'water' : terrainY < 3.2 ? 'rock' : 'grass';

    // Check road/square surface type for footsteps
    if (!isWater) {
      const zones = this.surfaceZonesBySector.get(`${sx}_${sz}`);
      if (zones) {
        for (let i = 0; i < zones.length; i++) {
          const z0 = zones[i];
          if (x >= z0.minX && x <= z0.maxX && z >= z0.minZ && z <= z0.maxZ) {
            surface = z0.surface;
            break;
          }
        }
      }
    }

    return {
      y: terrainY,
      onDeck: false,
      surface,
      isWater,
      walkable: !isWater,
    };
  }

  _sampleDeck(deck, x, z) {
    if (deck.type === 'segment') {
      const ax = deck.ax;
      const az = deck.az;
      const bx = deck.bx;
      const bz = deck.bz;
      const abx = bx - ax;
      const abz = bz - az;
      const lenSq = abx * abx + abz * abz;
      if (lenSq < 0.0001) return null;
      const t = ((x - ax) * abx + (z - az) * abz) / lenSq;
      if (t < -0.05 || t > 1.05) return null;
      const ct = Math.max(0, Math.min(1, t));
      const px = ax + abx * ct;
      const pz = az + abz * ct;
      const distSq = (x - px) * (x - px) + (z - pz) * (z - pz);
      if (distSq <= deck.halfWidthSq) {
        return deck.ay + (deck.by - deck.ay) * ct;
      }
      return null;
    }
    if (deck.type === 'rect') {
      return deck.y;
    }
    return null;
  }

  /**
   * Resolves horizontal circle collision against all buildings in neighboring sectors.
   * Returns adjusted { x, z, hitBuilding }.
   */
  resolveBuildingCollision(x, z, radius = WORLD_CONFIG.playerRadius) {
    let outX = x;
    let outZ = z;
    let hitBuilding = false;
    const { sx, sz } = this.getSectorCoords(x, z);

    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const list = this.buildingCollidersBySector.get(`${sx + dx}_${sz + dz}`);
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const b = list[i];
          if (outX + radius < b.minX || outX - radius > b.maxX || outZ + radius < b.minZ || outZ - radius > b.maxZ) {
            continue;
          }
          // Check polygon edge push-out
          const res = this._pushOutPolygon(outX, outZ, radius, b.pts);
          if (res.collided) {
            outX = res.x;
            outZ = res.z;
            hitBuilding = true;
          }
        }
      }
    }
    return { x: outX, z: outZ, hitBuilding };
  }

  /**
   * Checks if a 2D point (x, z) is inside any building footprint (with margin).
   */
  isInsideBuilding(x, z, margin = 0.25) {
    const { sx, sz } = this.getSectorCoords(x, z);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const list = this.buildingCollidersBySector.get(`${sx + dx}_${sz + dz}`);
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const b = list[i];
          if (x + margin < b.minX || x - margin > b.maxX || z + margin < b.minZ || z - margin > b.maxZ) {
            continue;
          }
          if (this._pointInPoly(x, z, b.pts)) return true;
          if (margin > 0 && this._distToPolySq(x, z, b.pts) < margin * margin) return true;
        }
      }
    }
    return false;
  }

  /**
   * 3D line-of-sight check against buildings for third-person camera pull-in and teleport ray blocking.
   * Returns fraction t in [0..1] of first hit, or null if clear.
   */
  raycastBuildings(start, end) {
    const minX = Math.min(start.x, end.x) - 1;
    const maxX = Math.max(start.x, end.x) + 1;
    const minZ = Math.min(start.z, end.z) - 1;
    const maxZ = Math.max(start.z, end.z) + 1;

    const s0 = this.getSectorCoords(minX, minZ);
    const s1 = this.getSectorCoords(maxX, maxZ);
    let bestT = null;

    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const dz = end.z - start.z;

    for (let sx = s0.sx; sx <= s1.sx; sx++) {
      for (let sz = s0.sz; sz <= s1.sz; sz++) {
        const list = this.buildingCollidersBySector.get(`${sx}_${sz}`);
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const b = list[i];
          if (maxX < b.minX || minX > b.maxX || maxZ < b.minZ || minZ > b.maxZ) continue;
          const pts = b.pts;
          const n = pts.length;
          for (let j = 0; j < n; j++) {
            const p1 = pts[j];
            const p2 = pts[(j + 1) % n];
            const t = this._segIntersect2D(start.x, start.z, dx, dz, p1[0], p1[1], p2[0] - p1[0], p2[1] - p1[1]);
            if (t !== null && (bestT === null || t < bestT)) {
              const hitY = start.y + dy * t;
              if (hitY >= b.minY - 0.5 && hitY <= b.maxY + 0.5) {
                bestT = t;
              }
            }
          }
        }
      }
    }
    return bestT;
  }

  _segIntersect2D(px, pz, rx, rz, qx, qz, sx, sz) {
    const denom = rx * sz - rz * sx;
    if (Math.abs(denom) < 1e-7) return null;
    const qpx = qx - px;
    const qpz = qz - pz;
    const t = (qpx * sz - qpz * sx) / denom;
    const u = (qpx * rz - qpz * rx) / denom;
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return t;
    return null;
  }

  _pointInPoly(px, pz, pts) {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const xi = pts[i][0];
      const zi = pts[i][1];
      const xj = pts[j][0];
      const zj = pts[j][1];
      if (zi > pz !== zj > pz && px < ((xj - xi) * (pz - zi)) / (zj - zi + 1e-9) + xi) {
        inside = !inside;
      }
    }
    return inside;
  }

  _distToPolySq(px, pz, pts) {
    let minD = Infinity;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      const abx = b[0] - a[0];
      const abz = b[1] - a[1];
      const lenSq = abx * abx + abz * abz;
      const t = lenSq > 1e-6 ? Math.max(0, Math.min(1, ((px - a[0]) * abx + (pz - a[1]) * abz) / lenSq)) : 0;
      const cx = a[0] + abx * t;
      const cz = a[1] + abz * t;
      const d = (px - cx) * (px - cx) + (pz - cz) * (pz - cz);
      if (d < minD) minD = d;
    }
    return minD;
  }

  _pushOutPolygon(px, pz, radius, pts) {
    const inside = this._pointInPoly(px, pz, pts);
    let minDistSq = Infinity;
    let closestX = px;
    let closestZ = pz;

    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      const abx = b[0] - a[0];
      const abz = b[1] - a[1];
      const lenSq = abx * abx + abz * abz;
      const t = lenSq > 1e-6 ? Math.max(0, Math.min(1, ((px - a[0]) * abx + (pz - a[1]) * abz) / lenSq)) : 0;
      const cx = a[0] + abx * t;
      const cz = a[1] + abz * t;
      const dSq = (px - cx) * (px - cx) + (pz - cz) * (pz - cz);
      if (dSq < minDistSq) {
        minDistSq = dSq;
        closestX = cx;
        closestZ = cz;
      }
    }

    if (!inside && minDistSq >= radius * radius) {
      return { collided: false, x: px, z: pz };
    }

    const dist = Math.sqrt(minDistSq);
    if (inside) {
      // Push outward past nearest edge
      const nx = dist > 1e-5 ? (closestX - px) / dist : 1;
      const nz = dist > 1e-5 ? (closestZ - pz) / dist : 0;
      return {
        collided: true,
        x: closestX + nx * (radius + 0.04),
        z: closestZ + nz * (radius + 0.04),
      };
    }

    const nx = dist > 1e-5 ? (px - closestX) / dist : 1;
    const nz = dist > 1e-5 ? (pz - closestZ) / dist : 0;
    return {
      collided: true,
      x: closestX + nx * (radius + 0.01),
      z: closestZ + nz * (radius + 0.01),
    };
  }

  /**
   * Builds a seamless 700m x 700m terrain mesh for sector (sx, sz)
   * sharing exact border vertices with neighboring sectors.
   */
  buildSectorTerrainMesh(sx, sz, material) {
    const N = this.cellsPerSector;
    const vertsPerSide = N + 1;
    const vertCount = vertsPerSide * vertsPerSide;

    const positions = new Float32Array(vertCount * 3);
    const colors = new Float32Array(vertCount * 3);
    const uvs = new Float32Array(vertCount * 2);

    const startIX = sx * N;
    const startIZ = sz * N;
    const colTmp = new THREE.Color();

    let vi = 0;
    let ui = 0;
    for (let lz = 0; lz <= N; lz++) {
      const iz = startIZ + lz;
      const wz = -this.worldHalf + iz * this.cellSize;
      for (let lx = 0; lx <= N; lx++) {
        const ix = startIX + lx;
        const wx = -this.worldHalf + ix * this.cellSize;
        const h = this.getHeightAtGrid(ix, iz);

        positions[vi] = wx;
        positions[vi + 1] = h;
        positions[vi + 2] = wz;

        // Compute local slope for warm Sørlandet granite svaberg vs lush summer hillside grass
        const hR = this.getHeightAtGrid(ix + 1, iz);
        const hL = this.getHeightAtGrid(ix - 1, iz);
        const hD = this.getHeightAtGrid(ix, iz + 1);
        const hU = this.getHeightAtGrid(ix, iz - 1);
        const slope = Math.hypot((hR - hL) / (2 * this.cellSize), (hD - hU) / (2 * this.cellSize));
        const distCenter = Math.hypot(wx, wz);

        if (h < -0.05) {
          // Seabed sand/rock
          colTmp.setRGB(0.24, 0.44, 0.50);
        } else if (h < 1.8) {
          // Shoreline warm Sørlandet coastal granite (svaberg) & quay apron
          const t = h / 1.8;
          colTmp.setRGB(0.67 + 0.06 * t, 0.65 + 0.05 * t, 0.60 + 0.03 * t);
        } else if (slope > 0.36) {
          // Steep granite rock face (Fløyheia / coastal cliffs)
          colTmp.setRGB(0.58, 0.56, 0.53);
        } else if (distCenter < 560 && h < 18) {
          // Historic town core (Pollen / Tyholmen / Torvet): warm paved/stone courtyard undertone
          colTmp.setRGB(0.73, 0.71, 0.65);
        } else {
          // Lush summer grass & hillside greenery
          const altT = Math.min(1, Math.max(0, (h - 2) / 55));
          colTmp.setRGB(0.37 - 0.08 * altT, 0.58 - 0.07 * altT, 0.30 - 0.04 * altT);
        }

        // Subtle warm/cool coastal variation
        const n = Math.sin(wx * 0.035) * Math.cos(wz * 0.035) * 0.03;
        colors[vi] = Math.min(1, Math.max(0, colTmp.r + n));
        colors[vi + 1] = Math.min(1, Math.max(0, colTmp.g + n));
        colors[vi + 2] = Math.min(1, Math.max(0, colTmp.b + n * 0.5));

        uvs[ui] = wx * 0.05;
        uvs[ui + 1] = wz * 0.05;
        vi += 3;
        ui += 2;
      }
    }

    const indices = new Uint32Array(N * N * 6);
    let ii = 0;
    for (let lz = 0; lz < N; lz++) {
      for (let lx = 0; lx < N; lx++) {
        const a = lz * vertsPerSide + lx;
        const b = a + 1;
        const c = a + vertsPerSide;
        const d = c + 1;
        // Exact triangle diagonal (b <-> c) matching getTerrainHeight()
        indices[ii++] = a;
        indices[ii++] = c;
        indices[ii++] = b;
        indices[ii++] = b;
        indices[ii++] = c;
        indices[ii++] = d;
      }
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geom.setIndex(new THREE.BufferAttribute(indices, 1));
    geom.computeVertexNormals();

    const mesh = new THREE.Mesh(geom, material);
    mesh.receiveShadow = true;
    mesh.name = `terrain_${sx}_${sz}`;
    return mesh;
  }
}
