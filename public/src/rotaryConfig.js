// REAL CLAW ARCADE 1.0 — rotating prize machine (회전 타이밍 뽑기)
//
// Plush toys hang from clips on a ring that turns at a constant speed. One of
// them is the target. Press PUSH when the target passes the PUSH ZONE mark at
// the front: the pusher arm knocks it off its clip and it falls toward the
// prize chute.
//
// Judgement: the angle between the target and the zone mark at the moment of
// the press (the key/touch event time, not the frame). Success is decided by
// where the knocked-off plush actually is: it drops into the chute only if its
// centre is over the opening (gate half-width). The plush keeps swinging on
// its clip, so near the edge of the window that swing decides. No dice rolls.
//
//   angle error |e| <= perfect                      PERFECT (always in)
//   |e| <= great = asin((gate - s/2) / radius)      GREAT   (in unless a big swing / tilt points outward)
//   |e| <= good  = asin((gate + s) / radius)        GOOD    (in if the plush is over the gate)
//   s = sway + pose: how far off its clip a plush can be
//   larger                                          MISS    (the pusher touches nothing)

export const ROTARY = {
  price: 2, // coins per play (independent of the claw machines)
  maxCredits: 9,
  clips: 14, // plush on the ring (10..20)
  radius: 0.34, // m, ring radius (machine-local, scale 1)
  ringY: 1.66, // m, ring height
  clipLength: 0.05, // ring -> clip jaw
  hangLength: 0.025, // clip jaw -> top of the plush (tag loop)
  stagger: 0.06, // every other plush hangs this much lower
  floorY: 0.9, // play-field floor
  plushSize: [0.8, 0.92],
  spinUp: 1.1, // s to full speed
  spinDown: 1.3, // s to stop after a push
  aimTime: 15, // s to press PUSH; then the round ends as MISS
  sway: 0.012, // m, largest steady side-to-side swing of a hanging plush
  pose: 0.01, // m, how far a plush's own pose (tilt, how it is clipped) can put it off its clip
  restockDelay: 4, // s before an empty clip is refilled / a fallen plush is re-hung
  difficulty: {
    easy: { label: '쉬움', hint: '초보자용: 느린 회전, 넓은 배출구', speed: 0.7, gate: 0.07, perfect: 3.0 },
    normal: { label: '보통', hint: '보통 속도, 보통 배출구', speed: 1.1, gate: 0.055, perfect: 2.0 },
    expert: { label: '숙련', hint: '숙련자용: 빠른 회전, 좁은 배출구', speed: 1.6, gate: 0.04, perfect: 1.2 },
  },
  defaultDifficulty: 'normal',
};

/** Judgement windows (degrees) for a difficulty, derived from the machine geometry. */
export function rotaryWindows(key) {
  const d = ROTARY.difficulty[key];
  const deg = (x) => (Math.asin(Math.min(1, x / ROTARY.radius)) * 180) / Math.PI;
  const spread = ROTARY.sway + ROTARY.pose; // how far off its clip a plush can be
  return { perfect: d.perfect, great: deg(d.gate - spread / 2), good: deg(d.gate + spread), gate: d.gate, speed: d.speed };
}

// Left wall, front (under the "인형뽑기" neon): two machines facing the hall.
const H = Math.PI / 2;
export const ROTARY_LAYOUT = [
  { name: 'SPIN PUSH', palette: 'pink', x: -13.43, z: 3.75, rotY: H },
  { name: 'ROLLING STAR', palette: 'sky', x: -13.43, z: 5.0, rotY: H },
];
