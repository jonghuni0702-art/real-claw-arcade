import * as THREE from 'three';

/**
 * 2.9: shared plant material (bark, sprigs, cluster cards, willow strands, flowers) and its shadow
 * depth twin, so cast shadows sway with the leaves and keep the leaf cut-outs (dappled light).
 *
 * Wind, in three layers: the whole tree leans slowly (per-tree timing), each branch swings with
 * its own phase (aWind.x) and reach (aWind.y), leaves flutter quickly (aWind.z), willow strands
 * swing from where they hang (aWind.w). `far` drops the branch / leaf terms (distant plants).
 */
const ATTRS = /* glsl */ `
attribute vec2 aBarkUv; attribute vec4 aRect; attribute vec4 aWind; attribute float aAO; attribute float aKind;
varying vec2 vBarkUv; varying vec4 vRect; varying float vAO; varying float vKind;
uniform float uTime, uWind;`;

const WIND = (far) => /* glsl */ `
vBarkUv = aBarkUv; vRect = aRect; vAO = aAO; vKind = aKind;
{
  #ifdef USE_INSTANCING
  vec3 ip = instanceMatrix[3].xyz;
  #else
  vec3 ip = vec3(0.0);
  #endif
  float ph = ip.x * 0.37 + ip.z * 0.23;
  float hy = max(0.0, transformed.y);
  float tw = uTime + fract(ph * 0.159) * 40.0; // each tree on its own timing
  float sway = (sin(tw * 0.9) * 0.6 + sin(tw * 1.7 + 1.3) * 0.3) * uWind;
  transformed.x += sway * 0.0014 * hy * hy;
  transformed.z += sway * 0.001 * hy * hy * cos(ph);
  ${far ? '' : `
  float bp = aWind.x + ph;
  float bs = (sin(uTime * 1.45 + bp) * 0.65 + sin(uTime * 2.6 + bp * 1.7) * 0.35) * (0.25 + 0.75 * uWind) * aWind.y;
  transformed += vec3(cos(bp), 0.35 * sin(bp * 1.3), sin(bp)) * bs * 0.08;
  float fl = sin(uTime * 6.0 + dot(position, vec3(3.1, 2.3, 2.7)) + bp) * (0.01 + 0.028 * uWind) * aWind.z;
  transformed += normal * fl;
  if (aWind.w > 0.0) {
    float h2 = aWind.w * aWind.w;
    float sp = aWind.x + ph;
    float sw = (sin(uTime * 1.25 + sp) * 0.7 + sin(uTime * 2.2 + sp * 1.7) * 0.3) * (0.1 + 0.32 * uWind);
    transformed.x += sw * h2;
    transformed.z += sw * 0.6 * h2 * cos(sp);
  }`}
}`;

// bark (0) and strands (2) sample their atlas tile with fract() (tiling); cards / sprigs (1) use uv;
// petals and flower greens (3, 4) are vertex colour only
const SAMPLE = /* glsl */ `
#ifdef USE_MAP
vec4 sampledDiffuseColor;
if (vKind < 0.5 || (vKind > 1.5 && vKind < 2.5)) {
  vec2 g = vBarkUv * vRect.zw;
  sampledDiffuseColor = textureGrad(map, vRect.xy + fract(vBarkUv) * vRect.zw, dFdx(g), dFdy(g));
} else if (vKind > 2.5) sampledDiffuseColor = vec4(1.0);
else sampledDiffuseColor = texture2D(map, vMapUv);
diffuseColor *= sampledDiffuseColor;
#endif`;

export function makePlantMaterial(atlas, time, wind, far = false) {
  const mat = new THREE.MeshStandardMaterial({
    map: atlas,
    alphaTest: 0.42,
    side: THREE.DoubleSide,
    roughness: 0.8,
    metalness: 0,
    envMapIntensity: 0.7, // leaves are not glossy
    alphaToCoverage: true,
  });
  mat.name = far ? 'ParkPlantsFar' : 'ParkPlants';
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = time;
    sh.uniforms.uWind = wind;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
${ATTRS}
attribute vec3 aCol; varying vec3 vCol;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
vCol = aCol;
${WIND(far)}`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec2 vBarkUv; varying vec4 vRect; varying float vAO; varying float vKind; varying vec3 vCol;`)
      .replace('#include <map_fragment>', `${SAMPLE}
diffuseColor.rgb *= vCol;
bool leafy = vKind > 0.5;
if (vKind < 0.5) diffuseColor.rgb *= vec3(1.45, 1.38, 1.3); // bark: grey-brown, not near-black (wood reads apart from shade)
// the underside of a leaf / petal is paler and a little yellower
if (leafy && !gl_FrontFacing) diffuseColor.rgb *= (vKind > 2.5 && vKind < 3.5) ? vec3(1.0) : vec3(1.06, 1.1, 0.86);`)
      // leaves keep their volume normal on both faces (a crown shades as a rounded mass)
      .replace('#include <normal_fragment_begin>', `#include <normal_fragment_begin>
if (leafy) normal = normalize(vNormal);`)
      .replace('#include <roughnessmap_fragment>', `float roughnessFactor = vKind < 0.5 ? 0.95 : (vKind > 2.5 && vKind < 3.5) ? 0.62 : (gl_FrontFacing ? 0.7 : 0.86);`)
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
// occlusion inside the crown / under it (indirect light most, direct a little: the shadow map does the rest)
reflectedLight.indirectDiffuse *= vAO;
reflectedLight.indirectSpecular *= vAO * vAO;
reflectedLight.directDiffuse *= mix(0.55, 1.0, vAO);
if (leafy && vKind < 2.5) {
  reflectedLight.indirectDiffuse += diffuseColor.rgb * 0.05 * vAO;
  #if NUM_DIR_LIGHTS > 0
  {
    // sunlight through thin leaves: yellow-green glow when the sun is behind them
    vec3 Ls = directionalLights[0].direction;
    float back = pow(max(dot(-geometryViewDir, Ls), 0.0), 3.0);
    float through = max(dot(-normal, Ls), 0.0);
    reflectedLight.directDiffuse += diffuseColor.rgb * directionalLights[0].color * (back * 0.42 + through * 0.2) * vec3(1.0, 1.06, 0.62) * mix(0.35, 1.0, vAO);
    float rim = pow(1.0 - abs(dot(normal, geometryViewDir)), 3.0);
    reflectedLight.directDiffuse += diffuseColor.rgb * directionalLights[0].color * rim * 0.14 * vec3(1.05, 1.1, 0.6) * vAO;
  }
  #endif
}`);
  };
  mat.customProgramCacheKey = () => (far ? 'parkPlantsFar' : 'parkPlants');
  return mat;
}

/** Shadow pass twin: same wind and the same cut-outs. */
export function makePlantDepthMaterial(atlas, time, wind, far = false) {
  const mat = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: atlas, alphaTest: 0.42, side: THREE.DoubleSide });
  mat.name = far ? 'ParkPlantsDepthFar' : 'ParkPlantsDepth';
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = time;
    sh.uniforms.uWind = wind;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
${ATTRS}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
${WIND(far)}`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec2 vBarkUv; varying vec4 vRect; varying float vAO; varying float vKind;`)
      .replace('#include <map_fragment>', SAMPLE);
  };
  mat.customProgramCacheKey = () => (far ? 'parkPlantsDepthFar' : 'parkPlantsDepth');
  return mat;
}
