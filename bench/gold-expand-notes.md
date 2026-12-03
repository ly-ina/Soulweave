# gold 扩到 120+ · 造题笔记（2026-11-29）

仓库：`E:\dsh_work\plugins\dsh-soulweave`（HEAD `ba541b2`，`core/` 未动，`bench/gold-50.jsonl` 未动）
数据库（只读）：`C:/Users/Lenovo/.dsh/soulweave/soul-memory.db`

## 1. 产出

| 文件 | 内容 |
|---|---|
| `bench/gold-120.jsonl` | 122 条 = 原 50 + 新增 72（id g051–g122） |
| `bench/gold-blind-30.jsonl` | 从新增 72 里抽的 30 条盲测，**已封存** |
| `bench/gold-expand-notes.md` | 本文件 |
| `scripts/gold-lint.mjs` | 机械校验：字段 / id / 库内存在 / query 唯一 / 类型数量 / 重叠直方图 |

新增 72 条构成：semantic 42 · real 20 · ambiguous 10。
全量 122 条：semantic 54 · real 50 · ambiguous 18。

## 2. 抽样方法（semantic）

候选池（固定）：

```sql
SELECT id, zone, text FROM summary
WHERE layer='search' AND length(text)>=120
ORDER BY id;
```

池子 1025 条。SQLite 的 `ORDER BY RANDOM()` 没有种子、不可复现，所以等价成：按 id 排序取全池 → `mulberry32(20261129)` 洗牌 → 每次取 30 条。
消费了前 3 批（90 条摘要，`E:\dsh_work\lanxi\tmp\pool-0.json` ~ `pool-2.json`）。

流程：读 summary 全文 → 合上原文 → 用自己的话写一个自然人会问的问题 → 用 `core/tree/terms.mjs` 的 `createTokenizer()` 算 `tokenize(query) ∩ tokenize(summary)`，超 1 个内容词就重写。
**没有先跑检索再挑 gold**；gold 就是被读的那条 summary。

## 3. 实词重叠（新增 72 条）

`semantic`（42 条，硬要求 ≤1）：

| 重叠数 | 条数 |
|---|---|
| 0 | 34 |
| 1 | 8 |

`real`（20 条，保留原话，必然带原句片段，仅记录）：

| 重叠数 | 1 | 3 | 4 | 5 | 6 | 7 | 8 | 13 | 14 | 15 | 18 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 条数 | 1 | 1 | 4 | 1 | 2 | 4 | 2 | 1 | 2 | 1 | 1 |

`ambiguous`（10 条，取各 gold 的最大重叠）：

| 重叠数 | 0 | 1 | 2 |
|---|---|---|---|
| 条数 | 5 | 3 | 2 |

全量 122 条的直方图由 `node scripts/gold-lint.mjs --file=bench/gold-120.jsonl` 打印；老 50 条里 semantic 有 9 条重叠 2–6（属既有基线，未改，lint 里单列为「遗留」且不参与新标准判定）。

## 4. real 题来源与已知局限

来源：`frag`（原文库）里 `role='user'` 的真实提问，经 `frag_summary` 指到当轮 summary；查询原话逐字保留，没有改写。
筛法：带问号/疑问语气、单条 summary 映射、summary 是实质回答（不是原句回显）。

**局限（要说明白）**：session 层 summary 有 220 字上限，实测这个库里能配上「真人提问 + 实质回答」的只有十几条 ≥100 字，其余都在 55–90 字。新增 real 里 7 条 gold 只有 55–72 字（g106–g112），检索信号天然偏弱 —— 这是库的形态，不是挑短摘要：按「有问有答」筛完后，长的就这么多。

## 5. 不确定的题（复核时重点看）

| id | 疑点 |
|---|---|
| g052 | 问题说「前缀写法」，摘要讲的是 pnpm `link:` 协议；语义对得上，但问法偏口语，可能被读成别的「前缀」 |
| g075 | 问「该不该先开口提搬家」，摘要是一条规则（不许主动提换会话）；答案方向明确，但「搬家」是隐喻 |
| g086 | 「新手引导 / 一次性引导」措辞不完全一致；摘要重点是三行 CSS 蒙版，问题问的是「当时绕了远路」 |
| g108–g112 | 见上：gold 只有 55–72 字，R@5 上大概率吃亏 |
| g114 | 「进度以哪份为准」跨两个项目（《AI时代》与自觉版），歧义来自项目未指明，gold 两条都合理但不算强歧义 |
| g121 | 「会话太长怎么办」：一条讲规则（不许主动提换会话），一条讲现象（重上下文首字延迟）；两条都算回答，但一条是建议、一条是诊断 |

## 6. 盲测

`bench/gold-blind-30.jsonl`，30 条，按类型比例从新增里抽（semantic 17 / real 8 / ambiguous 5），抽样种子同 `20261129` 的 `mulberry32`。id：

```
g052 g054 g056 g057 g060 g068 g069 g072 g075 g077 g078 g082 g084 g085 g088 g089 g090
g094 g095 g097 g098 g100 g101 g106 g108 g117 g119 g120 g121 g122
```

规则：调参只用 `gold-120` 去掉这 30 条后的 92 条；这 30 条只在最终验收跑一次，跑之前不看、不单独跑分。

## 7. lint

```
node scripts/gold-lint.mjs --file=bench/gold-120.jsonl
→ 总 122 条 · semantic 54 · real 50 · ambiguous 18；id g001…g122；✓ lint 通过
```

老 50 条会打印「遗留」段（ambiguous 单 gold、semantic 重叠偏高），这是既有基线，按要求不改。
