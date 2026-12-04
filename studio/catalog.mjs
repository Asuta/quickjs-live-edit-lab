import fs from 'node:fs';
const read = (name) => fs.readFileSync(new URL(name, import.meta.url), 'utf8');
export function catalog() {
  const v1 = read('modules/game-one.mjs'),
    v2 = read('modules/game-two.mjs'),
    v3 = read('modules/game-three.mjs');
  return [
    ...['rules-one.mjs', 'combat-two.mjs', 'rules-two.mjs'].map((file) => ({
      file,
      source: read('modules/' + file),
    })),
    ...[
      v1,
      v1.replace('body.pop(); score++;', 'body.pop(); score += 2;'),
      v2,
      v3,
      v3.replace("if ((action === 'up' && armed) || action === 'o')", "if (action === 'o')"),
    ].map((source, i) => ({ game: true, coordinates: i >= 2, file: `edition-${i}.mjs`, source })),
  ];
}
