/**
 * Movement-performance switches (0.6.1). All on by default. The in-game
 * movement benchmark turns them all off for the "before" run and on for the
 * "after" run, on the same routes, so the two can be compared on the
 * player's own device. Static batching with merged colours is always on (it
 * is decided once, when the hall is built).
 */
export const OPT = {
  sceneFreeze: true, // static objects: matrices computed once; helper nodes out of the scene graph
  partialUploads: true, // instanced meshes upload only the slots that changed
  visHysteresis: true, // off-screen machines hide after 0.6 s out of view (no churn when looking around)
  shadowPolicy: true, // fewer spot-light reassignments (and shadow re-renders) while walking
  idlePlayer: true, // no character-controller queries while the player stands still
  idleWorld: true, // skip the Rapier step when nothing at all can move
  sleepOnEnable: true, // prizes that slept stay asleep when their machine's physics wakes up
  cameraRayCache: true, // third-person wall ray only when the camera pivot/aim changed
  farDetail: true, // cabinet bulbs of far machines (> 16 m) are not drawn
  avatarSkip: true, // the walk animation only runs while the avatar is visible
  resolutionPolicy: true, // calmer dynamic resolution (no oscillation) + automatic quality step-down
  hudNoBlur: true, // HUD panels / touch buttons without backdrop blur (it is redone every frame while the view moves)
};

export const OPT_LABELS = {
  sceneFreeze: '정적 행렬 1회 계산',
  partialUploads: '인스턴스 부분 업로드',
  visHysteresis: '화면 밖 숨김 지연',
  shadowPolicy: '이동 중 그림자 갱신 최소화',
  idlePlayer: '정지 시 충돌 검사 생략',
  idleWorld: '정지 월드 스텝 생략',
  sleepOnEnable: '구역 진입 시 Sleep 유지',
  cameraRayCache: '3인칭 카메라 레이 캐시',
  farDetail: '먼 기계 디테일 축소',
  avatarSkip: '안 보이는 캐릭터 애니메이션 중지',
  resolutionPolicy: '해상도 조절 안정화',
  hudNoBlur: 'HUD 배경 흐림 제거',
};
