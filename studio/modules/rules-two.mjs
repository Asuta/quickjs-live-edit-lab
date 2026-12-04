export { reward } from 'combat-two.mjs';
export class Enemy {
  constructor() { globalThis.spawns = (globalThis.spawns ?? 0) + 1; this.hp = 9; }
  tag() { return 'shield guard'; }
  armor() { return this.hp + 2; }
}
