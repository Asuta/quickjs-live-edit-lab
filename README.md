# QuickJS/WASM 热更新实验室

在独立的 QuickJS-ng/WASM 虚拟机里更新正在运行的游戏，保留原有回调和局内状态。仓库包含横版《旗杆冲刺》、果园贪吃蛇以及更小的引擎实验；不需要接入工作台。

## 本地启动《旗杆冲刺》

在仓库根目录运行（Node.js 22+，Zig 0.13.0 需在 PATH 中，也可通过 `ZIG` 指定可执行文件）：

```sh
npm ci --prefix arcade
node build.mjs --arcade
node platformer/server.mjs
```

然后打开 <http://127.0.0.1:4389/>。玩法、画法和监听配置可以分别热换；一次性场景编辑见[现场编辑协议](platformer/live-edit/README.md)。更多控制和端口设置见[横版游戏说明](platformer/README.md)，果园贪吃蛇见[果园实验说明](arcade/README.md)。这些开发服务只用于本地实验。

## 最小浏览器实验

在仓库根目录运行 `node build.mjs` 和 `node pack.mjs`，再双击生成的 `demo.html`。打开单文件不需要启动服务器、安装依赖或接入工作台。作者的四版 ES 模块在 `games/`；在此页面中由 WebAssembly 版 QuickJS 直接编译执行，没有给作者的函数注入 Proxy、分发表或热更新语句。页面 JavaScript 只负责宿主输入、计时、Canvas 和状态展示。

## 自己试

1. 开两个棋盘，同时按「两局走一步」四次：蛇头抵达第 5 格，得分 1，尚未撞墙。
2. 按「补丁①：可穿边」，再走一步：两局穿到第 0 格，得分仍为 1。不要在已死亡的局上预期补丁会复活它。
3. 再同时走五步，抵达下一次边界。按「补丁②：穿边消耗次数」。现存两局没有 `passes` 字段；此时创建的新局从 0 次开始。
4. 按「仅给 A 局 1 次」「反例：新增私有闭包变量」「两局走一步」。反例应拒绝。A 局穿边并消耗这 1 次，B 局撞墙；两个棋盘都保留得分。再试一次对 A 的旧前置条件写入会被拒绝。

也可以在棋盘已经走起来后，从 `games/01-wall.js` 另存一份本地源码，把 `state.score++` 改成 `state.score += 7`，在页面底部选中它。自动测试实际做了这个不在四个内置版本里的修改：旧局下一步吃果子得到 7 分，没有重建回调或画布。仅加载你信任的本地样例；这不是任意代码执行服务。

## 实验设计与限制

- `native/host.c` 第一次开局时保留 guest 的原 `tick` JSValue；每一步只调用那个原对象。它不通过名字再次读取新版 `tick`。`same_callback` 检查 QuickJS 对象身份，浏览器验收另检查原 canvas 和已注册的宿主回调身份。
- `build.mjs` 从上游固定补丁提取 C 实现；保留其布局检查、活动栈检查、堆内查找及替换字节码算法。本实验把比较基准显式设为上一次成功版本的模块字节码，以支持连续两次替换；候选只编译，不重新执行模块顶层、开局或监听注册。
- `grant` 是有局 ID、旧值前置条件的单局写入，只修改已暴露的 `state.passes`，不会创建或改写闭包里的隐藏变量。浏览器调用到不同虚拟机要过宿主桥接，不意味着能把 Chrome 自己创建的函数热换。
- 输入是实验自带的同步、单导出、无 import / 顶层副作用的可信玩法模块。没有验证异步栈、任意第三方源码、不同顶层副作用、长期内存占用/性能，或与生产 JS 引擎完全一致；不是通用插件沙箱或生产热更新 API。
- 棋盘是六格直线的最小玩法，并非完整的二维贪吃蛇。实际 WASM、页面计时器、DOM、两局状态和闭包是实物；验收使用 Playwright 可控时钟，避免靠 sleep 猜帧数。

## 复跑与构建

生成单文件演示后，无需为打开页面再次编译 C。自动验收：Node 22+，`npm ci`，如没有对应浏览器运行 `npx playwright install chromium`，然后 `node verify.mjs`。结果写到 `results.json` 和 `build/verified.png`。

重编：项目内含固定版 QuickJS 源码与原补丁；使用 Zig 0.13.0 的 `zig cc -target wasm32-wasi`。让 `zig` 在 PATH 或设置 `ZIG` 为可执行文件，再运行 `node build.mjs`、`node pack.mjs`、`node verify.mjs`。Windows 本次通过项目私有目录安装 `npm install --prefix .tools/npm --ignore-scripts --save-exact @ryoppippi/zig-win32-x64@0.13.0`，脚本也能自动识别此路径。不需要改 Node 或浏览器的引擎。

上游：[QuickJS-ng v0.15.1](https://github.com/quickjs-ng/quickjs/tree/v0.15.1)、[Deno v8x QuickJS LiveEdit 补丁](https://github.com/denoland/v8x/commit/3a8c46267dc59aef3b5e6c0c9fb37a227b5c0270)。`vendor/upstream.patch` 是固定提交原件；不是直接使用现成 quickjs-emscripten npm 包。原始 QuickJS 发布归档 SHA256 为 `c4e813951b7c46845096a948e978c620b11ab4cf5fd622ca09c727ec31f42623`。源码包不含本机编译器、node_modules 或原生预检 DLL。
