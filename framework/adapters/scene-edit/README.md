# 一次性现场编辑（可信本地开发，默认关闭）

改规则影响未来行为；这里的 `apply` 只写选定标签页的当前局，不发布源码、不广播、不重开。能力由三部分共同提供：同源 broker、串行页面通道、**项目自己的读帧/授权/投影/提交**。单独启用服务端并不能改任何现场。

## 最小接入：一个数值控件

以下路径相对于**生成的项目根**。在现有开发服务的 `startDevServer` 调用中合并两个参数，保留原有启动配置：

```js
import {createEditBroker,sceneEditFiles} from './runtime/adapters/scene-edit/server.mjs';
// startDevServer({ ...原参数, editor:createEditBroker(), staticFiles:{...原白名单,...sceneEditFiles} });
```

页面入口通过现有 `attach` 接线。示例假设该项目在 **真实** view 中提供 `round`（从 1 开始）、`editEpoch`、`levelValue`。其用途是修改一个 0–100 的文档数值，没有默认实体或规则。

```js
import {startPlayer} from '/player.mjs';
import {attachEditor} from '/adapters/scene-edit/client.mjs';
import {createSceneModel} from '/adapters/scene-edit/model.mjs';
const model = createSceneModel({builtins:{dial:{fields:['value'],validate(r){
  if(!Number.isInteger(r.value)||r.value<0||r.value>100)throw Error('value 须为 0–100 整数');
}}}});
startPlayer({attach(host){
  const adapter = {model,
    describe(f){return {round:f.round,epoch:f.editEpoch,scene:{serial:0,types:[],objects:[{id:'level',type:'dial',value:f.levelValue}]}};},
    project(f,batch){
      if(batch.typeChanges.length)throw Error('文档未授权添加类型');
      const value=batch.draft.objects[0].value;
      return {write:{kind:'document.level',round:f.round,epoch:f.editEpoch,value},projected:{...f,levelValue:value,editEpoch:f.editEpoch+1}};
    },
    commit(write){host.vm.key(host.lane,JSON.stringify(write));}
  };
  const channel=attachEditor({...host,adapter}); return ()=>channel.close();
}});
```

还要由项目把以下分支接入**自己的** QuickJS `input(signal)`，在普通设备事件解析之前执行；`state` 是该项目的现有状态，不是框架新建的副本。初始化 `editEpoch=0`，重开须推进 `round`，view 从这两个字段读回。不要在编辑客户端私存“已更新”的替身值。

```js
if (signal[0] === '{') {
  const w=JSON.parse(signal);
  if(w.kind==='document.level'){
    if(w.round!==state.round || w.epoch!==state.editEpoch || !Number.isInteger(w.value) || w.value<0 || w.value>100)
      throw Error('现场前提或值不合法');
    state.levelValue=w.value; state.editEpoch++; return;
  }
}
```

打开已接入页面与同源 `/editor`：选择会话 → 读取 → 输入以下 JSON → 预检 → 执行。`expect` 需改成读到的现场值。

```json
{"ops":[{"op":"set","id":"level","expect":{"value":20},"fields":{"value":30}}]}
```

## 合同与边界

- `readFrame()` 读取脱离 VM 引用的真实 JSON 帧；`describe(frame)` 返回 `{round,epoch,scene:{serial,objects,types,...}}`。对象 `id` 在本局稳定且唯一；`serial` 为本局单调分配号。局号、bundle、可写状态由页面在执行时复验。
- `model.prepare(scene,ops)` 只在草案上工作。内置模型保留 **set / remove / add / define / undefine**，字段白名单、逐项 `expect`、不可删/不可新增策略、`tmp-N` 单调 ID、仍有实例禁止卸载。每批 ≤24 项，每局 ≤56 对象、≤8 个临时类型。业务对象在 `builtins` 中显式声明 `fields,validate,add?,remove?,defaults?`；`validate` 抛错拒绝。项目只描述允许暴露的字段。
- 声明式类型保留 `local:小写名`、宽高 4–96、1–8 个有界矩形/椭圆、`#RRGGBB`，以及触发方式与最多 3 个不重复动作的配对检查。`none` 必须无动作；其他触发名称与动作 **没有默认含义**。用 `createSceneModel({validateLocal:(row,scene,type)=>{...},triggers:{触发名:{动作名:(action,type)=>{...}}}})` 显式验证坐标、动作字段与范围；执行及渲染由项目实现。不支持该类型时让 `project()` 拒绝，不能仅因形状合法就承诺能运行。
- `project(frame,batch,snapshot)` 纯同步，返回 `{projected,write}`。两者必须是普通 JSON 数据，分别不超过 54,000 字节；不接受 `Map`、二进制缓冲区、访问器、稀疏数组、非有限数值或循环引用。执行器保存按值快照，不依赖对象身份比较。项目仍负责验证 phase、世界边界和对象引用关系，不得在投影时写 VM。
- `preview(projected,signal)` 不提交或呈现画面。Canvas 画笔可同步离屏预检；Three.js 用独立实例和**实际活动后端**验证，不调用活动场景的 `update()`。无法取得相同后端时拒绝编辑。新场景发布、编辑到期或通道关闭会中止候选，将共享队列交给后续工作。
- 等待预检后复核局号、bundle、epoch、操作前提和写入计划。若只是最终投影帧变化，宿主短暂保持时钟、暂存输入，在隔离实例里验证这张最终帧。确认最终投影仍一致后，才在同一 JS turn 完成 `commit(write,snapshot)` 和权威读回；任一提交前校验失败返回 `retained`，不写原局并解除保持。提交后仍核对 epoch+1、serial 与所有受影响行/类型；不能证明成功时冻结并返回 `unknown`。已提交后画面失败另报 `presentationError`。
- `enqueue` 必须与规则热换共用；上述模板已提供。**预检票不锁定时钟**；面板执行预检回执的具体 ops 并带 `expectEpoch`，不会再执行 planner。对象会随时间变化时，应填写 `expect` 或由 `project` 再判。读帧、读写、投影、提交 hook 全部同步，不允许 Promise 或重入；渲染预检是唯一可异步等待的 hook。
- `{"plan":"scene => [...]"}` 仅面向可信本地开发者：一次性、受中断/内存预算限制的独立 QuickJS painter realm，通过 JSON 传快照，仅返回操作数组，不在浏览器主世界/Node eval，不持有活局引用。脚本 ≤8 KiB；容量/拒绝不降低验证等级，不是敌对代码安全承诺。

## CLI / HTTP 回执

```powershell
$env:SCENE_EDIT_PORT='你的实际本机端口'
node runtime/adapters/scene-edit/cli.mjs list
node runtime/adapters/scene-edit/cli.mjs inspect SESSION
node runtime/adapters/scene-edit/cli.mjs preview GENERATION SESSION ROUND BUNDLE plan.json
node runtime/adapters/scene-edit/cli.mjs apply GENERATION SESSION ROUND BUNDLE confirmed-ops.json [UUID]
node runtime/adapters/scene-edit/cli.mjs result GENERATION UUID
```

`confirmed-ops.json` 使用预检回执的 `{"ops":[...],"expectEpoch":...}`。CLI 在发送前输出 UUID；也可直接 apply 脚本，但其操作取自执行时的帧。服务端和页面将指令 UUID 统一为小写；只有大小写不同仍是同一笔指令，不会再次投递或执行。复用该 UUID 发送不同内容会被拒绝，ack / result 接受任意大小写。服务端已发送不等于现场已执行：**超时或断开只用原 generation + UUID 查询，不能更换 UUID 重发**。

`/edit/events` 是按 session + 页面密钥建立的单页 SSE；`GET /edit/sessions` 返回本代与在线页；`POST /edit/request` 投递一次，`POST /edit/ack` 校验页面密钥/会话/回执种类，`GET /edit/result` 查结果。控制 API 要求 `X-Scene-Edit: 1`，POST 另需 JSON。复用开发服务的 Host/Origin/loopback 检查，不开放 CORS，不是公网授权系统。

`sent` 仅投递；`inspected`、`previewed`、`applied` 为对应阶段成功；`retained` 为提交前拒绝；`unknown` 为投递超过 12 秒或提交后无法确认。迟到的真实 ack 可结束未确认状态。服务本代至多 8192 个 UUID，总回执正文限 8 MiB；正文淘汰保留墓碑，服务重启不恢复旧回执。页面缓存最近回执并保留 ID 墓碑，不会自动重放。网络中断不排队、不广播。

### 非游戏复跑

```sh
node runtime/adapters/scene-edit/selfcheck.mjs
node runtime/adapters/scene-edit/check-planner.mjs
# 等价的显式发行路径：
# node runtime/adapters/scene-edit/check-planner.mjs runtime/engine/client.js runtime/dist/engine.wasm
```

第一个检查数值文档的预检/拒绝/回读、有限类型、混合大小写 UUID 单次投递与页面去重、回执确认及查询；第二个用受信任的本项目发行引擎验证真实 QuickJS 的 JSON 隔离、中断和失败后新 realm。都不启动服务。
