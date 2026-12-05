# __GAME_TITLE__

这是一个独立的 QuickJS/WASM 项目。起步场景只有一个可移动方块，没有关卡、收集物或胜负规则。可以直接改成自己的游戏。

## 启动和第一次热更新

需要 Node.js 22+，在本目录执行 `npm ci`、`npm start`。打开终端打印的 `GAME_URL`。默认只监听本机 4391 端口，也可设置 `PORT=0` 自动选择空闲端口。项目自带预编译引擎，不需要 Zig 或母仓库。

1. 按 A/D 或左右键，移动方块。
2. 在 `game.mjs` 把 `speed()` 返回值从 `3` 改为 `6` 并保存，不刷新页面。
3. 展开底部回执：`stage: applied` 表示新版已应用，`mounts: 1` 表示没有重新挂载。`kind: retained` 则表示更新被拒绝，旧局继续。撤回被拒绝的改动、恢复到当前局已安装的源码时，页面给出 `synced` 回执，局号、修订号与挂载次数保持原值。`/status` 汇总服务收到的页面回执。

## 项目文件

| 文件 | 职责 |
| --- | --- |
| `game.mjs` | QuickJS 玩法工厂；`bindings()` 配键，`input/tick/view` 接收事件、步进并返回 JSON 帧。改键位和玩法一起发布。 |
| `renderer.mjs` | 根据帧生成有边界的 Canvas 命令，`frameSchema` 必须和玩法一致。 |
| `input.mjs` | 浏览器设备适配器，仅收集事实。独立热换，失败保留原监听；普通改键无需改它。 |
| `listeners.json` | 可选画布监听，默认 `[]`。需要它时避免与自己的键位同时认领同一事件。 |
| `migration.mjs` | 旧→新数据版本的业务策略，不负责重开。 |
| `server.mjs`、`main.mjs` | 本机服务器和页面入口。可显式接入开发工具。 |
| `runtime/` | 框架快照、预编译引擎和可选适配器，不引用母仓库。 |

**输入**：浏览器传递普通数据，例如 `{v:1,type:'keyup',code:'Space',repeat:false,shift:false,ctrl:false,alt:false,meta:false,control:'',time:1234}`，通过 WASM 字符串接口送进 QuickJS。键盘按物理 `code`、指针按 `pointerId` 标识；点击控件附上 `control`。失焦、页面隐藏、设备适配器换版释放输入，多个来源同按一项动作时最后一个松开才停止。`view().captureKeys` 只声明要拦截默认行为的键，不决定玩法。比如想用 L 向右，给 `bindings()` 加 `KeyL:'right'` 即可。

**视图和事务**：薄模板的 `startGame` 返回 `{tick,input,view,body,collisionBody}`，`view()` 包含 `frameSchema`、`phase`、`round`、`score`，其余由游戏与画法约定。多文件升级时，可在项目根创建空文件 `.scene-hold`，改完一起保存后移除。输入设备模块是独立版本，键位映射则属于场景版本。修改 HTML、CSS、页面宿主或引擎后需要刷新，不是同局热换。

### 为本次热更新附一句说明（可选）

在游戏根目录操作，先暂停发布，再编辑源码，最后按实际变更的通道写说明。例如 PowerShell：

```powershell
New-Item -ItemType File .scene-hold -ErrorAction Stop
# 在编辑器中完成并保存本次源码改动。以下只运行实际改动的通道，并替换示例说明。
node runtime/release-note.mjs scene "调高方块的移动速度"
node runtime/release-note.mjs input "新增手柄输入"
# 确认上面需要的命令均成功，再解除暂停：
Remove-Item -LiteralPath .scene-hold
```

`scene` 对应整套玩法、画法、监听与迁移，`input` 仅对应设备适配器。改键位通常只写 `scene`。说明限 1–160 个字符、单行；CLI 打印对应版本哈希，两通道的说明不会覆盖彼此。每次 CLI 写入的说明只用于一次匹配的发布。手动回退到相同源码时会显示默认提示，即使中途重启过开发服务。若需要给回退写一句说明，可在解除暂停前重新运行 CLI。只改说明不会再发布，不能给已发出的更新补回执。仍以玩家页的实际应用/保留回执为准。

候选玩法会先在单独的 QuickJS 实例中开局、试走和读帧。预检超出执行预算会给出 `retained`。把视图需要的局内数据（例如本局最高分）保存在 `startGame` 捕获的 `state` 中；如果 `view()` 或它调用的函数读取未纳入投影的可变全局值，框架会拒绝该次投影并保留当前局。

## 数据版本和失败保留

- 普通调参不要提高 `dataVersion`。需要转换旧数据时，在目标 `view()` 中提高版本、列出白名单 `migrationFields`，并实现同步 `migrate(scene,target)`。
- `scene` 是提交前的帧，`target` 是候选版本的新开局帧。策略在一次性的、带预算的 QuickJS 环境执行，返回最多 16 个顶层标量字段：null、布尔、有限数字或最多 1024 字节的字符串；不接触 DOM 或真实游戏对象。
- 例如，目标声明 `migrationFields:['difficulty']`，可仅为受支持的版本返回 `{difficulty:scene.steps>60?2:1}`。新局默认值放在已有 `restart` 分支或读取时给出，不修改工厂初始化图来冒充迁移。新开局不回放旧策略；同版本仅改策略也不重复运行。
- 玩法、监听和画法预检通过才提交。提交前失败报告 `retained`，原局不变；提交后表现失败报告 `installed-error`，不声称回滚。查看 `kind`、`stage`、`detail` 和 `appliedBundle` 可区分发布与实际应用。

`runtime/adapters/` 中的现场编辑、任务和设备交接默认不启用。按对应说明显式提供项目适配器，不要给不可信脚本暴露任意 DOM、设备或状态写入。WASM 完整性、版本和第三方许可随 `runtime/dist/` 分发，请连同项目一起保留。
