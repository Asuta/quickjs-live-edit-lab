// A developer agent supplies this temporary function. The worker receives cloned observations only.
function migrate(scene, target) {
  const converting = scene.edition < 2 && target === 2;
  return {
    lanes: scene.lanes.map(lane => ({
      id: lane.label,
      points: converting ? lane.frame.body.map(cell => ({x: cell % 8, y: Math.floor(cell / 8)})) : null,
      piles: converting ? lane.frame.drops.slice() : null,
      shield: converting ? {hp: 3 + lane.frame.score} : null
    })),
    cooldown: 'keep-fraction',
    pending: target === 2 ? 'discard' : 'finish'
  };
}
