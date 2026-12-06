import * as THREE from 'three';
import { PALETTE, WORLD_CONFIG } from '../config.js';

/**
 * Warm Sørlandet Summer Sky Dome, Sun Disc, Drifting Clouds,
 * Crisp Sun/Sky Lighting, and Animated Sparkling Blue-Green Coastal Water.
 */
export class WaterAndSky {
  constructor(scene, qualityConfig) {
    this.scene = scene;
    this.time = 0;
    this.tideOffset = 0;
    this.clouds = [];

    this._setupLighting(qualityConfig);
    this._setupSkyDome();
    this._setupClouds();
    this._setupWater();
    this._setupBoundaryIndicator();
  }

  _setupLighting(qualityConfig) {
    // Warm golden summer afternoon sun from South-Southwest (classic Pollen golden light!)
    this.sunDir = new THREE.Vector3(-0.48, 0.68, 0.55).normalize();

    this.hemiLight = new THREE.HemisphereLight(0x88cfff, 0x7c745e, 0.92);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xfff5dc, 1.95);
    this.sunLight.position.copy(this.sunDir).multiplyScalar(320);
    this.sunLight.castShadow = Boolean(qualityConfig.shadows);
    this.sunLight.shadow.mapSize.set(qualityConfig.shadowMapSize, qualityConfig.shadowMapSize);
    this.sunLight.shadow.camera.near = 20;
    this.sunLight.shadow.camera.far = 750;
    const d = 175;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0005;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    // Subtle cool coastal rim fill so shadow sides stay colorful and crisp (never muddy grey)
    this.fillLight = new THREE.DirectionalLight(0x7cc4fa, 0.42);
    this.fillLight.position.set(160, 90, -180);
    this.scene.add(this.fillLight);

    this.scene.fog = new THREE.Fog(PALETTE.fogColor, qualityConfig.fogNear, qualityConfig.fogFar);
  }

  _setupSkyDome() {
    const skyGeo = new THREE.SphereGeometry(4800, 32, 20);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        uZenith: { value: new THREE.Color(PALETTE.skyZenith) },
        uHorizon: { value: new THREE.Color(PALETTE.skyHorizon) },
        uWarmGlow: { value: new THREE.Color(PALETTE.sunGlow) },
        uSunDir: { value: this.sunDir.clone() },
      },
      vertexShader: `
        varying vec3 vWorldDir;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldDir = normalize(position);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 uZenith;
        uniform vec3 uHorizon;
        uniform vec3 uWarmGlow;
        uniform vec3 uSunDir;
        varying vec3 vWorldDir;
        void main() {
          vec3 d = normalize(vWorldDir);
          float h = clamp(d.y, 0.0, 1.0);
          vec3 col = mix(uHorizon, uZenith, pow(h, 0.58));
          float sunAmt = max(dot(d, normalize(uSunDir)), 0.0);
          col += uWarmGlow * pow(sunAmt, 12.0) * 0.35;
          col += vec3(1.0, 0.99, 0.92) * smoothstep(0.9972, 0.9994, sunAmt) * 1.4;
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    this.skyMesh = new THREE.Mesh(skyGeo, skyMat);
    this.skyMesh.frustumCulled = false;
    this.scene.add(this.skyMesh);
  }

  _setupClouds() {
    const cloudGroup = new THREE.Group();
    const cloudMat = new THREE.MeshLambertMaterial({ color: 0xfffefa, transparent: true, opacity: 0.9 });
    const puffGeo = new THREE.IcosahedronGeometry(1, 1);

    for (let i = 0; i < 24; i++) {
      const c = new THREE.Group();
      const angle = (i / 24) * Math.PI * 2 + (i % 3) * 0.2;
      const rad = 750 + (i % 5) * 480;
      c.position.set(Math.cos(angle) * rad, 340 + (i % 4) * 55, Math.sin(angle) * rad);
      const puffs = 3 + (i % 3);
      for (let p = 0; p < puffs; p++) {
        const m = new THREE.Mesh(puffGeo, cloudMat);
        const s = 34 + ((i * 7 + p * 13) % 28);
        m.scale.set(s * 1.65, s * 0.58, s * 1.15);
        m.position.set((p - puffs * 0.5) * 32, (p % 2) * 8, ((p * 17) % 14) - 7);
        c.add(m);
      }
      c.userData.speed = 2.5 + (i % 4) * 0.8;
      cloudGroup.add(c);
      this.clouds.push(c);
    }
    this.scene.add(cloudGroup);
  }

  _setupWater() {
    // Full 14km water plane extending seamlessly past the 3km playable fjord horizon from any edge
    const waterGeo = new THREE.PlaneGeometry(14000, 14000, 72, 72);
    waterGeo.rotateX(-Math.PI / 2);

    this.waterMat = new THREE.ShaderMaterial({
      transparent: true,
      uniforms: {
        uTime: { value: 0 },
        uSunDir: { value: this.sunDir.clone() },
        uDeepColor: { value: new THREE.Color(PALETTE.waterDeep) },
        uShallowColor: { value: new THREE.Color(PALETTE.waterShallow) },
        uFoamColor: { value: new THREE.Color(PALETTE.waterFoam) },
        uFogColor: { value: new THREE.Color(PALETTE.fogColor) },
        uFogNear: { value: 1100.0 },
        uFogFar: { value: 3800.0 },
      },
      vertexShader: `
        uniform float uTime;
        varying vec3 vWorldPos;
        varying float vWave;
        void main() {
          vec3 p = position;
          float w = sin(p.x * 0.08 + uTime * 1.35) * 0.06
                  + cos(p.z * 0.095 - uTime * 1.1) * 0.055
                  + sin((p.x + p.z) * 0.045 + uTime * 0.7) * 0.04;
          p.y += w;
          vWave = w;
          vec4 wp = modelMatrix * vec4(p, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform vec3 uSunDir;
        uniform vec3 uDeepColor;
        uniform vec3 uShallowColor;
        uniform vec3 uFoamColor;
        uniform vec3 uFogColor;
        uniform float uFogNear;
        uniform float uFogFar;
        varying vec3 vWorldPos;
        varying float vWave;

        void main() {
          vec3 V = normalize(cameraPosition - vWorldPos);
          // Animated crisp summer wave normal
          float nx = cos(vWorldPos.x * 0.24 + uTime * 1.8) * 0.08
                   + sin((vWorldPos.x * 0.13 - vWorldPos.z * 0.17) + uTime * 1.3) * 0.06;
          float nz = sin(vWorldPos.z * 0.26 - uTime * 1.55) * 0.08
                   + cos((vWorldPos.z * 0.15 + vWorldPos.x * 0.11) - uTime * 1.1) * 0.06;
          vec3 N = normalize(vec3(nx, 1.0, nz));

          float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.0);
          vec3 waterCol = mix(uDeepColor, uShallowColor, 0.38 + fresnel * 0.55 + vWave * 1.4);

          // Sparkling summer sun specular glints
          vec3 H = normalize(normalize(uSunDir) + V);
          float spec = pow(max(dot(N, H), 0.0), 96.0);
          float broadSpec = pow(max(dot(N, H), 0.0), 18.0) * 0.22;
          waterCol += vec3(1.0, 0.97, 0.86) * (spec * 1.25 + broadSpec);

          // Subtle turquoise wave crest highlight
          float crest = smoothstep(0.06, 0.13, vWave);
          waterCol = mix(waterCol, uFoamColor, crest * 0.16);

          // Distance fog blend
          float dist = length(cameraPosition - vWorldPos);
          float fogFactor = smoothstep(uFogNear, uFogFar, dist);
          waterCol = mix(waterCol, uFogColor, fogFactor);

          gl_FragColor = vec4(waterCol, 0.91);
        }
      `,
    });

    this.waterMesh = new THREE.Mesh(waterGeo, this.waterMat);
    this.waterMesh.position.y = WORLD_CONFIG.waterLevelBase;
    this.waterMesh.name = 'arendal_fjord_water';
    this.scene.add(this.waterMesh);
  }

  _setupBoundaryIndicator() {
    // Soft coastal marker buoys / floating beacon ring ONLY visible when player approaches 3000m radius
    // (Never draws an ugly wall through town!)
    const ringGeo = new THREE.RingGeometry(WORLD_CONFIG.playableRadius - 3, WORLD_CONFIG.playableRadius + 3, 128);
    ringGeo.rotateX(-Math.PI / 2);
    this.boundaryMat = new THREE.MeshBasicMaterial({
      color: 0xffd166,
      transparent: true,
      opacity: 0.0,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.boundaryRing = new THREE.Mesh(ringGeo, this.boundaryMat);
    this.boundaryRing.position.y = 1.2;
    this.scene.add(this.boundaryRing);
  }

  applyQuality(qualityConfig) {
    this.sunLight.castShadow = Boolean(qualityConfig.shadows);
    this.sunLight.shadow.mapSize.set(qualityConfig.shadowMapSize, qualityConfig.shadowMapSize);
    if (this.sunLight.shadow.map) {
      this.sunLight.shadow.map.dispose();
      this.sunLight.shadow.map = null;
    }
    this.scene.fog.near = qualityConfig.fogNear;
    this.scene.fog.far = qualityConfig.fogFar;
    this.waterMat.uniforms.uFogNear.value = qualityConfig.fogNear;
    this.waterMat.uniforms.uFogFar.value = qualityConfig.fogFar;
  }

  setTideMeters(tideMeters) {
    // Clamp live tide offset gently so piers stay nicely above water
    this.tideOffset = Math.max(-0.35, Math.min(0.45, tideMeters));
    this.waterMesh.position.y = WORLD_CONFIG.waterLevelBase + this.tideOffset;
  }

  update(dt, playerPos) {
    this.time += dt;
    this.waterMat.uniforms.uTime.value = this.time;

    // Keep shadow frustum & sky centered around player so shadows stay crisp wherever you walk
    if (playerPos) {
      this.skyMesh.position.set(playerPos.x, 0, playerPos.z);
      this.sunLight.target.position.set(playerPos.x, playerPos.y, playerPos.z);
      this.sunLight.position
        .copy(this.sunLight.target.position)
        .addScaledVector(this.sunDir, 280);

      // Gently reveal soft ground ring ONLY when approaching the 3 km radius edge
      const dist = Math.hypot(playerPos.x, playerPos.z);
      const warnT = Math.max(0, Math.min(1, (dist - WORLD_CONFIG.warningRadius) / 220));
      this.boundaryMat.opacity = warnT * 0.55;
      this.boundaryRing.position.y = Math.max(1.5, playerPos.y + 0.6);
    }

    // Drift summer clouds slowly
    for (let i = 0; i < this.clouds.length; i++) {
      const c = this.clouds[i];
      c.position.x += c.userData.speed * dt;
      if (c.position.x > 3400) c.position.x = -3400;
    }
  }
}
