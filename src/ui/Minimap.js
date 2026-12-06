import { llToXZ, WORLD_CONFIG, xzToLL } from '../config.js';

/**
 * Interactive Arendal 3 km Radius Minimap & Full Map:
 * - Uses Kartverket Topografisk Gråtone WMTS tiles when online
 * - Falls back seamlessly to the locally baked `public/data/arendal-v1/minimap-fallback.png`
 *   so the map works 100% offline!
 * - Shows exact 3,000 m radius circle, player position & heading arrow, all 6 landmarks,
 *   and live Entur buses & passenger ferries (when toggled on).
 * - Click anywhere inside the 3,000 m circle on the expanded map to travel there!
 */
export class Minimap {
  constructor(miniCanvas, fullCanvas, manifest, callbacks) {
    this.miniCanvas = miniCanvas;
    this.fullCanvas = fullCanvas;
    this.manifest = manifest;
    this.callbacks = callbacks;

    this.fallbackImg = new Image();
    this.fallbackLoaded = false;
    this.fallbackImg.onload = () => {
      this.fallbackLoaded = true;
    };
    this.fallbackImg.src = `${WORLD_CONFIG.dataBaseUrl}/minimap-fallback.png`;

    // Live Kartverket WMTS tile cache (gracefully optional)
    this.tileCache = new Map();
    this.wmtsZoom = 14;
    this._prefetchCenterWmts();

    this._bindFullMapClick();
  }

  _latLonToTileFloat(lat, lon, z) {
    const latRad = (lat * Math.PI) / 180;
    const n = 2 ** z;
    const tx = ((lon + 180) / 360) * n;
    const ty = ((1 - Math.asinh(Math.tan(latRad)) / Math.PI) / 2) * n;
    return { tx, ty };
  }

  _prefetchCenterWmts() {
    // Load the center 4x4 Kartverket topograatone tiles non-blockingly for sharp minimap rendering
    const c = this._latLonToTileFloat(WORLD_CONFIG.centerLat, WORLD_CONFIG.centerLon, this.wmtsZoom);
    const cx = Math.floor(c.tx);
    const cy = Math.floor(c.ty);
    for (let dx = -2; dx <= 2; dx++) {
      for (let dy = -2; dy <= 2; dy++) {
        this._getWmtsTile(this.wmtsZoom, cx + dx, cy + dy);
      }
    }
  }

  _getWmtsTile(z, tx, ty) {
    const key = `${z}/${ty}/${tx}`;
    if (this.tileCache.has(key)) return this.tileCache.get(key);
    const rec = { img: new Image(), ready: false, failed: false };
    rec.img.crossOrigin = 'anonymous';
    rec.img.onload = () => {
      rec.ready = true;
    };
    rec.img.onerror = () => {
      rec.failed = true;
    };
    rec.img.src = `https://cache.kartverket.no/v1/wmts/1.0.0/topograatone/default/webmercator/${z}/${ty}/${tx}.png`;
    this.tileCache.set(key, rec);
    return rec;
  }

  _bindFullMapClick() {
    if (!this.fullCanvas) return;
    this.fullCanvas.addEventListener('click', (e) => {
      const rect = this.fullCanvas.getBoundingClientRect();
      const nx = (e.clientX - rect.left) / rect.width;
      const ny = (e.clientY - rect.top) / rect.height;
      const half = WORLD_CONFIG.worldHalf;
      const wx = (nx - 0.5) * 2 * half;
      const wz = (ny - 0.5) * 2 * half;
      if (Math.hypot(wx, wz) <= WORLD_CONFIG.playableRadius) {
        this.callbacks.onTravel(wx, wz);
      }
    });
  }

  render(playerPos, playerYaw, landmarks, visitedSet, enturVehicles, showEntur, renderFull = false) {
    this._drawMini(playerPos, playerYaw, landmarks, visitedSet, enturVehicles, showEntur);
    if (renderFull && this.fullCanvas) {
      this._drawFull(playerPos, playerYaw, landmarks, visitedSet, enturVehicles, showEntur);
    }
  }

  _drawMini(playerPos, playerYaw, landmarks, visitedSet, enturVehicles, showEntur) {
    if (!this.miniCanvas) return;
    const ctx = this.miniCanvas.getContext('2d');
    const W = this.miniCanvas.width;
    const H = this.miniCanvas.height;
    const viewSpan = 1400; // 1400m x 1400m crisp local radar around player
    const scale = W / viewSpan;

    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = '#c9e4ef';
    ctx.fillRect(0, 0, W, H);

    // Draw local offline fallback map first (always guaranteed!)
    if (this.fallbackLoaded) {
      const half = WORLD_CONFIG.worldHalf;
      const fullWorldPx = half * 2 * scale;
      const leftPx = W / 2 - (playerPos.x + half) * scale;
      const topPx = H / 2 - (playerPos.z + half) * scale;
      ctx.drawImage(this.fallbackImg, leftPx, topPx, fullWorldPx, fullWorldPx);
    }

    // Overlay live Kartverket WMTS tiles if available
    const pll = xzToLL(playerPos.x, playerPos.z);
    const centerTile = this._latLonToTileFloat(pll.lat, pll.lon, this.wmtsZoom);
    const tileMeters = (40075016.686 * Math.cos((WORLD_CONFIG.centerLat * Math.PI) / 180)) / (2 ** this.wmtsZoom);
    const tilePx = tileMeters * scale;
    const baseTX = Math.floor(centerTile.tx);
    const baseTY = Math.floor(centerTile.ty);

    for (let dx = -2; dx <= 2; dx++) {
      for (let dy = -2; dy <= 2; dy++) {
        const t = this._getWmtsTile(this.wmtsZoom, baseTX + dx, baseTY + dy);
        if (!t.ready) continue;
        const px = W / 2 + (baseTX + dx - centerTile.tx) * tilePx;
        const py = H / 2 + (baseTY + dy - centerTile.ty) * tilePx;
        ctx.drawImage(t.img, px, py, tilePx + 0.5, tilePx + 0.5);
      }
    }

    const toScreen = (wx, wz) => ({
      x: W / 2 + (wx - playerPos.x) * scale,
      y: H / 2 + (wz - playerPos.z) * scale,
    });

    // 3,000 m playable boundary circle
    const cPos = toScreen(0, 0);
    ctx.save();
    ctx.strokeStyle = 'rgba(217, 75, 56, 0.85)';
    ctx.lineWidth = 2.5;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.arc(cPos.x, cPos.y, WORLD_CONFIG.playableRadius * scale, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    // Landmarks
    for (const lm of landmarks) {
      const p = toScreen(lm.x, lm.z);
      if (p.x < -10 || p.x > W + 10 || p.y < -10 || p.y > H + 10) continue;
      const visited = visitedSet.has(lm.id);
      ctx.fillStyle = visited ? '#0f766e' : '#f59e0b';
      ctx.beginPath();
      ctx.arc(p.x, p.y, 5.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.8;
      ctx.stroke();
    }

    // Live Entur buses & passenger ferries
    if (showEntur && enturVehicles.length > 0) {
      for (const v of enturVehicles) {
        if (!v.location) continue;
        const { x, z } = llToXZ(v.location.latitude, v.location.longitude);
        const p = toScreen(x, z);
        if (p.x < -8 || p.x > W + 8 || p.y < -8 || p.y > H + 8) continue;
        ctx.fillStyle = v.mode === 'WATER' ? '#0284c7' : '#0d9488';
        ctx.beginPath();
        ctx.arc(p.x, p.y, 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }
    }

    // Player heading arrow at center
    ctx.save();
    ctx.translate(W / 2, H / 2);
    ctx.rotate(-playerYaw);
    ctx.fillStyle = '#e63946';
    ctx.beginPath();
    ctx.moveTo(0, -9);
    ctx.lineTo(6.5, 7);
    ctx.lineTo(0, 3.5);
    ctx.lineTo(-6.5, 7);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.restore();

    // Subtle North indicator
    ctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
    ctx.beginPath();
    ctx.roundRect(W - 28, 6, 22, 20, 5);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 12px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('N', W - 17, 20);
  }

  _drawFull(playerPos, playerYaw, landmarks, visitedSet, enturVehicles, showEntur) {
    const ctx = this.fullCanvas.getContext('2d');
    const W = this.fullCanvas.width;
    const H = this.fullCanvas.height;
    const half = WORLD_CONFIG.worldHalf;
    const scale = W / (half * 2);

    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = '#c5e2ee';
    ctx.fillRect(0, 0, W, H);

    if (this.fallbackLoaded) {
      ctx.drawImage(this.fallbackImg, 0, 0, W, H);
    }

    const toScreen = (wx, wz) => ({
      x: (wx + half) * scale,
      y: (wz + half) * scale,
    });

    // Darken subtly outside 3,000 m playable radius so the exact 3 km radius is unmistakable!
    ctx.save();
    ctx.fillStyle = 'rgba(15, 28, 46, 0.34)';
    ctx.beginPath();
    ctx.rect(0, 0, W, H);
    ctx.arc(W / 2, H / 2, WORLD_CONFIG.playableRadius * scale, 0, Math.PI * 2, true);
    ctx.fill();
    ctx.restore();

    // Exact 3,000 m playable radius ring + 1 km & 2 km reference rings
    ctx.save();
    ctx.strokeStyle = 'rgba(217, 75, 56, 0.92)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(W / 2, H / 2, WORLD_CONFIG.playableRadius * scale, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(15, 23, 42, 0.25)';
    ctx.lineWidth = 1.2;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.arc(W / 2, H / 2, 1000 * scale, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(W / 2, H / 2, 2000 * scale, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    // Radius scale labels
    ctx.fillStyle = '#1e293b';
    ctx.font = 'bold 13px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('1 km', W / 2, H / 2 - 1000 * scale - 4);
    ctx.fillText('2 km', W / 2, H / 2 - 2000 * scale - 4);
    ctx.fillStyle = '#b91c1c';
    ctx.fillText('3 km radius (6 km tvers over)', W / 2, H / 2 - WORLD_CONFIG.playableRadius * scale + 16);

    // Live Entur vehicles
    if (showEntur) {
      for (const v of enturVehicles) {
        if (!v.location) continue;
        const { x, z } = llToXZ(v.location.latitude, v.location.longitude);
        const p = toScreen(x, z);
        ctx.fillStyle = v.mode === 'WATER' ? '#0284c7' : '#0d9488';
        ctx.beginPath();
        ctx.arc(p.x, p.y, 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    }

    // 6 Landmarks with readable pills
    for (const lm of landmarks) {
      const p = toScreen(lm.x, lm.z);
      const visited = visitedSet.has(lm.id);
      ctx.fillStyle = visited ? '#0f766e' : '#f59e0b';
      ctx.beginPath();
      ctx.arc(p.x, p.y, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    // Player marker
    const pp = toScreen(playerPos.x, playerPos.z);
    ctx.save();
    ctx.translate(pp.x, pp.y);
    ctx.rotate(-playerYaw);
    ctx.fillStyle = '#e63946';
    ctx.beginPath();
    ctx.moveTo(0, -11);
    ctx.lineTo(8, 8);
    ctx.lineTo(0, 4);
    ctx.lineTo(-8, 8);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();
  }
}
