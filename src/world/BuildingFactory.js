import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/**
 * Generates stylized Sørlandet 3D architecture from real OSM footprints + Kartverket DOM heights.
 * - Core sectors (Pollen, Tyholmen, Torvet, Langbryggen): detailed facades with white window trim,
 *   shopfronts, pitched gabled/hipped roofs (measured from DOM), plus hero architectural details for
 *   Trefoldighetskirken & Arendal gamle rådhus.
 * - Outer sectors (up to 3 km radius): batched merged geometry per material for 72 Hz on Meta Quest 2.
 */
export class BuildingFactory {
  constructor(textureFactory, terrainEngine) {
    this.tex = textureFactory;
    this.terrain = terrainEngine;
  }

  /**
   * Builds all buildings in a sector as minimal-draw-call merged meshes + collision list.
   * Returns { group, colliders }.
   */
  buildSectorBuildings(sectorData, isCore) {
    const group = new THREE.Group();
    const colliders = [];

    const wallBuckets = new Map(); // Material -> BufferGeometry[]
    const roofBuckets = new Map(); // Material -> BufferGeometry[]

    const pushBucket = (map, mat, geom) => {
      let arr = map.get(mat);
      if (!arr) {
        arr = [];
        map.set(mat, arr);
      }
      arr.push(geom);
    };

    const buildings = sectorData.buildings || [];
    for (let i = 0; i < buildings.length; i++) {
      const b = buildings[i];
      const pts = b.p;
      if (!pts || pts.length < 3) continue;

      // Compute bbox & centroid
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      let cx = 0, cz = 0;
      for (let j = 0; j < pts.length; j++) {
        const px = pts[j][0];
        const pz = pts[j][1];
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (pz < minZ) minZ = pz;
        if (pz > maxZ) maxZ = pz;
        cx += px;
        cz += pz;
      }
      cx /= pts.length;
      cz /= pts.length;

      // Ground height from terrain (use min corner so foundation sits solidly on Arendal's hills!)
      let minGround = this.terrain.getTerrainHeight(cx, cz);
      let maxGround = minGround;
      for (let j = 0; j < pts.length; j++) {
        const gh = this.terrain.getTerrainHeight(pts[j][0], pts[j][1]);
        if (gh < minGround) minGround = gh;
        if (gh > maxGround) maxGround = gh;
      }
      const baseBottom = Math.max(-0.5, minGround - 1.2);
      const groundRef = Math.max(0.3, (minGround + maxGround) * 0.5);
      const eaveH = Math.max(3.2, b.h || 6.0);
      const eaveY = groundRef + eaveH;
      const ridgeH = Math.max(0, Math.min(6.0, b.r || 0));

      // Register collision polygon
      colliders.push({
        id: b.id,
        pts,
        minX,
        maxX,
        minZ,
        maxZ,
        minY: baseBottom,
        maxY: eaveY + ridgeH,
      });

      // Check for hero landmark buildings in core (Trefoldighetskirken & Gamle Rådhus)
      const lname = (b.n || '').toLowerCase();
      if (isCore && (lname.includes('trefoldighet') || (b.t === 'church' && Math.hypot(cx + 226, cz - 163) < 50))) {
        this._addTrefoldighetskirken(group, cx, groundRef, cz);
        continue;
      }
      if (isCore && (lname.includes('gamle') && lname.includes('rådhus') || Math.hypot(cx + 255, cz - 332) < 26)) {
        this._addGamleRadhus(group, pts, baseBottom, eaveY, cx, cz);
        continue;
      }

      // Wall extrusion geometry (lightweight custom walls + roof cap)
      const wallGeom = this._createWallGeometry(pts, baseBottom, eaveY, isCore);
      if (wallGeom) {
        const wMat = this.tex.pickFacadeMaterial(b, isCore);
        pushBucket(wallBuckets, wMat, wallGeom);
      }

      // Roof geometry (pitched gabled/hipped when DOM ridge measured or residential, else flat cap)
      const roofMat = this.tex.pickRoofMaterial(b);
      const roofGeom =
        ridgeH >= 0.8 && pts.length <= 12
          ? this._createPitchedRoofGeometry(pts, eaveY, ridgeH, b.rs || 'hipped')
          : this._createFlatRoofGeometry(pts, eaveY);
      if (roofGeom) {
        pushBucket(roofBuckets, roofMat, roofGeom);
      }
    }

    // Merge per material to keep draw calls tiny (essential for Quest 2 72 Hz!)
    for (const [mat, geoms] of wallBuckets.entries()) {
      const merged = mergeGeometries(geoms, false);
      for (const g of geoms) g.dispose();
      if (merged) {
        const mesh = new THREE.Mesh(merged, mat);
        mesh.castShadow = isCore;
        mesh.receiveShadow = true;
        group.add(mesh);
      }
    }
    for (const [mat, geoms] of roofBuckets.entries()) {
      const merged = mergeGeometries(geoms, false);
      for (const g of geoms) g.dispose();
      if (merged) {
        const mesh = new THREE.Mesh(merged, mat);
        mesh.castShadow = isCore;
        mesh.receiveShadow = true;
        group.add(mesh);
      }
    }

    // Add Pollen & Tyholmen street-level summer props in core sector (4,4)
    if (sectorData.sx === 4 && sectorData.sz === 4) {
      this._addCoreHarborProps(group);
    }

    return { group, colliders };
  }

  _createWallGeometry(pts, yBottom, yTop, isCore) {
    const n = pts.length;
    const h = yTop - yBottom;
    if (h < 0.5) return null;

    // 2 triangles per wall edge -> 6 vertices per edge (unshared normals for crisp architectural edges)
    const positions = new Float32Array(n * 6 * 3);
    const normals = new Float32Array(n * 6 * 3);
    const uvs = new Float32Array(n * 6 * 2);

    let pi = 0;
    let ni = 0;
    let ui = 0;
    const tileW = isCore ? 7.5 : 10.0;
    const tileH = isCore ? 6.4 : 8.0;

    for (let i = 0; i < n; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % n];
      const dx = b[0] - a[0];
      const dz = b[1] - a[1];
      const edgeLen = Math.hypot(dx, dz);
      if (edgeLen < 0.05) continue;

      // Outward normal for CCW polygon in XZ (note: Three.js +Z is South, so check winding)
      // Since our polygon was oriented with positive signed area (x1*z2 - x2*z1 > 0),
      // outward normal in (x, z) is (dz, -dx) / len -> wait: let's verify!
      // For square (0,0)->(1,0)->(1,1)->(0,1): x1*z2 - x2*z1 = +1 > 0.
      // Edge (0,0)->(1,0): dx=1, dz=0. Interior is +z, outward is -z = (0, -1) = (dz, -dx).
      // And in Three.js CCW front face facing outward (0,0,-1):
      // v0=(a.x, yBot, a.z), v1=(a.x, yTop, a.z), v2=(b.x, yTop, b.z) -> cross((0,h,0), (1,0,0)) = (0,0,-h) = outward!
      const nx = dz / edgeLen;
      const nz = -dx / edgeLen;
      const u1 = Math.max(0.5, Math.round((edgeLen / tileW) * 2) / 2);
      const v1 = Math.max(0.5, Math.round((h / tileH) * 2) / 2);

      // Tri 1: aBot, aTop, bTop
      positions[pi++] = a[0]; positions[pi++] = yBottom; positions[pi++] = a[1];
      positions[pi++] = a[0]; positions[pi++] = yTop;    positions[pi++] = a[1];
      positions[pi++] = b[0]; positions[pi++] = yTop;    positions[pi++] = b[1];

      // Tri 2: aBot, bTop, bBot
      positions[pi++] = a[0]; positions[pi++] = yBottom; positions[pi++] = a[1];
      positions[pi++] = b[0]; positions[pi++] = yTop;    positions[pi++] = b[1];
      positions[pi++] = b[0]; positions[pi++] = yBottom; positions[pi++] = b[1];

      for (let k = 0; k < 6; k++) {
        normals[ni++] = nx;
        normals[ni++] = 0;
        normals[ni++] = nz;
      }

      uvs[ui++] = 0;  uvs[ui++] = 0;
      uvs[ui++] = 0;  uvs[ui++] = v1;
      uvs[ui++] = u1; uvs[ui++] = v1;

      uvs[ui++] = 0;  uvs[ui++] = 0;
      uvs[ui++] = u1; uvs[ui++] = v1;
      uvs[ui++] = u1; uvs[ui++] = 0;
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions.subarray(0, pi), 3));
    geom.setAttribute('normal', new THREE.BufferAttribute(normals.subarray(0, ni), 3));
    geom.setAttribute('uv', new THREE.BufferAttribute(uvs.subarray(0, ui), 2));
    return geom;
  }

  _createPitchedRoofGeometry(pts, eaveY, ridgeH, roofShape) {
    // Compute centroid and dominant axis (for gabled ridge vs hipped apex)
    let cx = 0, cz = 0;
    for (let i = 0; i < pts.length; i++) {
      cx += pts[i][0];
      cz += pts[i][1];
    }
    cx /= pts.length;
    cz /= pts.length;

    // Slightly expand eaves outward by 0.28m for authentic Sørlandet timber roof overhang!
    const eaves = pts.map(([px, pz]) => {
      const vx = px - cx;
      const vz = pz - cz;
      const len = Math.hypot(vx, vz) || 1;
      return [px + (vx / len) * 0.28, pz + (vz / len) * 0.28];
    });

    // If nearly rectangular 4-corner footprint & gabled, create a crisp 2-point ridge spine!
    if (eaves.length === 4 && roofShape === 'gabled') {
      const d01 = Math.hypot(eaves[1][0] - eaves[0][0], eaves[1][1] - eaves[0][1]);
      const d12 = Math.hypot(eaves[2][0] - eaves[1][0], eaves[2][1] - eaves[1][1]);
      let p0, p1, p2, p3;
      if (d01 >= d12) {
        [p0, p1, p2, p3] = eaves;
      } else {
        [p0, p1, p2, p3] = [eaves[1], eaves[2], eaves[3], eaves[0]];
      }
      // Ridge runs parallel to long edges p0-p1 and p3-p2
      const rA = [(p0[0] + p3[0]) * 0.5, eaveY + ridgeH, (p0[1] + p3[1]) * 0.5];
      const rB = [(p1[0] + p2[0]) * 0.5, eaveY + ridgeH, (p1[1] + p2[1]) * 0.5];

      const v = [];
      const uvs = [];
      const pushTri = (a, b, c) => {
        v.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
        uvs.push(a[0] * 0.2, a[2] * 0.2, b[0] * 0.2, b[2] * 0.2, c[0] * 0.2, c[2] * 0.2);
      };
      const e0 = [p0[0], eaveY, p0[1]];
      const e1 = [p1[0], eaveY, p1[1]];
      const e2 = [p2[0], eaveY, p2[1]];
      const e3 = [p3[0], eaveY, p3[1]];

      // Two sloped roof planes + two gable end triangles (outward CCW)
      pushTri(e0, rA, rB);
      pushTri(e0, rB, e1);
      pushTri(e2, rB, rA);
      pushTri(e2, rA, e3);
      pushTri(e1, rB, e2);
      pushTri(e3, rA, e0);

      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
      geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
      geom.computeVertexNormals();
      return geom;
    }

    // Hipped pyramid/fan roof to centroid peak (works cleanly for arbitrary convex/near-convex footprints)
    const apex = [cx, eaveY + ridgeH, cz];
    const v = [];
    const uvs = [];
    for (let i = 0; i < eaves.length; i++) {
      const a = eaves[i];
      const b = eaves[(i + 1) % eaves.length];
      v.push(a[0], eaveY, a[1], apex[0], apex[1], apex[2], b[0], eaveY, b[1]);
      uvs.push(a[0] * 0.22, a[1] * 0.22, apex[0] * 0.22, apex[2] * 0.22, b[0] * 0.22, b[1] * 0.22);
    }
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
    geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geom.computeVertexNormals();
    return geom;
  }

  _createFlatRoofGeometry(pts, eaveY) {
    const shape = new THREE.Shape();
    shape.moveTo(pts[0][0], -pts[0][1]);
    for (let i = 1; i < pts.length; i++) {
      shape.lineTo(pts[i][0], -pts[i][1]);
    }
    shape.closePath();
    const geom = new THREE.ShapeGeometry(shape);
    geom.rotateX(-Math.PI / 2);
    geom.translate(0, eaveY + 0.05, 0);
    // Normalize UVs and ensure non-indexed so mergeGeometries succeeds cleanly
    const nonIdx = geom.index ? geom.toNonIndexed() : geom;
    if (geom.index) geom.dispose();
    const pos = nonIdx.attributes.position;
    const uvs = new Float32Array(pos.count * 2);
    for (let i = 0; i < pos.count; i++) {
      uvs[i * 2] = pos.getX(i) * 0.15;
      uvs[i * 2 + 1] = pos.getZ(i) * 0.15;
    }
    nonIdx.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    nonIdx.computeVertexNormals();
    return nonIdx;
  }

  /**
   * Hero landmark: Trefoldighetskirken (Arendal, 1888) — iconic red brick neo-gothic church
   * with its famous 87m slender dark slate/copper spire towering over Tyholmen & Pollen!
   */
  _addTrefoldighetskirken(group, cx, groundY, cz) {
    const church = new THREE.Group();
    church.position.set(cx, groundY - 0.8, cz);
    church.rotation.y = 0.42; // Aligned along Tyholmen ridge

    const brickMat = this.tex.surfaces.brick;
    const slateMat = this.tex.roofMaterials.darkSlate;
    const copperMat = this.tex.roofMaterials.copper;
    const trimMat = new THREE.MeshStandardMaterial({ color: 0xe7dfd1, roughness: 0.78 });
    const goldMat = new THREE.MeshStandardMaterial({ color: 0xf4c542, roughness: 0.3, metalness: 0.8 });

    // Granite base plinth
    const plinth = new THREE.Mesh(new THREE.BoxGeometry(20, 3.2, 34), this.tex.surfaces.granite);
    plinth.position.y = 1.6;
    plinth.castShadow = true;
    plinth.receiveShadow = true;
    church.add(plinth);

    // Main nave
    const nave = new THREE.Mesh(new THREE.BoxGeometry(17.5, 16, 30), brickMat);
    nave.position.y = 11.0;
    nave.castShadow = true;
    nave.receiveShadow = true;
    church.add(nave);

    // Transept cross wings
    const transept = new THREE.Mesh(new THREE.BoxGeometry(26, 15.5, 11.5), brickMat);
    transept.position.set(0, 10.75, 2);
    transept.castShadow = true;
    church.add(transept);

    // Steep pitched gothic roofs (triangular prism via CylinderGeometry(r, r, h, 3))
    const naveRoof = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 12.6, 31, 4), slateMat);
    naveRoof.rotation.set(Math.PI / 2, Math.PI / 4, 0);
    naveRoof.scale.set(1.0, 1.0, 0.72);
    naveRoof.position.set(0, 23.0, 0);
    naveRoof.castShadow = true;
    church.add(naveRoof);

    // Square brick bell tower
    const tower = new THREE.Mesh(new THREE.BoxGeometry(9.6, 38, 9.6), brickMat);
    tower.position.set(0, 22, -13.5);
    tower.castShadow = true;
    church.add(tower);

    // Clock faces on all 4 sides of the tower
    const clockGeo = new THREE.CircleGeometry(2.1, 20);
    const clockMat = new THREE.MeshStandardMaterial({ color: 0xfffdf5, roughness: 0.5 });
    const clockOffsets = [
      [0, 34, -18.35, Math.PI],
      [0, 34, -8.65, 0],
      [4.85, 34, -13.5, Math.PI / 2],
      [-4.85, 34, -13.5, -Math.PI / 2],
    ];
    for (const [ox, oy, oz, ry] of clockOffsets) {
      const c = new THREE.Mesh(clockGeo, clockMat);
      c.position.set(ox, oy, oz);
      c.rotation.y = ry;
      church.add(c);
    }

    // 4 Corner pinnacles around the spire base
    const pinGeo = new THREE.ConeGeometry(1.1, 7.5, 4);
    for (const sx of [-4.2, 4.2]) {
      for (const sz of [-17.7, -9.3]) {
        const pin = new THREE.Mesh(pinGeo, trimMat);
        pin.position.set(sx, 44.5, sz);
        church.add(pin);
      }
    }

    // Iconic slender 87m-tall octagonal copper/slate spire!
    const spire = new THREE.Mesh(new THREE.ConeGeometry(4.6, 44, 8), copperMat);
    spire.position.set(0, 62.5, -13.5);
    spire.castShadow = true;
    church.add(spire);

    // Golden spire cross at ~86m!
    const crossV = new THREE.Mesh(new THREE.BoxGeometry(0.45, 4.2, 0.45), goldMat);
    crossV.position.set(0, 86.2, -13.5);
    const crossH = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.45, 0.45), goldMat);
    crossH.position.set(0, 86.9, -13.5);
    church.add(crossV, crossH);

    group.add(church);
  }

  /**
   * Hero landmark: Arendal gamle rådhus (1815, Tyholmen) — stately white empire timber palace
   */
  _addGamleRadhus(group, pts, baseBottom, eaveY, cx, cz) {
    const radhus = new THREE.Group();
    const whiteTimber = this.tex.facadeMaterials[0];
    const wallGeom = this._createWallGeometry(pts, baseBottom, Math.max(eaveY, baseBottom + 13.5), true);
    if (wallGeom) {
      const mesh = new THREE.Mesh(wallGeom, whiteTimber);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      radhus.add(mesh);
    }
    const roofTop = Math.max(eaveY, baseBottom + 13.5);
    const roofGeom = this._createPitchedRoofGeometry(pts, roofTop, 3.8, 'hipped');
    if (roofGeom) {
      const roofMesh = new THREE.Mesh(roofGeom, this.tex.roofMaterials.darkSlate);
      roofMesh.castShadow = true;
      radhus.add(roofMesh);
    }
    // Classic empire rooftop lantern/cupola
    const cupolaMat = new THREE.MeshStandardMaterial({ color: 0xfbf9f3, roughness: 0.7 });
    const cupola = new THREE.Mesh(new THREE.CylinderGeometry(1.6, 1.8, 2.8, 8), cupolaMat);
    cupola.position.set(cx, roofTop + 4.4, cz);
    const dome = new THREE.Mesh(new THREE.SphereGeometry(1.7, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2), this.tex.roofMaterials.copper);
    dome.position.set(cx, roofTop + 5.7, cz);
    radhus.add(cupola, dome);

    group.add(radhus);
  }

  /**
   * Adds vibrant street-level summer atmosphere around Pollen, Langbryggen, Tyholmen & Torvet:
   * outdoor café parasols & tables (uteservering), wooden benches, vintage harbor lamps,
   * mooring bollards, and flower planters — all heavily instanced for 72 Hz Quest 2!
   */
  _addCoreHarborProps(group) {
    const props = new THREE.Group();
    props.name = 'pollen_summer_props';

    // Curated positions along real Pollen brygge, Langbryggen, Tyholmen & Torvet
    const cafeSpots = [
      [-82, 46], [-70, 52], [-58, 62], [-48, 76], [-42, 92],
      [-115, 58], [-128, 78], [-134, 102], [-145, 224], [-158, 232],
      [28, 174], [65, 176], [105, 175], [142, 172], [185, 166],
      [-160, -100], [-174, -108], [-186, -96],
    ];

    const parasolColors = [0xd94b38, 0x2b7cb3, 0xf2b705, 0x2a9d8f, 0xe76f51];
    const poleMat = new THREE.MeshStandardMaterial({ color: 0x6b4f35, roughness: 0.7 });
    const tableMat = new THREE.MeshStandardMaterial({ color: 0xf7f2e7, roughness: 0.65 });
    const chairMat = new THREE.MeshStandardMaterial({ color: 0x3b4a59, roughness: 0.75 });

    const poleGeo = new THREE.CylinderGeometry(0.04, 0.04, 2.45, 6);
    const canopyGeo = new THREE.ConeGeometry(1.55, 0.55, 8);
    const tableGeo = new THREE.CylinderGeometry(0.55, 0.55, 0.06, 10);
    const legGeo = new THREE.CylinderGeometry(0.05, 0.16, 0.74, 6);
    const chairGeo = new THREE.BoxGeometry(0.42, 0.45, 0.42);

    for (let i = 0; i < cafeSpots.length; i++) {
      const [px, pz] = cafeSpots[i];
      const surf = this.terrain.sampleWalkableSurface(px, pz);
      if (surf.isWater || this.terrain.isInsideBuilding(px, pz, 1.4)) continue;

      const set = new THREE.Group();
      set.position.set(px, surf.y, pz);

      const pole = new THREE.Mesh(poleGeo, poleMat);
      pole.position.y = 1.22;
      const canopy = new THREE.Mesh(
        canopyGeo,
        new THREE.MeshStandardMaterial({ color: parasolColors[i % parasolColors.length], roughness: 0.75 })
      );
      canopy.position.y = 2.48;
      canopy.castShadow = true;
      const table = new THREE.Mesh(tableGeo, tableMat);
      table.position.y = 0.76;
      const leg = new THREE.Mesh(legGeo, poleMat);
      leg.position.y = 0.37;

      set.add(pole, canopy, table, leg);
      for (let c = 0; c < 3; c++) {
        const ang = (c / 3) * Math.PI * 2 + i;
        const ch = new THREE.Mesh(chairGeo, chairMat);
        ch.position.set(Math.cos(ang) * 0.85, 0.25, Math.sin(ang) * 0.85);
        ch.rotation.y = -ang;
        set.add(ch);
      }
      props.add(set);
    }

    // Instanced harbor street lamps & mooring bollards along Pollen & Langbryggen
    const lampSpots = [];
    const bollardSpots = [];
    const benchSpots = [];

    for (let a = 0; a < 22; a++) {
      const ang = (a / 22) * Math.PI * 2;
      const rx = -84 + Math.cos(ang) * 56;
      const rz = 112 + Math.sin(ang) * 62;
      const surf = this.terrain.sampleWalkableSurface(rx, rz);
      if (!surf.isWater && !this.terrain.isInsideBuilding(rx, rz, 1.2) && Math.hypot(rx + 75.7, rz - 50.1) > 7) {
        lampSpots.push([rx, surf.y, rz]);
        if (a % 2 === 0) benchSpots.push([rx + 1.5, surf.y, rz + 1.5, ang + Math.PI]);
      }
    }
    // Langbryggen promenade lamps & bollards
    for (let lx = -20; lx <= 240; lx += 24) {
      const lz = 175 - (lx - 60) * 0.05;
      const surf = this.terrain.sampleWalkableSurface(lx, lz);
      if (!surf.isWater && !this.terrain.isInsideBuilding(lx, lz, 1.0)) {
        lampSpots.push([lx, surf.y, lz]);
        bollardSpots.push([lx + 2, surf.y, lz + 4]);
        if (Math.abs(lx) % 48 < 24) benchSpots.push([lx - 3, surf.y, lz - 2, 0.1]);
      }
    }

    // Build instanced vintage harbor lamps
    if (lampSpots.length > 0) {
      const postGeo = new THREE.CylinderGeometry(0.06, 0.11, 3.8, 7);
      postGeo.translate(0, 1.9, 0);
      const postMat = new THREE.MeshStandardMaterial({ color: 0x202930, roughness: 0.45, metalness: 0.65 });
      const postInst = new THREE.InstancedMesh(postGeo, postMat, lampSpots.length);

      const globeGeo = new THREE.SphereGeometry(0.24, 8, 8);
      globeGeo.translate(0, 3.95, 0);
      const globeMat = new THREE.MeshBasicMaterial({ color: 0xfff3c4 });
      const globeInst = new THREE.InstancedMesh(globeGeo, globeMat, lampSpots.length);

      const dummy = new THREE.Object3D();
      lampSpots.forEach(([x, y, z], idx) => {
        dummy.position.set(x, y, z);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        postInst.setMatrixAt(idx, dummy.matrix);
        globeInst.setMatrixAt(idx, dummy.matrix);
      });
      postInst.instanceMatrix.needsUpdate = true;
      globeInst.instanceMatrix.needsUpdate = true;
      props.add(postInst, globeInst);
    }

    // Instanced iron mooring bollards
    if (bollardSpots.length > 0) {
      const bolGeo = new THREE.CylinderGeometry(0.16, 0.22, 0.58, 8);
      bolGeo.translate(0, 0.29, 0);
      const bolMat = new THREE.MeshStandardMaterial({ color: 0x2a3036, roughness: 0.55, metalness: 0.7 });
      const bolInst = new THREE.InstancedMesh(bolGeo, bolMat, bollardSpots.length);
      const dummy = new THREE.Object3D();
      bollardSpots.forEach(([x, y, z], idx) => {
        dummy.position.set(x, y, z);
        dummy.rotation.set(0, 0, 0);
        dummy.updateMatrix();
        bolInst.setMatrixAt(idx, dummy.matrix);
      });
      bolInst.instanceMatrix.needsUpdate = true;
      props.add(bolInst);
    }

    // Wooden park/harbor benches
    if (benchSpots.length > 0) {
      const seatGeo = new THREE.BoxGeometry(1.7, 0.12, 0.55);
      seatGeo.translate(0, 0.48, 0);
      const benchMat = new THREE.MeshStandardMaterial({ color: 0xa66e42, roughness: 0.8 });
      const benchInst = new THREE.InstancedMesh(seatGeo, benchMat, benchSpots.length);
      const dummy = new THREE.Object3D();
      benchSpots.forEach(([x, y, z, rot], idx) => {
        dummy.position.set(x, y, z);
        dummy.rotation.set(0, rot || 0, 0);
        dummy.updateMatrix();
        benchInst.setMatrixAt(idx, dummy.matrix);
      });
      benchInst.instanceMatrix.needsUpdate = true;
      props.add(benchInst);
    }

    group.add(props);
  }
}
