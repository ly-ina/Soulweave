# `G2:shape_missing` 抽样分类（2026-11-29）

> 数据：`prop_claim` 中 `gate_rule='G2:shape_missing'` 共 **1,719** 行
> （executive 984 / procedural 438 / spatial 220 / salient 77），
> 全部是 `gate-v2`、同一批 `2026-11-29 13:05` 生成。
>
> 方法：随机抽 40 条，逐条读原文证据，按「合法未成形 / 判据窄 / 投影漂移」归类；
> 再抽第二轮 40 条，用 `gateSentence` 直接复跑其中典型句，确认失败点。
>
> 结论先说：**判据窄占近一半，不是句子不成形；另外三成是自指污染。**

## 一、40 条分类

| 类别 | 条数 | 占比 | 意思 |
|---|---|---|---|
| 合法未成形 | 10 | 25% | 情绪、疑问、提议、动作描写、截断句，本来就不该成为命题 |
| 判据窄 | 18 | 45% | 确实是约束/做法/位置，但机器只认「两个已入词表的角色」 |
| 投影漂移（含自指污染） | 12 | 30% | 开发讨论、评测批注、正则/代码片段被当候选，落进了错房 |

### 1. 合法未成形（10）

`谁都别管我` / `有点麻烦了` / `那飞机杯先插进小穴再插飞机杯会变成什么》` /
`那里别一直——` / `（揉搓小汐的小腹）别掉了哦` / `（拍拍小汐的小穴）小汐先动手再说话的老毛病了` /
`要不要我把「大输出走 run-summary」写进 TOKEN-SAVING.md 当硬规矩` /
`上回亲口说的「先回话再干活」，转头就忘，这不是手滑` / `58 秒前 —— 别重复它` /
`所以可能先有序化再保留还原规则之后压缩，这样的东西`

→ 这批不该救。情绪句、反问、提议、引述别人的话、推测，救回来只会让房里全是噪声。

### 2. 判据窄（18）

典型：

- `读到之前一律不写，网络抖动不会再丢进度`
- `**不要参考任何自评**——写手自己给了 84/83/82`
- `断言必须变红`
- `**B. 必须真点击（isTrusted 校验严的站）**`
- `想要高 reach 必须**把球接齐**`
- `> 不许出现「低调处理」这种套话超过五次`
- `再往下的就别问了`
- `所以别真的不给`
- `之前不许有自动排班/自动判决）`
- `挪法只有一种靠谱的：把目录搬到 E 盘……`
- `也要先核对 mtime 和字节数再用`
- `得先补再接线`
- `输出写到日志，避免刷屏`
- `我会先在上海（dry-run）里跑命中率再开`

第二轮直接复跑 `gateSentence`，确认失败点：

| 输入 | 房间 | 结果 | 为什么 |
|---|---|---|---|
| `**id 别动**，改完发我按 id 回填` | executive | `[]` | `动` 是单字谓词，没进词表；`id` 也不算论元 → 凑不出两个角色 |
| `**不许两套并存**（H5）` | executive | `[]` | 只有约束词 + 一个论点，`executiveOne` 要求 subject/object/predicate 至少两角 |
| `今晚别撑太晚` | executive | `[]` | `今晚` 被当时间词排除，`撑` 未入词表 |
| `那里不能这么捏` | executive | `[]` | 全靠指代词，没有可识别对象 |
| `先看 §7 的现场再动手——判据只有一条：……` | procedural | `[]` | `先` 触发了，但 `动手` 后面的宾语没配进角色 |
| `但我还是会先复制一份再动` | procedural | `[]` | `先…再` 有，`动` 单字谓词未入表 |
| `先 VACUUM INTO 备份再 apply` | procedural | `[]` | 英文动作词没进词表 |
| `今天先把 nav-bridge 改单再动手，不动 shell/dsh。` | procedural | `✅ G2:order` | 两个英文/复合词都被识别，角色齐 → 过 |

→ 同一句型的成败只取决于「有没有两个机器认识的词」，不是句子本身有没有内容。

### 3. 投影漂移 / 自指污染（12）

`5 累是真的累 true` / `verb after「就」? ... Define PROC_ROUTINE ...` /
`末尾那句……换成了能力边界描述` / `` ...)` 写到了插件目录 | .NET API 按进程 cwd ... `` /
`12.（抚摸...）是不是有点喜欢上这种玩法了 — true.` / `` ：...先 child.kill() 再 taskkill /T...` good. `` /
`procedural: /每次|默认|顺序|先|再|步骤|流程|.../,` / `1 写进文档 §13.7 — true (...)` /
`/(每当|一遇到|遇到)(.{0,40}?)(?:就|便|则)(.{2,40})/` / `8 false? ...` /
`Procedural: mostly okay; ...` / `事件弹窗里的选项是通用的三句……和事件本身完全无关`

→ 这些是我们开发魂织时的对话被切进 `frag`，再按房间关键词投了影。
它们永远不该过门；问题在**源头**：写入时没区分「世界事实」和「对规则的讨论」。

## 二、这说明什么

1. **门不是太松，是太窄。** 45% 的真约束/真做法被拦，原因集中在两处：
   - `executiveOne` 要求 subject/object/predicate 至少两角；口语禁令常常只有一个对象。
   - 谓词表不收单字动词（动/改/删/停/撑/捏/给…）和英文动作词（apply/VACUUM/commit…）。
2. **自指污染是第二大队。** 讨论「房间怎么判」的句子本身被当成记忆，占了 30%。
   这类不该靠放宽判据救，应该靠写入侧标记。
3. **合法未成形 25% 是正常噪声。** 不应追求 0，门的作用之一就是拦掉它们。

## 三、建议的下一刀（按性价比）

1. **先改 `executiveOne` 的最小判据**（半天内可验）：
   - 约束词 + 一个可指认对象 → 允许 `approved`，`predicate` 可空；
   - 补单字动词表（动/改/删/开/关/停/撑/捏/给/问/看/做/走…）；
   - 英文动作词走 `tokenizer` 已有英文规则，不再过滤。
   验收：上面 6 条 `[]` 至少过 5 条，同时 `001` 到 `010` 的旧错法不回升。
2. **再处理自指污染**：`turn/end` 落 `frag` 时给「含 `gate|正则|regex|判据|false?|true.` 的助手分析块」打标，
   不进 `room_projection` 候选；不改原文，只加 `source_kind`。
3. **最后才动 procedural 的 `先…再` 角色要求**，等 1 的回归稳定后再放宽。

> 注：这三刀都不碰 vault、不删原文，只改判据与投影过滤。

## 四、实测结果（2026-11-29 13:57，已 apply）

第一刀只动 `executiveOne`，按「约束词 + 一个可指认对象」放行；同时补了单字/多字谓词
（`捏 撑 碰 摸 留 占 抢 接 给 有`）、英文对象锚点、标题行与句中「吗/呢」的 G0/G3 过滤。

| 指标 | 改前 | 改后 | 变化 |
|---|---|---|---|
| `G2:shape_missing` 总数 | 1,719 | **889** | −830（−48%） |
| executive shape_missing | 984 | **156** | −828（−84%） |
| executive approved | 2,629 | **3,393** | +764 |
| prop_claim 总行数 | 5,681 | 5,772 | +91 |

回归：`test-claims` 25/25（新增 5 条口语约束 + 3 条防误放行）；
`test-recall-bridge` 5/5；`test-net-bridge` ALL PASS；`check.mjs` 136/136。

抽查 20 条新 approved 的 executive 约束：约 8 成是真约束/真规则，噪声主要是
「引述别人的禁令」「叙述里带必须」和亲密场景里的「别…」；没有出现疑问句重新混进来。
procedural / spatial 的 `shape_missing` 没动（436 / 220），留给下一刀。

## 五、实测结果（2026-11-29 14:06，已 apply）

第二刀动 procedural + spatial，先各抽 50 / 40 条人工读，再决定放宽哪里。

### 5.1 抽样分类

**procedural（50 条）**

| 类型 | 占比 | 例子 |
|---|---|---|
| 真规则被漏判 | ~55% | 「先改掉再压缩」「得先补再接线」「每次读写文件夹就重新接上」 |
| 自指/审计日志/测试回显 | ~35% | 「…actionSpan 动作 not in list…」「- approve `每次备份之前先看…` (but gate maybe…)」 |
| 纯议论/建议，不该成命题 | ~10% | 「先播一小段再跳，比傻等可靠」里的比喻式建议 |

失败原因只有两类：
1. `PROC_ACTION` 动词面太窄（压缩/核对/重试/拼接/播/跳 全漏）；
2. 动作段写死 `{2,40}`，「再跑」「再压」这种单字动作直接匹配不上。

**spatial（40 条）**

| 类型 | 占比 | 处理 |
|---|---|---|
| 临时汇报「已写进文件/库/记忆」 | ~80% | **不放宽**：这是工作日志，不是空间事实 |
| 真路径/位置事实 | ~10% | 盘符路径 `E:\...` 补进 `PLACE_RE` |
| 指示句（「输出写到 …」） | ~10% | 留在 executive/procedural，不强行塞空间房 |

### 5.2 改动

- `core/tree/claims.mjs`
  - 新增 `PROC_VERB_HEAD`（压缩/核对/校验/重试/重载/拼接/打包/渲染/交付/回滚…），并让
    `isPredicateTerm()` 认「动词头 + 后续」的双字词（接线、重载、压缩）。
  - `G2:order` 改为 `(先|首先)…(再|然后|接着|最后|之后)…`，动作段放宽到 `{1,40}`。
  - `spatialOne` 先抓盘符路径再切小句，避免 `E:\Bak` 在冒号处被截成 `E`；
    `PLACE_RE` 增加盘符路径。
  - `META` 增加 `G2:xxx / gate_status / gate_rule / approved / rejected / shape_missing /
    脚手架 / 末尾那句`，把自指审计句挡在 G3。

### 5.3 结果

| 指标 | 改前 | 改后 | 变化 |
|---|---|---|---|
| `G2:shape_missing` 总数 | 889 | **748** | −141（−16%） |
| procedural shape_missing | 436 | **284** | −152 |
| spatial shape_missing | 220 | **214** | −6 |
| executive shape_missing | 156 | 173 | +17（META 收紧，属正常回流） |
| procedural approved | 167 | **287** | +120 |
| spatial approved | 84 | 82 | −2（META 挡掉两条日志） |
| approved 总数 | 4,204 | **4,246** | +42 |

回归：`test-claims` 29/29（新增 4 条程序房）；`test-recall-bridge` 5/5；
`test-net-bridge` ALL PASS；`test-scene-cards` 8/8；`test-keywords` ALL PASS；
`check.mjs` 136/136，O* 11/11。

抽查 30 条新 approved procedural：约 8 成是真流程规则；噪声仍是「引述规则/测试回显」，
已由新增 META 再挡一层。

### 5.4 结论

- procedural 这一刀值得，剩下的 284 里已经混着大量「本来就不该成命题」的日志句，
  继续放宽会开始伤准，**先停**。
- spatial 只补了盘符路径，**不再放宽**：剩下 214 条约八成是「已写进 X」的临时汇报。
  把「想不起来但知道它在」当设计，不把这类日志硬做成空间记忆。

## 六、写入侧自指标记（2026-11-29 14:12，已 apply）

第三刀按抽样建议动写入侧，不再放宽判据。

### 6.1 改动

- `core/tree/schema.mjs`：`TREE_SCHEMA_VERSION` 4→5，`frag` 增 `source_kind TEXT`；
  老库用 `PRAGMA table_info` 检测后 `ALTER TABLE` 补列。
- `core/tree/ingest.mjs`
  - `sourceKindOf(role, text)`：只对 assistant 文本判，命中判定词才标 `assistant_meta`；
    用户消息、`entry`（记忆条目）永不标。
  - `sourceKindOfFrag(row)` / `isSelfMetaFrag(row)`：列里有标记用列，旧数据现算。
  - `ingestTurn` 写入 `source_kind`；`buildTurnRecord` 切 frag 时直接带上。
- `tools/build-tree.mjs`：全量重建同样写 `source_kind`。
- `tools/hunxi-project.mjs`：投影前跳过 `assistant_meta` frag，并把旧库缺的标记补写回去；
  摘要行打印「跳过自指块 N 条」。
- `scripts/test-source-kind.mjs`：11 条回归（判定口径 / 老库补列 / ingestTurn 写入）。

判定词：`gate / gate_status / gate_rule / shape_missing / G2:* / PROC_* / actionSpan /
criterion? / false positive / approved / rejected / room_projection / prop_claim / prop-v3 /
procedural / executive / salient / spatial / projection / trigger / 判据 / 脚手架 / 过审 /
误判 / 误报 / 漏报 / 抽样 / 回归测试 / test-claims / meta/critique`。

### 6.2 结果

| 指标 | 改前 | 改后 | 变化 |
|---|---|---|---|
| assistant_meta frag | 0 | **1,858** | 新标记（占 frag 5.7%） |
| room_projection 行 | 5,452 | **5,055** | −397 |
| `G2:shape_missing` 总数 | 748 | **613** | −135 |
| executive shape_missing | 173 | 180 | +7 |
| procedural shape_missing | 284 | **213** | −71 |
| salient shape_missing | 77 | **70** | −7 |
| spatial shape_missing | 214 | **150** | −64 |
| approved 总数 | 4,246 | **4,155** | −91 |

投影里残留的 15 条命中词句全部来自 `user`（9）和 `entry`（6）——用户原话和已存记忆本来就该保留。

### 6.3 结论

- 自指标记是**去重**而不是丢信息：助手复述的规则被挡掉，但伊纳原话的那条 frag 还在。
- approved 总数略降（−91）是预期：之前靠助手复述句过审的条目，现在只剩用户原话那一条。
- 剩下 613 条 `shape_missing` 是真正的「合法未成形 + 判据窄」，不再混着自指噪声，后续统计才有意义。
- 宿主需重启一次才会加载新的 `ingest.mjs`；重启前的旧会话仍按旧逻辑落 frag。
