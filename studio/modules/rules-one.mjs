export function reward() { return 1; }
export class Enemy {
  constructor() { globalThis.spawns = (globalThis.spawns ?? 0) + 1; this.hp = 9; }
  tag() { return 'guard'; }
}
