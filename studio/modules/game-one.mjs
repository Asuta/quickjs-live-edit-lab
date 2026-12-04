import { Enemy, reward } from 'rules-one.mjs';
export { Enemy };
export function startGame(label) {
  globalThis.starts = (globalThis.starts ?? 0) + 1;
  const body = [19, 18, 17], collisionBody = body, drops = [], enemy = new Enemy();
  let score = 0, shots = 0, armed = false, route = 0, pulses = 0;
  function tick() {
    body.unshift((body[0] + 1) % 64); body.pop(); score++;
  }
  function input(action) {
    if (action === 'down') armed = true;
    if (action === 'o') drops.push(body[body.length - 1]);
    if (action === 'pulse') pulses += reward();
    if (action.startsWith('route:')) route = Number(action.slice(6));
  }
  function view() {
    return {label, body, drops, score, shots, armed, route, pulses, badge:enemy.tag(), armor:0, hp:enemy.hp,
      aliases:body === collisionBody, correctClass:enemy instanceof Enemy, shield:null};
  }
  return {tick,input,view,body,collisionBody,enemy};
}
