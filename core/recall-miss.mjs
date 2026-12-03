// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * 召回落空记录（2026-12-01）。
 *
 * 为什么要有：命题层要从「本来该被想起、却没被想起」的时刻里长出来。
 * 只记命中的日志只能证明系统说过话，记不住它哑火的那些回合。
 *
 * 只写查询与结果，不写回复正文；一行一个 JSON，按时间追加。
 */
import { appendFileSync, mkdirSync, renameSync, statSync } from '../io.mjs'
import { join } from '../io.mjs'

export const RECALL_MISS_FILE = 'recall-miss.jsonl'
/** 64KB ≈ 300 条，一天就可能到；到量就改名存档，不删。 */
export const ROTATE_BYTES = 64 * 1024

/**
 * @param {string} stateDir
 * @param {{at?:string,session?:string,turn?:number,q?:string,terms?:string[],window?:string|null,sceneN?:number,sceneNote?:string,matrixN?:number,matrixNote?:string,reason?:string}} record
 * @returns {object|null} 写成功的记录；stateDir 缺失或写盘失败返回 null（绝不抛）
 */
export function recordRecallMiss(stateDir, record) {
  if (!stateDir) return null
  try {
    mkdirSync(stateDir, { recursive: true })
    const file = join(stateDir, RECALL_MISS_FILE)
    try {
      if (statSync(file).size > ROTATE_BYTES) {
        const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
        renameSync(file, join(stateDir, `recall-miss.${ts}.jsonl`))
      }
    } catch {
      /* 文件还不存在，或改名撞名：不挡写入 */
    }
    const line = JSON.stringify({ ...record, kind: 'recall-miss' })
    appendFileSync(file, `${line}\n`, 'utf8')
    return record
  } catch {
    return null
  }
}
