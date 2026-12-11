# QuickJS 热更新游戏框架

用 JavaScript 写浏览器小游戏，保存兼容的玩法代码，**正在运行的这一局继续**。仓库只包含框架、可选开发工具和一个能移动方块的起步模板。没有关卡、素材包或需要先启动的示例游戏。

## 创建你的项目

需要 **Node.js 22+**。建议把本地游戏统一放在仓库根目录的 `games/` 下，每个游戏一个子目录。父仓库的 Git 会忽略整个 `games/`，不会提交这些游戏；需要版本管理时，可在各游戏目录单独建仓库。

在克隆的仓库根目录运行：

```sh
npm ci
npm run create:game -- ./games/my-game --title "我的小游戏"
cd games/my-game
npm ci
npm start
```

打开终端给出的 `GAME_URL`。按 A/D 或左右键移动方块，把生成项目 `game.mjs` 的 `speed()` 从 `3` 改成 `6` 并保存。成功时画布右上角会显示一行变更摘要，约 3 秒后消失。自己直接保存时会显示“玩法已更新”等默认文字；Agent 可随本次改动提供具体说明。页面底部保留完整回执。第一次安装 npm 依赖需要访问包仓库或已有 npm 缓存。

生成器验证发行清单中的 SHA-256 和 WASM 导出，**不会下载引擎，也不会临时调用 Zig**。新目录自带运行时、锁定依赖和许可，可以移到仓库外单独开发。已有目标目录会被拒绝，不会覆盖。指定 `PORT` 可以并行启动不同项目（默认 `4391`，`0` 表示选择空闲端口）。

### 选择渲染器

| 游戏需求 | 创建命令（在仓库根目录执行） | 相机与启动条件 |
| --- | --- | --- |
| 普通 2D | `npm run create:game -- ./games/flat` | 默认 Canvas 2D；QuickJS 生成绘图指令。 |
| 指定 Three.js 的 2D | `npm run create:game -- ./games/flat-gpu --dimension 2d --renderer three` | 浏览器原生 Three.js，起步场景使用正交相机；游戏仍是 2D。 |
| 3D | `npm run create:game -- ./games/spatial --dimension 3d` | 默认使用浏览器原生 Three.js，起步场景使用透视相机。 |

这些规则只用于创建新项目，不改写已有项目的运行时快照或画法。

Three.js 项目使用本地安装的锁定版本。浏览器在开局前尝试 WebGPU，再尝试 WebGL 2；两者均不可用时，页面提示设备要求并停在启动页。可在页面回执的 `surface.backend` 查看实际后端。上述命令均支持 `--title`。

### 源码、热更新状态与单帧大小

每个 JavaScript 源码模块、一次热更新传给预检引擎的捕获包、一次 `view()` 返回的 JSON 正文，分别可用 **1 MiB（1,048,576 字节）**。源码和帧按 UTF-8 字节数计，捕获包按二进制编码计，包含校验和描述引用关系的元数据。Canvas 画布参数独立计量。游戏发布回执的 `usage` 包含玩法源码 `sourceBytes`、发生状态投影时的 `captureBytes`、本局截至回执时成功编码的最大帧 `framePeakBytes`。超限时查看 `stage` 和 `detail` 中的实际字节数与上限。

### 宿主性能面板

新建游戏的画布左下角默认显示只读性能面板，列出帧间隔、宿主主线程的 CPU 耗时，以及设备支持时实测的 GPU 绘制耗时。Three.js 项目另显示全场景的三角面与网格实例总数。[指标说明](<templates/browser-game/README.md#宿主性能面板>)

### 随玩法热更新的 HUD

新项目的 QuickJS 玩法通过 `view().hud` 声明屏幕上的文字、进度条与专属按钮。浏览器按组件 `id` 更新当前页面，可在同一局增加、修改、移除组件。只有提交成功才显示新版界面，候选被拒绝时旧玩法和旧 HUD 一起保留。固定页面提供通用开始、暂停等控件。需要空间位置和透视的元素可直接用项目的 Canvas 或 Three.js 画法绘制。字段和按钮输入示例见[模板说明](<templates/browser-game/README.md#随玩法热更新的-hud>)。

### 同一局热换原生 Three.js 场景

在生成项目的 `render-scene.mjs` 中直接使用 Three.js 的光源、雾、材质和几何体。只改这个模块时，保存即在独立的 `render` 通道发布，页面显示默认变更提示，不运行 `release-note.mjs scene`。同时改玩法帧和读取它的画法时，用 `.scene-hold` 一起发布；`scene` 发布说明只绑定场景包。宿主先校验候选帧和 GPU 绘制，通过后再呈现。若旧画法运行中抛错，修复画法后，宿主会恢复原局的输入和时钟，并刷新仪表。

页面回执的 `byChannel.game` 和 `byChannel.render` 分别保留最近一次结果。`/status` 的 `reports` 可按会话和通道查询，未标通道的记录属于玩法。`render.hash` 是服务器发布的画法版本，回执的 `activeRenderHash` 是页面实际使用的版本。

新建 Three.js 项目将 `scene`、`camera` 和命名锚点保存在 `createScene` 骨架中，用 `export const renderParts = {track: createTrack, player: createPlayer, lamp: createLamp}` 声明独立部件。改灯光沿用同一 GPU 上下文和已有角色模型。改同名部件时，它的工厂接收历史 `state` 的副本，可验证、转换或拒绝数据。共享 helper 的更改会影响使用它的部件。修改根场景或它调用的辅助函数时，宿主在独立的 GPU 上下文中创建新场景，用当前玩法帧和同名部件的 `state` 副本试画。验证通过后切换画面，失败时沿用原局和旧画面。完整示例见[生成项目的部件说明](<templates/browser-game/README.md#threejs-项目的原生浏览器画法>)。

Three.js 项目可以直接使用项目文件夹里的自包含 GLB 模型和 PNG、JPEG、WebP 图片。在 `render-assets.json` 将文件绑定到部件后，覆盖同一路径会触发当前局的 `render` 热更新。几何体和贴图可供多个实例共享，船漆等材质贴图可独立替换。绑定示例和模型节点约定见[项目资源说明](<templates/browser-game/README.md#使用项目里的模型图片和贴图>)。

旧式只导出 `createScene({THREE, renderer, surface, resources, signal})` 的模块仍可整场景热换，实例内的历史随实例重建。原生模块直接产生的 DOM、全局或网络副作用不在回滚范围。

开发服务器在 `/status` 同时返回各会话的发布回执和运行时故障摘要。`/faults` 提供触发阶段、当时的版本、键码（如适用）、原始堆栈及恢复记录。查询和本地历史保留规则见[模板说明](<templates/browser-game/README.md#查游戏运行时错误>)。

新建的 Canvas 2D 和 Three.js 游戏默认自带卡死看门狗。即使主线程无法报错，Worker 仍可把最后的阶段上报本机服务。用 `/status` 的 `hangTrace` 看摘要，用 `/hang-trace?session=<会话>` 查详情。已有项目的运行时快照不变。[诊断说明](<templates/browser-game/README.md#查页面卡死>)

## 跨游戏资源库

资源是玩家明确要求留下的一份知识或内容，可以是库的接入参考、几行画法、可玩的手感样板，也可以是一整款游戏。库不接入游戏运行时或编辑器网页。Agent 可按体验描述查找，自行决定只参考、取用几个文件或取出整份项目；没有固定的安装协议。

在框架根运行 `npm run resources -- search "起步快 松手不飘"`。默认资源库按本机用户共享；仅查询不会建库。保存草稿、冻结版本和打开可玩样板的流程见[资源库使用说明](<docs/game-resources.md>)。用 `npm run verify:resources` 在临时目录验收，不动你的库。

## 从哪里改

| 生成项目的文件 | 用途 |
| --- | --- |
| `game.mjs` | `bindings()` 决定物理按键的含义，`input/tick/view` 更新和描述当前局；键位和玩法一次发布。 |
| `renderer.mjs` | Canvas 2D：在 QuickJS 中把玩法帧转换为绘图指令。Three.js：只保留场景包必需的帧格式与协议接口。 |
| `render-scene.mjs` | 仅 Three.js 项目：用浏览器里的 Three.js 定义画面，并根据玩法帧更新场景。 |
| `input.mjs`、`listeners.json` | 设备事件适配器、额外画布监听。只接收/转发事实，普通改键无需改动这里。 |
| `migration.mjs` | 明确支持的旧→新数据版本和允许写入的标量字段，新开局不重放迁移。 |
| `style.css` | 保存后各页面加载完整新版样式表，成功后原位替换。可在 `byChannel.style` 核对该页实际生效的 `activeStyleHash`。 |
| `main.mjs`、`index.html` | 项目自己的页面和开发工具接线，改变 DOM 或宿主需要重新加载。 |
| `runtime/` | 自包含框架快照。母仓库后续升级不会自动影响已生成项目。 |

完整输入约定、暂缓多文件发布和迁移示例见[模板说明](<templates/browser-game/README.md>)。

## 框架结构

- [引擎](<framework/engine/>)：QuickJS/WASM 桥接、存活回调归属、原生预检/提交/放弃，以及受限的绑定迁移实现。
- [发行物](<framework/dist/>)：与仓库源码配套的预编译 WASM、完整性清单及第三方许可。普通开发者不需要编译器。
- [浏览器宿主与开发服务器](<framework/runtime/>)：本机 SSE 发布、输入适配器交接、迁移策略执行、候选帧投影、Canvas、监听及页面回执。
- [可选开发适配器](<framework/adapters/>)：一次性现场编辑、计时器/待决任务/音频资源交接等。代码随项目分发，默认不暴露编辑控制入口；作者显式注册可操作对象、允许字段和设备能力。保留机制，不内置任何游戏实体。
- [薄模板](<templates/browser-game/>)与[生成器](<tools/create-game.mjs>)：框架不导入模板或任何用户游戏。

**边界**：默认路径支持可信本地、同步单工厂玩法的兼容热换及声明过的顶层标量迁移。它不会任意重放构造函数、重新执行 DOM、迁移任意 JS 堆或挂起的调用栈。一次性编辑、实验性的私有绑定和宿主资源迁移各有自己的入口与范围，不等于任何旧局都能升级。更新被拒绝时查回执 `stage` 和 `detail`，不要以重开代替热换。

## 框架维护者

```sh
# 只在修改引擎时需要 Zig 0.13.0；可用 ZIG 指定其路径。
npm run build:engine
# 检查原生预检、私有绑定 CAS 与可选适配器的事务回执。
npm run verify:native
npm run verify:adapters
# 从临时独立项目检查浏览器收到的同局升级回执。
npx playwright install chromium
npm run verify:upgrade
# 需可初始化 WebGPU 和 WebGL 2 的 Chromium，另验真实 GPU 画面和拒绝启动路径。
npm run verify:three
npm run verify:browser-render
```

也可用 `CHROMIUM_PATH` 指定本机 Chromium。`verify:three` 在生成的 2D Three 与 3D 项目上，分别使用 WebGPU 和 WebGL 2 核对部件工厂执行次数、原对象和 GPU 上下文、尾流历史，以及失败后的画面像素。`verify:browser-render` 覆盖整场景画法的异步预检、配对发布及 GPU 错误。发布验收会安装临时项目自己的锁定依赖，验证同局改键与改速度、拒绝保留、合法迁移、新开局不重放；不依赖旧游戏、私有 `node_modules` 或编译缓存。日常改游戏只看热更回执，手感由开发者试玩。

引擎使用 [QuickJS-ng](https://github.com/quickjs-ng/quickjs) 和固定的 [上游 live-edit 补丁](https://github.com/denoland/v8x/commit/3a8c46267dc59aef3b5e6c0c9fb37a227b5c0270)。依赖源码保存在 [vendor](<vendor/>)，不依赖外部游戏代码。
