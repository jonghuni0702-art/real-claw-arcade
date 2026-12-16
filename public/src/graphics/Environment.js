import * as THREE from 'three';

/**
 * Builds a small HDR "light studio" that mimics the arcade's lighting
 * (white ceiling strips, pink/cyan neon, warm entrance) and bakes it into a
 * prefiltered environment map. This is what makes chrome, glass and the
 * glossy cabinet paint reflect believable light.
 */
export function createEnvironmentTexture(renderer) {
  const scene = new THREE.Scene();
  const disposables = [];

  const room = new THREE.Mesh(
    new THREE.BoxGeometry(16, 4, 12),
    new THREE.MeshBasicMaterial({ color: 0x14121c, side: THREE.BackSide }),
  );
  // PMREM renders from the origin; put the origin ~1.2 m above the floor.
  room.position.y = 0.8;
  scene.add(room);
  disposables.push(room);

  const panel = (w, h, color, intensity, pos, rot = [0, 0, 0]) => {
    const mat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(color).multiplyScalar(intensity),
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
    mesh.position.set(pos[0], pos[1], pos[2]);
    mesh.rotation.set(rot[0], rot[1], rot[2]);
    scene.add(mesh);
    disposables.push(mesh);
  };

  const ceilingY = 2.78;
  // Ceiling covered with LED panels (neutral white). 0.8: bigger and dimmer
  // panels with the same total light (1.6 m at 4.5 -> 2.1 m at 2.6). Diffuse
  // light is unchanged, but the brightest spot a chrome rail or glass pane can
  // reflect drops from ~3.6 to ~2.1, under the bloom threshold: polished metal
  // keeps its highlights without glowing.
  for (let ix = -3; ix <= 3; ix++) {
    for (let iz = -2; iz <= 2; iz++) {
      panel(2.1, 2.1, 0xfff6ec, 2.6, [ix * 2.2, ceilingY, iz * 2.2], [Math.PI / 2, 0, 0]);
    }
  }
  // Purple / blue LED lines on the walls (thin: reflections stay small)
  panel(12, 0.12, 0x9a4dff, 3.6, [0, 1.6, -5.95]);
  panel(12, 0.08, 0x2f6bff, 3.6, [0, -0.6, -5.95]);
  panel(0.12, 8, 0x2f6bff, 3.2, [-7.95, 1.2, 0], [0, Math.PI / 2, Math.PI / 2]);
  panel(0.12, 8, 0x9a4dff, 3.2, [7.95, 1.2, 0], [0, -Math.PI / 2, Math.PI / 2]);
  // Warm indirect cove light along the top of the walls
  panel(14, 0.3, 0xffb070, 2.2, [0, 2.5, -5.9]);
  panel(14, 0.3, 0xffb070, 2.2, [0, 2.5, 5.9], [0, Math.PI, 0]);
  // Pale walls catching the ceiling light
  panel(15, 2.4, 0x2c2838, 1, [0, 0.9, -5.97]);
  panel(15, 2.4, 0x2c2838, 1, [0, 0.9, 5.97], [0, Math.PI, 0]);
  // Floor bounce (polished light floor)
  panel(14, 10, 0x4a4552, 1, [0, -1.19, 0], [-Math.PI / 2, 0, 0]);

  const pmrem = new THREE.PMREMGenerator(renderer);
  const target = pmrem.fromScene(scene, 0.03);
  pmrem.dispose();

  for (const m of disposables) {
    m.geometry.dispose();
    m.material.dispose();
  }
  return target.texture;
}
