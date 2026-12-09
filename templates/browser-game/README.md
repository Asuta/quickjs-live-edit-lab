# __GAME_TITLE__

这是一个独立的 QuickJS/WASM 项目。起步场景只有一个可移动方块，没有关卡、收集物或胜负规则。可以直接改成自己的游戏。

本项目的维度为 `__GAME_DIMENSION__`，渲染器为 `__GAME_RENDERER__`。启动回执的 `surface.backend` 显示本次实际使用的接口。

## 查游戏运行时错误

在游戏正在使用的本机端口查询 `/status`。`reports` 给出各页面的发布结果，`faults.active` 列出在线页面最近报告且尚待恢复的故障，`faults.recent` 也包含已恢复或已断开页面的记录。`sessions` 是带诊断能力的在线页面。旧页面和启动失败的页面可能尚未连上事件流。

访问 `/faults` 查看最近错误的完整记录，可加 `?session=<会话>&limit=30`。每条错误带时间、会话、阶段、消息和可取得的堆栈。运行中的页面还会上报实际使用的版本与帧进度，绘制报错时取送去绘制的那一帧。普通按键异常可附带物理键码。文本编辑及无法确认输入来源的延迟命令只上报脱敏摘要。`recovered` 给出同会话、同来源恢复时的时间与版本，其中 `inputHash` 标识当时安装的输入适配器。`connected` 表示查询时页面的连接状态。服务暂时离线时，保持页面打开，待发错误会自动重试。

服务在项目根 `.runtime-faults.json` 保存最近 30 个会话，每个会话保留最近 16 次故障或恢复事件，另保留仍待恢复的各来源最近一次故障（最多 132 条）。刷新、后续发布和服务重启后仍可查询已收到的记录。`storageError` 表示写盘或读取历史失败，此时仍可查询进程内已收到的数据。

## 启动和第一次热更新

需要 Node.js 22+，在本目录执行 `npm ci`、`npm start`。打开终端打印的 `GAME_URL`。默认只监听本机 4391 端口，也可设置 `PORT=0` 自动选择空闲端口。项目自带预编译引擎，不需要 Zig 或母仓库。

1. 按 A/D 或左右键，移动方块。
2. 在 `game.mjs` 把 `speed()` 返回值从 `3` 改为 `6` 并保存，不刷新页面。
3. 展开底部回执：`stage: applied` 表示新版已应用，`mounts: 1` 表示没有重新挂载。`kind: retained` 则表示更新被拒绝，旧局继续。撤回被拒绝的改动、恢复到当前局已安装的源码时，页面给出 `synced` 回执，局号、修订号与挂载次数保持原值。`/status` 汇总服务收到的页面回执。

## 项目文件

| 文件 | 职责 |
| --- | --- |
| `game.mjs` | QuickJS 玩法工厂；`bindings()` 配键，`input/tick/view` 接收事件、步进并返回 JSON 帧。改键位和玩法一起发布。 |
| `renderer.mjs` | 场景包必需的 QuickJS 模块，`frameSchema` 必须和玩法一致。Canvas 2D 在这里生成绘图指令；Three.js 只保留帧格式与协议接口。 |
| `render-scene.mjs` | 仅 Three.js 项目：在浏览器里直接定义场景、相机、材质，以及如何用玩法帧更新画面。 |
| `input.mjs` | 浏览器设备适配器，仅收集事实。独立热换，失败保留原监听；普通改键无需改它。 |
| `listeners.json` | 可选画布监听，默认 `[]`。需要它时避免与自己的键位同时认领同一事件。 |
| `migration.mjs` | 旧→新数据版本的业务策略，不负责重开。 |
| `server.mjs`、`main.mjs` | 本机服务器和页面入口。可显式接入开发工具。 |
| `runtime/` | 框架快照、预编译引擎和可选适配器，不引用母仓库。 |

**输入**：浏览器传递普通数据，例如 `{v:1,type:'keyup',code:'Space',repeat:false,shift:false,ctrl:false,alt:false,meta:false,control:'',time:1234}`，通过 WASM 字符串接口送进 QuickJS。键盘按物理 `code`、指针按 `pointerId` 标识；点击控件附上 `control`。失焦、页面隐藏、设备适配器换版释放输入，多个来源同按一项动作时最后一个松开才停止。`view().captureKeys` 只声明要拦截默认行为的键，不决定玩法。比如想用 L 向右，给 `bindings()` 加 `KeyL:'right'` 即可。

**普通出帧**：Canvas 2D 与 Three.js 共用宿主时钟。`command` 按顺序立即交给玩法；下一次显示回调先读取本帧设备采样，再推进所需的 60 Hz 固定步进，最后最多呈现一次。待开始、暂停或结束时，输入变化仍会触发一帧，之后停止空转。`onFrame` 通知的是实际呈现，不是每个输入事件。开局、现场编辑和热更新的验证／提交流程仍独立处理，不把预约绘制当成呈现成功。

高频设备可以在 `installInput(api)` 内累加位移，并在事件处理器里调用 `api.beforeFrame(flush)`；`flush` 应是同一个同步函数，负责取出累计值、清零、再调用 `api.command(...)`。重复预约在该显示回调前只执行一次，输入适配器换版会丢弃旧版未执行的预约。不要为这个用途另开 `requestAnimationFrame`，也不要合并离散的按下／松开事件。此调度不启用动态模糊或其他视觉特效。

**视图和事务**：薄模板的 `startGame` 返回 `{tick,input,view,body,collisionBody}`，`view()` 包含 `frameSchema`、`phase`、`round`、`score`，其余由游戏与画法约定。多文件升级时，可在项目根创建空文件 `.scene-hold`，改完一起保存后移除。输入设备模块是独立版本，键位映射则属于场景版本。修改 HTML、页面宿主或引擎后需要重新加载页面。

**页面样式**：保存项目根目录的 `style.css` 后，各页面通过已有连接取得按内容版本发布的完整样式表，加载成功后在原位置切换。控件焦点、游戏进度和 QuickJS 实例继续保留。相同内容跳过发布。展开页面回执可查看 `byChannel.style`，`style.applied` 表示切换成功，`activeStyleHash` 是页面确认的版本。读取或加载失败时继续使用原表。CSS 语法遵循浏览器的容错规则，个别无效声明会被忽略。

## 随玩法热更新的 HUD

在 `game.mjs` 的 `view()` 返回值里用 `hud` 声明当前帧的完整界面。Canvas 2D、Three.js 2D 和 3D 共用这个字段。每项提供唯一且稳定的字符串 `id` 和文本 `label`，数组顺序决定显示顺序。例如在已有 `view()` 里加入以下属性：

```js
hud: [
  {id:'score', type:'text', label:'分数', value:state.score},
  {id:'hint', type:'text', label:'按住按钮向左移动'},
  {id:'progress', type:'progress', label:'进度', value:state.score, max:100},
  {id:'left', type:'button', label:'向左移动'},
],
```

- `text.value` 可省略，或填写字符串、有限数值。`progress.value` 是有限数，`max` 是正的有限数，进度条的显示范围为 0 到 `max`。
- `button.id` 随按下和释放事件进入 `input()` 的 `control`。模板处理指针以及按钮获得焦点后的 Space / Enter；增加按钮时在玩法里解释相应 `control`。移除正在按住的按钮也会释放它的输入来源。
- 从数组删掉项目，下一帧就撤掉相应组件。`hud: []` 或省略字段会清空玩法界面。已有帧协议中的 `score` 仍是数值，是否显示分数由 `hud` 决定。
- 修改已有组件的声明使用 `scene` 热更新。浏览器先校验候选帧，只有提交成功才更新可见 HUD；被拒绝时当前局和页面上的旧 HUD 一起保留。新增浏览器组件类型或修改固定页面时需要重新加载。已有 HUD 的配色和布局可直接修改 `style.css`，单独核对 `style` 通道。
- 需要空间位置、透视或遮挡的仪表由 Canvas 或 Three.js 画法按帧绘制。同步修改帧和原生画法时，用 `.scene-hold` 一起发布。

### 为本次热更新附一句说明（可选）

为场景包或设备输入适配器写说明时，在游戏根目录先暂停发布，再编辑源码，最后只为实际改动的通道写说明。例如 PowerShell：

```powershell
New-Item -ItemType File .scene-hold -ErrorAction Stop
# 在编辑器中完成并保存本次源码改动。以下只运行实际改动的通道，并替换示例说明。
node runtime/release-note.mjs scene "调高方块的移动速度"
node runtime/release-note.mjs input "新增手柄输入"
# 确认上面需要的命令均成功，再解除暂停：
Remove-Item -LiteralPath .scene-hold
```

`scene` 说明只绑定场景包（玩法、QuickJS 画法接口、监听与迁移），`input` 说明只绑定设备适配器。改键位通常只写 `scene`。只改 Three.js 的 `render-scene.mjs` 时直接保存，页面使用独立 `render` 通道的默认提示，不运行上述 CLI。

说明限 1–160 个字符、单行；CLI 打印对应版本哈希，`scene` 和 `input` 的说明不会覆盖彼此。每次 CLI 写入的说明只用于一次匹配的发布。手动回退到相同源码时会显示默认提示，即使中途重启过开发服务。若需要给回退写一句说明，可在解除暂停前重新运行 CLI。只改说明不会再发布，不能给已发出的更新补回执。仍以玩家页的实际应用/保留回执为准。

候选玩法会先在单独的 QuickJS 实例中开局、试走和读帧。预检超出执行预算会给出 `retained`。把视图需要的局内数据（例如本局最高分）保存在 `startGame` 捕获的 `state` 中；如果 `view()` 或它调用的函数读取未纳入投影的可变全局值，框架会拒绝该次投影并保留当前局。

## Three.js 项目的原生浏览器画法

新建普通 2D 项目默认使用 Canvas 2D。指定 `--dimension 2d --renderer three` 时生成浏览器原生 Three.js 场景，使用正交相机；`--dimension 3d` 默认生成浏览器原生 Three.js 场景，使用透视相机。创建规则不改变已有项目的运行时快照。

Three.js 项目在开局前初始化 WebGPU 或 WebGL 2。两者均不可用时，页面会显示设备要求，回执为 `boot-error / boot.graphics`。Three.js 模块随项目的 npm 依赖安装，由本机开发服务器提供。

在 `render-scene.mjs` 导出 `createScene({THREE, renderer, surface, resources, signal})`，返回 `{scene, camera, update(frame)}`。可在工厂中直接定义光源、雾或材质，用 `resources.own()` 登记待释放的几何体、材质与纹理。`update` 同步接收玩法帧的副本，可对同一帧重复执行。要体验画面热更，可在游戏暂停时修改方块材质颜色并保存，查看 `channel: render` 和 `stage: render.applied`；候选画法被拒绝时，`activeRenderHash` 仍指向旧模块。原生画法在浏览器主线程运行，仅用于受信任的项目代码；其 DOM、全局或网络副作用不在回滚范围内。

一起修改 `view()` 和读取该帧的浏览器画法时，用 `.scene-hold` 把两个文件作为一批保存。候选画法会在独立实例中校验新开局、试走以及当前局投影帧，再提交并呈现经过 GPU 校验的画面。页面回执的 `byChannel.game` 和 `byChannel.render` 分别显示两条通道的最近结果。若绘制在运行中抛错，保存修好的画法后即可继续原局。

## 数据版本和失败保留

- 普通调参不要提高 `dataVersion`。需要转换旧数据时，在目标 `view()` 中提高版本、列出白名单 `migrationFields`，并实现同步 `migrate(scene,target)`。
- `scene` 是提交前的帧，`target` 是候选版本的新开局帧。策略在一次性的、带预算的 QuickJS 环境执行，返回最多 16 个顶层标量字段：null、布尔、有限数字或最多 1024 字节的字符串；不接触 DOM 或真实游戏对象。
- 例如，目标声明 `migrationFields:['difficulty']`，可仅为受支持的版本返回 `{difficulty:scene.steps>60?2:1}`。新局默认值放在已有 `restart` 分支或读取时给出，不修改工厂初始化图来冒充迁移。新开局不回放旧策略；同版本仅改策略也不重复运行。
- 玩法、监听和画法预检通过才提交。提交前失败报告 `retained`，原局不变；提交后表现失败报告 `installed-error`，不声称回滚。查看 `kind`、`stage`、`detail` 和 `appliedBundle` 可区分发布与实际应用。

`runtime/adapters/` 中的现场编辑、任务和设备交接默认不启用。按对应说明显式提供项目适配器，不要给不可信脚本暴露任意 DOM、设备或状态写入。WASM 完整性、版本和第三方许可随 `runtime/dist/` 分发，请连同项目一起保留。
