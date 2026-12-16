import * as THREE from 'three';
import { MACHINE_LIGHT } from '../machineLighting.js';
import { brushedRoughness, fabricNormalMap, knitNormalMap, tabbyTexture, weatheringTexture } from './Textures.js';

// Shared PBR materials. Re-using instances keeps shader programs and GPU
// memory low.

const cache = new Map();
/** 0.9: per-material cap of the HDR output (see PostFX.installBloomLimit). */
function bloomLimit(material, limit) {
  material.defines = { ...(material.defines || {}), BLOOM_LIMIT: limit.toFixed(3) };
  return material;
}

function cached(key, fn) {
  if (!cache.has(key)) cache.set(key, fn());
  return cache.get(key);
}

/**
 * Materials that differ only by colour carry `userData.vcGroup`: the static
 * batcher merges all of them into ONE mesh per area with the colour baked
 * into the vertices (see StaticBatcher), instead of one draw call per colour.
 */
function vc(material, group) {
  material.userData.vcGroup = group;
  return material;
}

/**
 * 1.5: painted steel that has been in a shop for a while — orange-peel roughness, fine scratches
 * (rougher, a little lighter), dust settled near the floor. World-space tri-planar, so it needs no UVs
 * and works on batched / merged geometry. One extra texture, three taps.
 */
function weathered(mat) {
  const tex = weatheringTexture();
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uWear = { value: tex };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWearPos;\nvarying vec3 vWearNor;')
      .replace('#include <project_vertex>', `#include <project_vertex>
        {
          vec4 wp = vec4(transformed, 1.0);
          #ifdef USE_BATCHING
            wp = batchingMatrix * wp;
          #endif
          #ifdef USE_INSTANCING
            wp = instanceMatrix * wp;
          #endif
          wp = modelMatrix * wp;
          vWearPos = wp.xyz;
          vWearNor = normalize(mat3(modelMatrix) * objectNormal);
        }`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform sampler2D uWear;
        varying vec3 vWearPos;
        varying vec3 vWearNor;
        vec3 wearSample() {
          vec3 w = pow(abs(vWearNor), vec3(4.0));
          w /= (w.x + w.y + w.z + 1e-4);
          vec3 p = vWearPos * 1.6; // ~60 cm per repeat
          return texture2D(uWear, p.zy).rgb * w.x + texture2D(uWear, p.xz).rgb * w.y + texture2D(uWear, p.xy).rgb * w.z;
        }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec3 wear = wearSample();
        float dust = smoothstep(0.5, 0.0, vWearPos.y) * smoothstep(0.15, 0.75, wear.b);
        float scratch = wear.g * (0.35 + 0.65 * smoothstep(1.4, 0.2, vWearPos.y)); // more near the bottom (feet, bags)
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.46, 0.44, 0.41), dust * 0.55);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.78, 0.78, 0.8), scratch * 0.22); // bare primer / metal in a scratch`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = clamp(roughnessFactor + (wear.r - 0.5) * 0.08 + scratch * 0.25 + dust * 0.4, 0.04, 1.0);`)
      .replace('#include <lights_physical_fragment>', `#include <lights_physical_fragment>
        #ifdef USE_CLEARCOAT
          material.clearcoat *= 1.0 - min(1.0, dust * 0.8 + scratch * 0.6); // dust / scratches dull the coat
        #endif`);
  };
  mat.customProgramCacheKey = () => 'paintWear1';
  return mat;
}

/**
 * 1.5: real glass reflects more the flatter you look at it (Fresnel): seen straight on the pane is
 * almost clear, towards the edges / at a slant the reflection of the shop takes over.
 */
function fresnelGlass(mat) {
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (sh, r) => {
    prev?.call(mat, sh, r);
    sh.fragmentShader = sh.fragmentShader.replace('#include <opaque_fragment>', `
      float glassFres = pow(1.0 - clamp(abs(dot(normalize(normal), normalize(vViewPosition))), 0.0, 1.0), 4.0);
      diffuseColor.a = clamp(diffuseColor.a + glassFres * 0.45, 0.0, 0.75); // 2.0: capped so prizes stay visible
      #include <opaque_fragment>`);
  };
  const key = mat.customProgramCacheKey?.bind(mat);
  mat.customProgramCacheKey = () => (key ? key() : '') + 'fresnelGlass';
  return mat;
}

export const Mat = {
  chrome: () =>
    cached('chrome', () => new THREE.MeshStandardMaterial({ color: 0xe8eaee, metalness: 1, roughness: 0.12 })),

  goldChrome: () =>
    cached('gold', () => new THREE.MeshStandardMaterial({ color: 0xffd27a, metalness: 1, roughness: 0.18 })),

  brushedSteel: () =>
    cached('brushed', () => {
      const m = new THREE.MeshStandardMaterial({
        color: 0xb9bcc4,
        metalness: 1,
        roughness: 1,
        roughnessMap: brushedRoughness(),
      });
      return m;
    }),

  anodizedBlack: () =>
    cached('anodized', () => new THREE.MeshStandardMaterial({ color: 0x1b1c21, metalness: 0.85, roughness: 0.38 })),

  blackPlastic: () =>
    cached('blackPlastic', () =>
      new THREE.MeshStandardMaterial({ color: 0x0f0f13, metalness: 0, roughness: 0.35 })),

  matteBlack: () => cached('matteBlack', () => new THREE.MeshStandardMaterial({ color: 0x0c0b10, roughness: 0.85 })),

  rubber: () => cached('rubber', () => new THREE.MeshStandardMaterial({ color: 0x26272c, roughness: 0.7 })),

  /** Glossy car-paint style cabinet finish. */
  paint: (color) =>
    cached('paint' + color, () =>
      vc(
        weathered(new THREE.MeshPhysicalMaterial({
          color,
          metalness: 0.35, // 1.4.1: painted metal (was 0.15 / 0.34)
          roughness: 0.28,
          envMapIntensity: 1.2,
          clearcoat: 1,
          clearcoatRoughness: 0.06,
        })),
        'paint',
      )),

  /** Vertex-coloured versions used by the static batcher (same look). */
  paintVC: () =>
    cached('paintVC', () =>
      weathered(new THREE.MeshPhysicalMaterial({ vertexColors: true, metalness: 0.35, roughness: 0.28, envMapIntensity: 1.2, clearcoat: 1, clearcoatRoughness: 0.06 }))),
  ledVC: () => cached('ledVC', () => new THREE.MeshBasicMaterial({ vertexColors: true })),
  plasticVC: () => cached('plasticVC', () => new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.25 })),

  /**
   * Glass as a reflection-only layer: black diffuse + PBR specular/environment
   * reflection, added on top of what is behind it (additive blending). Thin
   * clear glass transmits almost everything, so this looks right and - unlike
   * `transmission` - needs no extra full-scene render pass every frame.
   */
  glass: () =>
    cached('glass', () =>
      fresnelGlass(bloomLimit(new THREE.MeshPhysicalMaterial({
        // 1.4.1: tempered glass — thin transparent pane + clear coat for a sharp highlight (no transmission pass)
        color: 0x0a0d10, // dark tint: the pane adds reflections, not a milky veil over the prizes
        metalness: 0,
        roughness: 0.06,
        clearcoat: 1.0,
        clearcoatRoughness: 0.05,
        specularIntensity: 1,
        envMapIntensity: 1.8, // 1.5: the shop and its lights show in the pane (was 0.65)
        transparent: true,
        opacity: 0.22,
        depthWrite: false,
        userData: { batchTransparent: true }, // a dark 22 % pane looks the same in any draw order: keep it batched
      }), MACHINE_LIGHT.glassMax), true)),

  acrylic: (tint = 0xdff4ff, opacity = 0.22) =>
    cached('acrylic' + tint + opacity, () =>
      bloomLimit(new THREE.MeshPhysicalMaterial({
        color: tint,
        metalness: 0,
        roughness: 0.05,
        transparent: true,
        opacity,
        depthWrite: false,
        side: THREE.DoubleSide,
        // 2.8: one draw instead of two (back pass + front pass): a thin, evenly tinted pane with no
        // depth writes blends the same in either face order
        forceSinglePass: true,
        envMapIntensity: 0.9, // 0.8: was 1.2
      }), MACHINE_LIGHT.glassMax)),

  /** Unlit HDR colour for LEDs/neon; values > 1 feed the bloom pass. */
  led: (color, intensity = 4) =>
    cached('led' + color + intensity, () =>
      vc(new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(intensity) }), 'led')),

  /** Plush fabric with sheen (velvet-like rim light). */
  fabric: (color, sheenColor, map = null) =>
    cached('fabric' + color + sheenColor + (map ? map.uuid : ''), () =>
      new THREE.MeshPhysicalMaterial({
        color,
        map,
        roughness: 0.95,
        metalness: 0,
        sheen: 1,
        sheenRoughness: 0.45,
        sheenColor: new THREE.Color(sheenColor),
        normalMap: fabricNormalMap(),
        normalScale: new THREE.Vector2(0.6, 0.6),
      })),

  clothing: (color) =>
    cached('cloth' + color, () =>
      new THREE.MeshStandardMaterial({
        color,
        roughness: 0.88,
        normalMap: knitNormalMap(),
        normalScale: new THREE.Vector2(0.4, 0.4),
      })),

  glossyEye: () =>
    cached('eye', () =>
      new THREE.MeshStandardMaterial({ color: 0x07070a, roughness: 0.05 })),

  plasticGloss: (color) =>
    cached('plastic' + color, () =>
      vc(new THREE.MeshStandardMaterial({ color, roughness: 0.25 }), 'plastic')),

  skin: () =>
    cached('skin', () =>
      new THREE.MeshStandardMaterial({ color: 0xe8b996, roughness: 0.6 })),

  // ---- Instanced-prize materials: white base, colour comes per instance ----
  /** Plush fur: sheen layer + fibre normal map; tinted by instance colour. */
  plushFur: () =>
    cached('plushFur', () =>
      new THREE.MeshPhysicalMaterial({
        color: 0xffffff,
        roughness: 0.92,
        metalness: 0,
        sheen: 1,
        sheenRoughness: 0.42,
        sheenColor: new THREE.Color(0.55, 0.55, 0.55),
        normalMap: fabricNormalMap(),
        normalScale: new THREE.Vector2(0.7, 0.7),
      })),

  /** Same fur with grey tabby stripes (instance colour tints them). */
  plushTabby: () =>
    cached('plushTabby', () =>
      new THREE.MeshPhysicalMaterial({
        color: 0xffffff,
        map: tabbyTexture('#ffffff', '#8c8c8c'),
        roughness: 0.92,
        sheen: 1,
        sheenRoughness: 0.42,
        sheenColor: new THREE.Color(0.55, 0.55, 0.55),
        normalMap: fabricNormalMap(),
        normalScale: new THREE.Vector2(0.7, 0.7),
      })),

  /** Embroidered thread / felt details (seams, mouths). */
  felt: () => cached('felt', () => new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1 })),

  /** Glossy plastic safety eyes / noses. */
  glossInst: () => cached('glossInst', () => new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.08, metalness: 0 })),

  /** Gift-box wrapping paper and satin ribbon. */
  paper: () => cached('paper', () => new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.45 })),
  /** Glossy moulded plastic (instance colours). */
  plasticInst: () => cached('plasticInst', () => new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.32, metalness: 0 })),
  satin: () =>
    cached('satin', () =>
      new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.35, sheen: 1, sheenRoughness: 0.3, sheenColor: new THREE.Color(0.8, 0.8, 0.8) })),

  /** Unlit white: LEDs / bulbs whose HDR colour is set per instance. */
  ledInst: () => cached('ledInst', () => new THREE.MeshBasicMaterial({ color: 0xffffff })),

  /** White metal tinted per instance (chrome vs gold claws share one pool). */
  metalInst: () => cached('metalInst', () => new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 1, roughness: 0.14 })),
  darkInst: () => cached('darkInst', () => new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 0.6, roughness: 0.4 })),

  velvet: (color) =>
    cached('velvet' + color, () =>
      new THREE.MeshPhysicalMaterial({ color, roughness: 1, sheen: 1, sheenRoughness: 0.35, sheenColor: new THREE.Color(color).lerp(new THREE.Color(0xffffff), 0.4), normalMap: fabricNormalMap(), normalScale: new THREE.Vector2(0.4, 0.4) })),

  mirror: () => cached('mirror', () => new THREE.MeshStandardMaterial({ color: 0xd8dce4, metalness: 1, roughness: 0.04 })),
};
