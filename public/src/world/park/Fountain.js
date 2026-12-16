import * as THREE from 'three';
import { PARK } from './layout.js';
import { sprayTexture, waterNormalTexture, graniteTexture } from './parkTextures.js';

/**
 * 2.4 Plaza fountain: a granite basin, its own small pool, a tall centre jet and a ring of twelve
 * arcing jets. The water columns are particles on the GPU (each one follows its own ballistic path,
 * so the CPU does nothing per frame); the show cycles slowly through heights. At night the jets are
 * lit from below in soft colours.
 */
export class Fountain {
  constructor({ quality }) {
    const { x, z, r } = PARK.fountain;
    this.group = new THREE.Group();
    this.group.name = 'Fountain';
    this.group.position.set(x, 0, z);
    this.disposables = [];
    // basin: a lathe profile (outer wall, rim, inner wall, floor)
    const prof = [[r + 0.35, 0.0], [r + 0.35, 0.42], [r + 0.42, 0.5], [r + 0.42, 0.56], [r - 0.05, 0.58], [r - 0.12, 0.52], [r - 0.12, 0.18], [r - 0.5, 0.12], [0.0, 0.12]].map(([a, b]) => new THREE.Vector2(a, b));
    const lathe = new THREE.LatheGeometry(prof, 72);
    const gran = graniteTexture();
    const stone = new THREE.MeshStandardMaterial({ map: gran, color: 0xd6d1c8, roughness: 0.6 });
    const basin = new THREE.Mesh(lathe, stone);
    basin.castShadow = true;
    basin.receiveShadow = true;
    basin.layers.enable(2);
    this.group.add(basin);
    this.disposables.push(lathe, stone);
    // centre pedestal (two tiers)
    const ped = new THREE.LatheGeometry([[0, 0.1], [0.9, 0.1], [0.9, 0.45], [0.55, 0.55], [0.45, 1.25], [1.6, 1.35], [1.6, 1.45], [0.35, 1.5], [0.25, 1.7], [0, 1.72]].map(([a, b]) => new THREE.Vector2(a, b)), 40);
    const pm = new THREE.Mesh(ped, stone);
    pm.castShadow = true;
    pm.receiveShadow = true;
    this.group.add(pm);
    this.disposables.push(ped);
    // pool surface: dark, glossy, rippled
    this.poolU = { uTime: { value: 0 } };
    const pool = new THREE.CircleGeometry(r - 0.12, 64);
    pool.rotateX(-Math.PI / 2);
    pool.translate(0, 0.42, 0);
    const poolMat = new THREE.MeshStandardMaterial({ color: 0x1d2a2c, roughness: 0.05, metalness: 0.0, normalMap: waterNormalTexture(256, 7), normalScale: new THREE.Vector2(0.18, 0.18), envMapIntensity: 1.0 });
    poolMat.onBeforeCompile = (sh) => {
      sh.uniforms.uTime = this.poolU.uTime;
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform float uTime;')
        .replace('#include <normal_fragment_maps>', `
vec2 nuv = vNormalMapUv * 3.0;
vec3 mapN = texture2D(normalMap, nuv + vec2(uTime * 0.05, uTime * 0.031)).xyz * 2.0 - 1.0;
mapN += texture2D(normalMap, nuv * 1.7 - vec2(uTime * 0.04, -uTime * 0.06)).xyz * 2.0 - 1.0;
mapN.xy *= normalScale;
normal = normalize(tbn * vec3(mapN.xy, 1.0));`);
    };
    const poolMesh = new THREE.Mesh(pool, poolMat);
    poolMesh.receiveShadow = true;
    this.group.add(poolMesh);
    this.disposables.push(pool, poolMat);

    // jets as particles: attribute a = (jet index, phase, spread seed, size seed)
    const count = { high: 5200, medium: 3600, low: 2400 }[quality] ?? 3600;
    const g = new THREE.BufferGeometry();
    const pos = new Float32Array(count * 3);
    const a = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) {
      const centre = i < count * 0.42;
      a[i * 4] = centre ? -1 : Math.floor(Math.random() * 12);
      a[i * 4 + 1] = Math.random();
      a[i * 4 + 2] = Math.random();
      a[i * 4 + 3] = Math.random();
    }
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aJet', new THREE.BufferAttribute(a, 4));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 3, 0), 12);
    this.uniforms = {
      uTime: { value: 0 },
      uCentreH: { value: 6.5 },
      uRingH: { value: 2.4 },
      uOn: { value: 1 },
      uMap: { value: sprayTexture() },
      uLight: { value: new THREE.Color(1, 1, 1) },
      uLed: { value: new THREE.Color(0, 0, 0) },
      uScale: { value: 300 },
      uR: { value: r - 0.6 },
    };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthWrite: false,
      vertexShader: /* glsl */ `
        attribute vec4 aJet;
        uniform float uTime, uCentreH, uRingH, uOn, uScale, uR;
        varying float vA;
        varying float vT;
        void main() {
          float g = 9.81;
          bool centre = aJet.x < 0.0;
          float h = centre ? uCentreH : uRingH;
          float v0 = sqrt(2.0 * g * max(h, 0.05));
          float life = centre ? 2.0 * v0 / g : 1.35;
          float t = fract(uTime / life + aJet.y) * life;
          vec3 p;
          if (centre) {
            float a = aJet.z * 6.2831;
            float spread = 0.06 + 0.16 * aJet.w;
            vec3 v = vec3(cos(a) * spread * v0 * 0.08, v0 * (0.93 + 0.07 * aJet.w), sin(a) * spread * v0 * 0.08);
            p = vec3(0.0, 1.72, 0.0) + v * t - vec3(0.0, 0.5 * g * t * t, 0.0);
          } else {
            float a = aJet.x / 12.0 * 6.2831;
            vec3 o = vec3(cos(a) * uR, 0.5, sin(a) * uR);
            // aimed at the pedestal: horizontal speed covers ~85 % of the radius
            vec3 dir = -normalize(vec3(o.x, 0.0, o.z));
            float vy = sqrt(2.0 * g * max(uRingH, 0.05));
            float tf = (vy + sqrt(vy * vy + 2.0 * g * 0.08)) / g;
            float vh = uR * 0.82 / tf;
            vec3 jit = vec3(aJet.z - 0.5, 0.0, aJet.w - 0.5) * 0.12;
            p = o + (dir * vh + jit) * t + vec3(0.0, vy * t - 0.5 * g * t * t, 0.0);
            life = tf;
            t = mod(t, tf);
          }
          p.y = max(p.y, 0.42);
          vT = t / life;
          vA = uOn * (centre ? 0.42 : 0.36) * smoothstep(0.0, 0.05, vT) * (1.0 - smoothstep(0.85, 1.0, vT));
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = clamp((0.025 + 0.045 * aJet.w + 0.05 * vT) * uScale / -mv.z, 1.0, 48.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D uMap;
        uniform vec3 uLight, uLed;
        varying float vA;
        varying float vT;
        void main() {
          vec4 s = texture2D(uMap, gl_PointCoord);
          float a = s.a * vA;
          if (a < 0.01) discard;
          vec3 c = uLight * vec3(0.86, 0.92, 0.98) + uLed * (1.0 - vT * 0.5);
          gl_FragColor = vec4(c, a);
        }`,
    });
    this.points = new THREE.Points(g, mat);
    this.points.frustumCulled = true;
    this.points.name = 'FountainSpray';
    this.points.renderOrder = 2;
    this.group.add(this.points);
    this.disposables.push(g, mat);
    this.time = 0;
    // collider descriptor for the park (basin wall; the player cannot walk into the pool)
    this.colliders = [];
    for (let k = 0; k < 16; k++) {
      const ang = (k / 16) * Math.PI * 2;
      const l = 2 * Math.PI * (r + 0.4) / 16;
      this.colliders.push({ half: [0.3, 0.45, l / 2 + 0.05], pos: [x + Math.cos(ang) * (r + 0.1), 0.45, z + Math.sin(ang) * (r + 0.1)], rotY: -ang });
    }
    this.colliders.push({ half: [r * 0.68, 0.45, r * 0.68], pos: [x, 0.45, z], rotY: 0 });
    this.colliders.push({ half: [r * 0.68, 0.45, r * 0.68], pos: [x, 0.45, z], rotY: Math.PI / 4 });
  }

  /** dt, daylight 0..1, night 0..1, pixel scale (for point size) */
  update(dt, light, night, pixelScale) {
    this.time += dt;
    const t = this.time;
    this.uniforms.uTime.value = t;
    this.poolU.uTime.value = t;
    // slow show: the centre jet breathes, the ring rises and falls out of phase
    const cyc = (t % 48) / 48;
    this.uniforms.uCentreH.value = 4.2 + 3.0 * (0.5 + 0.5 * Math.sin(cyc * Math.PI * 2));
    this.uniforms.uRingH.value = 1.6 + 1.3 * (0.5 + 0.5 * Math.sin(cyc * Math.PI * 4 + 1.5));
    this.uniforms.uLight.value.setScalar(0.12 + 1.0 * light);
    const hue = (t * 0.015) % 1;
    this.uniforms.uLed.value.setHSL(hue, 0.55, 0.55).multiplyScalar(night * 1.6);
    this.uniforms.uScale.value = pixelScale;
  }

  dispose() {
    for (const d of this.disposables) d.dispose?.();
  }
}
