# 原生热编译引擎（ABI 1）

项目生成器复制发行物，不调用编译器。标准桥是 [`client.js`](client.js) 的 `createEngine(wasm, modules)`；传入 WASM 字节或已编译的 `WebAssembly.Module`，以及有序模块目录（依赖在工厂前，普通工厂设 `plainGame:true`）。工厂导出同步 `startGame(id)`，返回同一局的 `tick`、`view`，可选 `input`。宿主各调用原有函数对象；热换不重跑已退出的工厂。主 ABI 的 `studio_*` / `arcade_*` 名字为兼容保留，不代表搭载了对应界面或游戏。

| 实际可用 | 约束 |
| --- | --- |
| [`engine.wasm`](../dist/engine.wasm)：多局、多版本模块；原回调及局内词法单元保持身份；预备/提交/中止、直接 helper 增删、受证明的导入重绑 | 最多 16 局、64 个工厂版本；热换候选必须保持可证明的模块顶层、工厂和叶函数布局。不能动态下载新依赖；旧 helper 被外部持有时不能删。`starts()` 是工厂约定的 `globalThis.starts` 诊断计数。 |
| 每局独立 `statePatch`、shadow view 预检、独立 painter | C 层仅对可证明私有、普通的捕获 `state` 应用 ≤16 个标量字段；保留原对象。投影只复制有界普通数据图和引用关系，shadow 保留自己的代码。逐个检查 view 及其 helper 的最终 QuickJS 字节码；支持纯数据构造、普通字段、整数常量下标、直接 helper 调用、有限前向分支和原生 `Object.keys/values/entries`。导出和导入分别验证原始内建对象/成员身份，不调用访问器；未知全局、时间/随机数、原型成员、动态调用、循环及不能证明的类型转换等均拒绝，而非假定 shadow 默认值等于活局。renderer 有独立内存/执行预算。业务数据版本、允许字段与迁移策略由上层负责。 |
| [`shared-graph.inc`](adapters/shared-graph.inc)：可选旧表示适配器 | 有两个根 `body`/`collisionBody` 时验证同一数组；支持受限 8×8 索引 → 坐标、一次性 `shield`/`droppings`、特定 `Enemy` 原型更换。不是通用对象图 diff 或任意类迁移；普通工厂可不暴露这些根。 |
| [`private-binding.wasm`](../dist/private-binding.wasm) + [`createPrivateBinding`](private-binding.mjs)：单模块 opt-in | `patch(next)` 使用严格布局检查原地换字节码；`apply` / `applyArray` 在保留原回调的同时，每局仅新增一个可证明的直接捕获 `let`。需唯一分离的 int32 `score` 做每局归属锚点。隔离 Agent 函数收到冻结的 `{id,score}`，只能同步调用一次 `patch.initBinding('startGame/名字', value)`；值为 int32 或最多 64 个稠密 int32。另保留 `state.passes` 的单局 CAS 适配器。两种 WASM 不共享局/引用，**不能在已挂载的标准 VM 上临时切换到此模式**。 |

标准事务：`candidate(source)` → `prepare(revision, target, rows)` → 在独立 `createEngine(wasm, modules, {shadow:true})` 中预检 → `commit(revision)`；不能提交则 `abort()`。shadow 的模块执行、factory/open、input、tick、view（含帧编码及投影后的 view）各自使用 QuickJS 中断轮询预算；超限丢弃 shadow，不限制活局普通 tick，也不承诺每条 C 内建操作的硬实时截止。普通行形状为 `{points:null, shield:null, statePatch?:{...}}`。宿主须保持同步静止点：事务期间不在 live VM 开局、tick、输入或执行有副作用的 view；恢复输入/通知资源属于外层协议。输入含义、监听器/DOM、持久化、画面、异步任务、音频、计时器交接都不由原生层猜测。这里只运行受信任的本地玩法和模块；分离的 Agent/painter 执行预算不意味着可安全运行任意不可信游戏。

这是一条保守的投影子集，而非任意 JS 的等价判定。例：已通过私有数据图检查的数值字段允许 `double: state.score * 2`，导入时用实际覆写后的值再做同一证明；未知类型的 helper 返回值或局部中间值若需要对象到原始值的隐式转换则拒绝。可把数值表达式放入直接读取已证明标量字段的 helper，再原样返回结果。

## 维护者重建与验证

在仓库根，使用 Zig **0.13.0**（设置 `ZIG` 为可执行文件路径，或在 PATH 提供 `zig`；也识别原 Windows 本地工具安装）。

```sh
node build.mjs
node framework/engine/tests/verify-native.mjs
```

构建入口只编译这里与 `vendor` 的代码：验证固定上游补丁、生成临时 include、编译两个 WASI reactor、核对导出、写 [`manifest.json`](../dist/manifest.json) 中的 ABI/版本和两份 SHA-256。见[第三方来源及许可说明](../dist/THIRD-PARTY.md)。

实测：Node 24 + Zig 0.13.0；两局非空旧状态升级后 A=7、B=3，挂载仍为 2、回调同一；第二局非法补丁不会写入首局。影子投影、painter 和目录模块的共享数组/类原型转换已验。独立绑定 VM 连续完成直接编辑 → int32 → int32[]，拒绝过时代次和第二局非法初始化。以上为原生桥接验收，不依赖浏览器或服务器。
