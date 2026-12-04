# 一次性现场编辑 / scene-edit v1

**规则热换**改变未来的游戏行为。**现场操作**只对指定标签页的某一局执行一次，不改源码、不发布新版、不广播。测试对象留在本局继续参与 QuickJS 步进；重开游戏就恢复默认现场。仅用于可信本地开发，不是多人服务器权限系统。

## 开始

为不打断旧服务，独立实例默认实验地址是 <http://127.0.0.1:4390/>；底部「现场编辑台」会带入该页面的 session。也可以直接打开 <http://127.0.0.1:4390/editor>。若没有升级版游戏页面连接，编辑台没有目标，绝不会打开或操纵另一局。PowerShell 中手动启动独立实例：

```powershell
$env:PLATFORMER_PORT='4390'; node platformer/server.mjs
```

编辑台：**读取当前局 → 填示例（或写 JSON）→ 预检 → 执行**。只有最后一步会影响游戏。面板执行的是预检生成的具体 ops，不再次运行生成它的函数；本局有其他现场写入则重新预检。预检不锁住游戏，若希望严格限定坐标、存活状态等，在操作上显式填写 `expect`。暂停时可读写，不推进物理时钟；游戏结束后只可查看或重开。

## Agent 使用（从实验室根目录）

```text
node platformer/live-edit/cli.mjs list
node platformer/live-edit/cli.mjs inspect SESSION
node platformer/live-edit/cli.mjs preview GENERATION SESSION ROUND BUNDLE spring
node platformer/live-edit/cli.mjs apply GENERATION SESSION ROUND BUNDLE revive [UUID]
node platformer/live-edit/cli.mjs result GENERATION UUID
```

将大写占位符替换成 `list`/`inspect` 的现场值；`[UUID]` 是可选的客户端自选幂等键。操作末尾的 `spring` 或 `revive` 可换成 `chest`、`replace`、`move` 或**本地 JSON 文件路径**。JSON 文件内容是 `{"ops":[...]}` 或 `{"plan":"function plan(scene){...}"}`；`expectEpoch` 可选。要执行之前预检的**同一份**计划，用回执里的 `ops` 和 `epoch` 组成 `{ops,expectEpoch}` 再 `apply`；直接提交脚本则从执行当时的最新帧求值。CLI 在首次发送前输出 UUID。服务已发送不等于已执行；超时后用原 UUID 查回执，不能换新 UUID 盲重发。

## 对象、批次和类型

| 操作 | 含义 |
|---|---|
| `inspect` | 读取 QuickJS 的真实帧，得到局号、内容哈希、世界坐标、视野、对象 ID 和本局类型。 |
| `set` | `{op:'set',id:'foe-1',expect:{alive:false},fields:{alive:true}}`；只改授权字段。 |
| `remove` | `{op:'remove',id:'foe-1',expect:{alive:false}}`；不会把其他栗怪绑到错误的巡逻路线。 |
| `add` | `{op:'add',type:'chest',fields:{x:120,y:304}}`；新 ID 由本局生成，如 `tmp-1`，删除后不复用。 |
| `define` / `undefine` | 注册或卸载 `local:...` 类型。只在本局存活。不能卸载仍有实例的类型。 |

玩家可改 `x,y,vx,vy,face`，不能复制或删除；栗怪可改 `x,y,alive,dir,minX,maxX`，移动到巡逻区外时须同步设置边界；宝箱、金币和临时类型实例可改 `x,y`。金币按中心坐标，其他对象按左上角。看见“这只怪”要先定位；目标不唯一时不猜。原生场景实体的 ID 在本局内稳定，创建实例用单调序号，寻址还包含页会话及局号。场景编辑不开放任意 JS 引用、私有字段或宿主设备操作。

全新类型由 `name,w,h,shapes,trigger,actions` 描述。可以组合局部矩形/椭圆与颜色；`land`（从上方落到上沿）、`touch`（进入重叠）、`none`；可定义 `bounce`（只允许搭配落地）、`score`、`consume`。它是可执行的**有限声明式描述**，不是把任意类型代码放进活局。新的行为原语需要另行扩展。例子见[示例计划](<examples.mjs>)：`spring` 同批定义颜色、形状和落地弹力，再放置实例；任一项非法，整个批次不安装。`replace` 根据快照把屏内尸体各换成一个箱子。脚本同步运行在一次性 QuickJS realm，输入是复制的 JSON，返回操作列表；不在 Node/浏览器主世界执行，也不重跑游戏工厂。

## 真实执行和回执

1. `GET /edit/sessions` 查服务代次及连接。`POST /edit/request` 指定 `generation/session/id/kind`，写和预检再带 `round/bundle`、`ops` 或 `plan`。控制 API 要求 `X-Scene-Edit: 1`，POST 要求 JSON；仅同源或本机 CLI，不开放 CORS。
2. broker 只向该页的私有 SSE 投递一次。断线不排队、不自动重发；服务代次变化，旧指令不能投递。
3. 页面把现场读写与规则热换串行调度。基于当前帧准备完整草案，在临时 painter 中校验投影；此后同一浏览器任务内把纯数据交给 QuickJS 游戏适配器，保留玩家与仍存在的栗怪引用，最后从 VM 读回受影响对象、类型、编辑序号。
4. `GET /edit/result?generation=...&id=...` 区分 `sent`（只投递）、`inspected`、`previewed`、`applied`（有实际 before/after）、`retained`（预检拒绝，原局不改）、`unknown`（超时或进入提交后出错，不声称回滚）。绘制在提交后出错单独报告 `presentationError`，不掩盖已经发生的写入。极端分配失败、进程崩溃或回执丢失不是可承诺恢复的事务。

界限：每批 24 操作、单局最多 56 个可编辑对象/8 个临时类型、每类 8 个图元/3 个动作；脚本上限 8 KiB；目标页内物理仅在正常 tick 运行。服务器内存保存本代至多 8192 个指令 ID，回执正文限总量 8 MiB，服务重启不恢复历史。无需替身页面或重开来冒充原局操作。
