# 矩阵审计 2026-11-28 · summary → frag 定位率

> 方向：记忆矩阵是结构坐标系，不是召回层。本文不评估 Recall@5，只回答
> 「summary 能不能指回它自己的原文」。
>
> 脚本：`scripts/audit-matrix.mjs`（只读）
> 数据：`<用户目录>\.dsh\soulweave\soul-memory.db`
> 原始结果：`E:\tmp\matrix-audit-20261128-modes.json`

## 结论

1. **显式指针是有效的。** 9014 条 summary 全部有 `frag_summary` 链接，
   不是靠文本搜索猜出来的。矩阵定位应该继续依赖这条显式边。
2. **文本本身不足以唯一定位。** 只有 5668/9014（62.9%）的摘要文本在全库
   frag 中只出现一次且命中自己的来源；1438 条（16.0%）文本重复出现，
   1907 条（21.2%）根本没有逐字相同的 frag。
3. **原因不是 bug，是摘要器设计。** `extractiveSummary` 对长轮次会拼
   「用户首句 → 回应首句」，所以 37.1% 的 summary 本来就不是任何单条
   frag 的原文。一个 summary 对应的是**一轮对话的多条 frag**。
4. **FTS OR 是三种形态里最好的，但仍然只是近似定位。** top1 落在自己
   来源集合的只有 72.2%，@20 才到 91.4%；392 条短摘要（「好。」「午安。」）
   连一个 token 都切不出，FTS 完全召回不到。
5. **`frag_summary` 的基数是一对多。** 每条 summary 链接的 frag 数：
   中位数 2，p90 5，最大 335。所谓「唯一原文」在当前模型里应理解为
   「唯一来源轮次」，不是「唯一 frag」。

## 实测数字

### 文本逐字匹配

| 情况 | 条数 | 占比 |
|---|---:|---:|
| 全库只出现一次，且是来源 | 5668 | 62.9% |
| 全库出现多次，含来源 | 1438 | 16.0% |
| 全库没有逐字相同 frag | 1907 | 21.2% |
| 只出现一次，但不是来源 | 1 | 0.0% |

### FTS 定位率（query = summary.text）

| 形态 | top1 是来源 | top1 文本等于摘要 | @1 | @5 | @20 | 无命中 |
|---|---:|---:|---:|---:|---:|---:|
| 词 OR（现有路径） | 72.2% | 63.0% | 80.4% | 88.2% | 91.4% | 611 |
| 词 AND | 61.9% | 63.0% | 68.4% | 74.4% | 77.0% | 1944 |
| 连续短语 | 47.4% | 50.2% | 52.0% | 56.9% | 58.9% | 3570 |

OR 的名次分布：第 1 名 7246，2–3 名 535，4–5 名 170，6–10 名 164，
11–20 名 125，21–50 名 127，51+ 名 36，无命中 611。

### 按摘要器

| model | n | @1 | @5 | @20 | top1 是来源 |
|---|---:|---:|---:|---:|---:|
| entry-v1 | 755 | 99.5% | 99.7% | 99.9% | 98.9% |
| extractive-v1 | 8259 | 78.6% | 87.2% | 90.6% | 69.7% |

`entry-v1` 是记忆条目，正文即条目本身，定位接近 100% 是预期的。
问题集中在 `extractive-v1` 的轮次摘要。

## 影响

- **不要用 FTS 排名当作 summary→frag 的定位依据。** 现在 `frag_summary`
  已经给出答案，矩阵读这条边即可。
- **需要补一个「主来源 frag」字段吗？** 当前一条 summary 对应整轮多条
  frag，没有单一主来源。如果以后要精确到句，应在摘要器里同时记
  `源 frag id + 字符偏移`，而不是再回头用文本搜。
- **短摘要需要精确匹配兜底。** 「好。」「午安。」这类摘要切不出 token，
  FTS 永远找不到；如果要做文本级定位，需要 `frag.text = summary.text`
  的精确索引或 trigram 索引。
- **重复文本是真实存在的。** 1438 条摘要文本在多个 frag 出现，可能是
  同一句话被用户/助手重复，也可能是摘要器抽到了重复内容。矩阵定位时
  必须用显式 id，不能靠文本相等。

## 下一步建议

1. 给 `summary` 增加 `primary_frag_id`（摘要器生成时确定），保留
   `frag_summary` 作为轮次级多对多边。
2. 矩阵审计第二项改为「脑区投影稳定性」：对 `room_projection` 做
   jackknife / 子采样，看 room 归属是否稳定，而不是继续抠召回率。
3. 第三项查重复/断层候选：同一 summary 的多条 kw_link 是否过密，
   或某些 frag 没有任何 kw_link，形成图谱断层。

## 复现

```powershell
cd <仓库>
node scripts/audit-matrix.mjs --out E:\tmp\matrix-audit-20261128-modes.json
```

脚本只读打开数据库，创建的是 `temp.frag_fts`，不会写业务表。

## 落地（15:39）

- schema v4：`summary` 增加 `primary_frag_id` / `primary_method` /
  `primary_confidence`。
- 新写入：`buildTurnRecord` / `buildEntryRecord` 直接定主来源；
  `ingestTurn` 写三列。
- 旧库回填：`scripts/backfill-primary-frag.mjs --apply`
  - 备份：`<用户目录>\.dsh\soulweave\backups\soul-memory.pre-primary-2026-11-28T07-38-46-768Z.db`
  - 8997/9019 有主来源：exact 7100、prefix 1887、exact_multi 10
  - 16 条 `※记` 拼接摘要标 `landing_only`：这类是落点型摘要，
    不要求召回原文，知道落到哪条记忆/待办就够
  - 6 条路径/图片元数据摘要暂空，宁缺不猜
  - `PRAGMA integrity_check=ok`
- `node check.mjs` 136/136，`node tools/check-layers.mjs` 59 文件通过。
