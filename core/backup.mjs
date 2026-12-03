// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * 备份轮转（2026-12-02）。
 *
 * 背景：curator 的 backupDatabase 和 cue 的 applyCues 都只写不删，
 * 11-28～11-30 两天堆了 23 份 ~400MB 的 DB 快照，占 8.3GB。
 * 现在统一走这里：同目录只留最近 keep 份（默认 3），按 mtime 从新到旧。
 *
 * 安全约束：
 * - 只处理 match 命中的普通文件，不递归、不碰子目录；
 * - 删除失败只记日志，不抛错（备份本身已经成功，轮转不是主路径）；
 * - 调用方传 logger 才有日志，没传就静默。
 */
import { readdirSync, statSync, unlinkSync } from '../io.mjs'
import { join } from '../io.mjs'

export const BACKUP_KEEP = 3

/**
 * @param {string} dir 备份目录
 * @param {{ keep?: number, match?: RegExp, logger?: (msg: string) => void }} [options]
 * @returns {string[]} 被删掉的绝对路径
 */
export function pruneBackups(dir, { keep = BACKUP_KEEP, match = /\.db$/i, logger } = {}) {
  const removed = []
  let names
  try {
    names = readdirSync(dir)
  } catch {
    return removed
  }
  const files = []
  for (const name of names) {
    if (!match.test(name)) continue
    const path = join(dir, name)
    try {
      const st = statSync(path)
      if (!st.isFile()) continue
      files.push({ path, mtime: st.mtimeMs })
    } catch {
      /* 读不到就跳过，不因为一个坏文件阻断轮转 */
    }
  }
  files.sort((a, b) => b.mtime - a.mtime)
  for (const file of files.slice(keep)) {
    try {
      unlinkSync(file.path)
      removed.push(file.path)
      logger?.(`backup prune: 删除旧备份 ${file.path}`)
    } catch (error) {
      logger?.(`backup prune: 删除失败 ${file.path}: ${error?.message ?? error}`)
    }
  }
  if (removed.length > 0) {
    logger?.(`backup prune: ${dir} 保留 ${keep} 份，删了 ${removed.length} 份`)
  }
  return removed
}
