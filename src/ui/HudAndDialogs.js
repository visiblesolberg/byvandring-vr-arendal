import { WORLD_CONFIG } from '../config.js';

/**
 * Manages HUD updates, native `<dialog>` modals (with Modern Web Guidance light-dismiss fallback),
 * Norwegian «Oppdag Arendal» place cards (enriched live from Wikipedia, Wikimedia Commons & GBIF),
 * and mobile touch joystick + look gestures.
 */
export class HudAndDialogs {
  constructor(manifest, liveApis, landmarksSystem, settings, callbacks) {
    this.manifest = manifest;
    this.liveApis = liveApis;
    this.landmarks = landmarksSystem;
    this.settings = settings;
    this.callbacks = callbacks;

    this.el = {
      startScreen: document.getElementById('start-screen'),
      loadingStatus: document.getElementById('loading-status'),
      loadingText: document.getElementById('loading-text'),
      btnStartVR: document.getElementById('btn-start-vr'),
      btnStartBrowser: document.getElementById('btn-start-browser'),
      vrSupportNote: document.getElementById('vr-support-note'),
      hud: document.getElementById('hud'),
      hudLocation: document.getElementById('hud-location'),
      hudCoords: document.getElementById('hud-coords'),
      hudWeather: document.getElementById('hud-weather'),
      hudTide: document.getElementById('hud-tide'),
      hudEnturBadge: document.getElementById('hud-entur-badge'),
      hudProgress: document.getElementById('hud-progress'),
      btnDiscover: document.getElementById('btn-discover'),
      btnOverview: document.getElementById('btn-overview'),
      btnEnterVRHud: document.getElementById('btn-enter-vr-hud'),
      btnSettings: document.getElementById('btn-settings'),
      btnHelp: document.getElementById('btn-help'),
      boundaryWarning: document.getElementById('boundary-warning'),
      interactPrompt: document.getElementById('interact-prompt'),
      interactLabel: document.getElementById('interact-label'),
      toast: document.getElementById('toast'),
      minimapBtn: document.getElementById('minimap-btn'),
      dialogMap: document.getElementById('dialog-map'),
      mapLandmarkList: document.getElementById('map-landmark-list'),
      btnReturnPollen: document.getElementById('btn-return-pollen'),
      dialogDiscover: document.getElementById('dialog-discover'),
      discoverContent: document.getElementById('discover-content'),
      dialogSettings: document.getElementById('dialog-settings'),
      setQuality: document.getElementById('set-quality'),
      setSnap: document.getElementById('set-snap'),
      setVignette: document.getElementById('set-vignette'),
      setEntur: document.getElementById('set-entur'),
      setAudio: document.getElementById('set-audio'),
      btnResetProgress: document.getElementById('btn-reset-progress'),
      dialogHelp: document.getElementById('dialog-help'),
      creditsList: document.getElementById('credits-list'),
      touchControls: document.getElementById('touch-controls'),
      touchStickZone: document.getElementById('touch-stick-zone'),
      touchStickKnob: document.getElementById('touch-stick-knob'),
      touchSprint: document.getElementById('touch-sprint'),
      touchInteract: document.getElementById('touch-interact'),
    };

    this.toastTimer = null;
    this.nearestLandmark = null;
    this.lastStreetLookup = 0;
    this.currentStreetName = null;

    this._installDialogClosedByFallback();
    this._bindButtons();
    this._populateCredits();
    this._setupTouchControls();
    this.syncSettingsInputs();
    this.updateProgressBadge();
  }

  /**
   * Modern Web Guidance fallback for browsers lacking `<dialog closedby="any">`.
   */
  _installDialogClosedByFallback() {
    if ('closedBy' in HTMLDialogElement.prototype) return;
    const outside = (e, dialog) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    for (const dialog of document.querySelectorAll('dialog[closedby="any"]')) {
      let pressedOutside = false;
      dialog.addEventListener('pointerdown', (e) => {
        pressedOutside = outside(e, dialog);
      });
      dialog.addEventListener('pointerup', (e) => {
        if (pressedOutside && outside(e, dialog)) dialog.close();
      });
    }
  }

  _bindButtons() {
    this.el.btnStartBrowser.addEventListener('click', () => {
      this.el.startScreen.classList.add('hidden');
      this.el.hud.classList.remove('hidden');
      this.callbacks.onStartBrowser();
    });

    this.el.btnStartVR.addEventListener('click', () => {
      this.callbacks.onStartVR();
    });

    this.el.btnEnterVRHud.addEventListener('click', () => {
      this.callbacks.onStartVR();
    });

    this.el.btnDiscover.addEventListener('click', () => {
      this.openDiscoverDialog(null);
    });

    this.el.btnOverview.addEventListener('click', () => {
      this.callbacks.onToggleOverview();
    });

    this.el.btnSettings.addEventListener('click', () => {
      this.syncSettingsInputs();
      this.el.dialogSettings.showModal();
    });

    this.el.btnHelp.addEventListener('click', () => {
      this.el.dialogHelp.showModal();
    });

    this.el.minimapBtn.addEventListener('click', () => {
      this.refreshMapLandmarkList();
      this.el.dialogMap.showModal();
    });

    this.el.btnReturnPollen.addEventListener('click', () => {
      this.el.dialogMap.close();
      this.callbacks.onReturnPollen();
    });

    this.el.interactPrompt.addEventListener('click', () => {
      if (this.nearestLandmark) {
        this.landmarks.markVisited(this.nearestLandmark.id, true);
      }
    });

    // Settings listeners
    this.el.setQuality.addEventListener('change', (e) => {
      this.callbacks.onChangeSetting('quality', e.target.value);
    });
    this.el.setSnap.addEventListener('change', (e) => {
      this.callbacks.onChangeSetting('snapTurnDeg', Number(e.target.value));
    });
    this.el.setVignette.addEventListener('change', (e) => {
      this.callbacks.onChangeSetting('comfortVignette', e.target.checked);
    });
    this.el.setEntur.addEventListener('change', (e) => {
      this.callbacks.onChangeSetting('showEnturLive', e.target.checked);
    });
    this.el.setAudio.addEventListener('change', (e) => {
      this.callbacks.onChangeSetting('audioEnabled', e.target.checked);
    });
    this.el.btnResetProgress.addEventListener('click', () => {
      this.callbacks.onResetProgress();
      this.updateProgressBadge();
      this.showToast('Besøksmerker nullstilt');
    });
  }

  _populateCredits() {
    const credits = this.manifest.credits || [];
    this.el.creditsList.innerHTML = '';
    for (const c of credits) {
      const li = document.createElement('li');
      li.textContent = c;
      this.el.creditsList.appendChild(li);
    }
  }

  _setupTouchControls() {
    const isTouch = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
    if (!isTouch) return;
    this.el.touchControls.classList.remove('hidden');

    // Left virtual thumbstick
    let stickTouchId = null;
    const zone = this.el.touchStickZone;
    const knob = this.el.touchStickKnob;

    zone.addEventListener('touchstart', (e) => {
      const t = e.changedTouches[0];
      stickTouchId = t.identifier;
      e.stopPropagation();
    }, { passive: true });

    zone.addEventListener('touchmove', (e) => {
      for (const t of e.changedTouches) {
        if (t.identifier !== stickTouchId) continue;
        const rect = zone.getBoundingClientRect();
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        const maxR = rect.width * 0.38;
        let dx = t.clientX - cx;
        let dy = t.clientY - cy;
        const dist = Math.hypot(dx, dy);
        if (dist > maxR) {
          dx = (dx / dist) * maxR;
          dy = (dy / dist) * maxR;
        }
        knob.style.transform = `translate(${dx}px, ${dy}px)`;
        this.callbacks.onTouchMove(dx / maxR, -dy / maxR);
      }
    }, { passive: true });

    const resetStick = (e) => {
      for (const t of e.changedTouches) {
        if (t.identifier === stickTouchId) {
          stickTouchId = null;
          knob.style.transform = 'translate(0px, 0px)';
          this.callbacks.onTouchMove(0, 0);
        }
      }
    };
    zone.addEventListener('touchend', resetStick, { passive: true });
    zone.addEventListener('touchcancel', resetStick, { passive: true });

    // Right-side touch swipe to rotate camera
    const canvas = document.getElementById('game-canvas');
    let lookTouchId = null;
    let lastLook = { x: 0, y: 0 };
    canvas.addEventListener('touchstart', (e) => {
      for (const t of e.changedTouches) {
        if (t.identifier !== stickTouchId && lookTouchId === null) {
          lookTouchId = t.identifier;
          lastLook = { x: t.clientX, y: t.clientY };
        }
      }
    }, { passive: true });
    canvas.addEventListener('touchmove', (e) => {
      for (const t of e.changedTouches) {
        if (t.identifier === lookTouchId) {
          const dx = t.clientX - lastLook.x;
          const dy = t.clientY - lastLook.y;
          lastLook = { x: t.clientX, y: t.clientY };
          this.callbacks.onTouchLook(dx, dy);
        }
      }
    }, { passive: true });
    const endLook = (e) => {
      for (const t of e.changedTouches) {
        if (t.identifier === lookTouchId) lookTouchId = null;
      }
    };
    canvas.addEventListener('touchend', endLook, { passive: true });
    canvas.addEventListener('touchcancel', endLook, { passive: true });

    this.el.touchSprint.addEventListener('touchstart', () => this.callbacks.onTouchSprint(true), { passive: true });
    this.el.touchSprint.addEventListener('touchend', () => this.callbacks.onTouchSprint(false), { passive: true });
    this.el.touchInteract.addEventListener('click', () => {
      if (this.nearestLandmark) {
        this.landmarks.markVisited(this.nearestLandmark.id, true);
      } else {
        this.openDiscoverDialog(null);
      }
    });
  }

  setReady(xrSupported) {
    this.el.loadingStatus.classList.add('hidden');
    this.el.btnStartBrowser.disabled = false;
    this.el.btnStartVR.disabled = false;

    if (xrSupported) {
      this.el.vrSupportNote.textContent = 'Meta Quest WebXR klar · Førsteperson';
      this.el.btnEnterVRHud.classList.remove('hidden');
    } else {
      this.el.vrSupportNote.textContent = 'Åpne HTTPS-siden i Meta Quest Browser for VR';
    }
  }

  setLoadingText(text) {
    this.el.loadingText.textContent = text;
  }

  hideStartScreen() {
    this.el.startScreen.classList.add('hidden');
    this.el.hud.classList.remove('hidden');
  }

  syncSettingsInputs() {
    this.el.setQuality.value = this.settings.quality;
    this.el.setSnap.value = String(this.settings.snapTurnDeg);
    this.el.setVignette.checked = Boolean(this.settings.comfortVignette);
    this.el.setEntur.checked = Boolean(this.settings.showEnturLive);
    this.el.setAudio.checked = Boolean(this.settings.audioEnabled);
  }

  updateProgressBadge() {
    this.el.hudProgress.textContent = `${this.landmarks.getVisitedCount()} / ${this.landmarks.landmarks.length}`;
  }

  updateOverviewState(active) {
    this.el.btnOverview.textContent = active ? '🚶 Bakkevisning' : '🔭 Utsikt';
  }

  updateEnvironment(weather, tide, enturCount, enturOnline) {
    if (weather) {
      this.el.hudWeather.textContent = `${weather.live ? '☀' : '⛅'} ${weather.temp}°C · ${weather.wind} m/s`;
    }
    if (tide) {
      const sign = tide.cm >= 0 ? '+' : '';
      this.el.hudTide.textContent = `🌊 ${sign}${tide.cm} cm`;
    }
    if (!this.settings.showEnturLive) {
      this.el.hudEnturBadge.textContent = '🚌 Entur: av';
    } else if (enturOnline) {
      this.el.hudEnturBadge.textContent = `🚌 Entur sanntid: ${enturCount}`;
    } else {
      this.el.hudEnturBadge.textContent = '🚌 Entur: frakoblet';
    }
  }

  updatePlayerStatus(playerPos, nearestLandmark) {
    const dist = Math.round(Math.hypot(playerPos.x, playerPos.z));
    let area = 'Arendal';
    if (Math.hypot(playerPos.x + 80, playerPos.z - 80) < 95) area = 'Pollen · Brygga';
    else if (playerPos.x < -105 && playerPos.z > 130 && dist < 420) area = 'Tyholmen';
    else if (playerPos.x > -20 && playerPos.z > 110 && playerPos.z < 230 && dist < 420) area = 'Langbryggen';
    else if (playerPos.x < -110 && playerPos.z < -20 && dist < 340) area = 'Torvet & Kanalplassen';
    else if (dist > 1400) area = 'Ytre Arendal (innenfor 3 km)';

    this.el.hudLocation.textContent = this.currentStreetName ? `${area} · ${this.currentStreetName}` : area;
    this.el.hudCoords.textContent = `${dist} m fra Pollen · ${Math.max(0, Math.round(playerPos.y))} moh.`;

    // Gentle non-blocking Geonorge street lookup every 8s when moving
    const now = performance.now();
    if (now - this.lastStreetLookup > 8000) {
      this.lastStreetLookup = now;
      this.liveApis.lookupLocalStreet(playerPos.x, playerPos.z).then((street) => {
        if (street) this.currentStreetName = street;
      });
    }

    // Soft boundary warning before player reaches 3,000 m edge
    if (dist >= WORLD_CONFIG.warningRadius) {
      this.el.boundaryWarning.classList.remove('hidden');
    } else {
      this.el.boundaryWarning.classList.add('hidden');
    }

    // Proximity interact button
    this.nearestLandmark = nearestLandmark;
    if (nearestLandmark) {
      this.el.interactLabel.textContent = `Åpne stedskort: ${nearestLandmark.name} (E)`;
      this.el.interactPrompt.classList.remove('hidden');
    } else {
      this.el.interactPrompt.classList.add('hidden');
    }
  }

  showToast(message) {
    this.el.toast.textContent = message;
    this.el.toast.classList.remove('hidden');
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      this.el.toast.classList.add('hidden');
    }, 3600);
  }

  isMapDialogOpen() {
    return this.el.dialogMap.open;
  }

  refreshMapLandmarkList() {
    this.el.mapLandmarkList.innerHTML = '';
    for (const lm of this.landmarks.landmarks) {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      const visited = this.landmarks.isVisited(lm.id);
      btn.innerHTML = `<span>${visited ? '✓' : '★'} ${lm.name}</span><small>${visited ? 'Besøkt' : 'Reis →'}</small>`;
      btn.addEventListener('click', () => {
        this.el.dialogMap.close();
        this.callbacks.onTravel(lm.x, lm.z);
      });
      li.appendChild(btn);
      this.el.mapLandmarkList.appendChild(li);
    }
  }

  /**
   * Opens the «Oppdag Arendal» modal with an optional highlighted Norwegian place card
   * enriched live with Wikipedia REST summary, Wikimedia Commons photo (with photographer & license),
   * and GBIF/Artskart coastal wildlife observations!
   */
  async openDiscoverDialog(selectedLandmark) {
    this.updateProgressBadge();
    const container = this.el.discoverContent;
    container.innerHTML = '';

    if (selectedLandmark) {
      const card = document.createElement('article');
      card.className = 'place-card';
      const visited = this.landmarks.isVisited(selectedLandmark.id);

      card.innerHTML = `
        <div class="place-card-header">
          <div>
            <h2>${selectedLandmark.name}</h2>
            <small style="color:#93c5fd">${selectedLandmark.subtitle}</small>
          </div>
          <span class="badge-chip">${visited ? `✓ Merke: ${selectedLandmark.badge}` : 'Ikke besøkt ennå'}</span>
        </div>
        <p style="line-height:1.55;margin:8px 0">${selectedLandmark.description}</p>
        <p style="font-size:0.86rem;color:#fde68a;margin:6px 0">${selectedLandmark.facts}</p>
        <div id="live-wiki-box" style="font-size:0.86rem;color:#cbd5e1;margin-top:8px"></div>
        <div id="live-photo-box"></div>
        <div style="margin-top:12px;display:flex;gap:8px;flex-wrap:wrap">
          <button type="button" class="btn btn-primary btn-sm" id="card-travel-btn">🚶 Gå / reis til ${selectedLandmark.name}</button>
        </div>
      `;
      container.appendChild(card);

      card.querySelector('#card-travel-btn').addEventListener('click', () => {
        this.el.dialogDiscover.close();
        this.callbacks.onTravel(selectedLandmark.x, selectedLandmark.z);
      });

      // Non-blocking Wikipedia & Wikimedia Commons enrichment
      this.liveApis.fetchWikipediaSummary(selectedLandmark.wikiTitle).then((wiki) => {
        const box = card.querySelector('#live-wiki-box');
        if (!box || !wiki?.extract) return;
        box.innerHTML = `<strong>Fra Wikipedia:</strong> ${wiki.extract.slice(0, 320)}${wiki.extract.length > 320 ? '…' : ''}`;
      });

      this.liveApis.fetchCommonsPhotoNear(selectedLandmark.lat, selectedLandmark.lon).then((photo) => {
        const pbox = card.querySelector('#live-photo-box');
        if (!pbox || !photo) return;
        pbox.className = 'place-photo-wrap';
        pbox.innerHTML = `
          <img src="${photo.url}" alt="${selectedLandmark.name} i Arendal" loading="lazy" />
          <div class="photo-credit">Foto: ${photo.artist} · Lisens: ${photo.license} (Wikimedia Commons)</div>
        `;
      });
    }

    // All 6 «Oppdag Arendal» landmark badges
    const title = document.createElement('h2');
    title.style.margin = '4px 0 10px';
    title.style.fontSize = '1.05rem';
    title.textContent = `Besøksmerker (${this.landmarks.getVisitedCount()} / ${this.landmarks.landmarks.length})`;
    container.appendChild(title);

    const grid = document.createElement('div');
    grid.className = 'landmark-grid';
    for (const lm of this.landmarks.landmarks) {
      const visited = this.landmarks.isVisited(lm.id);
      const tile = document.createElement('div');
      tile.className = `landmark-tile${visited ? ' visited' : ''}`;
      tile.innerHTML = `
        <strong>${visited ? '✓' : '★'} ${lm.name}</strong>
        <small style="color:#cbd5e1">${lm.subtitle}</small>
        <span style="font-size:0.75rem;color:${visited ? '#5eead4' : '#fde68a'}">${visited ? `Merke samlet: ${lm.badge}` : 'Besøk stedet for å samle merke'}</span>
        <div class="landmark-tile-actions">
          <button type="button" class="btn btn-secondary btn-sm tile-open">Les kort</button>
          <button type="button" class="btn btn-primary btn-sm tile-go">Reis dit</button>
        </div>
      `;
      tile.querySelector('.tile-open').addEventListener('click', () => this.openDiscoverDialog(lm));
      tile.querySelector('.tile-go').addEventListener('click', () => {
        this.el.dialogDiscover.close();
        this.callbacks.onTravel(lm.x, lm.z);
      });
      grid.appendChild(tile);
    }
    container.appendChild(grid);

    // Non-blocking local Arendal coastal nature observations from GBIF / Artsdatabanken
    const natureStrip = document.createElement('div');
    natureStrip.className = 'nature-strip';
    natureStrip.innerHTML = `<strong style="font-size:0.9rem">🌿 Naturobservasjoner rundt Arendal (GBIF / Artsobservasjoner)</strong><div class="nature-grid" id="nature-grid"><small style="color:#94a3b8">Henter lokale observasjoner…</small></div>`;
    container.appendChild(natureStrip);

    this.liveApis.fetchLocalNatureObservations().then((items) => {
      const ng = natureStrip.querySelector('#nature-grid');
      if (!ng) return;
      if (!items.length) {
        ng.innerHTML = `<small style="color:#94a3b8">Naturbilder er valgfrie og midlertidig utilgjengelige — byen fungerer like fint lokalt.</small>`;
        return;
      }
      ng.innerHTML = '';
      for (const it of items.slice(0, 4)) {
        const el = document.createElement('div');
        el.className = 'nature-item';
        el.innerHTML = `
          <img src="${it.image}" alt="${it.species}" loading="lazy" />
          <div>
            <strong>${it.species}</strong><br/>
            <span style="color:#94a3b8">${it.creator} · ${it.license}</span>
          </div>
        `;
        ng.appendChild(el);
      }
    });

    if (!this.el.dialogDiscover.open) {
      this.el.dialogDiscover.showModal();
    }
  }
}
