# 可撤销资源交接（默认关闭）

本适配器处理**已登记且由当前局独占**的浏览器资源：一次性 timer、尚未交付结果的任务、稳定监听回调、一个静音 GainNode，以及可选的附属 DOM 节点。它不创建游戏实例、不自动申请设备权限、不扫描已有事件监听或 Promise。未通过所有者登记的旧资源不会突然可迁移。

## 显式接线

1. 在生成项目的开发服务 `staticFiles` 白名单中加入所需文件（路径相对项目根）：

   ```js
   '/adapters/resources/handoff.mjs':'runtime/adapters/resources/handoff.mjs',
   '/adapters/resources/declarations.mjs':'runtime/adapters/resources/declarations.mjs'
   ```

2. 从该局创建时起，资源均经过一个 `createResourceOwner`。独立的监听清单可注入标准 `createListenerHost` 及其 `validateListeners`，无需重写。但**不能抢用默认发布器已经拥有的监听注册或再装一套相同处理器**。需要在命名目标间迁移同一回调时，使用 [declarations.mjs](declarations.mjs) 的 `createTargetListeners({targets,handlers,allow})`：目标和函数在该局生命周期内固定，按 action 去重并由 `allow(row)` 授权。可用 `declareResources(api=>{api.listen(target,type,action);api.period(ms);api.silentGain();})` 生成清单，声明过程不触碰设备。

3. 在**项目自己的发布协调器**中，选定 VM 候选、数据策略、投影/离屏校验后，将它们接入同一原生 prepare / abort / commit 边界。标准模板的 `startPlayer({attach})` 只开放场景编辑接线点，**不是**资源事务钩子；仅在 attach 执行下面代码，或默认 `applyRelease` 完成后再调用一次原生 commit，都不构成资源交接。无法拥有同一提交边界时请保持关闭。

   一个只申请 timer 的最小接线形状如下。`host` 代表项目协调器，不是模板里另一个默认 API：`sceneEpoch()` 在每次相关 tick、输入、重开、旧局变更时递增；`prepareAndCheckProjection` 同步调用 `vm.prepare(expected,target,rows)` 并离屏检查候选投影，失败抛错；`vm.commit` 必须是抛错即未写入的原子提交。多局须交给**同一个** handoff，`specs` 顺序与 `owners` 对应。

   ```js
   import {createResourceOwner,createResourceHandoff} from '/adapters/resources/handoff.mjs';
   const owner=createResourceOwner({revision:()=>host.vm.revision(),onTimer:()=>host.deliverTimer()});
   const handoff=createResourceHandoff({owners:[owner],revision:()=>host.vm.revision(),epoch:()=>host.sceneEpoch(),
     prepare:(plan,from)=>host.prepareAndCheckProjection(from,plan),
     abort:()=>host.vm.abort(),commit:from=>host.vm.commit(from)});
   owner.arm(1000); // 真实的一次性句柄；声明新周期不自动 arm 空闲 timer
   const proposed=handoff.preview({plan:{target,rows},
     specs:[{period:400,events:[],gain:false}],timer:'keep-fraction',pending:'discard'});
   if(proposed.status==='prepared'){
     const r=handoff.apply(proposed.ticket); // 串行执行；没有 await 穿过 stage→native commit
     // committed 才安装/呈现新版本；installed-error/unknown 必须停止并报告，不能宣称回滚。
   }
   // 本局退出时：await owner.close(); 外部提供的 AudioContext 仍归项目，不由 owner 关闭。
   ```

`preview` 采集 VM revision、现场 epoch、各所有者 epoch，验证全体能力并在原生 prepare 后 abort，不安装浏览器资源。prepare 抛错也须尝试 abort；abort 成功才可报 `retained/native.preflight`。abort 失败则报 `unknown/native.abort`，不发票，若 prepare 同时失败则保留两项诊断。项目须停止并检查原生候选状态，不得直接重试。新 preview 使旧票失效；`apply` 消耗票据，再验现场/能力，原生 prepare 后暂装资源，最后原生 commit。失败按逆序撤回并 abort。原生写入成功后才完成旧句柄释放与任务策略；此时清理异常是 `installed-error`，回滚本身失败是 `unknown`，都不是 `retained`。事务回调必须同步、不可重入；不可在中途派发事件或执行外部 I/O。

| 能力 | 语义 / 限制 |
|---|---|
| timer | 活跃且周期变化才交接。`restart` = 新全周期；`keep-remaining` = 原剩余毫秒；`keep-fraction` = 新周期 × min(1, 原剩余 / 原周期)。保留旧原生句柄/截止时间至提交成功；回滚清除新句柄，恢复旧句柄。过时 callback 通过身份检查不交付。仅实现已登记的一次性 timeout，不迁移任意 interval/RAF。 |
| pending task | `owner.start(signal=>producer(signal),value=>deliver(value))` 返回 `{id,completed,cancel}`；任务体不能自行写活局。**只在结果交付处**复核允许的 revision。`finish` 仅授权当前代任务进入新代；`discard` 让它自然完成但忽略结果；`cancel` 在提交成功后 abort 并拦截迟到结果。旧代已丢弃任务不会被后续 `finish` 复活。处理 `completed` 的 rejection。不能取消外部服务器已执行的请求，不能迁移任意挂起的 `await` 栈。 |
| 音频 | 自己经用户授权提供 `audio:()=>context` 才可声明 `gain:true`。context 在所有者生命周期内保持稳定。新节点静音，失败 disconnect；要移除的旧节点直到原生提交后才断开。不重放或逆转已播放声音，也不关闭借来的 context。 |
| 监听 | 注入标准 host 时使用其 dormant-add / abort / commit（新监听提交前不分发）；命名目标 host 为每个 action 持有独立的原生监听包装器（即使多个 action 使用同一函数）。prepare 只新增休眠注册，不移动旧监听；abort 只移除候选，原生顺序不变。commit 启用候选后只摘除已失效的自有注册，回调仍收到原事件和原生 `this`。不接入时 `events` 必须为空。target 不自动指向 window；涉及 window/active lane/重复输入时必须由项目显式设置过滤。 |
| 附属节点 | 声明 `attachment:true` 必须注入 `attachment:{parent,create}`；`parent` 为独占且连接的挂载点，`create()` 返回不带副作用的未挂载普通节点。回滚复原旧节点身份/相邻位置；不支持带生命周期副作用的自定义元素。 |

`revision()` 必须读取单调增加、不复用的版本号；若项目的“同一版本号”仍发生资源升级，需要自己提供与提交一致的世代，而不是复用旧 revision。异步的 Agent 若参与生成计划，项目还必须在 await 前后核验采样代次；`preview()` 本身是同步的，不能证明在它之前生成的计划依然新鲜。设备句柄、Promise/闭包、未托管第三方监听器、已发生的网络写入均不在承诺范围。

### 非游戏复跑

```sh
node runtime/adapters/resources/selfcheck.mjs
```

使用 Node EventTarget 和可控时钟/音频句柄 fixture 验证：过期/重复票被拒，失败保留精确旧 deadline 与句柄，监听 retarget 预备/撤回保留原生顺序与阻断传播语义，移除共享同一函数的一个 action 不影响其余注册，预检 abort 故障按 `unknown/native.abort` 返回并保留双重诊断，静音节点仅成功后释放，丢弃、续行、取消互不混淆。这是事务合同自检，不是浏览器真实设备授权或声音测试。
