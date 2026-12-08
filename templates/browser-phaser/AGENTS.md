# Phaser 宿主项目约定

- 项目在本目录用 `npm ci`、`npm start` 独立运行。场景使用 Phaser 3.90 和 Arcade Physics，运行时与依赖来自当前项目。
- 改计分、键位、按住动作、方块与柱子的布局、回合、任务文字和按钮时，默认改 `game.mjs`。在 `view().bodies` 中声明物理物体清单（稳定 `id`、`crate`/`wall` 类型、位置尺寸与颜色），在 `view().hud` 中声明稳定的组件 `id`，在 `input()` 中解释设备事实或 Phaser 传来的碰撞事实。输入源要成对释放。增删方块属于普通场景热更。
- `host.mjs` 持有 Phaser 场景、物理世界、刚体与静态碰撞体。用一个场景时钟驱动框架，真实物理只在实际游戏固定步中推进。预检需要可重复，请让 `stage` 只校验或暂存帧，提交后才更新可见对象。直接修改宿主需要刷新页面。
- Agent 修改场景包或 `input.mjs` 前先创建 `.scene-hold`。保存后运行 `node runtime/release-note.mjs scene "实际变更"` 或 `node runtime/release-note.mjs input "实际变更"`，两者都改时分别写，再移除 `.scene-hold`。手动保存可使用默认说明。
- 普通调参和 HUD 修改保存后只查一次对应的热更新回执。关注 `kind`、`stage`、`detail` 及 `appliedBundle`。玩法表现交给作者试玩。框架或模板变更的发布验收需检查一次非初始局升级和一次拒绝保留。
- 修改初始化结构前考虑旧局的数据版本；需要支持的转换通过 `dataVersion`、`migrationFields` 和 `migration.mjs` 明确声明。同局改规则应保留已存在的 Phaser 世界和对象。
- 如需提交，提交信息使用中文。
