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

## 从哪里改

| 生成项目的文件 | 用途 |
| --- | --- |
| `game.mjs` | `bindings()` 决定物理按键的含义，`input/tick/view` 更新和描述当前局；键位和玩法一次发布。 |
| `renderer.mjs` | 把帧转换为 Canvas 绘图指令，可独立更换画法。 |
| `input.mjs`、`listeners.json` | 设备事件适配器、额外画布监听。只接收/转发事实，普通改键无需改动这里。 |
| `migration.mjs` | 明确支持的旧→新数据版本和允许写入的标量字段，新开局不重放迁移。 |
| `main.mjs`、`index.html`、`style.css` | 项目自己的页面和开发工具接线；改变 DOM/宿主需要重新加载。 |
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
```

也可用 `CHROMIUM_PATH` 指定本机 Chromium。发布验收会安装临时项目自己的锁定依赖，验证同局改键与改速度、拒绝保留、合法迁移、新开局不重放；不依赖旧游戏、私有 `node_modules` 或编译缓存。日常改游戏只看热更回执，手感由开发者试玩。

引擎使用 [QuickJS-ng](https://github.com/quickjs-ng/quickjs) 和固定的 [上游 live-edit 补丁](https://github.com/denoland/v8x/commit/3a8c46267dc59aef3b5e6c0c9fb37a227b5c0270)。依赖源码保存在 [vendor](<vendor/>)，不依赖外部游戏代码。
