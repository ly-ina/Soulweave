# 轻量语义向量：SVD 失败，蒸馏有戏

日期：2026-11-28 · 真库：`<用户目录>\.dsh\soulweave\soul-memory.db`（只读） · gold：`bench/gold-50.jsonl`

## 问题

词网能不能不依赖 bge-small，自己长出一套小而够用的向量？

分三条路实测：

1. **纯自训练 SVD**：`kw_link` 的 term × summary 矩阵 → TruncatedSVD。
2. **字符二元组词法**：summary 原文切 char bigram → TF-IDF 余弦（零模型）。
3. **蒸馏**：char bigram TF-IDF → bge summary 向量，学一个线性映射 `W`；查询时只查 `W`，不再跑 ONNX。

## 结果（50 条人工金标，K=5）

| 臂 | R@5 | Hit@1 | MRR | nDCG | 相对 bge（R@5） |
|---|---:|---:|---:|---:|---:|
| bge-small（teacher） | 0.820 | 0.580 | 0.681 | 0.716 | 100% |
| **蒸馏 256d（α=0.5）** | **0.700** | **0.460** | **0.553** | **0.581** | **85%** |
| char bigram 词法 | 0.520 | 0.280 | 0.402 | 0.404 | 63% |
| 纯 SVD 256d（词网矩阵） | 0.180 | 0.060 | 0.111 | 0.121 | 22% |
| 纯 SVD 256d（char bigram 原文） | 0.040 | 0.000 | 0.027 | 0.016 | 5% |

> 纯 SVD 的查询向量和文档向量都用截断后的低秩空间重建。char bigram 矩阵 9001×22177、169k nnz，k=256 时重建相对误差仍 ~0.60，说明这份语料的局部词面信息远高于 256 维能保住的量。

## 蒸馏模型大小

- 词表：22,177 个 char bigram（df≥2）
- 映射矩阵 `W`：22,177 × 256 × float32 ≈ **21.7 MiB**
- summary 向量：8,985 × 256 × float32 ≈ **8.8 MiB**
- 合计 ≈ **30.5 MiB**，约为 bge ONNX（94.9 MB）的 1/3；查询时不需要 ONNX runtime。

## 300 条自动挖掘金标（银标，已去泄漏）

`scripts/mine-gold.mjs` 从 85 个真实会话里挖「当轮最长用户消息 → 当轮 summary」，按 summary 与 assistant 原文的 char bigram 覆盖率 ≥0.28 粗过滤，并剔除两类泄漏：

- `summary.text.includes(query)`（query 原样被 summary 抄进去）；
- query 与 summary 的 char bigram 覆盖率 ≥0.75。

第一版 300 条里有 82 条 query 原样出现在 gold summary 里，测出来蒸馏 0.473 / bge 0.463 是虚高；剔除后：

| 臂 | R@5 | Hit@1 | MRR |
|---|---:|---:|---:|
| FTS | 0.273 | 0.193 | 0.229 |
| 蒸馏 256d | 0.190 | 0.130 | 0.161 |
| bge-small | 0.190 | 0.130 | 0.154 |
| 词网 graph | 0.080 | 0.003 | 0.024 |

这组银标难得多：query 是长口语原文，summary 常常是助手回答的压缩，很多 gold 本身也未必是「唯一正确的那条」。它只能说明蒸馏在更接近真实口语的 query 上没有崩、且与 teacher 打平；不能拿它证明蒸馏优于 bge。

## 判断

- **纯自训练 SVD 不可行**：至少在这份 9k summary / 50k link 的语料上，低秩分解保不住检索需要的细粒度词面。
- **蒸馏可行**：用 bge 当一次性 teacher，学一个 char-bigram → 256d 的线性学生，50 条人工金标上 R@5 到 teacher 的 85%，Hit@1 到 79%，MRR 到 81%；300 条去泄漏银标上与 teacher 打平。
- **它不是「完全自训练」**：训练阶段仍需要 bge 生成 summary 向量；查询阶段才脱离 ONNX。若要做到完全离线自举，还得换 teacher（原始 128k 消息上训 word2vec/PMI，或人工标 500–2000 对做对比学习）。
- 30MB 的学生模型值得继续，但先别改产品默认。下一步应把 gold 扩到 200 条人工确认，再看蒸馏能否稳定守住 R@5 ≥ bge 的 80%、Hit@1 ≥ 70%。

## 复现

实验脚本当前在 `E:\tmp`：

- `tokenize-gold.mjs`：复用 `core/tree/terms.mjs` 给 query 切词。
- `svd-bench.py`：词网 term × summary 矩阵的 SVD 基线。
- `char-svd.py`：char bigram TF-IDF + SVD。
- `distill-eval.py`：char bigram → bge 蒸馏，参数 `--dim=256 --alpha=0.5`。

正式进产品前需要把蒸馏脚本挪进仓库并补 Node 侧读写格式。

## 已进仓库：可复现的蒸馏包（2026-11-28 15:14）

- 构建：`python scripts/build-distill.py --out=<工作区>/models/soulweave-distill-256`
  - 读 `summary` + `summary_vec`（teacher `Xenova/bge-small-zh-v1.5`）；
  - char-bigram TF-IDF（`min_df=2`）→ PCA 256d → Ridge `alpha=0.5`；
  - 落盘 `meta.json / vocab.json / idf.bin / W.bin / doc-ids.json / doc-vecs.bin`，约 30.9 MiB。
- 基准：`node scripts/bench-distill.mjs --model=<工作区>/models/soulweave-distill-256 --gold=bench/gold-50.jsonl --k=5`
- 本次复跑：R@5 **0.680** / Hit@1 **0.460** / MRR **0.555** / nDCG **0.576**（50 条真人金标；与先前 0.700 的差异来自 1 条边界样本，不是流程变化）。
- 仍只做 benchmark 与可选轻量包，不接默认召回；默认仍是 bge + FTS。
- Python 依赖：`numpy / scipy / scikit-learn`（只在构建阶段需要；查询侧是纯 Node）。
