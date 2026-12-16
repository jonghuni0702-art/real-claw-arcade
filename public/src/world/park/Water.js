import * as THREE from 'three';
import { PARK } from './layout.js';
import { waterNormalTexture } from './parkTextures.js';

/**
 * 2.4 Lake surface. A murky reservoir, not a pool: dark olive body colour that gets lighter only in
 * the shallows, Fresnel-weighted planar reflection of the sky, the far shore and the trees (a second
 * render of the park's reflection layer at a fraction of the screen resolution), three scrolling
 * ripple layers and slow wind gust patches that roughen the surface in places. Sun glitter is
 * clamped so it does not bloom.
 */
const _fwd = new THREE.Vector3(), _up = new THREE.Vector3(), _n = new THREE.Vector3(), _o = new THREE.Vector3(); // 2.8: no per-frame allocations

export class Lake {
  constructor({ shore, terrain, quality }) {
    this.quality = quality;
    // water mesh: a regular grid over the lake, every cell that reaches within 2 m of the shore
    // (it slips under the stone bank; a polygon triangulation of the wobbly shoreline left gaps)
    const cell = 4;
    const bx0 = Math.floor(shore.box.x0 - 6), bz0 = Math.floor(shore.box.z0 - 6);
    const nx = Math.ceil((shore.box.x1 + 6 - bx0) / cell), nz = Math.ceil((shore.box.z1 + 6 - bz0) / cell);
    const inside = new Uint8Array((nx + 1) * (nz + 1));
    for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) inside[j * (nx + 1) + i] = terrain.sdAt(bx0 + i * cell, bz0 + j * cell) < 2 ? 1 : 0;
    const pos = [], idx = [], map = new Map();
    const vert = (i, j) => {
      const k = j * (nx + 1) + i;
      if (!map.has(k)) {
        map.set(k, pos.length / 3);
        pos.push(bx0 + i * cell, PARK.waterY, bz0 + j * cell);
      }
      return map.get(k);
    };
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        const a = inside[j * (nx + 1) + i] + inside[j * (nx + 1) + i + 1] + inside[(j + 1) * (nx + 1) + i] + inside[(j + 1) * (nx + 1) + i + 1];
        if (!a) continue;
        const v00 = vert(i, j), v10 = vert(i + 1, j), v01 = vert(i, j + 1), v11 = vert(i + 1, j + 1);
        idx.push(v00, v01, v10, v10, v01, v11); // counter-clockwise seen from above
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    g.computeBoundingSphere();
    g.computeBoundingBox();

    this.rt = new THREE.WebGLRenderTarget(16, 16, { type: THREE.HalfFloatType, depthBuffer: true });
    this.rt.texture.generateMipmaps = false;
    this.rt.texture.minFilter = THREE.LinearFilter;
    this.texMatrix = new THREE.Matrix4();
    this.uniforms = THREE.UniformsUtils.merge([
      THREE.UniformsLib.fog,
      {
        uRefl: { value: null },
        uReflOn: { value: 0 },
        uTexMatrix: { value: this.texMatrix },
        uN: { value: null },
        uTime: { value: 0 },
        uWind: { value: 0.6 },
        uSunDir: { value: new THREE.Vector3(0, 1, 0) },
        uSunColor: { value: new THREE.Color(1, 1, 1) },
        uSkyZenith: { value: new THREE.Color(0.3, 0.45, 0.7) },
        uSkyHorizon: { value: new THREE.Color(0.7, 0.75, 0.8) },
        uDeep: { value: new THREE.Color(0.012, 0.045, 0.044) }, // calm deep teal
        uShallow: { value: new THREE.Color(0.07, 0.1, 0.075) },
        uLight: { value: 1 },
        uWaterY: { value: PARK.waterY },
        uHeight: { value: terrain.heightTexture() },
        uHOrigin: { value: new THREE.Vector2(terrain.x0, terrain.z0) },
        uHStep: { value: terrain.step },
        uHSize: { value: new THREE.Vector2(terrain.nx, terrain.nz) },
      },
    ]);
    this.uniforms.uRefl.value = this.rt.texture;
    this.uniforms.uTexMatrix.value = this.texMatrix; // (UniformsUtils.merge cloned it)
    this.uniforms.uHeight.value = terrain.heightTexture(); // 2.8: merge had cloned it too: a second GPU copy never freed
    this.uniforms.uN.value = waterNormalTexture(256, 3);
    this.material = new THREE.ShaderMaterial({
      name: 'LakeWater',
      uniforms: this.uniforms,
      fog: true,
      transparent: true, // only the shallow edge is see-through; depth still written
      depthWrite: true,
      vertexShader: /* glsl */ `
        uniform mat4 uTexMatrix;
        varying vec4 vRefl;
        varying vec3 vW;
        #include <fog_pars_vertex>
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vW = wp.xyz;
          vRefl = uTexMatrix * wp;
          vec4 mvPosition = viewMatrix * wp;
          gl_Position = projectionMatrix * mvPosition;
          #include <fog_vertex>
        }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D uRefl, uN, uHeight;
        uniform float uReflOn, uTime, uWind, uLight, uWaterY, uHStep;
        uniform vec2 uHOrigin, uHSize;
        uniform vec3 uSunDir, uSunColor, uSkyZenith, uSkyHorizon, uDeep, uShallow;
        varying vec4 vRefl;
        varying vec3 vW;
        #include <fog_pars_fragment>
        vec2 nrm(vec2 uv) { return texture2D(uN, uv).xy * 2.0 - 1.0; }
        void main() {
          vec2 p = vW.xz;
          float gust = smoothstep(0.42, 0.85, texture2D(uN, p * 0.0045 + vec2(uTime * 0.0021, uTime * 0.0013)).x);
          float rough = (0.35 + 0.65 * gust) * (0.4 + uWind);
          vec2 n = nrm(p * 0.035 + uTime * vec2(0.0075, 0.0042)) * 0.5
                 + nrm(p * 0.093 - uTime * vec2(0.0061, -0.0097) + 0.37) * 0.35
                 + nrm(p * 0.27 + uTime * vec2(-0.017, 0.013)) * 0.3 * rough;
          n *= 0.09 + 0.3 * rough;
          vec3 N = normalize(vec3(n.x, 1.0, n.y));
          vec3 V = normalize(cameraPosition - vW);
          float dist = length(cameraPosition - vW);
          // far away the ripples shrink below a pixel: the surface reads calmer and mirror-like
          N = normalize(mix(N, vec3(0.0, 1.0, 0.0), smoothstep(60.0, 260.0, dist) * 0.7));
          float NdV = max(dot(N, V), 0.0);
          float F = 0.02 + 0.98 * pow(1.0 - NdV, 5.0);
          F = mix(F, 1.0, 0.04);
          vec3 R = reflect(-V, N);
          vec3 sky = mix(uSkyHorizon, uSkyZenith, pow(clamp(R.y, 0.0, 1.0), 0.6));
          vec3 refl = sky;
          if (uReflOn > 0.5) {
            vec2 ruv = vRefl.xy / vRefl.w + N.xz * (0.018 + 0.016 * rough) * (1.0 - 0.6 * smoothstep(40.0, 220.0, dist));
            refl = texture2D(uRefl, ruv).rgb;
          }
          float hb = texture2D(uHeight, ((p - uHOrigin) / uHStep + 0.5) / uHSize).r;
          float depth = max(0.0, uWaterY - hb);
          vec3 body = mix(uShallow, uDeep, smoothstep(0.1, 2.2, depth)) * uLight;
          // light scattering in the murky water facing the sun
          body += uSunColor * uDeep * 0.6 * max(0.0, uSunDir.y);
          vec3 col = mix(body, refl, F);
          vec3 H = normalize(uSunDir + V);
          float nh = max(dot(N, H), 0.0);
          float sunUp = smoothstep(-0.02, 0.06, uSunDir.y);
          col += uSunColor * (min(pow(nh, 420.0) * 9.0, 1.6) + pow(nh, 70.0) * 0.12) * sunUp * F * 4.0;
          // soft dark line where the water meets the bank
          col *= mix(0.85, 1.0, smoothstep(0.0, 0.35, depth));
          // 2.7.1: shallow water at the edge lets the stones show through (less body, partly see-through)
          float clear = 1.0 - smoothstep(0.08, 1.1, depth);
          gl_FragColor = vec4(col, mix(1.0, 0.45 + 0.4 * F, clear));
          #include <fog_fragment>
        }`,
    });
    this.mesh = new THREE.Mesh(g, this.material);
    this.mesh.name = 'Lake';
    this.mesh.receiveShadow = false;
    // reflection camera
    this.virtual = new THREE.PerspectiveCamera();
    this._pose = new Float64Array(7); // 2.8: camera pose of the last reflection render
    this._has = false;
    this._skip = false;
    this.skipped = 0;
    this.throttle = false;
    this.virtual.layers.set(2);
    this.scale = { high: 0.5, medium: 0.36, low: 0.26 }[quality] ?? 0.3;
    this._plane = new THREE.Plane();
    this._clip = new THREE.Vector4();
    this._q = new THREE.Vector4();
    this._frustum = new THREE.Frustum();
    this._pm = new THREE.Matrix4();
    this.enabled = true;
    this.rendered = 0;
  }

  setSize(w, h) {
    const W = Math.max(256, Math.round(w * this.scale)), H = Math.max(128, Math.round(h * this.scale));
    if (W !== this.rt.width || H !== this.rt.height) this.rt.setSize(W, H);
  }

  /** Renders the mirrored park (layer 2) for the main camera. Call after the camera moved. */
  renderReflection(renderer, scene, camera) {
    const U = this.uniforms;
    const wy = PARK.waterY;
    const camPos = camera.position;
    this._pm.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this._frustum.setFromProjectionMatrix(this._pm);
    if (!this.enabled || camPos.y < wy + 0.05 || !this._frustum.intersectsBox(this.mesh.geometry.boundingBox)) {
      U.uReflOn.value = this.enabled ? U.uReflOn.value : 0;
      return false;
    }
    const v = this.virtual;
    // mirror the camera about the water plane
    const e = camera.matrixWorld.elements;
    // 2.8: throttled (below 'high'): a still camera keeps last frame's reflection every other frame
    // (the old texture and its matrix still line up with the unchanged view)
    const lp = this._pose;
    if (this.throttle && this._has) {
      const moved = (camPos.x - lp[0]) ** 2 + (camPos.y - lp[1]) ** 2 + (camPos.z - lp[2]) ** 2;
      const same = -e[8] * lp[3] - e[9] * lp[4] - e[10] * lp[5];
      // EMERGENCY 1.0: also while walking / turning slowly (up to 20 cm and ~1.8 degrees per frame): the
      // kept texture is projected with its own matrix, so it stays on the right spots; fast turns
      // (the old view's edges would show) and zooms always redraw
      this._skip = !this._skip && moved < 0.04 && same > 0.9995 && camera.projectionMatrix.elements[0] === lp[6];
      if (this._skip) {
        this.skipped++;
        return true;
      }
    } else this._skip = false;
    lp[0] = camPos.x;
    lp[1] = camPos.y;
    lp[2] = camPos.z;
    lp[3] = -e[8];
    lp[4] = -e[9];
    lp[5] = -e[10];
    lp[6] = camera.projectionMatrix.elements[0];
    this._has = true;
    v.position.set(camPos.x, 2 * wy - camPos.y, camPos.z);
    const fwd = _fwd.set(-e[8], -e[9], -e[10]);
    const up = _up.set(e[4], e[5], e[6]);
    fwd.y = -fwd.y;
    up.y = -up.y;
    v.up.copy(up);
    v.lookAt(v.position.x + fwd.x, v.position.y + fwd.y, v.position.z + fwd.z);
    v.near = camera.near;
    v.far = camera.far;
    v.updateMatrixWorld();
    v.projectionMatrix.copy(camera.projectionMatrix);
    v.projectionMatrixInverse.copy(camera.projectionMatrixInverse);
    this.texMatrix.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    this.texMatrix.multiply(v.projectionMatrix).multiply(v.matrixWorldInverse);
    // oblique near plane = the water plane (nothing under the water is reflected)
    this._plane.setFromNormalAndCoplanarPoint(_n.set(0, 1, 0), _o.set(0, wy, 0));
    this._plane.applyMatrix4(v.matrixWorldInverse);
    const c = this._clip.set(this._plane.normal.x, this._plane.normal.y, this._plane.normal.z, this._plane.constant);
    const pe = v.projectionMatrix.elements;
    const q = this._q;
    q.x = (Math.sign(c.x) + pe[8]) / pe[0];
    q.y = (Math.sign(c.y) + pe[9]) / pe[5];
    q.z = -1.0;
    q.w = (1.0 + pe[10]) / pe[14];
    c.multiplyScalar(2.0 / c.dot(q));
    pe[2] = c.x;
    pe[6] = c.y;
    pe[10] = c.z + 1.0 - 0.003;
    pe[14] = c.w;
    v.projectionMatrixInverse.copy(v.projectionMatrix).invert();

    const prevRT = renderer.getRenderTarget();
    const prevShadow = renderer.shadowMap.needsUpdate;
    renderer.shadowMap.needsUpdate = false;
    this.mesh.visible = false;
    renderer.setRenderTarget(this.rt);
    renderer.clear();
    renderer.render(scene, v);
    renderer.setRenderTarget(prevRT);
    this.mesh.visible = true;
    renderer.shadowMap.needsUpdate = prevShadow;
    U.uReflOn.value = 1;
    this.rendered++;
    return true;
  }

  update(dt) {
    this.uniforms.uTime.value += dt;
  }

  /** Fishing / NPC hooks: is (x, z) open water? */
  contains(terrain, x, z) {
    return terrain.sdAt(x, z) < -0.5;
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.rt.dispose();
  }
}
