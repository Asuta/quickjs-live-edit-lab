# 双蛇验收：普通 `let droppings = []` 补进已经存在的原生闭包

打开根目录 `snake-array-acceptance.html`。A、B 先运行 `snake-v1.js`，没有 O 分支、没有排泄物变量或图案。点「两局走一步」两次，点 A 棋盘按 O：应没有变化。可先点「模拟 B 拒绝」；再点「提交数组热迁移」，仍在原来的 A 棋盘按 O；走一步，标记应停在 A 刚腾出的尾格而不是跟着蛇，B 保持干净。切到 B 可以单独放置。新 C 按源码创建新的空数组。

旧局使用 V1 保存的三个真实函数 JSValue：input、tick、draw（作为 view 返回）。V2 新增一个普通 `let droppings = []`：input 用 `push` 修改它，draw 遍历它，输出普通画格命令。宿主页只转发字母/方向键和播放格子颜色/文字，不认识 `droppings`，初版宿主与升级后宿主相同。无需重新绑定 keydown、换 canvas 或重跑开局。此实验的棋盘、程序与早前监听 4387 端口的独立试玩不同。

**数组迁移契约**：`applyArray` 明确要求 int32[]。迁移 VM 在 `initBinding` 调用时按值复制索引元素（≤64、稠密、无 getter、不是代理）；只传数值序列，不传 JSValue 或任何对象身份、方法或自定义属性。游戏 VM 每局分配独立的原生 Array，再挂入本局共享 JSVarRef。未提供该绑定、错误类型或脚本抛错时，候选整体拒绝。不是任意 JS 对象序列化。`score` 仍用于给迁移脚本提供快照，但 input 归属无需人为读取 `score`：它与原 tick 本就共享 `body` 等直接词法绑定，依据原生引用而非当前对象值判定。

**复跑**（项目根目录）：`node build.mjs --bindings`，`node bindings/pack.mjs`，`node bindings/array/pack.mjs`，`node bindings/verify.mjs`，`node bindings/array/verify.mjs`。源码包内包含两个已打包的 HTML，直接复测不必重编。`array/results.json`（本目录的 `results.json`）记录实际浏览器版本、引擎哈希、导航次数、坐标及像素；`verified.png` 是该次运行的截图。此验收覆盖了正常路径、回滚、不同初值、宿主实际键盘/绘制及 GC，不等于生产压力或内存安全验证。
