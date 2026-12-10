---
name: sculta-modeling
description: 用 Sculta 为游戏制作静态 3D 道具、修改已有 GLB 几何或生成低面数版本（LOD）。用户要求制作模型、开孔倒角、控制三角面数或对比高低模时使用。
---

# 用 Sculta 制作游戏模型

先看交付物是新模型、现有部件的修改，还是同一模型的低模。沿用已有尺寸、坐标和用户指定的面数预算。能从参考模型读出的尺寸和材质直接读取。单纯给现成模型换色或换图时，直接改材质或图片即可。

## 准备工具

使用 Node.js 18+ 和 `sculta-3d@0.4.6`。优先复用制作环境里同版本的安装。首次使用时，在**独立的制作目录**执行下面的命令。以下相对路径均以该目录为基准。框架、游戏的运行时依赖和资源库都不需要安装 Sculta。

```sh
npm install --prefix . --ignore-scripts --no-audit --no-fund --save-exact sculta-3d@0.4.6
node node_modules/sculta-3d/bin/sculta.mjs --version
node node_modules/sculta-3d/bin/sculta.mjs spec
```

## 从零制作

把配方保存成 `.sculta`。声明 `units("mm")` 或 `units("m")`，按可单独修改的部件命名。Sculta 的 Z 轴向上，导出的 GLB 自动换成米制、Y 轴向上。圆罐可用 `revolve` 旋转截面，船壳可用 `loft` 放样，软管可用 `tube` 沿曲线成形，开孔用 `cut`。查精确语法时使用 `spec --topic curves` 或 `spec --topic uv`。

例如，下面是一枚外径 50 mm 的橙色圆环。把它存成 `ring.sculta` 即可试跑，也可用实际模型名替换。

```text
units("mm")
Ring = torus(22, 3, segs=48) | smooth(50) | mat("orange", color=(0.88,0.24,0.07), roughness=0.42)
```

```sh
node node_modules/sculta-3d/bin/sculta.mjs eval --strict --scene --out ring.glb --render ring.png --view iso --size 640 ring.sculta
```

`--scene` 一次导出全部命名部件。只需要单个部件时可单独导出。涂装可以用材质参数；`unwrap()` 生成 UV。图片纹理另行制作，需随 GLB 独立交付时将图片嵌入 GLB。预览 PNG 只是模型的视图。

## 修改与减面

- 有 `.sculta` 源文件时，修改对应部件的截面、尺寸或切割位置，保留其余部件。只有 GLB 时，先检查层级与变换、材质、顶点颜色、UV、图片及动画。带蒙皮、贴图或顶点色的成品，不能假定经过 Sculta 0.4.6 整体重导仍会保留这些信息。
- 制作 LOD 时保留高模，另存低模。把更多三角面留给改变轮廓的部位，对细凸边、装饰环等按部件使用 `decimate(faces=...)` 或 `decimate(ratio=...)`。可把铭牌文字烘焙为贴图；这是独立的烘焙步骤。多部件的节点、变换与材质关联应当保留，替换几何后再组装。
- 从磁盘读已有 GLB 的已验证方法和可运行的单部件减面示例见 [导入与减面](references/decimation.md)。

## 交付前核对

用目标项目的模型加载器（Three.js 项目使用 `GLTFLoader`）或独立 glTF 查看器重新打开**导出的 GLB**。检查尺寸、朝向、关键部件、材质和图片；按渲染网格实例统计实际三角面数。对三角形列表，有索引时用索引数除以三，无索引时用位置顶点数除以三。Sculta 日志中的多边形面数不能直接作为 GLB 三角面数。

外观制作交付 GLB、可编辑配方和预览；修改或减面交付独立的新版本，高低模用同一视角、比例和光照对照，说明实际三角面、文件大小及可见损失。使用独立预览，不刷新玩家的游戏。模型写入本次任务的输出位置。用户另行要求「存进资源库」时才保存成品快照，工具本身由本 Skill 调用。
