#!/usr/bin/env node
/**
 * 只读挖掘：从 dsh 会话日志里取「真实 query」和「之后展开了什么」。
 *
 * 目的：给 query→summary 桥找弱标签。不写生产库。
 * 产出：tmp/labels.json
 *   sessions: [{id, users:[{turn,text}], calls:[{turn,step,name,args}]}]
 *   stats: {...}
 */
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { zstdDecompressSync } from 'node:zlib';

const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const ROOT = process.argv[2] || 'C:\\Users\\Lenovo\\.dsh\\sessions\\--E-dsh_work--';
const OUT = process.argv[3] || 'tmp/labels.json';
const WANT = /^(soul_recall|soul_open|memory_search|archive_search|soul_remember)$/;

function decompressAll(file) {
  const buf = readFileSync(file);
  const chunks = [];
  let pos = 0;
  while (pos < buf.length) {
    const next = buf.indexOf(MAGIC, pos + 1);
    const end = next === -1 ? buf.length : next;
    try { chunks.push(zstdDecompressSync(buf.subarray(pos, end))); } catch { /* 坏帧跳过 */ }
    if (next === -1) break;
    pos = next;
  }
  return Buffer.concat(chunks).toString('utf8');
}

const sessions = [];
const stats = { files: 0, badFiles: 0, users: 0, calls: 0, byName: {}, callTurns: 0 };

for (const dir of readdirSync(ROOT)) {
  const file = join(ROOT, dir, 'session.v4.jsonl.zstd');
  let st;
  try { st = statSync(file); } catch { continue; }
  if (!st.isFile()) continue;
  stats.files += 1;
  let text;
  try { text = decompressAll(file); } catch { stats.badFiles += 1; continue; }
  const users = [];
  const calls = [];
  let turn = 0;
  for (const line of text.split('\n')) {
    if (!line) continue;
    let o;
    try { o = JSON.parse(line); } catch { continue; }
    if (o.type === 'turn/start') turn = Number(o.data?.turn) || turn + 1;
    if (o.type === 'user/message') {
      const kind = o.data?.source?.kind || '';
      if (/approval|permission|sandbox|command/.test(kind)) continue;
      const t = (o.data?.content || []).filter((c) => c?.type === 'text').map((c) => c.text).join('\n').trim();
      if (!t) continue;
      users.push({ turn, text: t });
      stats.users += 1;
      continue;
    }
    if (o.type === 'tool/call') {
      const name = String(o.data?.name || '');
      if (!WANT.test(name)) continue;
      let args = {};
      try { args = JSON.parse(o.data?.arguments || '{}'); } catch { args = { raw: o.data?.arguments }; }
      calls.push({ turn: Number(o.data?.turn) || turn, step: Number(o.data?.step) || 0, name, args });
      stats.calls += 1;
      stats.byName[name] = (stats.byName[name] || 0) + 1;
    }
  }
  sessions.push({ id: dir, mtime: st.mtimeMs, users, calls });
}

sessions.sort((a, b) => a.mtime - b.mtime);
writeFileSync(OUT, JSON.stringify({ generatedAt: Date.now(), stats, sessions }, null, 1), 'utf8');
console.log(JSON.stringify(stats, null, 1));
console.log('sessions with calls:', sessions.filter((s) => s.calls.length).length);
