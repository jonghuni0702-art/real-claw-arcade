// REAL CLAW ARCADE — claw machine interior lighting (0.9)
//
// The inside of a machine is lit separately from the arcade:
//  - `spot`: the real, shadowed play-field light (the two machines nearest
//    the player get one). Candela at machine scale 1; scaled by scale².
//    0.8 used 8 cd at ~0.5 m above the plush, about 28x the arcade's main
//    light: white plush rendered at ~8x paper-white and turned into glowing
//    blobs. 0.9 uses ~1 cd with a fully soft edge.
//  - `panel`, `interiorLed`: emissive LEDs inside the cabinet (top light
//    panel, top strip, corner strips), as multipliers of the 0.8 levels.
//  - `exteriorLed`: LEDs outside (base, header, sides, control panel).
//
// Bloom is limited to emitters: every lit surface (plush, paint, chrome,
// glass, the floor, the player) is capped at `surfaceMax` in linear HDR,
// below the bloom threshold (GRAPHICS.bloom.threshold = 2.0). Only unlit
// emissive materials (LEDs, neon, signs) can glow. Glass reflections are
// capped lower (`glassMax`), so a pane never turns milky.
//
// Per machine: `types` overrides by machine type, `machines` by name.
// Values were set by rendering the machines in a real browser (WebGL,
// tools/browser/) and checking how many plush pixels clip to white.

export const MACHINE_LIGHT = {
  spot: 1.1, // cd, play-field light (0.8: 8)
  spotAngle: 0.9, // rad half-angle
  spotPenumbra: 1.0, // fully soft edge: an even, diffuse pool of light
  panel: 0.55, // top light panel (0.8: 3.2 -> 1.76)
  interiorLed: 0.75, // strips inside the cabinet (0.8: 2.6-3.4 -> 2.0-2.6)
  exteriorLed: 1.0,
  surfaceMax: 1.6, // linear HDR cap for every lit surface (no bloom from them)
  glassMax: 0.45, // cap for glass / acrylic reflections

  // per machine type
  types: {
    large: { spot: 1.25 }, // deeper cabinet, plush further from the light
    premium: { spot: 0.95, interiorLed: 0.7 }, // dark velvet interiors look better a little dimmer
    key: { spot: 1.0, panel: 0.5 },
    box: { spot: 1.0 },
    mini: { spot: 0.9 }, rotary: { spot: 1.0, interiorLed: 0.8 },
  },
  // per machine name, e.g. 'LUCKY CLAW': { spot: 0.9, panel: 0.5 }
  machines: {},
};

/** Lighting values for one machine (type defaults < type override < name override). */
export function machineLighting(type, name) {
  const L = MACHINE_LIGHT;
  return { spot: L.spot, panel: L.panel, interiorLed: L.interiorLed, exteriorLed: L.exteriorLed, ...(L.types[type] || {}), ...(L.machines[name] || {}) };
}
