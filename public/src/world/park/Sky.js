import * as THREE from 'three';

/**
 * 2.4 Sky, sun and time of day for the lake park (its own scene, its own lights).
 *
 * Preetham daylight sky (the three.js Sky shader, adapted: an exposure scale, a clamped sun disc that
 * glows without flooding the bloom, a night sky with a city glow on the horizon). The sun follows the
 * real path for Gyeongsan (35.8°N) in late spring: up ~05:20, ~72° at noon, down ~19:35. The image
 * light (PMREM of the sky + a ground disc) is rebuilt when the sun has moved noticeably.
 */
const LAT = (35.8 * Math.PI) / 180;
const DECL = (19 * Math.PI) / 180;

const SKY_VERT = /* glsl */ `
uniform vec3 sunPosition;
uniform float rayleigh, turbidity, mieCoefficient;
uniform vec3 up;
varying vec3 vWorldPosition, vSunDirection, vBetaR, vBetaM;
varying float vSunfade, vSunE;
const float e = 2.71828182845904523536028747135266249775724709369995957;
const float pi = 3.141592653589793238462643383279502884197169;
const vec3 totalRayleigh = vec3(5.804542996261093E-6, 1.3562911419845635E-5, 3.0265902468824876E-5);
const vec3 MieConst = vec3(1.8399918514433978E14, 2.7798023919660528E14, 4.0790479543861094E14);
const float cutoffAngle = 1.6110731556870734;
const float steepness = 1.5;
const float EE = 1000.0;
float sunIntensity(float zenithAngleCos) {
  zenithAngleCos = clamp(zenithAngleCos, -1.0, 1.0);
  return EE * max(0.0, 1.0 - pow(e, -((cutoffAngle - acos(zenithAngleCos)) / steepness)));
}
vec3 totalMie(float T) { float c = (0.2 * T) * 10E-18; return 0.434 * c * MieConst; }
void main() {
  vec4 worldPosition = modelMatrix * vec4(position, 1.0);
  vWorldPosition = worldPosition.xyz;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position.z = gl_Position.w;
  vSunDirection = normalize(sunPosition);
  vSunE = sunIntensity(dot(vSunDirection, up));
  vSunfade = 1.0 - clamp(1.0 - exp((sunPosition.y / 450000.0)), 0.0, 1.0);
  float rayleighCoefficient = rayleigh - (1.0 * (1.0 - vSunfade));
  vBetaR = totalRayleigh * rayleighCoefficient;
  vBetaM = totalMie(turbidity) * mieCoefficient;
}`;

const SKY_FRAG = /* glsl */ `
varying vec3 vWorldPosition, vSunDirection, vBetaR, vBetaM;
varying float vSunfade, vSunE;
uniform float mieDirectionalG, uExposure, uNight, uDisc;
uniform vec3 up, uNightZenith, uNightHorizon;
// Phase 2: drifting cumulus layer (value-noise fbm on a plane 1.5 km up)
uniform float uCloudTime, uCloudCover;
float cHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float cNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(cHash(i), cHash(i + vec2(1, 0)), u.x), mix(cHash(i + vec2(0, 1)), cHash(i + vec2(1, 1)), u.x), u.y);
}
float cFbm(vec2 p) {
  float v = 0.0, a = 0.5;
  for (int i = 0; i < CLOUD_OCT; i++) { v += a * cNoise(p); p = p * 2.03 + vec2(1.7, 9.2); a *= 0.5; }
  return v;
}
const float pi = 3.141592653589793238462643383279502884197169;
const float rayleighZenithLength = 8.4E3;
const float mieZenithLength = 1.25E3;
const float sunAngularDiameterCos = 0.99995;
const float THREE_OVER_SIXTEENPI = 0.05968310365946075;
const float ONE_OVER_FOURPI = 0.07957747154594767;
float rayleighPhase(float cosTheta) { return THREE_OVER_SIXTEENPI * (1.0 + pow(cosTheta, 2.0)); }
float hgPhase(float cosTheta, float g) {
  float g2 = pow(g, 2.0);
  float inverse = 1.0 / pow(1.0 - 2.0 * g * cosTheta + g2, 1.5);
  return ONE_OVER_FOURPI * ((1.0 - g2) * inverse);
}
void main() {
  vec3 direction = normalize(vWorldPosition - cameraPosition);
  float dy = direction.y;
  direction.y = max(direction.y, 0.0);
  direction = normalize(direction);
  float zenithAngle = acos(max(0.0, dot(up, direction)));
  float inverse = 1.0 / (cos(zenithAngle) + 0.15 * pow(93.885 - ((zenithAngle * 180.0) / pi), -1.253));
  float sR = rayleighZenithLength * inverse;
  float sM = mieZenithLength * inverse;
  vec3 Fex = exp(-(vBetaR * sR + vBetaM * sM));
  float cosTheta = dot(direction, vSunDirection);
  float rPhase = rayleighPhase(cosTheta * 0.5 + 0.5);
  vec3 betaRTheta = vBetaR * rPhase;
  float mPhase = hgPhase(cosTheta, mieDirectionalG);
  vec3 betaMTheta = vBetaM * mPhase;
  vec3 Lin = pow(vSunE * ((betaRTheta + betaMTheta) / (vBetaR + vBetaM)) * (1.0 - Fex), vec3(1.5));
  Lin *= mix(vec3(1.0), pow(vSunE * ((betaRTheta + betaMTheta) / (vBetaR + vBetaM)) * Fex, vec3(1.0 / 2.0)), clamp(pow(1.0 - dot(up, vSunDirection), 5.0), 0.0, 1.0));
  vec3 L0 = vec3(0.1) * Fex;
  float sundisk = smoothstep(sunAngularDiameterCos, sunAngularDiameterCos + 0.00002, cosTheta) * uDisc;
  L0 += (vSunE * 19000.0 * Fex) * sundisk;
  vec3 texColor = (Lin + L0) * 0.04 + vec3(0.0, 0.0003, 0.00075);
  vec3 col = pow(texColor, vec3(1.0 / (1.2 + (1.2 * vSunfade)))) * uExposure;
  col = min(col, vec3(7.0));
  // Phase 2 clouds: white tops lit by the sun, grey bellies, a bright rim towards the sun;
  // thin out to haze near the horizon. Dimmed at night.
  if (dy > 0.0 && uCloudCover > 0.0) {
    vec2 cp = direction.xz / (direction.y + 0.12) * 7.0 + vec2(uCloudTime * 0.03, uCloudTime * 0.012);
    float n = cFbm(cp);
    float shape = cFbm(cp * 0.35 + 3.1);
    float d = smoothstep(0.93 - uCloudCover, 1.06 - uCloudCover, n * 0.55 + shape * 0.65); // puffy: crisp edges
    float light = clamp(0.78 + (cFbm(cp + vSunDirection.xz * 0.35) - n) * 2.0, 0.45, 1.1);
    float rim = pow(max(cosTheta, 0.0), 10.0) * (1.0 - d) * 1.4;
    float day = smoothstep(-0.05, 0.2, vSunDirection.y);
    vec3 cTop = mix(vec3(1.0, 0.78, 0.6), vec3(1.0, 0.99, 0.97), smoothstep(0.05, 0.35, vSunDirection.y));
    // brighter than the sky behind (white tops), blue-grey shaded bellies
    vec3 cloud = mix(vec3(0.62, 0.66, 0.74), cTop, light) * (1.45 + rim) * uExposure * mix(0.08, 1.0, day);
    float fade = smoothstep(0.0, 0.16, dy);
    col = mix(col, cloud, d * fade * 0.94);
  }
  // night: dark blue zenith, an orange-grey city glow along the horizon
  vec3 night = mix(uNightHorizon, uNightZenith, pow(direction.y, 0.45));
  col = mix(col, night, uNight);
  // below the horizon (seen past the far ground): fade to the haze colour
  col = mix(col, mix(uNightHorizon, col, 0.6), smoothstep(0.0, -0.08, dy));
  gl_FragColor = vec4(col, 1.0);
}`;

export function makeSkyMaterial(octaves = 5) {
  return new THREE.ShaderMaterial({
    name: 'ParkSky',
    uniforms: {
      turbidity: { value: 3.2 },
      rayleigh: { value: 1.4 },
      mieCoefficient: { value: 0.006 },
      mieDirectionalG: { value: 0.82 },
      sunPosition: { value: new THREE.Vector3() },
      up: { value: new THREE.Vector3(0, 1, 0) },
      uExposure: { value: 0.75 },
      uNight: { value: 0 },
      uDisc: { value: 1 },
      uNightZenith: { value: new THREE.Color(0.006, 0.009, 0.022) },
      uNightHorizon: { value: new THREE.Color(0.06, 0.05, 0.055) },
      uCloudTime: { value: 0 },
      uCloudCover: { value: 0.38 },
    },
    defines: { CLOUD_OCT: octaves },
    vertexShader: SKY_VERT,
    fragmentShader: SKY_FRAG,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
  });
}

const lerp = (a, b, t) => a + (b - a) * t;
const sstep = (a, b, x) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const deg = (r) => (r * 180) / Math.PI;

export class SkySystem {
  constructor({ renderer, scene, quality }) {
    this.renderer = renderer;
    this.scene = scene;
    this.material = makeSkyMaterial(quality === 'high' ? 5 : quality === 'medium' ? 4 : 3); // cloud noise octaves
    this.mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), this.material);
    this.mesh.scale.setScalar(900);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -10;
    this.mesh.layers.enable(2);
    this.mesh.name = 'Sky';
    scene.add(this.mesh);

    this.sun = new THREE.DirectionalLight(0xffffff, 3);
    this.sun.name = 'Sun';
    this.sun.castShadow = true;
    this.shadowRange = { high: 45, medium: 38, low: 30 }[quality] ?? 38; // ±45 m at most around the player
    const sc = this.sun.shadow.camera;
    sc.left = sc.bottom = -this.shadowRange;
    sc.right = sc.top = this.shadowRange;
    sc.near = 1;
    sc.far = 260;
    this.sun.shadow.bias = -0.0005;
    this.sun.shadow.normalBias = 0.05;
    this.sun.shadow.mapSize.set(1024, 1024);
    this.throttle = false; // 2.8 (LakePark._applyThrottle)
    this.shadowSkipped = 0;
    scene.add(this.sun, this.sun.target);
    this.hemi = new THREE.HemisphereLight(0x8fa4c4, 0x3b3a2c, 0.15);
    scene.add(this.hemi);

    // image-based light: the sky + a ground disc, prefiltered
    this.envScene = new THREE.Scene();
    this.envSky = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), this.material);
    this.envSky.scale.setScalar(100);
    this.envScene.add(this.envSky);
    this.groundMat = new THREE.MeshBasicMaterial({ color: 0x3a3a2a, side: THREE.DoubleSide });
    const ground = new THREE.Mesh(new THREE.CircleGeometry(48, 24), this.groundMat);
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -2;
    this.envScene.add(ground);
    this.envGround = ground;
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.envRT = null;
    this._envElev = -99;
    this._envTimer = 0;

    // aerial perspective only far away (clear air near the player): linear fog from 150 m, in the
    // horizon's colour, so distant roads and blocks fade into the sky instead of hitting a wall
    this.fog = new THREE.Fog(0xb8c4ce, 150, 760);
    scene.fog = this.fog;
    this.hours = 15.5;
    this.speed = 1 / 75; // game hours per real second (a day in 30 minutes)
    this.paused = false;
    this.sunDir = new THREE.Vector3();
    this.sunColor = new THREE.Color();
    this.night = { value: 0 }; // 0 day .. 1 night (lamps, windows)
    this.light = 1; // overall daylight level (water body colour)
    this.skyZenith = new THREE.Color();
    this.skyHorizon = new THREE.Color();
    this.envIntensity = 1;
    this.update(0, new THREE.Vector3(), true);
  }

  setShadowSize(size) {
    if (this.sun.shadow.mapSize.x === size) return;
    this.sun.shadow.mapSize.set(size, size);
    this.sun.shadow.map?.dispose();
    this.sun.shadow.map = null;
  }

  setTime(h) {
    this.hours = ((h % 24) + 24) % 24;
    this._envElev = -99; // rebuild the image light now
  }

  get label() {
    const h = Math.floor(this.hours), m = Math.floor((this.hours - h) * 60);
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }

  /** Sun position for the current hour: elevation, azimuth (from north, clockwise). */
  _sunAngles() {
    const H = ((this.hours - 12.4) * 15 * Math.PI) / 180;
    const sinEl = Math.sin(LAT) * Math.sin(DECL) + Math.cos(LAT) * Math.cos(DECL) * Math.cos(H);
    const el = Math.asin(sinEl);
    const cosAz = (Math.sin(DECL) - Math.sin(el) * Math.sin(LAT)) / (Math.cos(el) * Math.cos(LAT));
    let az = Math.acos(Math.max(-1, Math.min(1, cosAz)));
    if (H > 0) az = 2 * Math.PI - az;
    return { el, az };
  }

  update(dt, camPos, force = false) {
    if (!this.paused) this.hours = (this.hours + dt * this.speed) % 24;
    const { el, az } = this._sunAngles();
    // north = +z, east = -x
    this.sunDir.set(-Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)).normalize();
    const U = this.material.uniforms;
    U.uCloudTime.value += dt; // clouds drift (real time)
    U.sunPosition.value.copy(this.sunDir).multiplyScalar(400000);
    const elD = deg(el);
    const night = 1 - sstep(-7, 1.5, elD);
    this.night.value = night;
    U.uNight.value = sstep(-3, -12, elD) * 0.92 + night * 0.08;
    U.uDisc.value = sstep(-1, 1, elD);
    U.turbidity.value = lerp(5.5, 2.3, sstep(2, 30, elD)); // Phase 2: clearer blue by day (was 3.0)
    U.uExposure.value = lerp(0.95, 0.72, sstep(0, 25, elD));

    // direct light: warm and weak at the horizon, white at noon; the moon at night
    const day = sstep(-1.5, 18, elD);
    const warm = sstep(1, 32, elD);
    if (elD > -2) {
      this.sun.position.copy(this.sunDir).multiplyScalar(120);
      this.sunColor.setRGB(1.0, lerp(0.5, 0.95, warm), lerp(0.28, 0.88, warm));
      this.sun.intensity = 0.05 + 3.1 * day;
    } else {
      // moonlight from high in the south-east
      this.sun.position.set(-50, 90, -60);
      this.sunColor.setRGB(0.55, 0.66, 1.0);
      this.sun.intensity = 0.22 * night;
    }
    this.sun.color.copy(this.sunColor);
    this.hemi.intensity = lerp(0.18, 0.06, day) + 0.04;
    this.hemi.color.setRGB(lerp(0.25, 0.56, day), lerp(0.3, 0.66, day), lerp(0.5, 0.84, day));

    // colours for fog and water (approximate horizon / zenith of the analytic sky)
    const gold = sstep(-4, 4, elD) * (1 - sstep(6, 22, elD));
    this.skyHorizon.setRGB(lerp(0.62, 0.95, gold), lerp(0.71, 0.6, gold), lerp(0.82, 0.48, gold)).multiplyScalar(lerp(0.05, 1, sstep(-9, 3, elD)));
    this.skyZenith.setRGB(0.22, 0.38, 0.72).multiplyScalar(lerp(0.03, 1, sstep(-8, 8, elD)));
    this.fog.color.copy(this.skyHorizon).multiplyScalar(0.92);
    this.fog.near = lerp(150, 120, gold * 0.6 + night * 0.4);
    this.fog.far = lerp(760, 560, gold * 0.6 + night * 0.4);
    this.light = lerp(0.12, 1, day);
    this.groundMat.color.setRGB(0.2, 0.2, 0.15).multiplyScalar(lerp(0.05, 1, day));
    this.envIntensity = lerp(0.25, 1.0, day);
    if (this.scene.environmentIntensity !== undefined) this.scene.environmentIntensity = this.envIntensity;

    // shadow box follows the camera (snapped to texels: no shimmering edges)
    const r = this.shadowRange;
    const texel = (2 * r) / this.sun.shadow.mapSize.x;
    const cx = Math.round(camPos.x / texel) * texel, cz = Math.round(camPos.z / texel) * texel;
    this.sun.target.position.set(cx, camPos.y, cz);
    this.sun.position.add(this.sun.target.position);
    this.sun.target.updateMatrixWorld();
    // 2.8: below 'high', a still camera redraws the sun shadow every other frame
    // EMERGENCY 1.0 (shadow cache): the map is kept and redrawn every 3rd frame while the camera stands
    // still and every 2nd frame while it walks (turning doesn't matter: the box only follows its
    // position). A jump of more than 2 m (teleport, door) redraws at once. The shadow matrix is
    // updated only with the map, so a kept map still lines up exactly.
    if (this.throttle) {
      const move = Math.abs(camPos.x - this._spx) + Math.abs(camPos.y - this._spy) + Math.abs(camPos.z - this._spz);
      const still = cx === this._scx && cz === this._scz && move < 0.04;
      const every = still ? 3 : 2;
      this._shadowN = move > 2 || !(this._shadowN >= 0) ? 0 : (this._shadowN + 1) % every;
      this.sun.shadow.autoUpdate = false;
      this.sun.shadow.needsUpdate = this._shadowN === 0;
      if (this._shadowN !== 0) this.shadowSkipped++;
    } else this.sun.shadow.autoUpdate = true;
    this._scx = cx;
    this._scz = cz;
    this._spx = camPos.x;
    this._spy = camPos.y;
    this._spz = camPos.z;
    this.mesh.position.copy(camPos);

    // image light: rebuild only when the sun moved > 1.2° (Perf 3.0: the extra rebuild every 20 s was a
    // periodic hitch — a cube render + blur and a new texture for every lit material)
    if (force || Math.abs(elD - this._envElev) > 1.2) this.rebuildEnv(elD);
  }

  rebuildEnv(elD = deg(this._sunAngles().el)) {
    this._envElev = elD;
    this._envTimer = 20;
    const old = this.envRT;
    const prev = this.renderer.getRenderTarget();
    this.envRT = this.pmrem.fromScene(this.envScene, 0.04, 0.1, 300);
    this.renderer.setRenderTarget(prev);
    this.scene.environment = this.envRT.texture;
    old?.dispose();
  }

  dispose() {
    this.envRT?.dispose();
    this.pmrem.dispose();
    this.mesh.geometry.dispose();
    this.envSky.geometry.dispose();
    this.material.dispose();
    this.groundMat.dispose();
    this.envGround.geometry.dispose(); // 2.8: was left on the GPU at each unload
    this.sun.shadow.map?.dispose();
  }
}
