#!/usr/bin/env node
// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * scripts/bench-distill.mjs —— 离线蒸馏模型的金标 benchmark。
 *
 * 读 scripts/build-distill.py 落盘的包：
 *   meta.json / vocab.json / idf.bin / W.bin / doc-ids.json / doc-vecs.bin
 * 对 gold-50.jsonl 跑 query -> 文档排序，输出 R@K / Hit@1 / MRR / nDCG。
 *
 * 用法：
 *   node scripts/bench-distill.mjs --model=E:/dsh_work/models/soulweave-distill-256 \
 *     --gold=bench/gold-50.jsonl --k=5 --out=E:/tmp/distill.json
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

function arg(name, def) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : def;
}

const MODEL_DIR = arg('model', 'E:/dsh_work/models/soulweave-distill-256');
const GOLD_PATH = arg('gold', 'bench/gold-50.jsonl');
const K = Number(arg('k', '5'));
const OUT = arg('out', 'E:/tmp/distill-bench.json');

const meta = JSON.parse(readFileSync(path.join(MODEL_DIR, 'meta.json'), 'utf8'));
const vocab = JSON.parse(readFileSync(path.join(MODEL_DIR, 'vocab.json'), 'utf8'));
const idf = new Float32Array(readFileSync(path.join(MODEL_DIR, 'idf.bin')).buffer.slice(0));
const docIds = JSON.parse(readFileSync(path.join(MODEL_DIR, 'doc-ids.json'), 'utf8'));
const wBuf = readFileSync(path.join(MODEL_DIR, 'W.bin'));
const dRaw = readFileSync(path.join(MODEL_DIR, 'doc-vecs.bin'));

const V = meta.vocab;
const D = meta.dim;
const N = docIds.length;
if (meta.W_shape[0] !== V || meta.W_shape[1] !== D) throw new Error('W shape mismatch');
if (dRaw.byteLength !== N * D * 4) throw new Error('doc-vecs size mismatch');

const W = new Float32Array(wBuf.buffer.slice(wBuf.byteOffset, wBuf.byteOffset + wBuf.byteLength));
const DV = new Float32Array(dRaw.buffer.slice(dRaw.byteOffset, dRaw.byteOffset + dRaw.byteLength));
const col = new Map(vocab.map((g, i) => [g, i]));

const CJK = /[\u4e00-\u9fff]/;
const TOKEN_RE = /[\u4e00-\u9fff]+|[a-z0-9_./:-]+/g;
function grams(text) {
  const s = (text || '').toLowerCase().replace(/\s+/g, '');
  const out = [];
  for (const m of s.matchAll(TOKEN_RE)) {
    const run = m[0];
    if (CJK.test(run)) {
      for (let i = 0; i < run.length - 1; i++) out.push(run.slice(i, i + 2));
    } else {
      out.push(run);
    }
  }
  return out;
}

function queryVector(text) {
  const q = new Float32Array(V);
  for (const g of grams(text)) {
    const j = col.get(g);
    if (j !== undefined) q[j] = idf[j];
  }
  return q;
}

function project(q) {
  const out = new Float32Array(D);
  for (let j = 0; j < V; j++) {
    const qv = q[j];
    if (!qv) continue;
    const base = j * D;
    for (let d = 0; d < D; d++) out[d] += qv * W[base + d];
  }
  let norm = 0;
  for (let d = 0; d < D; d++) norm += out[d] * out[d];
  norm = Math.sqrt(norm) || 1e-9;
  for (let d = 0; d < D; d++) out[d] /= norm;
  return out;
}

const docNorms = new Float32Array(N);
for (let i = 0; i < N; i++) {
  let s = 0;
  for (let d = 0; d < D; d++) {
    const v = DV[i * D + d];
    s += v * v;
  }
  docNorms[i] = Math.sqrt(s) || 1e-9;
}

function rank(text) {
  const q = project(queryVector(text));
  const scored = new Array(N);
  for (let i = 0; i < N; i++) {
    let s = 0;
    const base = i * D;
    for (let d = 0; d < D; d++) s += q[d] * DV[base + d];
    scored[i] = { id: docIds[i], score: s / docNorms[i] };
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 100).map((x) => x.id);
}

function metrics(ranked, gold) {
  const gs = new Set(gold);
  const top = ranked.slice(0, K);
  const hit = top.filter((x) => gs.has(x)).length;
  const first = ranked.findIndex((x) => gs.has(x));
  let dcg = 0;
  top.forEach((x, i) => { if (gs.has(x)) dcg += 1 / Math.log2(i + 2); });
  let idcg = 0;
  for (let i = 0; i < Math.min(gs.size, K); i++) idcg += 1 / Math.log2(i + 2);
  return {
    recall: hit / Math.min(gs.size, K),
    hit1: ranked[0] && gs.has(ranked[0]) ? 1 : 0,
    mrr: first >= 0 ? 1 / (first + 1) : 0,
    ndcg: idcg ? dcg / idcg : 0,
  };
}

const gold = readFileSync(GOLD_PATH, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
const details = [];
const ms = [];
for (const g of gold) {
  const ranked = rank(g.query);
  const m = metrics(ranked, g.gold);
  ms.push(m);
  details.push({ id: g.id, type: g.type, query: g.query, gold: g.gold, topK: ranked.slice(0, K), ...m });
}
const avg = (k) => ms.reduce((s, m) => s + m[k], 0) / ms.length;
const overall = {
  n: ms.length,
  recall: +avg('recall').toFixed(3),
  hit1: +avg('hit1').toFixed(3),
  mrr: +avg('mrr').toFixed(3),
  ndcg: +avg('ndcg').toFixed(3),
};
const byType = {};
for (const type of [...new Set(gold.map((g) => g.type))]) {
  const sub = details.filter((d) => d.type === type);
  byType[type] = {
    n: sub.length,
    recall: +(sub.reduce((s, d) => s + d.recall, 0) / sub.length).toFixed(3),
    hit1: +(sub.reduce((s, d) => s + d.hit1, 0) / sub.length).toFixed(3),
    mrr: +(sub.reduce((s, d) => s + d.mrr, 0) / sub.length).toFixed(3),
    ndcg: +(sub.reduce((s, d) => s + d.ndcg, 0) / sub.length).toFixed(3),
  };
}
const report = { at: new Date().toISOString(), model: MODEL_DIR, meta, gold: GOLD_PATH, k: K, overall, byType, details };
console.log(JSON.stringify({ overall, byType }, null, 2));
const { writeFileSync } = await import('node:fs');
writeFileSync(OUT, JSON.stringify(report, null, 2), 'utf8');
console.log('JSON → ' + OUT);
