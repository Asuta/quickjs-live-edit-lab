# 导入静态 GLB 并制作低模

以下示例使用 Sculta 0.4.6 的 Node/WASM 接口。这个版本的 npm CLI 执行 `eval` 时没有自动读取 `load("...")` 引用的磁盘文件。用 `insertAsset` 把文件字节交给会话，再在配方里按相同名称 `load`，无需启动服务。

## 单部件示例

在已安装 `sculta-3d@0.4.6` 的独立制作目录里，先按主说明生成橙色 `ring.glb`。把下面代码保存成 `reduce-ring.mjs`，执行 `node reduce-ring.mjs`。它先检查源圆环，按 320 个三角面的目标减面，重新指定本例的漆色，并输出单独的 GLB 和等轴预览。输出文件名已存在时会报错，以便保留已有版本。

```js
import { readFile, writeFile } from 'node:fs/promises';
import { loadSculta } from 'sculta-3d';

const engine = await loadSculta();
const session = engine.createSession();
try {
  session.setUnit('mm');
  session.insertAsset('input.glb', await readFile('ring.glb'));
  const imported = session.eval('Ring = load("input.glb")', { strict: true });
  if (!imported.ok) throw new Error(imported.text);
  const before = session.invariants('Ring');

  const reduced = session.eval(
    'Ring = Ring | decimate(faces=320) | smooth(50) | mat("orange", color=(0.88,0.24,0.07), roughness=0.42)',
    { strict: true },
  );
  if (!reduced.ok) throw new Error(reduced.text);
  const after = session.invariants('Ring');
  console.log({ trianglesBefore: before.tris, trianglesAfter: after.tris, sizeMm: after.size });
  await writeFile('ring-low.glb', session.exportBytes('glb', { part: 'Ring' }), { flag: 'wx' });
  await writeFile('ring-low.png', session.exportScenePngBytes(640, 'iso'), { flag: 'wx' });
} finally {
  session.free();
}
```

换成其他模型时，从源模型确定单位、部件、材质和预算。`decimate(ratio=0.5)` 可用来试做约一半面数的版本。拓扑约束会影响最终能保留多少面；请读回导出的网格核实。

## 多部件、有贴图或有动画的模型

先盘点输入 GLB 的节点、父子关系、实例、各图元对应的材质和顶点属性。只抽取需要加工的静态网格，减面后放回同一坐标系，避免把节点变换应用两次。未加工部件沿用原数据。若改变了拓扑，原来的 UV、顶点色、蒙皮权重和形变目标均不能按旧顶点索引直接套回去。按需要转移或烘焙这些数据，并用原渲染器检查外观。需要保留的动画或外观无法重建时，保留原部件，优先简化其他部位。

比如做灭火器游戏版，先削减瓶底凸边、喷嘴防滑筋的分段，把预算留给瓶肩和软管。将铭牌文字从原模型烘焙到图片、赋予对应 UV、嵌入 GLB 后，再移除所替代的文字几何。对包含贴图的成品，应以能加载纹理的查看器渲染高低模对照。
