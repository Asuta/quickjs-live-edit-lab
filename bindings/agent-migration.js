function migrate(old, patch) {
  // Policy chosen by the developer agent for THIS upgrade, not part of game code.
  patch.initBinding('startGame/energy', old.score >= 3 ? 5 : 2);
}
