// 同一 dataVersion 的代码/画法改动不会调用此函数；新开局也不迁移。
// 将来的升级：在目标 view() 返回更高的 dataVersion 和 migrationFields 数组，
// 然后只为明确认识的版本对返回顶层 state 字段的 scalar patch，例如：
// if (scene.dataVersion===1 && target.dataVersion===2) return {combo:0};
// 仅在已确认该版本对无需写入时才返回 {}。输入是冻结的帧克隆，含 hash 与版本。
export function migrate(scene,target) {
  throw Error(`未定义 starter 存档迁移 ${scene.dataVersion} → ${target.dataVersion}`);
}
