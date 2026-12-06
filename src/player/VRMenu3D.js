import * as THREE from 'three';

/**
 * In-World 3D VR Menu Panel (toggled with B button on Meta Quest 2 controllers).
 * Features:
 * - Fortsett
 * - Kart (shows Arendal landmarks & click-to-teleport directly inside VR!)
 * - Innstillinger (Komfortvignett, Knekkvending, Entur Sanntid, Kvalitet, Lyd)
 * - Tilbake til Pollen
 */
export class VRMenu3D {
  constructor(scene, callbacks) {
    this.scene = scene;
    this.callbacks = callbacks;
    this.visible = false;
    this.page = 'main'; // 'main' | 'map' | 'settings'
    this.buttons = [];
    this.hoveredId = null;

    this.canvas = document.createElement('canvas');
    this.canvas.width = 920;
    this.canvas.height = 640;
    this.ctx = this.canvas.getContext('2d');

    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;

    const geo = new THREE.PlaneGeometry(1.38, 0.96);
    const mat = new THREE.MeshBasicMaterial({ map: this.texture, transparent: true, side: THREE.DoubleSide });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.visible = false;
    this.mesh.name = 'vr_menu_3d';
    this.scene.add(this.mesh);
  }

  toggle(camera) {
    if (this.visible) {
      this.hide();
    } else {
      this.show(camera);
    }
  }

  show(camera) {
    this.visible = true;
    this.page = 'main';
    this.mesh.visible = true;

    // Place comfortably 1.55m in front of user's eye level, upright
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
    forward.y = 0;
    if (forward.lengthSq() < 0.001) forward.set(0, 0, -1);
    forward.normalize();

    const pos = new THREE.Vector3();
    camera.getWorldPosition(pos);
    this.mesh.position.copy(pos).addScaledVector(forward, 1.55);
    this.mesh.position.y = Math.max(pos.y - 0.08, 1.15);
    this.mesh.lookAt(pos.x, this.mesh.position.y, pos.z);

    this.redraw();
  }

  hide() {
    this.visible = false;
    this.mesh.visible = false;
    this.hoveredId = null;
  }

  handleHoverUV(uv) {
    if (!this.visible || !uv) {
      if (this.hoveredId !== null) {
        this.hoveredId = null;
        this.redraw();
      }
      return false;
    }
    const cx = uv.x * this.canvas.width;
    const cy = (1 - uv.y) * this.canvas.height;
    let found = null;
    for (const b of this.buttons) {
      if (cx >= b.x && cx <= b.x + b.w && cy >= b.y && cy <= b.y + b.h) {
        found = b.id;
        break;
      }
    }
    if (found !== this.hoveredId) {
      this.hoveredId = found;
      this.redraw();
    }
    return found !== null;
  }

  handleSelectUV(uv) {
    if (!this.visible || !uv) return false;
    const cx = uv.x * this.canvas.width;
    const cy = (1 - uv.y) * this.canvas.height;
    for (const b of this.buttons) {
      if (cx >= b.x && cx <= b.x + b.w && cy >= b.y && cy <= b.y + b.h) {
        b.action();
        return true;
      }
    }
    return false;
  }

  redraw() {
    const ctx = this.ctx;
    const W = this.canvas.width;
    const H = this.canvas.height;
    this.buttons = [];

    // Crisp coastal dark glass panel
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(13, 27, 46, 0.94)';
    ctx.beginPath();
    ctx.roundRect(10, 10, W - 20, H - 20, 32);
    ctx.fill();
    ctx.strokeStyle = '#5eead4';
    ctx.lineWidth = 4;
    ctx.stroke();

    // Header
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 38px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('Byvandring VR · Arendal', 48, 76);

    const state = this.callbacks.getState();
    ctx.fillStyle = '#93c5fd';
    ctx.font = '600 22px system-ui, sans-serif';
    ctx.fillText(`Oppdaget ${state.visitedCount} / 6 landemerker · B lukker meny`, 48, 114);

    const drawBtn = (id, label, x, y, w, h, accent, action) => {
      const hovered = this.hoveredId === id;
      ctx.fillStyle = hovered ? '#38bdf8' : accent || '#1e3a5f';
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, 18);
      ctx.fill();
      ctx.strokeStyle = hovered ? '#ffffff' : 'rgba(255,255,255,0.22)';
      ctx.lineWidth = hovered ? 4 : 2;
      ctx.stroke();

      ctx.fillStyle = hovered ? '#082032' : '#ffffff';
      ctx.font = 'bold 28px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(label, x + w / 2, y + h / 2 + 10);
      this.buttons.push({ id, x, y, w, h, action });
    };

    if (this.page === 'main') {
      drawBtn('resume', '▶  Fortsett', 64, 165, W - 128, 86, '#0f766e', () => {
        this.hide();
      });
      drawBtn('map', '🗺  Kart og landemerker', 64, 272, W - 128, 86, '#1d4e89', () => {
        this.page = 'map';
        this.redraw();
      });
      drawBtn('settings', '⚙  Innstillinger', 64, 379, W - 128, 86, '#1d4e89', () => {
        this.page = 'settings';
        this.redraw();
      });
      drawBtn('pollen', '⚓  Tilbake til Pollen', 64, 486, W - 128, 86, '#9a3412', () => {
        this.hide();
        this.callbacks.returnToPollen();
      });
    } else if (this.page === 'map') {
      ctx.fillStyle = '#e2e8f0';
      ctx.font = '600 24px system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText('Velg et landemerke i Arendal for å reise dit:', 52, 166);

      const landmarks = state.landmarks || [];
      landmarks.forEach((lm, idx) => {
        const col = idx % 2;
        const row = Math.floor(idx / 2);
        const bx = 52 + col * 418;
        const by = 192 + row * 108;
        const visited = state.isVisited(lm.id);
        drawBtn(
          `lm_${lm.id}`,
          `${visited ? '✓' : '★'} ${lm.name}`,
          bx,
          by,
          398,
          88,
          visited ? '#115e59' : '#1e3a5f',
          () => {
            this.hide();
            this.callbacks.travelToLandmark(lm);
          }
        );
      });

      drawBtn('back_main', '← Tilbake', 52, 530, 260, 74, '#334155', () => {
        this.page = 'main';
        this.redraw();
      });
    } else if (this.page === 'settings') {
      const s = state.settings;
      drawBtn(
        'set_vignette',
        `Komfortvignett: ${s.comfortVignette ? 'PÅ' : 'AV'}`,
        64,
        162,
        W - 128,
        74,
        s.comfortVignette ? '#0f766e' : '#334155',
        () => {
          this.callbacks.toggleSetting('comfortVignette');
          this.redraw();
        }
      );
      drawBtn(
        'set_snap',
        `Knekkvending: ${s.snapTurnDeg === 0 ? 'Myk' : `${s.snapTurnDeg}°`}`,
        64,
        248,
        W - 128,
        74,
        '#1d4e89',
        () => {
          this.callbacks.cycleSnapTurn();
          this.redraw();
        }
      );
      drawBtn(
        'set_entur',
        `Entur sanntid (buss/ferge): ${s.showEnturLive ? 'PÅ' : 'AV'}`,
        64,
        334,
        W - 128,
        74,
        s.showEnturLive ? '#0f766e' : '#334155',
        () => {
          this.callbacks.toggleSetting('showEnturLive');
          this.redraw();
        }
      );
      drawBtn(
        'set_audio',
        `Havne- og ganglyd: ${s.audioEnabled ? 'PÅ' : 'AV'}`,
        64,
        420,
        W - 128,
        74,
        s.audioEnabled ? '#0f766e' : '#334155',
        () => {
          this.callbacks.toggleSetting('audioEnabled');
          this.redraw();
        }
      );
      drawBtn('back_main', '← Tilbake', 64, 514, 280, 78, '#334155', () => {
        this.page = 'main';
        this.redraw();
      });
    }

    this.texture.needsUpdate = true;
  }
}
