import * as THREE from 'three';
import {
  loadSettings,
  QUALITY_PRESETS,
  saveProgress,
  saveSettings,
  WORLD_CONFIG,
} from './config.js';
import { TextureFactory } from './world/TextureFactory.js';
import { TerrainEngine } from './world/TerrainEngine.js';
import { WaterAndSky } from './world/WaterAndSky.js';
import { SectorManager } from './world/SectorManager.js';
import { LivingCity } from './world/LivingCity.js';
import { LandmarksSystem } from './world/LandmarksSystem.js';
import { PlayerController } from './player/PlayerController.js';
import { LiveApis } from './services/LiveApis.js';
import { Minimap } from './ui/Minimap.js';
import { HudAndDialogs } from './ui/HudAndDialogs.js';
import { HarborAudio } from './audio/HarborAudio.js';

async function bootstrap() {
  const settings = loadSettings();
  let qualityConfig = QUALITY_PRESETS[settings.quality] || QUALITY_PRESETS.desktop;

  const canvas = document.getElementById('game-canvas');
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, qualityConfig.maxPixelRatio));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  renderer.shadowMap.enabled = Boolean(qualityConfig.shadows);
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.xr.enabled = true;
  renderer.xr.setReferenceSpaceType('local-floor');

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(65, window.innerWidth / window.innerHeight, 0.12, 5500);

  // 1. Load local versioned Arendal 3 km manifest + Kartverket DTM binary heightmap (zero external blocking!)
  const loadingText = document.getElementById('loading-text');
  loadingText.textContent = 'Laster Arendals forhåndsbehandlede høyde- og kartpakke…';

  const [manifestResp, dtmResp] = await Promise.all([
    fetch(`${WORLD_CONFIG.dataBaseUrl}/manifest.json`),
    fetch(`${WORLD_CONFIG.dataBaseUrl}/terrain-dtm-505.bin`),
  ]);
  if (!manifestResp.ok || !dtmResp.ok) {
    loadingText.textContent = 'Klarte ikke å laste lokal Arendal-datapakke. Sjekk at public/data/arendal-v1 finnes.';
    throw new Error('Failed to load local Arendal data package');
  }
  const manifest = await manifestResp.json();
  const dtmBuffer = await dtmResp.arrayBuffer();

  // 2. Build Core Systems
  const textures = new TextureFactory();
  const terrain = new TerrainEngine(manifest, dtmBuffer);
  const waterAndSky = new WaterAndSky(scene, qualityConfig);
  const sectors = new SectorManager(scene, manifest, terrain, textures, qualityConfig);

  loadingText.textContent = 'Bygger Pollen, Tyholmen, Torvet og Langbryggen…';
  await sectors.loadInitialCore();

  const livingCity = new LivingCity(scene, terrain, sectors, qualityConfig);
  const landmarks = new LandmarksSystem(scene, terrain, manifest);
  const liveApis = new LiveApis();
  const audio = new HarborAudio();
  audio.enabled = settings.audioEnabled;

  // 3. Player Controller (Third-Person Browser + First-Person Meta Quest 2 WebXR)
  let hud = null;
  let currentXRSession = null;

  const applyQualitySetting = (qId) => {
    settings.quality = qId;
    qualityConfig = QUALITY_PRESETS[qId] || QUALITY_PRESETS.desktop;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, qualityConfig.maxPixelRatio));
    renderer.shadowMap.enabled = Boolean(qualityConfig.shadows);
    waterAndSky.applyQuality(qualityConfig);
    sectors.applyQuality(qualityConfig);
    livingCity.applyQuality(qualityConfig);
    saveSettings(settings);
  };

  const toggleSetting = (key) => {
    settings[key] = !settings[key];
    if (key === 'showEnturLive') livingCity.setEnturVisible(settings.showEnturLive);
    if (key === 'audioEnabled') audio.setEnabled(settings.audioEnabled);
    saveSettings(settings);
    hud?.syncSettingsInputs();
  };

  const cycleSnapTurn = () => {
    const order = [30, 45, 0];
    const next = order[(order.indexOf(settings.snapTurnDeg) + 1) % order.length];
    settings.snapTurnDeg = next;
    saveSettings(settings);
    hud?.syncSettingsInputs();
  };

  const player = new PlayerController(
    renderer,
    scene,
    camera,
    terrain,
    sectors,
    landmarks,
    settings,
    {
      toggleSetting,
      cycleSnapTurn,
      onOverviewChanged: (active) => hud?.updateOverviewState(active),
      onInteractKey: () => {
        if (hud?.nearestLandmark) {
          landmarks.markVisited(hud.nearestLandmark.id, true);
        }
      },
    }
  );

  // Spawn on the sunny wooden pier at Pollen looking south across Pollen harbor & Tyholmen!
  const spawn = manifest.spawn || { x: -75.7, z: 50.1 };
  await player.spawnAt(spawn.x, spawn.z, 3.08);

  // 4. Minimap & HUD
  const minimap = new Minimap(
    document.getElementById('minimap-canvas'),
    document.getElementById('fullmap-canvas'),
    manifest,
    {
      onTravel: (wx, wz) => {
        document.getElementById('dialog-map').close();
        player.travelTo(wx, wz);
      },
    }
  );

  let xrSupported = false;
  if (navigator.xr && typeof navigator.xr.isSessionSupported === 'function') {
    try {
      xrSupported = await navigator.xr.isSessionSupported('immersive-vr');
    } catch {
      xrSupported = false;
    }
  }

  const startVRSession = async () => {
    audio.unlock();
    if (!navigator.xr) {
      hud.showToast('WebXR er ikke tilgjengelig i denne nettleseren. Åpne HTTPS-lenken i Meta Quest Browser.');
      return;
    }
    if (currentXRSession) {
      await currentXRSession.end();
      return;
    }
    try {
      const supported = await navigator.xr.isSessionSupported('immersive-vr');
      if (!supported) {
        hud.showToast('Ingen VR-briller funnet her. Åpne HTTPS-lenken på Meta Quest 2 for «Start i VR».');
        return;
      }
      // Switch to 72 Hz Quest profile automatically on VR entry for rock-solid framerate!
      if (settings.quality !== 'quest') {
        applyQualitySetting('quest');
      }
      const session = await navigator.xr.requestSession('immersive-vr', {
        optionalFeatures: ['local-floor', 'bounded-floor', 'hand-tracking'],
      });
      currentXRSession = session;
      session.addEventListener('end', () => {
        currentXRSession = null;
        player.onExitVR();
      });
      hud.hideStartScreen();
      await renderer.xr.setSession(session);
      player.onEnterVR();
    } catch (err) {
      hud.showToast(`Kunne ikke starte WebXR: ${err.message || err}`);
    }
  };

  hud = new HudAndDialogs(manifest, liveApis, landmarks, settings, {
    onStartBrowser: () => {
      audio.unlock();
    },
    onStartVR: startVRSession,
    onToggleOverview: () => player.setOverviewMode(!player.overviewMode),
    onReturnPollen: () => player.returnToPollen(),
    onTravel: (wx, wz) => player.travelTo(wx, wz),
    onChangeSetting: (key, val) => {
      if (key === 'quality') applyQualitySetting(val);
      else {
        settings[key] = val;
        if (key === 'showEnturLive') livingCity.setEnturVisible(val);
        if (key === 'audioEnabled') audio.setEnabled(val);
        saveSettings(settings);
      }
      hud.updateEnvironment(
        liveApis.latestWeather,
        liveApis.latestTide,
        liveApis.latestEntur.length,
        liveApis.status.entur === 'ok'
      );
    },
    onResetProgress: () => {
      landmarks.visitedSet.clear();
      saveProgress({ visited: [] });
    },
    onTouchMove: (nx, ny) => player.setTouchMove(nx, ny),
    onTouchLook: (dx, dy) => player.applyTouchLook(dx, dy),
    onTouchSprint: (flag) => player.setTouchSprint(flag),
  });

  landmarks.onDiscover = (lm, isFirstTime) => {
    hud.updateProgressBadge();
    if (isFirstTime) {
      audio.playDiscoveryChime();
      hud.showToast(`★ Besøksmerke samlet: ${lm.name} (${landmarks.getVisitedCount()}/6)`);
    }
  };
  landmarks.onOpenCard = (lm) => {
    if (!player.isVR) {
      hud.openDiscoverDialog(lm);
    }
  };

  livingCity.setEnturVisible(settings.showEnturLive);
  hud.setReady(xrSupported);

  // 5. Non-blocking background live API refresh (weather, Kartverket tide, Entur live buses/ferries)
  const refreshLiveEnvironment = async () => {
    const [weather, tide] = await Promise.all([liveApis.fetchWeather(), liveApis.fetchTide()]);
    if (tide?.live) {
      waterAndSky.setTideMeters(tide.meters);
      terrain.waterLevel = WORLD_CONFIG.waterLevelBase + tide.meters;
    }
    hud.updateEnvironment(weather, tide, liveApis.latestEntur.length, liveApis.status.entur === 'ok');
  };

  const refreshEntur = async () => {
    if (!settings.showEnturLive) return;
    const vehicles = await liveApis.fetchEnturVehicles();
    livingCity.updateEnturVehicles(vehicles);
    hud.updateEnvironment(
      liveApis.latestWeather,
      liveApis.latestTide,
      vehicles.length,
      liveApis.status.entur === 'ok'
    );
  };

  refreshLiveEnvironment();
  refreshEntur();
  setInterval(refreshEntur, 15000);
  setInterval(refreshLiveEnvironment, 10 * 60 * 1000);

  // 6. Responsive Resize
  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  // Expose lightweight runtime inspection API for automated verification
  window.__BYVANDRING__ = {
    manifest,
    player,
    terrain,
    sectors,
    landmarks,
    liveApis,
    livingCity,
    waterAndSky,
    settings,
    getDiagnostics: () => ({
      pos: { x: +player.position.x.toFixed(2), y: +player.position.y.toFixed(2), z: +player.position.z.toFixed(2) },
      distFromPollen: +Math.hypot(player.position.x, player.position.z).toFixed(1),
      playableRadius: WORLD_CONFIG.playableRadius,
      loadedSectors: Array.from(sectors.detailGroups.keys()),
      terrainMeshes: sectors.terrainMeshes.size,
      visitedCount: landmarks.getVisitedCount(),
      surface: player.currentSurface,
      isVR: player.isVR,
      enturCount: liveApis.latestEntur.length,
    }),
  };

  // 7. Main WebXR-compatible Animation Loop (`setAnimationLoop` works identically in 2D & Quest 2!)
  let prevTime = performance.now();
  let minimapFrame = 0;

  renderer.setAnimationLoop((now) => {
    const dt = Math.min(0.05, Math.max(0.001, (now - prevTime) / 1000));
    prevTime = now;

    player.update(dt);
    sectors.update(player.position);
    waterAndSky.update(dt, player.position);
    livingCity.update(dt);
    const nearestLm = landmarks.update(dt, player.position);
    audio.update(dt, player.position, player.moveSpeed, player.currentSurface);

    if (!player.isVR) {
      hud.updatePlayerStatus(player.position, nearestLm);
      minimapFrame++;
      if (minimapFrame % 3 === 0) {
        minimap.render(
          player.position,
          player.yaw,
          landmarks.landmarks,
          landmarks.visitedSet,
          liveApis.latestEntur,
          settings.showEnturLive,
          hud.isMapDialogOpen()
        );
      }
    }

    renderer.render(scene, camera);
  });
}

bootstrap().catch((err) => {
  console.error('Byvandring VR · Arendal startup error:', err);
});
