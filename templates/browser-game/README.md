# __GAME_TITLE__

这是一个独立的 QuickJS/WASM 项目。起步场景只有一个可移动方块，没有关卡、收集物或胜负规则。可以直接改成自己的游戏。

本项目的维度为 `__GAME_DIMENSION__`，渲染器为 `__GAME_RENDERER__`。启动回执的 `surface.backend` 显示本次实际使用的接口。

## 宿主性能面板

画布左下角的只读面板由宿主提供，运行时约每半秒更新。暂停时保留最近的采样。

- **帧间隔**是连续两次游戏画面呈现之间的平均时间，包含等待下一次显示回调的时间。
- **CPU** 是宿主主线程的同步工作总耗时。下一行分别显示输入、玩法、物理、画面更新、绘制提交和 HUD 的毫秒数，所有数值都按同一窗口的成功呈现帧取平均。输入包括设备事件派发时的同步处理、发送命令和逐帧处理已排队的输入。异步事件处理器仅计入首次 `await` 之前的执行时间。嵌套阶段分别归属，未单列的宿主开销保留在总量中。没有独立物理阶段的项目显示「物理 —」。
- **GPU** 由显卡计时查询异步测量，显示最近 500 ms 内有效的 Three.js 绘制样本均值，包含场景与部件经 Three.js 发起的离屏绘制，不计入场景自行编码的 WebGPU 命令。WebGL2 的查询冲突或计时中断只丢弃受影响的样本，不清空窗口内其他有效测量。Canvas 2D 和缺少计时能力的设备显示「不可用」。CPU 与 GPU 的工作可以重叠，两项相加不能用来计算帧间隔。
- **三角面、网格实例**统计整个 Three.js 场景，包括隐藏网格。按实例数量展开网格，并依据有效绘制范围和材质组计算三角面。批量网格按已分配且仍在使用的实例及其几何计算。

## 查游戏运行时错误

在游戏正在使用的本机端口查询 `/status`。`reports` 给出各页面的发布结果，`faults.active` 列出在线页面最近报告且尚待恢复的故障，`faults.recent` 也包含已恢复或已断开页面的记录。`sessions` 是带诊断能力的在线页面。旧页面和启动失败的页面可能尚未连上事件流。

访问 `/faults` 查看最近错误的完整记录，可加 `?session=<会话>&limit=30`。每条错误带时间、会话、阶段、消息和可取得的堆栈。运行中的页面还会上报实际使用的版本与帧进度，绘制报错时取送去绘制的那一帧。普通按键异常可附带物理键码。文本编辑及无法确认输入来源的延迟命令只上报脱敏摘要。`recovered` 给出同会话、同来源恢复时的时间与版本，其中 `inputHash` 标识当时安装的输入适配器。`connected` 表示查询时页面的连接状态。服务暂时离线时，保持页面打开，待发错误会自动重试。

服务在项目根 `.runtime-faults.json` 保存最近 30 个会话，每个会话保留最近 16 次故障或恢复事件，另保留仍待恢复的各来源最近一次故障（最多 132 条）。刷新、后续发布和服务重启后仍可查询已收到的记录。`storageError` 表示写盘或读取历史失败，此时仍可查询进程内已收到的数据。

## 查页面卡死

卡死不一定抛异常。新项目的宿主默认启用看门狗：主线程把阶段写进固定大小的共享内存，独立 Worker 读取并上报本机服务。游戏代码不需要添加日志，也不需要在卡死时打开 DevTools。

- `/status` 的 `hangTrace` 按会话汇总。`suspected-stall` 表示前台页面的检查点和主线程心跳都超过约 2.5 秒没有推进，即使最后一个检查点是 `idle`。正常待机或暂停仍会更新心跳，切到后台则显示 `hidden`。`worker-silent` 表示页面连接仍在，但近期没有收到 Worker 的报告，不能据此判断卡在哪。系统休眠、调试器断点和浏览器调度也可能让心跳延迟。
- `/hang-trace?session=<会话>` 查看最近 24 个检查点、当时的玩法包与画法版本、渲染后端，以及 `lastStall`。例如 `game.tick` 表示已进入玩法步进，`frame.encode` 表示正在取得玩法帧，`scene.update` 指 Canvas 生成绘制指令或 Three 更新场景，`draw.submit` / `draw.copy` / `draw.present` 则指绘制提交、Three 离屏画布复制、呈现到可见画布。`draw.presented` 只表示宿主调用返回，不保证 GPU 已完成；检查点也不是调用堆栈。`steps` 是最近已读取的玩法帧步数。热更新预检的检查点另带 `candidate.bundle` 和 `candidate.render`，可与当时已安装的 `bundle`、`render` 区分；普通帧不会继承候选版本。
- 最近一次疑似卡死在标签恢复或关闭后仍能查看；服务仅在内存保留最近 32 个会话，重启清空。不记录按键、文本或画面，不对外联网，不会替玩家重启页面。启动阶段可能尚未连上热更新事件流，`connected` 只代表该事件流的状态。

看门狗通过本机页面的跨源隔离启用共享内存；模板资源都从本机加载。自定义页面若必须跨源嵌入，或使用不支持跨源隔离的外部资源，可在启动服务器时传入 `hangWatchdog:false`，关闭默认隔离和上报。浏览器不支持共享内存或 Worker 启动失败时，游戏仍照常运行，此时没有追踪记录。

## 源码、热更新状态与单帧大小

每个 JavaScript 模块的 UTF-8 源码上限是 1 MiB（1,048,576 字节）。热更新时复制给预检引擎的状态和引用关系共用另一个 1 MiB，一帧 `view()` 返回的 JSON 正文也可独立使用 1 MiB。比如船模型可以保存在 Three.js 画法里，每帧只传船的位置和朝向。

发布回执的 `usage.sourceBytes` 是本次玩法模块的源码字节数，`usage.captureBytes` 是这次热更新成功导出的捕获包大小，`usage.framePeakBytes` 是本局截至回执时成功编码的最大帧。未发生状态投影时会省略 `captureBytes`。超限时可查看失败详情里的实际字节数与上限。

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

起步模板的 `createScene({THREE, renderer, surface, resources, signal})` 创建 `scene`、`camera` 和可选的命名锚点 `anchors`，返回 `{scene, camera, anchors, update(frame)}`。例如角色的锚点 `actor` 跟随玩法坐标，角色模型由 `player` 部件绘制。只改 `createLamp` 时，宿主沿用当前 GPU 上下文、相机、角色模型和轨道资源。

修改根场景（包括单独导出的 `createRenderRoot`）或它依赖的辅助函数时，宿主在独立的 GPU 上下文中创建候选场景。资源就绪后，宿主按相同部件名交接当前 `state` 的副本，用最新玩法帧试画，通过后才释放旧场景。局号、分数和输入继续沿用。需要在场景重建后延续的视角或轨迹，应存入玩法帧或对应部件的 `state`。两种渲染模块格式也可以在同一局里互切，只有新旧两版都声明的同名部件才能交接历史。

`renderParts` 的键是稳定的部件名，值引用同一文件内的顶层函数。可在模块顶层声明纯标量常量或扁平的标量数组、对象，通过固定下标或属性读取。静态导入应带绑定并指向服务器已映射的 JS 路径。同文件的顶层 helper 可直接调用，也可传给数组字面量的标准回调方法；其他对象上的回调用 `x => helper(x)` 明确依赖。把可变集合、材质、纹理放在工厂内。动态模块依赖、向外传递函数引用或写入顶层集合会被拒绝。下面的 `marker` 可以加进模板现有的导出表。它在 `actor` 上显示一个球，颜色取决于本局角色到过的最右位置。每个部件都有自己的 `group`、`resources` 和可克隆的普通对象 `state`。

```js
function createMarker({THREE, group, resources, state}) {
  state.furthestX ??= 0;
  if (!Number.isFinite(state.furthestX)) throw Error('不支持的 marker 历史位置');
  const geometry = resources.own(new THREE.SphereGeometry(.12));
  const material = resources.own(new THREE.MeshBasicMaterial());
  const marker = new THREE.Mesh(geometry, material);
  marker.position.y = .6;
  group.add(marker);
  return {parent: 'actor', update(frame) {
    if (state.round !== frame.round) {
      state.round = frame.round;
      state.furthestX = frame.player.x;
    }
    state.furthestX = Math.max(state.furthestX, frame.player.x);
    material.color.setHex(state.furthestX > 400 ? 0xffcc44 : 0xffffff);
  }};
}

export const renderParts = {track: createTrack, player: createPlayer, lamp: createLamp, marker: createMarker};
```

- 更新同名部件时，工厂得到该部件历史数据的副本。用 `??=` 给新字段设初值。数据格式改变时，由工厂验证并转换旧值，或抛错拒绝升级。避免把 Three 对象或函数放进 `state`。`update(frame)` 同步运行，需允许重复收到同一帧。
- 部件只改自己的 group、资源和 state。需要跟随其他位置时，返回 `parent` 指向根场景提供的锚点。用 `resources.own()` 登记几何体、材质、纹理，用 `resources.defer()` 登记其他清理。删除一个键可卸下对应部件。修改同文件的共享 helper 会更新引用它的部件。
- 保存后查看 `byChannel.render` 的 `kind`、`stage` 和 `activeRenderHash`。候选校验或转换抛错时沿用旧局、旧部件和旧画面。DOM、全局变量、网络请求等浏览器副作用由可信作者自行管理。旧式只导出 `createScene` 的模块仍按整场景替换，实例闭包和 GPU 资源随实例重建。

一起修改 `view()` 和读取该帧的浏览器画法时，用 `.scene-hold` 把两个文件作为一批保存。发布玩法时，开局和试走使用独立场景与初始历史。资源就绪后，宿主短暂暂停，复制此刻各部件的 `state`，用独立的完整场景绘制当前局投影。GPU 校验通过后，直接呈现这张图并接管后续帧。需要跨玩法发布或设备恢复延续的数据应放入部件 `state`，骨架和工厂闭包会重新创建。只改画法的正常局部更新仍沿用骨架和无关部件。若保留的对象有自定义 `onBeforeRender` 等绘制钩子，局部预检会在调用钩子前拒绝发布。核对 `byChannel.game` 和 `byChannel.render` 可确认两个版本是否一起生效。

## 使用项目里的模型、图片和贴图

Three.js 项目自带 `assets/` 目录和空的 `render-assets.json`。将文件放入项目，再将资源别名登记到使用它的 `renderParts` 部件。根场景使用 `$root`。例如，让角色部件加载船体和船漆：

```json
{
  "player": {
    "hull": "assets/models/boat.glb",
    "paint": "assets/textures/boat-paint.png"
  }
}
```

下面的工厂可以替换起步模板的 `createPlayer`。示例模型约定有名为 `Hull` 的单材质网格与名为 `Rotor` 的关节；模型制作时需保留这两个名称。工厂也可以使用从建模软件导出的文件或开发时由脚本生成的文件。

```js
function createPlayer({group, assets, state}) {
  const boat = assets.model('hull');
  const hull = boat.getObjectByName('Hull');
  const rotor = boat.getObjectByName('Rotor');
  if (!hull?.material?.isMaterial) throw Error('船体模型缺少单材质网格 Hull');
  if (!rotor) throw Error('船体模型缺少节点 Rotor');
  assets.bindTexture('paint', hull.material);
  group.add(boat);
  state.angle ??= 0;
  state.step ??= 0;
  return {parent: 'actor', update(frame) {
    state.angle += Math.max(0, frame.steps - state.step) * .02;
    state.step = frame.steps;
    rotor.rotation.y = state.angle;
  }};
}
```

- 首次绑定时将清单、模型、画法一起保存，可用 `.scene-hold` 合并多个写入。以后覆盖同路径的文件即可。把新模型和旧模型的动画节点对齐，姿态历史保存在部件 `state` 中。
- `assets.model(alias)` 每次返回一份可独立移动、播放动画、修改材质的对象，实例共享几何体与内嵌贴图。`assets.image(alias)` 返回可传给 `drawImage()` 的图片。`assets.texture(alias)` 返回 sRGB 颜色贴图，遵循 glTF 的 UV 方向（`flipY=false`）。缓存管理共享资源的释放；对共享像素和几何体作独立修改前先克隆。
- `assets.bindTexture(alias, material, slot = 'map')` 将贴图写入指定材质槽，返回值为 `undefined`。多个材质共用一张贴图时，对每个材质槽分别调用一次。覆盖图片后，宿主会在原材质上一起试换这些槽。需要自己保存或传递纹理对象时，使用 `assets.texture(alias)`。通过 `texture` 或 `image` 读取该别名的工厂会在图片更新后重新运行。
- 使用自包含的 GLB 2.0，以及 PNG、JPEG、WebP。GLB 导出时把图片和缓冲嵌入文件，选择无需额外解码器的格式。每个绑定文件最多 32 MiB，同一版本所有绑定文件合计最多 64 MiB。
- 通过 `byChannel.render` 查看结果。文件损坏、加载失败或工厂找不到必需节点时，页面保留已安装画面，回执的 `detail` 显示原因。修正文件后会重新尝试。

## 数据版本和失败保留

- 普通调参不要提高 `dataVersion`。需要转换旧数据时，在目标 `view()` 中提高版本、列出白名单 `migrationFields`，并实现同步 `migrate(scene,target)`。
- `scene` 是提交前的帧，`target` 是候选版本的新开局帧。策略在一次性的、带预算的 QuickJS 环境执行，返回最多 16 个顶层标量字段：null、布尔、有限数字或最多 1024 字节的字符串；不接触 DOM 或真实游戏对象。
- 例如，目标声明 `migrationFields:['difficulty']`，可仅为受支持的版本返回 `{difficulty:scene.steps>60?2:1}`。新局默认值放在已有 `restart` 分支或读取时给出，不修改工厂初始化图来冒充迁移。新开局不回放旧策略；同版本仅改策略也不重复运行。
- 玩法、监听和画法预检通过才提交。提交前失败报告 `retained`，原局不变；提交后表现失败报告 `installed-error`，不声称回滚。查看 `kind`、`stage`、`detail` 和 `appliedBundle` 可区分发布与实际应用。

`runtime/adapters/` 中的现场编辑、任务和设备交接默认不启用。按对应说明显式提供项目适配器，不要给不可信脚本暴露任意 DOM、设备或状态写入。WASM 完整性、版本和第三方许可随 `runtime/dist/` 分发，请连同项目一起保留。
