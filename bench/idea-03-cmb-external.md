# idea-03 · 用 CMB 2.2 开发集做外部检索镜子

日期：2026-11-29
状态：**第一轮已跑通**（只测检索侧，不是榜单成绩）

## 为什么用它

自制的 gold-122 是自己出题、自己标注，缺一个外人出的、题面不按我们的分词习惯写的对照。
[中文陪伴记忆 Benchmark 2.2](https://github.com/Ornn8/chat-memory-benchmark) 的**开发集**公开：
- 两个人设各半年历史：M01 7043 轮（话痨短句）、M02 5413 轮（长信）。
- 809 道计分题，`answer-key.jsonl` 给 `evidence_turns`。
- 每题带 `cutoff_turn`，可以严格只用截止前历史检索，不泄漏。

我们只取它最硬的那一层：**按 cutoff 回放历史 → 检索 top-5 → 看 evidence_turns 有没有进榜**。
不生成、不判分、不联网。所以下面的数是「检索代理指标」，不能和它的榜单 A 分直接比。

## 方法

- 历史逐轮 `buildTurnRecord` + `ingestTurn` 进隔离内存库；按 cutoff 增量喂，矩阵 df 不泄漏未来。
- 矩阵通道：`core/tree/retrieve.mjs` 的 `searchSummaries`，top-5。
- 对照：`recent6`（截止前 6 轮）、`bm25`（全历史分词 BM25）、`dense`（bge-small-zh-v1.5，文档=整轮原文，查询分 raw / 官方 instruction 前缀）。
- 指标：**按计分单元**（普通题 1 个；共享 `twin_id` 的孪生 / 对照题合 1 个，全部成员都命中才算过）。
  开发集共 **708 个单元**（短对话 360 + 长对话 348），对应 809 条原始题面；`kind=control` 的单条不计分。
- 对照口径一致：`recent6` / `bm25` / `dense` 都取各自 top-5 后按同一套单元规则合并。

## 结果（2026-11-29，开发集，n=708 计分单元）

| 通道 | 单元通过率（全成员 Hit@5） | 逐条命中率 |
|---|---:|---:|
| recent6 | 11.86% | 11.54% |
| 矩阵（summary 关键词图） | 14.12% | 15.93% |
| bm25（整轮原文） | 19.77% | 21.83% |
| dense-raw（整轮原文） | 31.78% | 33.38% |
| dense-prefix（整轮原文） | **32.06%** | **33.63%** |

> 逐条口径（809 条）的旧数：矩阵 15.70%、bm25 21.51%、dense-prefix 33.13%；排序不变。
> 融合结果（RRF）此前按逐条算，需按单元口径重跑后再下结论。

## 读法（重要）

1. **矩阵在冷启动外部题上不如 BM25，更远不如 dense。** 这不是说矩阵没用，而是说：
   它长在「有反馈、有命题、有用户语言」的库里；放到 7000 轮无标注合成历史上，
   kw 共现的冷启动上限很低，而且加进融合会拉低 dense+bm25。
2. **dense 在这套题上是绝对主力**（33% vs bm25 21%），符合「题面与原文常常零词重叠」。
   qprefix 只带来 +0.25pp Hit@5，和 gold-122 上的 +2.4pp 不同——开发集里时间题/暗考题更多，
   检索侧本来就不是最终答题能力。
3. **上面的矩阵与 dense 不是同一份文本**：矩阵读的是 `extractiveSummary` 后的 summary，
   dense 基线读的是整轮原文。下一轮必须补 `dense-summary`，才能判断融合掉分是
   「矩阵的错」还是「摘要压缩丢信息的错」。

## 复现

```powershell
cd E:\dsh_work\plugins\dsh-soulweave
node scripts/bench-cmb.mjs --out=E:\dsh_work\bench\cmb-matrix-dev.json
node scripts/bench-cmb-baselines.mjs
```

数据放在 `E:\dsh_work\bench\cmb\`（已按 manifest 校验；不提交进仓库）。

## 下一步

- [ ] 补 `dense-summary`（同一份 summary 文本上比矩阵 vs dense，消除表示混淆）。
- [ ] 只对「语义题/暗考题」和「时间题」分桶，看矩阵到底在哪类题上有增量。
- [ ] 若 dense 是主力：把带 instruction 的查询编码接进生产 recall（待办已记在 HANDOFF），
      再接一层 RRF，用 CMB 开发集当回归集。
- [ ] 自然用记忆榜（95 题）暂不跑：需要生成 + 判分，另算成本。

## 回归（2026-11-30 晚）：差额补词 + 查询指令之后

同一份 CMB 2.2 开发集，`bench-cmb.mjs` 重建矩阵（`ingestTurn` 已自动补原文 top3 差额词）：

| 通道 | hit@5 | MRR | unitPass |
|---|---|---|---|
| matrix（纯词图） | 0.1731 | 0.1201 | **15.54%**（110/708） |
| matrix-vec（词图+向量 RRF） | **0.2719** | **0.1726** | **25.99%**（184/708） |

对照旧基线：纯词图 unitPass **14.97%**，matrix-vec **23.45%**。本轮 +0.57pp / +2.54pp，方向一致，不是只对 gold 过拟合。

注意：`bench-cmb.mjs` 的融合是「词图 + 向量」两路，生产 `searchSummariesHybrid` 还多一路原文 BM25；数字不能直接当生产指标，只作回归趋势。
