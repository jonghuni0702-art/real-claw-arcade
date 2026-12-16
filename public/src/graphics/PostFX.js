import * as THREE from 'three';

/**
 * 0.8 light-bleed fixes for the HDR pipeline (RenderPass -> UnrealBloomPass ->
 * OutputPass). Each patch checks that the three.js internals look as expected
 * and leaves the stock behaviour in place otherwise.
 *
 *  - Bloom input: only the part of a pixel ABOVE the threshold glows (soft
 *    knee), measured on the brightest channel instead of luminance, so a blue
 *    or purple neon glows like a white one of the same strength, while lit
 *    surfaces, chrome and glass reflections stay sharp.
 *  - Bloom spread: the five blur sizes are weighted toward the small ones. The
 *    stock radius mixes the widest blurs in strongly, which lays a veil over
 *    the whole screen when many LEDs are on.
 *  - Output: mild contrast / saturation / vignette in the same pass as the
 *    tone mapping (no extra full-screen pass).
 *  - Floor mirror: Fresnel-weighted, slightly blurred and clamped reflections.
 */

const HIGH_PASS_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const HIGH_PASS_FRAG = /* glsl */ `
uniform sampler2D tDiffuse;
uniform float luminosityThreshold;
uniform float smoothWidth;
uniform float uMaxInput;
varying vec2 vUv;
void main() {
  vec3 c = min(texture2D(tDiffuse, vUv).rgb, vec3(uMaxInput));
  float br = max(c.r, max(c.g, c.b));
  float knee = max(luminosityThreshold * smoothWidth, 1e-4);
  float soft = clamp(br - luminosityThreshold + knee, 0.0, 2.0 * knee);
  soft = soft * soft / (4.0 * knee);
  float excess = max(soft, br - luminosityThreshold) / max(br, 1e-4);
  gl_FragColor = vec4(c * excess, 1.0);
}`;

/** Returns true if the bloom pass now uses the HDR knee + tight spread. */
export function setupBloom(bloomPass, cfg) {
  if (!bloomPass) return false;
  let ok = true;
  try {
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        luminosityThreshold: { value: cfg.threshold },
        smoothWidth: { value: cfg.knee },
        uMaxInput: { value: cfg.maxInput },
        defaultColor: { value: new THREE.Color(0x000000) },
        defaultOpacity: { value: 0 },
      },
      vertexShader: HIGH_PASS_VERT,
      fragmentShader: HIGH_PASS_FRAG,
      depthTest: false,
      depthWrite: false,
    });
    if ('materialHighPassFilter' in bloomPass && 'highPassUniforms' in bloomPass) {
      bloomPass.materialHighPassFilter?.dispose?.();
      bloomPass.materialHighPassFilter = mat;
      bloomPass.highPassUniforms = mat.uniforms;
    } else ok = false;
  } catch (e) {
    ok = false;
  }
  bloomPass.threshold = cfg.threshold;
  bloomPass.radius = 0; // the factors below are used as they are
  const u = bloomPass.compositeMaterial?.uniforms;
  if (u?.bloomFactors) u.bloomFactors.value = cfg.mips.slice();
  else ok = false;
  if (u?.bloomRadius) u.bloomRadius.value = 0;
  setBloomStrength(bloomPass, cfg.strength);
  return ok;
}

export function setBloomStrength(bloomPass, strength) {
  if (!bloomPass) return;
  bloomPass.strength = strength;
  const u = bloomPass.compositeMaterial?.uniforms;
  if (u?.bloomStrength) u.bloomStrength.value = strength;
}

/**
 * Bloom at a fraction of the screen resolution (cheaper, the glow is soft
 * anyway). Wraps the pass's setSize once; `holder.bloomScale` is read live.
 */
export function scaleBloom(bloomPass, holder) {
  if (!bloomPass || bloomPass.__scaled || typeof bloomPass.setSize !== 'function') return;
  const orig = bloomPass.setSize.bind(bloomPass);
  bloomPass.setSize = (w, h) => orig(Math.max(64, Math.round(w * holder.bloomScale)), Math.max(64, Math.round(h * holder.bloomScale)));
  bloomPass.__scaled = true;
}

const GRADE_FUNCS = /* glsl */ `
uniform float uContrast;
uniform float uSaturation;
uniform float uVignette;
vec3 gradeHDR(vec3 c, vec2 uv) {
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = max(mix(vec3(l), c, uSaturation), 0.0);
  // contrast around mid grey in log space: works for HDR values, keeps highlights
  c = 0.18 * pow(c / 0.18 + 1e-6, vec3(uContrast));
  vec2 d = uv - 0.5;
  c *= 1.0 - uVignette * smoothstep(0.25, 0.75, dot(d, d) * 2.0);
  return c;
}
`;

/** Adds grading to the OutputPass shader (before tone mapping). */
export function setupGrading(outputPass, grade) {
  const m = outputPass?.material;
  if (!m || typeof m.fragmentShader !== 'string') return false;
  const hook = 'gl_FragColor = texture2D( tDiffuse, vUv );';
  if (!m.fragmentShader.includes(hook) || !m.fragmentShader.includes('void main() {')) return false;
  m.uniforms.uContrast = { value: grade.contrast };
  m.uniforms.uSaturation = { value: grade.saturation };
  m.uniforms.uVignette = { value: grade.vignette };
  m.fragmentShader = m.fragmentShader
    .replace('void main() {', GRADE_FUNCS + '\nvoid main() {')
    .replace(hook, hook + '\n\tgl_FragColor.rgb = gradeHDR( gl_FragColor.rgb, vUv );');
  m.needsUpdate = true;
  return true;
}

/**
 * Reflector: soften the reflection a little (polished, not a perfect mirror)
 * and clamp it below the bloom threshold, so reflected LEDs don't glow on the
 * floor as brightly as the LEDs themselves.
 */
export function patchMirror(reflector, maxRadiance) {
  const m = reflector?.material;
  if (!m || typeof m.fragmentShader !== 'string') return false;
  const hook = 'vec4 base = texture2DProj( tDiffuse, vUv );';
  if (!m.fragmentShader.includes(hook)) return false;
  m.fragmentShader = m.fragmentShader.replace(
    hook,
    `vec2 ruv = vUv.xy / vUv.w;
	vec4 base = texture2D( tDiffuse, ruv ) * 0.4;
	base += texture2D( tDiffuse, ruv + vec2( 0.0016, 0.0 ) ) * 0.15;
	base += texture2D( tDiffuse, ruv - vec2( 0.0016, 0.0 ) ) * 0.15;
	base += texture2D( tDiffuse, ruv + vec2( 0.0, 0.0024 ) ) * 0.15;
	base += texture2D( tDiffuse, ruv - vec2( 0.0, 0.0024 ) ) * 0.15;
	base.rgb = min( base.rgb, vec3( ${maxRadiance.toFixed(3)} ) );`,
  );
  m.needsUpdate = true;
  return true;
}

/**
 * Floor surface over the mirror: how much reflection shows through follows
 * Fresnel (strong at grazing angles far away, weak right below the camera),
 * times the tile polish from the alpha map (grout never reflects).
 */
export function floorFresnel(material, { f0, gloss }) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uF0 = { value: f0 };
    shader.uniforms.uGloss = { value: gloss };
    shader.fragmentShader = shader.fragmentShader
      .replace('void main() {', 'uniform float uF0;\nuniform float uGloss;\nvoid main() {')
      .replace(
        '#include <alphamap_fragment>',
        `#include <alphamap_fragment>
	{
		vec3 nV = normalize( ( viewMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz );
		float ndv = clamp( dot( nV, normalize( vViewPosition ) ), 0.0, 1.0 );
		float fres = uF0 + ( 1.0 - uF0 ) * pow( 1.0 - ndv, 5.0 );
		float polish = clamp( ( 1.0 - diffuseColor.a ) * 5.0, 0.0, 1.0 );
		diffuseColor.a = 1.0 - polish * fres * uGloss;
	}`,
      );
  };
  material.customProgramCacheKey = () => 'floorFresnel';
  material.needsUpdate = true;
}

export const TONE_MAPPINGS = {
  aces: () => THREE.ACESFilmicToneMapping,
  agx: () => THREE.AgXToneMapping ?? THREE.ACESFilmicToneMapping,
  neutral: () => THREE.NeutralToneMapping ?? THREE.ACESFilmicToneMapping,
};

/**
 * 0.9: only emitters bloom. Every lit material (standard / physical /
 * lambert / phong / toon) gets its final HDR colour capped at `limit`
 * (below the bloom threshold). Unlit materials (LEDs, neon, signs, the
 * environment used to bake the reflections) are untouched. A material can
 * set its own cap with `material.defines.BLOOM_LIMIT` (glass does).
 * Must run before the first shader compiles. Returns false if the shader
 * chunk is not where it is expected (then nothing changes).
 */
export function installBloomLimit(limit) {
  const chunks = THREE.ShaderChunk;
  if (!chunks || typeof chunks.opaque_fragment !== 'string' || chunks.opaque_fragment.includes('BLOOM_LIMIT')) return false;
  chunks.opaque_fragment += `
#if defined( STANDARD ) || defined( LAMBERT ) || defined( PHONG ) || defined( TOON )
	#ifndef BLOOM_LIMIT
		#define BLOOM_LIMIT ${limit.toFixed(3)}
	#endif
	gl_FragColor.rgb = min( gl_FragColor.rgb, vec3( BLOOM_LIMIT ) );
#endif
`;
  return true;
}
