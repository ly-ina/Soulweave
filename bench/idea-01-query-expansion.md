# 候选臂 01：查询侧一跳扩展（query expansion by wordnet hop）

状态：**只写假设，未实现、未跑**。按约定只能作为 bench 里的一条臂，不动 `core/`。

## 假设（一句话）

零词面重叠的改写题靠向量单路吃亏；把 query 的内容词在词网里做**一跳共现扩展**（取与查询词共现频次最高的 N 个词，权重衰减），再与向量做 RRF，能专门补 semantic 那一档。

## 为什么现在值得试

新 gold 里 42 条 semantic 有 34 条与 gold 摘要**零内容词重叠**、8 条只重叠 1 个。旧 50 条里 semantic 重叠 2–6 个，向量 baseline 0.82 主要是在「有词面钩子」的题上拿分。如果新 gold 上向量掉得厉害，说明瓶颈不是融合权重，而是 query 侧根本没有可召回的词。

## 怎么测

1. 臂的实现放 `bench/arms/query-expand.mjs`，导出 `(query, ctx) => rankedIds`；`ctx` 复用 sweep 里已算好的 `coverageList` / `frag_term`，不重算。
2. 在 `scripts/sweep-fusion.mjs` 加 `--arm=query-expand`（只加分支，不改默认路径），配置集固定为 `{hop:1, n:3/5/8, decay:0.5/0.3}`。
3. 评估口径不变：20 folds、30/20、R@5 / Hit@1、逐 fold W/L；**先在 92 条可调集上选，再用封存的 30 条跑一次**。
4. 分型报告：semantic / real / ambiguous 各自的 ΔR@5，别只看总均值。

## 预期失败模式（先写下来，免得事后找补）

- **枢纽词漂移**：一跳最容易扩到「伊纳 / 小汐 / 记忆」这类高频枢纽，扩展词把真正稀有的线索挤掉，real 档反而掉分。
- **同义不共现**：零重叠改写题靠的是语义等价而不是共现，词网扩不出来（比如「组件装不上」→「link 协议」之间没有边）。这种情况下收益接近 0，属于负结果。
- **分片噪声**：如果只在 1–2 个 seed 上正，按上一轮的判据（≥4/5 seed 出现稳定候选）就该判不稳定，不调参救。
- **过拟合风险**：扩展开关多（hop/n/decay）而可调集只有 92 条，选配置时必须限定组合数，先固定 n=5、decay=0.5 跑一个 seed 看方向。

## 要改哪些文件

- 新增：`bench/arms/query-expand.mjs`、`bench/idea-01-query-expansion.md`（本文件）
- 改：`scripts/sweep-fusion.mjs`（加 `--arm` 分支与配置集；默认行为不变）
- 不改：`core/**`、`bench/gold-50.jsonl`、`bench/gold-120.jsonl`（gold 不按结果反选）

## 判据（先定，防止事后挪门槛）

- 主判据：semantic 子集 ΔR@5 ≥ +0.05 且 real 子集 ΔR@5 ≥ −0.01、总 R@5 不降；
- 复现：≥4/5 seed 同向；
- 两条都满足才算「值得进下一轮」，否则记负结果。

## 结果（2026-11-29，已跑，负）

实现：`bench/arms/query-expand.mjs`；分支：`sweep-fusion.mjs --arm=query-expand`。
数据：`bench/gold-120.jsonl` 全 122；向量基线 overall R@5 0.537 / sem 0.296(16/54) / real 0.840 / amb 0.417。

### 变体 A：扩展词图列表 + 原向量 RRF

| 配置 | overall | semantic | real | amb |
|---|---|---|---|---|
| qe_n8_d0.5（最好） | 0.525 (−0.012) | 0.278 (−0.018) | −0.04 | +0.083 |
| qe_n5_d0.5 | 0.508 (−0.029) | 0.259 (−0.037) | −0.06 | +0.083 |
| qe_n3_d0.5 | 0.500 (−0.037) | 0.259 (−0.037) | −0.08 | +0.083 |

扩展词把高频枢纽带进来，real 掉分、semantic 也掉；命中失败模式里的「枢纽词漂移」。

### 变体 B：扩展词拼回 query → 重新编码 → 与原向量 RRF

| 配置 | overall | semantic | real | amb | 5 seed sem 同向 |
|---|---|---|---|---|---|
| qev_n3 | 0.545 (+0.008) | 0.315 (+0.019, +1 题) | −0.02 | +0.055 | 4/5（幅度 +0.000~+0.046） |
| qev_n5 | 0.529 (−0.008) | 0.296 (+0) | −0.02 | 0 | — |
| qev_n8 | 0.537 (0) | 0.296 (+0) | 0 | 0 | — |

变体 B 方向勉强可复现，但效应量只有 +1 题，远低于 pre-registered 的 +0.05（≥3 题），且 real 掉 1 题。**判负**。

### 结论

- 一跳共现扩展救不了零词面改写题：词网里有边的是「同项目/同环境」的周边词，不是语义等价词；扩出来的 `list_plugins / package.json / pnpm` 这类词会把真正稀有的线索挤掉。
- semantic 的瓶颈不在 query 侧缺词。但「换更强 embedding」违背初衷（伊纳 2026-11-29 明确否掉）：结构没长出来，靠模型参数盖过去是偷懒。
- 续篇见 `bench/idea-02-query-instruction.md`：不换模型，只补查询侧检索指令，same bge-small 把 sem R@5 从 0.296 抬到 0.352（+3 题），判据通过。
- 复现命令：
  ```
  node scripts/sweep-fusion.mjs --arm=query-expand --gold=bench/gold-120.jsonl --all=1
  node scripts/sweep-fusion.mjs --arm=query-expand --rewrite=1 --gold=bench/gold-120.jsonl --all=1
  ```
