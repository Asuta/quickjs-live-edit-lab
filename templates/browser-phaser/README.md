# __GAME_TITLE__

这是一个独立的 Phaser 2D 项目。Phaser Scene 拥有可见场景和帧时钟，Arcade Physics 管理光球、方块、静态柱与上下两条轨道，QuickJS 执行可热换的玩法规则。项目自带引擎快照。

## 启动并试一次热更新

需要 Node.js 22 或更高版本。在本目录运行 `npm ci`、`npm start`，打开终端显示的 `GAME_URL`。

1. 点击「开始」，观察光球在上下两条轨道之间反弹、推动方块堆叠，分数增加。用左右键或 A / D 横移。
2. 暂停游戏，记下当前分数。打开 `game.mjs`，把 `collisionPoints()` 的返回值从 `1` 改成 `5` 并保存。
3. 展开页面的「热更新回执」。`kind: direct`、`stage: applied` 和 `mounts: 1` 表示规则已在当前局生效。继续游戏，下一次碰撞会在现有分数上加 5。

## 修改位置

| 想改什么 | 修改位置 | 何时生效 |
| --- | --- | --- |
| 碰撞计分、键位、移动意图、方块布局、回合及 HUD | `game.mjs` 的 `input`、`tick`、`view`、`bodies` 及其辅助函数 | 保存后在当前局预检，兼容时应用 |
| 世界配置、相机或 Phaser 插件 | `host.mjs` | 刷新页面，下次创建场景时生效 |
| 设备事件或触屏控件的输入方式 | `input.mjs` | `input` 通道独立热更新 |
| HUD 配色和页面布局 | `style.css` | `style` 通道独立热更新 |
| 旧局已有数据的版本转换 | `migration.mjs` 及 `view()` 的 `dataVersion`、`migrationFields` | 发布时验证当前局数据，支持声明过的标量字段 |

`renderer.mjs` 提供热更新场景包所需的帧格式声明。Phaser 的游戏对象定义在 `host.mjs`。`runtime/` 保存开发服务器、QuickJS/WASM、HUD、发布事务与回执的框架快照。

## 物理和热更新如何配合

Phaser 场景交付显示帧。玩法在 `view().bodies` 里声明方块和静态柱的清单；宿主按 `id` 维护对应的 Arcade 刚体：新 `id` 生成、被删掉的回收、已有 `id` 保持当前姿态。所以增删方块、改位置尺寸或颜色都是普通场景热更，不需要刷新页面。只有改世界配置、相机或 Phaser 插件才需要改 `host.mjs` 并刷新。

游戏进行中，每个 1/60 秒的固定步先把玩法给出的移动意图送给物理世界，再把本步产生的位置与接触事实送入 QuickJS。QuickJS 更新得分和 HUD。世界、场景和刚体只在浏览器中持有，玩法通过普通数据交换结果。

保存玩法后，独立的 QuickJS 实例试走候选规则。宿主校验候选帧能否由当前场景使用；预检阶段不会驱动物理。成功时原局采用新规则，失败时 `retained` 回执的 `stage` 和 `detail` 说明原因。暂停后改计分，光球会从暂停时的位置和速度继续。点击「重开」则显式开始新回合。

多文件一起改时先创建 `.scene-hold`，改好后在本目录运行 `node runtime/release-note.mjs scene "调整碰撞计分"`（替换为实际改动），再移除 `.scene-hold`。设备适配器用 `input` 通道。回执也可在 `/status` 查看。
