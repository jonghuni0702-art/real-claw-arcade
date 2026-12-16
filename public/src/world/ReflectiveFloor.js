import * as THREE from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { floorTextures } from '../graphics/Textures.js';
import { GRAPHICS } from '../config.js';
import { patchMirror, floorFresnel } from '../graphics/PostFX.js';

/**
 * Polished floor = planar mirror (Reflector) underneath a slightly
 * transparent tiled surface. The tile alpha map decides how much reflection
 * shows through: tiles reflect a little, grout lines not at all.
 */
export class ReflectiveFloor {
  constructor(renderer, width, depth) {
    this.renderer = renderer;
    this.group = new THREE.Group();

    const size = renderer.renderer.getDrawingBufferSize(new THREE.Vector2());
    this.mirror = new Reflector(new THREE.PlaneGeometry(width, depth), {
      clipBias: 0.003,
      textureWidth: Math.floor(size.x * GRAPHICS.reflectionScale),
      textureHeight: Math.floor(size.y * GRAPHICS.reflectionScale),
      color: 0x7f7f7f,
    });
    this.mirror.rotation.x = -Math.PI / 2;
    // 0.8: softened, clamped reflection (reflected LEDs no longer bloom on the floor)
    patchMirror(this.mirror, GRAPHICS.mirror.maxRadiance);
    this.group.add(this.mirror);
    this.group.userData.noBatch = true;
    // The mirror only renders layer 0: plushies, claw parts and glass (layer 1)
    // are skipped, which avoids a second full-detail render of the scene.
    if (this.mirror.camera) this.mirror.camera.layers.set(0);

    // The mirror's onBeforeRender would run twice per frame (transmission
    // pre-pass for the glass + main pass). Render the reflection once per frame.
    const original = this.mirror.onBeforeRender;
    let lastFrame = -1;
    this.mirror.onBeforeRender = (...args) => {
      if (renderer.frame === lastFrame || renderer.inPortal) return; // 2.4: not for the doorway view from the park
      lastFrame = renderer.frame;
      original.apply(this.mirror, args);
    };

    const tex = floorTextures();
    const rx = width / tex.tileSize;
    const ry = depth / tex.tileSize;
    for (const t of [tex.map, tex.roughnessMap, tex.alphaMap, tex.normalMap]) t.repeat.set(rx, ry);
    this.alphaMap = tex.alphaMap;

    this.surface = new THREE.Mesh(
      new THREE.PlaneGeometry(width, depth),
      new THREE.MeshStandardMaterial({
        map: tex.map,
        roughnessMap: tex.roughnessMap,
        roughness: 1,
        normalMap: tex.normalMap, // 1.5: sunk grout and bevelled tile edges catch the light
        normalScale: new THREE.Vector2(0.8, 0.8),
        metalness: 0,
        alphaMap: tex.alphaMap,
        transparent: true,
      }),
    );
    // 0.8: reflection strength follows Fresnel instead of a flat 8-20 %
    floorFresnel(this.surface.material, GRAPHICS.mirror);
    this.surface.rotation.x = -Math.PI / 2;
    this.surface.position.y = 0.002;
    this.surface.receiveShadow = true;
    this.surface.renderOrder = -1;
    this.group.add(this.surface);

    renderer.addListener(this);
  }

  onResize(w, h, pr) {
    const s = GRAPHICS.reflectionScale;
    this.mirror.getRenderTarget().setSize(Math.floor(w * pr * s), Math.floor(h * pr * s));
  }

  onQuality(q, preset) {
    const high = preset ? preset.mirror : q === 'high';
    this.mirror.visible = high;
    const m = this.surface.material;
    m.transparent = high;
    m.alphaMap = high ? this.alphaMap : null;
    m.needsUpdate = true;
  }
}
