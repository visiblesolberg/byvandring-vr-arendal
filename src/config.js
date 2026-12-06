// Byvandring VR · Arendal — Configuration & Visual Palette

export const WORLD_CONFIG = {
  dataBaseUrl: './data/arendal-v1',
  centerLat: 58.4605,
  centerLon: 8.7697,
  metersPerDegLat: 111320,
  metersPerDegLon: 111320 * Math.cos((58.4605 * Math.PI) / 180),
  playableRadius: 3000,
  warningRadius: 2780,
  worldHalf: 3150,
  sectorCount: 9,
  sectorSize: 700,
  cellsPerSector: 56,
  gridN: 505,
  heightScale: 50,
  waterLevelBase: 0.0,
  playerHeight: 1.68,
  playerRadius: 0.42,
  walkSpeed: 4.4,
  runSpeed: 8.4,
  vrWalkSpeed: 3.6,
};

export function llToXZ(lat, lon) {
  return {
    x: (lon - WORLD_CONFIG.centerLon) * WORLD_CONFIG.metersPerDegLon,
    z: -(lat - WORLD_CONFIG.centerLat) * WORLD_CONFIG.metersPerDegLat,
  };
}

export function xzToLL(x, z) {
  return {
    lat: WORLD_CONFIG.centerLat - z / WORLD_CONFIG.metersPerDegLat,
    lon: WORLD_CONFIG.centerLon + x / WORLD_CONFIG.metersPerDegLon,
  };
}

// Warm Summer Sørlandet Palette (stylized, vibrant, crisp sunlit contrast)
export const PALETTE = {
  skyZenith: 0x1e6fd9,
  skyHorizon: 0x89ccf5,
  sunGlow: 0xfff3d1,
  fogColor: 0xaad8f5,
  waterDeep: 0x0b5e7e,
  waterShallow: 0x1c99a8,
  waterFoam: 0xe8fbff,
  // Authentic Arendal / Tyholmen painted wood facade palette
  facades: [
    '#F9F6EE', // Sørland classic white
    '#F5EFE2', // Warm cream white
    '#E8B84B', // Arendal ochre yellow
    '#C9543C', // Sørland terracotta / Falu red
    '#5B84A2', // Coastal slate blue
    '#E6C99E', // Warm sand timber
    '#D97B48', // Warm sunlit apricot
    '#8EA895', // Historic sage green
    '#F3F0E8', // Bright white wood
    '#D9A13B', // Deep mustard ochre
  ],
  roofs: {
    terracotta: '#B54D32',
    darkSlate: '#2F3640',
    warmRed: '#9E3E2A',
    charcoal: '#3A414A',
    copper: '#4B8273',
  },
};

export const QUALITY_PRESETS = {
  quest: {
    id: 'quest',
    label: 'Quest 2 / 72 Hz',
    maxPixelRatio: 1.15,
    shadows: false,
    shadowMapSize: 1024,
    activeSectorRadius: 1, // 3x3 detail sectors around player (2100m x 2100m!)
    horizonRingRadius: 3,  // Terrain mesh visible out to full 3km+
    maxPedestrians: 22,
    maxCars: 10,
    maxBoats: 14,
    maxSeagulls: 8,
    maxTreesPerSector: 70,
    fogNear: 680,
    fogFar: 2600,
  },
  desktop: {
    id: 'desktop',
    label: 'Høy / Desktop',
    maxPixelRatio: 2.0,
    shadows: true,
    shadowMapSize: 2048,
    activeSectorRadius: 2, // 5x5 detail sectors around player
    horizonRingRadius: 4,
    maxPedestrians: 48,
    maxCars: 22,
    maxBoats: 26,
    maxSeagulls: 16,
    maxTreesPerSector: 160,
    fogNear: 1100,
    fogFar: 3800,
  },
};

export function detectDefaultQuality() {
  const ua = navigator.userAgent || '';
  if (/OculusBrowser|Quest|MobileVR|Android|iPhone|iPad/i.test(ua)) {
    return 'quest';
  }
  return 'desktop';
}

export const STORAGE_KEYS = {
  progress: 'byvandring-arendal-progress-v1',
  settings: 'byvandring-arendal-settings-v1',
};

export function loadSettings() {
  const defaults = {
    quality: detectDefaultQuality(),
    snapTurnDeg: 30,
    comfortVignette: true,
    showEnturLive: true,
    audioEnabled: true,
  };
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.settings);
    if (!raw) return defaults;
    return { ...defaults, ...JSON.parse(raw) };
  } catch {
    return defaults;
  }
}

export function saveSettings(settings) {
  try {
    localStorage.setItem(STORAGE_KEYS.settings, JSON.stringify(settings));
  } catch {
    // ignore storage quota errors
  }
}

export function loadProgress() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.progress);
    if (!raw) return { visited: [] };
    const parsed = JSON.parse(raw);
    return { visited: Array.isArray(parsed.visited) ? parsed.visited : [] };
  } catch {
    return { visited: [] };
  }
}

export function saveProgress(progress) {
  try {
    localStorage.setItem(STORAGE_KEYS.progress, JSON.stringify(progress));
  } catch {
    // ignore
  }
}
