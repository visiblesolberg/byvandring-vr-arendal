import * as THREE from 'three';
import { PALETTE } from '../config.js';

/**
 * Generates shared, stylized, high-craft procedural PBR textures for Arendal:
 * - Painted Sørlandet wooden clapboard facades with crisp white-trimmed windows
 * - Ground-floor shopfront & café facades
 * - Neo-gothic red brick for Trefoldighetskirken
 * - Terracotta tiles & dark slate roofs
 * - Cobblestone (brostein), asphalt, weathered wooden pier planks (bryggetre), granite quays
 */
export class TextureFactory {
  constructor() {
    this.cache = new Map();
    this.materials = {};
    this._initSharedMaterials();
  }

  _makeCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }

  _texFromCanvas(canvas, repeatX = 1, repeatY = 1, isColor = true) {
    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeatX, repeatY);
    if (isColor) tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    tex.needsUpdate = true;
    return tex;
  }

  _createFacadeTexture(baseHex, isShop = false) {
    const key = `facade_${baseHex}_${isShop ? 'shop' : 'res'}`;
    if (this.cache.has(key)) return this.cache.get(key);

    const c = this._makeCanvas(256, 256);
    const ctx = c.getContext('2d');

    // Base painted timber wall
    ctx.fillStyle = baseHex;
    ctx.fillRect(0, 0, 256, 256);

    // Subtle sunlit vertical gradient (warm top, gentle shade below eaves/base)
    const grad = ctx.createLinearGradient(0, 0, 0, 256);
    grad.addColorStop(0, 'rgba(255,250,235,0.12)');
    grad.addColorStop(0.85, 'rgba(30,45,70,0.03)');
    grad.addColorStop(1, 'rgba(20,30,45,0.16)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 256, 256);

    // Horizontal Sørlandet clapboard wood planks
    for (let y = 0; y < 256; y += 10) {
      ctx.fillStyle = 'rgba(0,0,0,0.065)';
      ctx.fillRect(0, y, 256, 1.5);
      ctx.fillStyle = 'rgba(255,255,255,0.07)';
      ctx.fillRect(0, y + 1.5, 256, 1);
    }

    // Crisp white corner trim bands & eaves fascia
    ctx.fillStyle = '#FDFDFB';
    ctx.fillRect(0, 0, 7, 256);
    ctx.fillRect(249, 0, 7, 256);
    ctx.fillRect(0, 0, 256, 6);

    // Granite foundation plinth at bottom
    ctx.fillStyle = '#8F8D86';
    ctx.fillRect(0, 234, 256, 22);
    ctx.fillStyle = 'rgba(0,0,0,0.15)';
    ctx.fillRect(0, 234, 256, 2);

    // Multi-pane Sørlandet windows with white frames (2 floors x 3 bays)
    const drawWindow = (wx, wy, ww, wh, isGroundShop = false) => {
      // Soft drop shadow
      ctx.fillStyle = 'rgba(15, 28, 48, 0.22)';
      ctx.fillRect(wx + 2, wy + 3, ww, wh);
      // Outer crisp white frame
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(wx - 4, wy - 4, ww + 8, wh + 8);
      // Window glass with sky-blue reflection gradient
      const g = ctx.createLinearGradient(wx, wy, wx + ww, wy + wh);
      if (isGroundShop) {
        g.addColorStop(0, '#3D5C75');
        g.addColorStop(0.5, '#6B99B8');
        g.addColorStop(1, '#F2D091'); // warm interior shop glow
      } else {
        g.addColorStop(0, '#2B4C6F');
        g.addColorStop(0.55, '#598CB8');
        g.addColorStop(1, '#263E57');
      }
      ctx.fillStyle = g;
      ctx.fillRect(wx, wy, ww, wh);

      // Diagonal sun glint on glass
      ctx.fillStyle = 'rgba(255, 255, 255, 0.25)';
      ctx.beginPath();
      ctx.moveTo(wx + 2, wy + 2);
      ctx.lineTo(wx + ww * 0.55, wy + 2);
      ctx.lineTo(wx + 2, wy + wh * 0.55);
      ctx.closePath();
      ctx.fill();

      // White mullions (6-pane traditional Norwegian window)
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(wx + ww * 0.5 - 1.5, wy, 3, wh);
      ctx.fillRect(wx, wy + wh * 0.36 - 1.5, ww, 3);
      if (!isGroundShop) {
        ctx.fillRect(wx, wy + wh * 0.68 - 1, ww, 2);
      }
      // Sill
      ctx.fillStyle = '#EAE6DC';
      ctx.fillRect(wx - 6, wy + wh + 3, ww + 12, 4);
    };

    const cols = [26, 106, 186];
    // Upper floor windows
    for (const cx of cols) {
      drawWindow(cx, 28, 44, 62, false);
    }

    if (isShop) {
      // Ground floor shopfront windows + colorful café awning strip
      drawWindow(20, 146, 84, 72, true);
      drawWindow(152, 146, 84, 72, true);
      // Shop entrance door
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(112, 144, 32, 90);
      ctx.fillStyle = '#2F4858';
      ctx.fillRect(116, 148, 24, 84);
      ctx.fillStyle = '#8CC2E8';
      ctx.fillRect(120, 154, 16, 36);
      // Striped summer awning above shopfront
      const stripeW = 16;
      for (let sx = 8; sx < 248; sx += stripeW) {
        ctx.fillStyle = ((sx / stripeW) | 0) % 2 === 0 ? '#D94B38' : '#FFFDF8';
        ctx.fillRect(sx, 122, stripeW, 18);
      }
      ctx.fillStyle = 'rgba(0,0,0,0.2)';
      ctx.fillRect(8, 140, 240, 4);
    } else {
      for (const cx of cols) {
        drawWindow(cx, 136, 44, 64, false);
      }
    }

    const tex = this._texFromCanvas(c, 1, 1, true);
    this.cache.set(key, tex);
    return tex;
  }

  _createRoofTexture(hex, style = 'tile') {
    const key = `roof_${hex}_${style}`;
    if (this.cache.has(key)) return this.cache.get(key);

    const c = this._makeCanvas(128, 128);
    const ctx = c.getContext('2d');
    ctx.fillStyle = hex;
    ctx.fillRect(0, 0, 128, 128);

    if (style === 'tile') {
      for (let y = 0; y < 128; y += 16) {
        ctx.fillStyle = 'rgba(0,0,0,0.14)';
        ctx.fillRect(0, y, 128, 2);
        const offset = (y / 16) % 2 === 0 ? 0 : 8;
        for (let x = -8; x < 136; x += 16) {
          ctx.fillStyle = 'rgba(255,255,255,0.08)';
          ctx.fillRect(x + offset, y + 2, 7, 13);
          ctx.fillStyle = 'rgba(0,0,0,0.09)';
          ctx.fillRect(x + offset + 14, y + 2, 2, 14);
        }
      }
    } else {
      // Slate or standing seam
      for (let x = 0; x < 128; x += 16) {
        ctx.fillStyle = 'rgba(255,255,255,0.06)';
        ctx.fillRect(x, 0, 2, 128);
        ctx.fillStyle = 'rgba(0,0,0,0.12)';
        ctx.fillRect(x + 2, 0, 1.5, 128);
      }
    }

    const tex = this._texFromCanvas(c, 2, 2, true);
    this.cache.set(key, tex);
    return tex;
  }

  _createSurfaceTexture(type) {
    const key = `surf_${type}`;
    if (this.cache.has(key)) return this.cache.get(key);

    const c = this._makeCanvas(256, 256);
    const ctx = c.getContext('2d');

    if (type === 'cobble') {
      // Warm Norwegian granite brostein (Tyholmen / Pollen / Torvet)
      ctx.fillStyle = '#8F8A82';
      ctx.fillRect(0, 0, 256, 256);
      const stones = ['#ADA79D', '#9B968E', '#B9B0A2', '#8B8782', '#C2B9AA'];
      for (let row = 0; row < 16; row++) {
        const y = row * 16;
        const shift = (row % 2) * 12;
        for (let col = -1; col < 12; col++) {
          const x = col * 24 + shift;
          ctx.fillStyle = stones[(row * 7 + col * 13 + 99) % stones.length];
          ctx.fillRect(x + 2, y + 2, 20, 12);
          ctx.fillStyle = 'rgba(255,255,255,0.16)';
          ctx.fillRect(x + 2, y + 2, 20, 2);
          ctx.fillStyle = 'rgba(0,0,0,0.16)';
          ctx.fillRect(x + 2, y + 12, 20, 2);
        }
      }
    } else if (type === 'woodPier') {
      // Warm weathered Sørlandet bryggetre (Pollen & Langbryggen)
      ctx.fillStyle = '#B88D62';
      ctx.fillRect(0, 0, 256, 256);
      const planks = ['#C69B6D', '#B68A5C', '#CE9F72', '#AD8257', '#BF9366'];
      for (let i = 0; i < 12; i++) {
        const y = (i * 256) / 12;
        const h = 256 / 12;
        ctx.fillStyle = planks[i % planks.length];
        ctx.fillRect(0, y + 1, 256, h - 2);
        ctx.fillStyle = 'rgba(40,22,8,0.34)';
        ctx.fillRect(0, y, 256, 2);
        // Subtle wood grain lines
        ctx.fillStyle = 'rgba(255,240,210,0.1)';
        ctx.fillRect(0, y + 5, 256, 2);
        // Nail heads
        ctx.fillStyle = 'rgba(55,40,30,0.45)';
        ctx.fillRect(14, y + 6, 3, 3);
        ctx.fillRect(14, y + h - 7, 3, 3);
        ctx.fillRect(236, y + 6, 3, 3);
        ctx.fillRect(236, y + h - 7, 3, 3);
      }
    } else if (type === 'granite') {
      // Norwegian granite quay blocks (granittkanter)
      ctx.fillStyle = '#9EA0A3';
      ctx.fillRect(0, 0, 256, 256);
      for (let y = 0; y < 256; y += 32) {
        const off = ((y / 32) % 2) * 32;
        for (let x = -32; x < 288; x += 64) {
          const shade = 148 + ((x * 3 + y * 5) % 28);
          ctx.fillStyle = `rgb(${shade},${shade - 2},${shade - 5})`;
          ctx.fillRect(x + off + 2, y + 2, 60, 28);
          ctx.fillStyle = 'rgba(255,255,255,0.16)';
          ctx.fillRect(x + off + 2, y + 2, 60, 3);
        }
      }
      // Mineral speckle
      for (let i = 0; i < 400; i++) {
        const sx = (i * 73) % 256;
        const sy = (i * 137) % 256;
        ctx.fillStyle = i % 2 ? 'rgba(255,255,255,0.14)' : 'rgba(40,40,45,0.15)';
        ctx.fillRect(sx, sy, 2, 2);
      }
    } else if (type === 'asphalt') {
      ctx.fillStyle = '#4B5057';
      ctx.fillRect(0, 0, 256, 256);
      for (let i = 0; i < 900; i++) {
        const sx = (i * 53) % 256;
        const sy = (i * 97) % 256;
        ctx.fillStyle = i % 3 === 0 ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.08)';
        ctx.fillRect(sx, sy, 2, 2);
      }
      // Subtle edge curblines & dashed center marking
      ctx.fillStyle = 'rgba(245,245,240,0.55)';
      ctx.fillRect(6, 0, 5, 256);
      ctx.fillRect(245, 0, 5, 256);
      ctx.fillStyle = 'rgba(255,222,102,0.55)';
      for (let y = 12; y < 256; y += 64) {
        ctx.fillRect(125, y, 6, 32);
      }
    } else if (type === 'brick') {
      // Neo-gothic red brick for Trefoldighetskirken
      ctx.fillStyle = '#9E4234';
      ctx.fillRect(0, 0, 256, 256);
      for (let y = 0; y < 256; y += 16) {
        const off = ((y / 16) % 2) * 16;
        for (let x = -16; x < 272; x += 32) {
          const v = ((x * 7 + y * 11) % 24) - 12;
          ctx.fillStyle = `rgb(${156 + v}, ${66 + (v >> 1)}, ${50 + (v >> 1)})`;
          ctx.fillRect(x + off + 1.5, y + 1.5, 29, 13);
        }
      }
    } else {
      // Summer grass/rock subtle grain for terrain detail overlay
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, 256, 256);
      for (let i = 0; i < 1200; i++) {
        const sx = (i * 61) % 256;
        const sy = (i * 113) % 256;
        ctx.fillStyle = i % 2 ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.05)';
        ctx.fillRect(sx, sy, 3, 3);
      }
    }

    const tex = this._texFromCanvas(c, 1, 1, true);
    this.cache.set(key, tex);
    return tex;
  }

  _initSharedMaterials() {
    this.facadeMaterials = PALETTE.facades.map(
      (hex) =>
        new THREE.MeshStandardMaterial({
          map: this._createFacadeTexture(hex, false),
          roughness: 0.78,
          metalness: 0.04,
        })
    );

    this.shopMaterials = PALETTE.facades.slice(0, 6).map(
      (hex) =>
        new THREE.MeshStandardMaterial({
          map: this._createFacadeTexture(hex, true),
          roughness: 0.72,
          metalness: 0.06,
        })
    );

    // Simplified flat-shaded palette materials for outer distant LOD buildings (merged draw calls!)
    this.outerFacadeMaterials = PALETTE.facades.slice(0, 5).map(
      (hex) =>
        new THREE.MeshLambertMaterial({
          color: new THREE.Color(hex),
        })
    );

    this.roofMaterials = {
      terracotta: new THREE.MeshStandardMaterial({
        map: this._createRoofTexture(PALETTE.roofs.terracotta, 'tile'),
        roughness: 0.82,
        metalness: 0.05,
      }),
      darkSlate: new THREE.MeshStandardMaterial({
        map: this._createRoofTexture(PALETTE.roofs.darkSlate, 'slate'),
        roughness: 0.74,
        metalness: 0.12,
      }),
      warmRed: new THREE.MeshStandardMaterial({
        map: this._createRoofTexture(PALETTE.roofs.warmRed, 'tile'),
        roughness: 0.84,
        metalness: 0.04,
      }),
      copper: new THREE.MeshStandardMaterial({
        map: this._createRoofTexture(PALETTE.roofs.copper, 'slate'),
        roughness: 0.52,
        metalness: 0.35,
      }),
    };

    const cobbleTex = this._createSurfaceTexture('cobble');
    cobbleTex.repeat.set(1, 1);
    const pierTex = this._createSurfaceTexture('woodPier');
    const graniteTex = this._createSurfaceTexture('granite');
    const asphaltTex = this._createSurfaceTexture('asphalt');
    const brickTex = this._createSurfaceTexture('brick');
    brickTex.repeat.set(3, 3);

    this.surfaces = {
      cobble: new THREE.MeshStandardMaterial({ map: cobbleTex, roughness: 0.88, metalness: 0.04 }),
      woodPier: new THREE.MeshStandardMaterial({ map: pierTex, roughness: 0.86, metalness: 0.02 }),
      granite: new THREE.MeshStandardMaterial({ map: graniteTex, roughness: 0.82, metalness: 0.05 }),
      asphalt: new THREE.MeshStandardMaterial({ map: asphaltTex, roughness: 0.9, metalness: 0.03 }),
      brick: new THREE.MeshStandardMaterial({ map: brickTex, roughness: 0.85, metalness: 0.04 }),
      bridgeDeck: new THREE.MeshStandardMaterial({ color: 0xb8b2a6, roughness: 0.82, metalness: 0.06 }),
      bridgeRail: new THREE.MeshStandardMaterial({ color: 0xf4f2ec, roughness: 0.55, metalness: 0.25 }),
      parkGrass: new THREE.MeshStandardMaterial({ color: 0x5ca655, roughness: 0.95, metalness: 0.0 }),
    };

    this.terrainMaterial = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.92,
      metalness: 0.02,
      map: this._createSurfaceTexture('terrainGrain'),
    });
  }

  pickFacadeMaterial(building, isCore) {
    const idHash = Math.abs((building.id || 0) * 2654435761) >>> 0;
    // Check OSM building:colour hint
    const colHint = (building.c || '').toLowerCase();
    let idx = idHash % this.facadeMaterials.length;
    if (colHint.includes('white') || colHint.includes('fff')) idx = 0;
    else if (colHint.includes('yellow') || colHint.includes('ochre')) idx = 2;
    else if (colHint.includes('red') || colHint.includes('brown')) idx = 3;
    else if (colHint.includes('blue') || colHint.includes('grey')) idx = 4;
    else if (colHint.includes('beige') || colHint.includes('sand')) idx = 5;
    else if (colHint.includes('green')) idx = 7;

    if (!isCore) {
      return this.outerFacadeMaterials[idx % this.outerFacadeMaterials.length];
    }

    const isShop =
      building.use &&
      /cafe|restaurant|pub|bar|shop|bakery|clothes|supermarket|hotel|bank|pharmacy|tourism/i.test(building.use);
    if (isShop) {
      return this.shopMaterials[idx % this.shopMaterials.length];
    }
    return this.facadeMaterials[idx];
  }

  pickRoofMaterial(building) {
    const rc = (building.rc || '').toLowerCase();
    if (rc.includes('red') || rc.includes('orange') || rc.includes('brown')) return this.roofMaterials.terracotta;
    if (rc.includes('black') || rc.includes('grey') || rc.includes('gray')) return this.roofMaterials.darkSlate;
    if (rc.includes('green')) return this.roofMaterials.copper;
    const h = Math.abs((building.id || 0) * 1597334677) >>> 0;
    const mod = h % 10;
    if (mod < 4) return this.roofMaterials.terracotta;
    if (mod < 8) return this.roofMaterials.darkSlate;
    return this.roofMaterials.warmRed;
  }
}
