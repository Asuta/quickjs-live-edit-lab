import { Enemy, reward } from 'rules-two.mjs';
export { Enemy };
export function startGame(label) {
  globalThis.starts = (globalThis.starts ?? 0) + 1;
  const body = [{x:3,y:2},{x:2,y:2},{x:1,y:2}], collisionBody = body, enemy = new Enemy();
  let droppings = [];
  let score = 0, shots = 0, armed = false, route = 0, pulses = 0;
  const shield = {hp:3};
  function tick() {
    const h = body[0]; body.unshift({x:(h.x + 1) % 8, y:h.y}); body.pop(); score++;
  }
  function input(action) {
    if (action === 'down') armed = true;
    if ((action === 'up' && armed) || action === 'o') {
      const tail = body[body.length - 1]; droppings.push(tail.y * 8 + tail.x);
      if (action === 'up') { armed = false; shots++; score += reward(); }
    }
    if (action === 'pulse') pulses += reward();
    if (action.startsWith('route:')) route = Number(action.slice(6));
  }
  function view() {
    return {label,body,drops:droppings,score,shots,armed,route,pulses,badge:enemy.tag(),armor:enemy.armor(),hp:enemy.hp,
      aliases:body === collisionBody,correctClass:enemy instanceof Enemy,shield};
  }
  return {tick,input,view,body,collisionBody,enemy};
}
