/**
 * "Static objects are computed once": three.js recomputes the local and world
 * matrix of every object with matrixAutoUpdate = true on every frame (and the
 * floor mirror walks the scene again). After the hall is built almost nothing
 * moves, so the freezer computes those matrices once and switches the
 * per-frame recompute off.
 *
 * Objects that move keep updating: anything marked `userData.dynamic` (and
 * everything under it): the camera, the player avatar, the moving spot
 * lights, joystick/button nodes, locker doors and rewards, key number labels.
 * Objects added later (new instanced meshes, restocked rewards) are not
 * frozen either.
 */
export class SceneFreezer {
  constructor() {
    this.frozen = [];
    this.enabled = false;
  }

  freeze(root) {
    const visit = (o) => {
      if (o.userData?.dynamic) return;
      o.updateMatrix();
      if (o.matrixAutoUpdate) {
        o.matrixAutoUpdate = false;
        this.frozen.push(o);
      }
      for (const c of o.children) visit(c);
    };
    visit(root);
    root.updateMatrixWorld(true);
    this.enabled = true;
    return this.frozen.length;
  }

  /** Off = three.js default behaviour (for the before/after benchmark). */
  setEnabled(on) {
    if (on === this.enabled) return;
    this.enabled = on;
    for (const o of this.frozen) {
      if (on) o.updateMatrix();
      o.matrixAutoUpdate = !on;
    }
  }
}

/** Counts what scene.updateMatrixWorld() has to do per frame (tests / perf panel). */
export function sceneCost(root) {
  let nodes = 0;
  let composes = 0;
  root.traverse((o) => {
    nodes++;
    if (o.matrixAutoUpdate) composes++;
  });
  return { nodes, composes };
}
