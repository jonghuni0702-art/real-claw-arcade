// REAL CLAW ARCADE — player character (0.9)
//
// Default (0.9): a photo-textured human from the Microsoft Rocketbox Avatar
// Library (Male_Adult_17, MIT License; models/LICENSE-Rocketbox.txt) with
// its own motion-capture clips, converted to models/player.gltf.json. Driven by
// player/MocapHuman.js (speed-matched clip blending + foot locking).
// Fallback: the 0.8 character generated in code (src/player/human/).
//
// A rigged GLB can replace it: a Mixamo character exported with its Idle /
// Walk / Run animations (any names containing idle, walk, run). Load one from
// the settings panel ("캐릭터 GLB 불러오기"), or put it at
// public/models/custom.glb in the Vite project. Mixamo characters and
// animations are royalty-free inside your game, but the raw files may not be
// redistributed: download them with your own Adobe account.

export const CHARACTER = {
  // 0.9 default: Microsoft Rocketbox Male_Adult_17 (MIT) + its motion capture
  model: 'mocap', // 'mocap' | 'procedural' (0.8 generated human, also the fallback)
  mocap: {
    gltf: 'models/player.gltf.json', // relative to the page. glTF 2.0 JSON, buffer embedded (also takes a .glb)
    meta: 'models/player.json',
    textures: 'models/', // + player/m022_<part>_<map>_<size>.jpg
    textureSize: 'auto', // 'auto': 1024 on desktops, 512 on phones / low quality
  },
  // 'auto': high detail on desktops, low on phones / low graphics quality (procedural model)
  lod: 'auto',
  // generate the procedural mesh in a Web Worker (no hitch on the main thread)
  worker: true,
  // optional user GLB (Vite project: public/models/custom.glb). null = off.
  glbUrl: 'models/custom.glb',
  glbHeight: 1.78, // m, a user model is scaled to this height
  // animation update budget
  farDistance: 9, // m from the camera: animate at half rate beyond this
  hideCloserThan: 0.5, // m: third-person camera this close hides the body (no clipping into it)
};
