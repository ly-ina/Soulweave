## 0.15.10 — 2026-12-18

**聊天模式回退为不开放任何工具（恢复 0.15.7 行为）。**

- 撤销 0.15.8 的 `soul_recall` 只读例外：`mode.mjs` / `guard.mjs` / `mode.test.mjs` 回退到 0.15.7，聊天模式工具面为 0，提示恢复「当前会话没有可用工具」。
- 保留 0.15.9 的提示注入节奏（仅新会话首轮 / 压缩后首轮）。
- 原因：聊天模式工具集从 0 改成 1 后，此前热过的 0 工具缓存前缀无法复用；DeepSeek 上游目前只支持 `tool_addition`，撤销该例外以恢复旧版工具面与缓存路径。
# Changelog

## 0.15.9 — 2026-12-18

**聊天模式提示改为新会话首轮 / 压缩后首轮注入一次，不再每轮重复。**

- `createChatPreStep` 按会话记账：同一会话只注入一次 `soulweave-chat` 提示；普通工作模式不计账、不注入。
- `session/event` 的 `compaction/end`（无 error）清掉该会话记账，下一轮重新注入一次。
- 回归：新增 prestep 用例覆盖同会话单次、压缩重置、新会话各自首轮；`check.mjs` 通过。
## 0.15.8 — 2026-12-18

**聊天模式只开放只读 `soul_recall`：想不起旧事时可以自己查，工作类工具仍全部隐藏。**

- `restrict({ allow: ['soul_recall'] })`；PTC / agent-local 残留统一用可逆 `setHosts` 收口，只暴露 `soul_recall`，其他任何工具都 fail closed。
- 聊天模式提示同步改为：仅 `soul_recall` 只读可用，需要确认记忆时主动调用；不再声称「没有可用工具」。
- 回归：`mode.test.mjs` / `guard.test.mjs` / `prestep.test.mjs` 12/12；`check.mjs` 160/160 + O* 11/11。

## 0.15.7 — 2026-12-15

**state 去重三处修正：真发后再记账、key 跟最终可见正文对齐、状态文件原子写。**

- 现场：小小汐审查 0.15.6 发现三处问题——① `statePlan.send` 还没生成消息就清标记/写哈希，legacy 或消息被预算裁掉时会丢补发；② `key` 用未截断的二次构造，和最终 token/200 字截断后的正文不一致；③ `reload-state.json` 直接覆盖写，半写会丢全部会话。
- 改：① 独立状态消息确认进了 `finalMessages` 才提交 `lastStateHash`；`stateReload` 改成按会话代次计数，等待期间新来的压缩不会被误清；legacy/被裁掉时留待下轮重试。② `composeSoulState` 的 `key` 直接从最终 `text` 去掉时间/星期前缀派生，截断到时钟中间也按可见前缀处理。③ 状态写回延后到最终结果确定后：同步重读最新状态只合并当前会话，同目录临时文件 `wx` 写入 + `rename` 原子替换；坏文件保留原样不覆盖。
- 回归：新增 `SP11b`（token/200 字截断下 key 对齐、legacy 不记哈希、多会话保留、无 `.tmp` 残留、坏文件不覆盖）；`check.mjs` 160/160 + O* 11/11 通过。

## 0.15.6 — 2026-12-15

**soul-state 正文没变就不再每轮重复注入。**

- 现场：`soul-state` 每 turn 首 step 都发，内容只有时间行在变；它一进历史就长期占上下文，加速压缩。
- 改：`composeSoulState` 额外给出不含时间行的 `key`；`planStateEmit` 拆成 `emit`（每轮门，trigger/recall 继续用）与 `send`（状态消息本身，同内容跳过）；压缩/重载仍强制补发。
- 存储：`reload-state.json` 的 per-session 状态多存 `lastStateHash`（不新增文件）。
- 回归：新增 `SP10b`，`SP11` 改为验证「未变不发 / 变了再发」；新增 `first.key === later.key` 断言。159/159 + O* 11/11 通过。

## 0.15.5 — 2026-12-07

**「记得」只剩一个内容词时不再整条不跑。**

- 现场：`q=好哦，小汐记得自己是怎么被调教成现在这样的吗？` → `words=调教`（「自己/怎么/记得」在停用词里，「现在/这样」没被切出来），`searchRememberSources` 的 `words.length < 2` 早退，`take=0 note=不满足兜底条件`。
- 改：早退条件放宽到 `words.length < 1`。弱命中配额已限死 1 条，不会泛滥。
- 回归：新增 `R11h`（单词查询不再早退 / 弱命中限一条）。158/158 + O* 11/11 通过。

## 0.15.4 — 2026-12-07

**「记得」检索词从最长 2 个扩到 4 个，并给弱命中定额。**

- 现场：`q=小汐记得之前看过什么猎奇的漫画？` 抽出 `words=看过|猎奇`——`漫画` 被长度排序挤出前二，兜底只能拿「看过」去撞。
- 改：`pickRememberWords` 默认 `max=4`。
- 配额（伊纳定的）：强命中（≥2 词）最多 2 条；有强命中时弱命中一条不收；一条强命中都没有才收 1 条弱命中，按 source 顺序。
- 回归：`R11g` 改成三段断言（双命中优先 / 弱命中限一条 / 零命中丢弃）。157/157 + O* 11/11 通过。

## 0.15.3 — 2026-12-07

**「记得」兜底不再因为只命中一个关键词就整条丢弃；双命中优先、单命中垫后。**

- 背景：`soul.log` 近 2 万行里 `recall-miss reason=empty` 187 次——`remember-fallback` 原先要求片段里两个 seed 词都出现，换个说法/少一个词就整条不收。
- 试过并弃用：`kw_expand` 共现扩展（实测扩出 `xayahentai.com`、`"stableSent"`、`index.php` 这类噪声，且 `expandTerms` 的语境过滤在兜底链上拿不到）。
- 落定：`searchRememberSources` 改为收集所有 `seedHits>=1` 的片段，`seedHits>=2` 排全部弱命中之前；0 命中仍然丢弃。
- 回归：`check.mjs` 新增 `R11g`（双命中优先 / 单命中兜底 / 零命中丢弃）。157/157 + O* 11/11 通过。

## 0.15.2 — 2026-12-07

**修复 dsh-tools 新 JSON Schema 校验拒绝 `type` 数组，导致整个插件 apply 在注册工具时抛错、魂织静默消失。**

- 根因：`soul_remember` 的 result schema 里 `validFrom` / `validUntil` 用了 `type: ['number', 'null']`；宿主 `@deepseek-ai/dsh-tools` 的 `assertSupportedJsonSchema` 只接受单类型字符串，注册工具时抛 `JsonSchemaError`，cordis 回滚整个 fiber——prestep、面板路由、所有 `soul_*` 工具一起消失。`soul.log` 停在 `on-prestep` 之后，表现是插件「静默死亡」。
- 修复：改为 `type: 'number'`。两个字段本来就可省，返回 null 时按可选字段处理。
- 回归：`check.mjs` 新增 `S1`，递归扫描全部工具的 `parameters` / `result`，禁止任何 `type` 数组。156/156 + O* 11/11 通过。
- 现场：插件从 12-05 22:17 起静默 163 轮；12-07 18:49 修复后 `soul.log` 恢复写入。

## 0.15.1 — 2026-12-06

**摘要器补三个确定性过滤：旧式思考块、过程话、协作信封；旧摘要重压实验判定为负收益，未上线。**

- **旧式 `<thinking>` 块整块丢弃**：2026-12-06 之前的历史消息把思考内联在正文里，且经常跨 frag 断开。新增 `stripThinking`，完整块或断在结尾的块都清掉；重压脚本按 `seq` 把带 80 字重叠的 frag 拼回整条消息后再判断，避免从下一段中间捡出半句话（实测会把 `non-deterministic;` 当摘要）。
- **过程话不当摘要**：助手首句常是「我先读一下文件」「I'll start by reading…」。新增 `firstSubstantiveSentence`，按中文句末 / 换行 / 英文「句号+空白+大写」切句，跳过 `PROCESS_RE` 命中的过程句，取第一条有实质内容的句子；找不到就不硬凑。
- **协作信封剥掉**：多会话协作时用户消息形如 `Agent session-xxx sent a message: 正文`，`stripInjectedBlocks` 现在剥掉前缀，只留正文。
- **修 `dream-backfill-kw --ids-file` 的 ID 类型 bug**：原 `.map(Number)` 把 `session-…:tN` 变成 `NaN`，改为 `.map(String)`（摘要 ID 本来就是 TEXT）。

**旧摘要重压实验（已回滚，数据零改动）**

- 对象：8,449 条 `extractive-v1`；dry-run 可替换 6,752 条（不变 1,695，定位失败 2），摘要 <20 字占比 47.4%→6.2%，平均 32.4→53.5 字，含助手内容 1,523→7,387 条。
- 落库并重建 kw / summary_vec 后，两条真实召回路径同时下降：

| 口径（gold-50） | 旧摘要 | 全量重压 |
|---|---|---|
| 矩阵召回 Hit@1 | 24/50 | 20/50 |
| 矩阵召回 Hit@5 | 38/50 | 36/50 |
| bench-gold product R@5 | 0.880 | 0.840 |
| bench-gold product Hit@1 | 0.680 | 0.580 |
| bench-gold vector Hit@1 | 0.680 | 0.580 |

- 隔离实验：同一份旧文本仅重算向量，product Hit@1 0.680→0.640（向量逐条余弦 0.99，差异来自重算/批次的轻微数值漂移，50 条金标约合 2 条噪声）；其余下降来自助手句给相邻摘要增加了竞争词。
- 另试两版规则仍低于基线：仅重压 <20 字短摘要（product 0.820/0.620）；助手句与用户句必须有共同词才追加（product 0.840/0.640）。结论：**旧摘要保持原样**，0.15.x 的抽取规则只影响后续 ingest。重压脚本保留在 `scripts/reextract-summaries.mjs`，带 dry-run / 回滚文件，后续换更大金标集时可重测。
- 回滚方式：整库恢复到 `soul-memory.db.bak-reextract-2026-12-06T08-55-42-780Z`（501,141,504 B），`integrity_check=ok`，模型分布回到 v1 8,449 / v3 579 / v2 4 / entry 758，kw_link 76,730，summary_vec 9,224。
- 测试：`check.mjs` 155/155（新增 T1c：思考块丢弃 / 英文过程话跳过 / Agent 信封剥离）+ O* 11/11。

## 0.15.0 — 2026-12-06

**摘要层修四个确定性 bug：助手侧从没进过摘要，思考碎片被当正文入库。**

- **助手侧永远选不中**：`firstSentence(text)` 不传 `max` 时 `cutAtBoundary` 收到 `undefined`，直接返回 `"…"`；筛选条件 `firstSentence(m.text).length >= 8` 恒为 false。助手内容因此**从未**进过摘要。改为默认 `max = 130`。
- **短用户句提前 return**：旧规则「用户原文 ≤40 字就原样返回」让 7,273 条真实短摘要里有 6,853 条明明带着 assistant 片段、其中 3,294 条 assistant 内容 ≥200 字，却一个字都没进摘要。现在短用户句保留原文，助手有实质句子就接成 `用户 → 助手`。
- **reasoning 被当正文切 frag**：`tree-ingest` 用 `textOfMessage` 拼接所有 content block，assistant 的思考块一起入库。实测一条 8 字用户消息配了 122k 字思考，被切成 334 条 frag。改为只收 `type === 'text'` 的正文块，与 `records.mjs` 的「只认正文」同一原则。
- **注入块内容没清掉**：`stripNoise` 只删 `<system-reminder>` 标签，块里的指令正文会留下。新增 `stripInjectedBlocks` 整块清除；压缩检查点开头的消息不再当普通轮抽首句。

验证（同一份 540 MB 原文库 `soul.db`、同一切轮口径，用 HEAD 旧代码与新代码各建一份索引，ID 映射完全一致）：

| 口径 | 旧 | 新 |
|---|---|---|
| 可重建 turn 金标 n=24 · Hit@1 | 13/24 (0.542) | **16/24 (0.667)** |
| 可重建 turn 金标 n=24 · R@5 | 18/24 (0.750) | **20/24 (0.833)** |
| 摘要 <40 字占比（turn-only） | 82.3% | **42.9%** |
| 摘要 40–199 字条数 | 1,645 | 5,297 |

- 24 条里 +3 条新命中、-1 条丢失（「写 soul.md 的格式要求是什么」从 rank2 掉出 top5，助手句稀释了关键词），净 +2。
- 92 条全量金标里 68 条是 `memprobe:` 显式记忆，原文库重建不含它们，所以只对 24 条 turn 金标做同源 A/B；线上索引**未重建**，本版只影响后续 ingest。
- 测试：`check.mjs` 154/154 + O* 11/11；`tools/check-layers.mjs` PASS（68 文件）。

## 0.14.4 — 2026-12-06

**矩阵召回深度下限：候选池不再跟输出条数一起缩。**

- 病根：`searchMatrixRecall` 把候选池写成 `max(limit*8, 24)`。prestep 只请求 3 条时池只有 24 条，覆盖门一筛就所剩无几；输出条数决定了召回深度，这是接口语义混淆，不是相关性调参。
- 主路径与切句兜底的 `searchSummaries` 候选池统一抬到 `max(limit*8, 160)`。160 是深度下限，不是相关性阈值；任何条数下都至少看 160 条候选。
- 验证（gold-train-92，矩阵路径，纯词图无向量）：`limit=5` 时 R@5 **0.511 → 0.543**，Hit@1 维持 0.380；`limit=3` 与 `limit=20` 现在结果一致（此前 `limit=5` 空结果 16 条，`limit=20` 12 条）。耗时 19 → 29ms/次。
- 加深到 320 条不再变化（R@5 0.543，50ms/次），所以停在 160。
- 同轮实验记录（未采用）：原文级自证（`primary_frag_id` 里的原词共现）作为召回通道 R@5 只有 0.370；作为 base 重排信号只多 2 条 real 的 Hit@1，成本 18ms/次，不值得接生产。`frag_summary` 是多对多（一条 11 字摘要挂了 362 条 frag），不能当证据链。
- 测试：`check.mjs` 153/153 + O* 11/11；`scripts/test-recall-bridge.mjs` 9/9；`tools/check-layers.mjs` PASS（68 文件）。

## 0.14.3 — 2026-12-06

**长句召回兜底：整句种子一多，coverage 必然不过闸；切句后只按确定性证据收。**

- 病根：`searchMatrixRecall` 用「命中词 IDF 和 / 全部查询词 IDF 和」判 0.4。长句种子越多分母越大，正确摘要也过不了——recall-miss 320 条空结果里 320 条都是 `lowCoverage`。这是度量口径问题，不是阈值高低问题。
- 新增模块内 `segmentRecall`，只在原路径空结果时触发：剥掉 `<system-reminder>` 与 `【…】` 注入行 → 按中英文标点切 ≤3 段（每段 ≥3 字）→ 同一条摘要被 ≥2 个不同分句命中则收；只被 1 个分句命中时，要求该分句与摘要正文有 ≥6 字**连续公共子串**才收；其余丢弃。
- **全程只数证据：计数 + 字符串匹配，没有相似度分数、没有新阈值参数、没有权重调参。** 原路径有结果时一个字都不动，零回退。
- 验证：`scripts/test-recall-bridge.mjs` 6 → 9 项（正例走兜底、只收连续重合证据、分句撞不同摘要不拼成一条）；`check.mjs` 153/153 + O* 11/11；gold-train-92 产品口径 R@5 0.745 / Hit@1 0.489 / MRR 0.584，与 0.14.2 完全一致。
- 回放：recall-miss 去重去噪后 111 条有效查询；原路径空、切句后有结果的 28 条里，6 条多句交叉、18 条连续公共子串 ≥6 字。样本小且含「查询原句=摘要原文」的乐观偏差，只作方向证据。

## 0.14.2 — 2026-12-06

**memprobe 长条目分块向量：train-92 上 R@5 0.685 → 0.745。**

- 背景：把尺子从 gold-50 扩到 92 题（gold-train-92，已剔除 blind-30）后发现，68 条 memprobe 金标里 13 条全库向量排名在 100 名以外。根因不是排序参数：memprobe 平均 256 字、一条常塞好几件事，整条编码被无关段落稀释。
- 新增 `scripts/build-summary-chunks.mjs`：按句末/分号/①②③ 切成 60–180 字块，写 `summary_chunk`。758 条 → 1,406 块，13 秒。
- `retrieve.mjs` 新增 `searchChunkVectors`（同一 summary 取最高块分），块级作为第四路进 RRF，权重与向量路相同，不新增可调参数。
- 结果（train-92，同库同口径）：product R@5 **0.685 → 0.745**，semantic 组 **0.405 → 0.541**；Hit@1 维持 0.489（pin1 仍由整条向量 top1 决定）。gold-50 上 product R@5 **0.900 → 0.940**、Hit@1 0.680 不变。
- 失败实验已回退：把 pin1 的钉法改成「整条 + 块级两路证据的 RRF 第一名」，train-92 product Hit@1 0.489→0.402（real 组 0.690→0.381）。原因：块级只有 memprobe 一路，拿两票就抢第一，挤掉 real 组本来看对的 session 答案。块级证据的职责是「进候选」，不是「抢第一」，代码里留了注释。
- bench 口径修正：`pin1` 不再由脚本自拼 `[vector[0], ...rrf]`，直接取 `product`；旧算法保留为 `pin1Bench` 仅供历史对照。
- 新增 `bench/gold-train-92.jsonl`；`gold-blind-30.jsonl` 保持封存，调参期间不读。

## 0.14.1 — 2026-12-05

**检索排序修正：融合不再稀释向量 top1。**

- 根因：三路等权 RRF 的 R@5 0.900、Hit@1 只有 0.500——融合捞得多，却把向量已经排对的 top1 挤下去。21 道错题里没有一题是「搜不到」，全是「第一名不是答案」：用户原话、子代理通知、同主题另一条切片抢了第一。
- 修法：`searchSummariesHybrid` 改为 pin1——向量 top1 钉死，其余名次交给 RRF + BM25 补召回。同一张 gold-50、同一次运行：Hit@1 **0.500 → 0.680**，R@5 保持 0.900；产品口径（含 BM25 路）R@5 **0.880** / Hit@1 **0.680** / MRR **0.761**。
- bench 的查询向量改为与产品一致带 `RETRIEVAL_QUERY_INSTRUCTION`；此前 bench 低估了向量召回（Hit@1 0.580→0.680 是口径修正，不算模型提升，已在文档写明）。
- 新增 `product` / `pin1` 臂；`bench/README.md` 补「为什么之前不准」的根因与干净对照（RRF vs pin1）。
- 回归：`check.mjs` 153/153 + O* 11/11；`test-validity` 20/20、`test-mcp` 17/17。

## 0.14.0 — 2026-12-05

**记忆有了时间和取代语义。补的是「下个月才生效」「这条已被推翻」这类表达。**

- `memories` 新增 `valid_from` / `valid_until` / `superseded_by`。老库启动时幂等补列；读路径探到缺列会先做一次迁移，不会因为旧库少三列就整条降级。
- `soul_remember` 新增 `valid_from` / `valid_until` / `supersedes`：未生效、已过期、被取代的条目不再进召回。`supersedes` 写旧条 `superseded_by` + `memory_edge` 的 `supersedes` 边；原文与版本历史不动。
- builtin 检索口统一按「有效且未被取代」过滤：`search` / `listHeads` / `lessonHead` / `countResident` / `listPresent` / `listCorrectedLessons`。
- README「能自证」补召回基准：gold-50 整体 **R@5 0.820 / Hit@1 0.580 / MRR 0.678**（50 题，旧口径：未带检索指令；0.14.1 起统一带指令）；不再只给库规模。
- 新增 `bench/README.md`：完整基准口径、分题型（real / semantic / ambiguous）与各策略对照，并直说「中等偏上、Hit@1 是短板、g50 与纯向量同分」。
- 修复：MCP 入口补 IO / SQLite 驱动注册。0.13 把驱动注册交给宿主后，MCP 漏了这一步，表现是 initialize 正常、一写库就「无法创建 builtin 库」；新增 `scripts/test-mcp.mjs` 起真实 stdio 进程覆盖写入 / 时效过滤 / supersede 边，挂进 `check.mjs` V2。
- 回归：`scripts/test-validity.mjs` 20 项 + `scripts/test-mcp.mjs` 17 项（含老库缺列迁移、MCP 全链路）；`check.mjs` 153/153 + O* 11/11；`bench-recall` 10k 条 p95 0.11ms；`bench-gold` g50 整体复跑 0.820 / 0.580 / 0.678。

## 0.13.0 — 2026-12-05

**1.0 前的信任收尾 + 死代码清理。接口定型，版本停在 0.13：不再为收缩面做 breaking 改动。**

- 恢复演练：`scripts/test-restore.mjs` 用 `VACUUM INTO` 给真库拍快照，再把快照当恢复库验收（完整性 / 核心表行数 / 可写 / 重开）。真库 507 MB 实测通过。
- schema 版本门：`ensureTreeSchema` 读 `TREE_SCHEMA_VERSION`；高版本库拒绝写入并抛 `SOULWEAVE_SCHEMA_TOO_NEW`，不覆盖原版本号；旧库迁移留 `schema_migrated_from`。新增 `scripts/test-schema-version.mjs`。
- 删除已关闭方向死代码：`core/tree/grow.mjs`、`rooms.mjs`、`matrix.mjs`、`fact-key.mjs`（813 行，全仓无人 import）。结论留在 `docs/CLOSED-DIRECTIONS.md`。
- 修场景卡长问句命中：`core/recall.mjs` 里 `const queryText` 遮蔽函数参数，`wordsOf()` 只留 3 个最长词，关键概念被截掉；改为有原句用原句。`test-prestep-scene` / `test-scene-cards` 恢复全绿。
- 删除 root `panel.js` 旧副本（`apply.mjs` 用的是 `adapters/dsh/panel.js`）。
- 文档口径：主入口额外导出不再计划移除，但始终不承诺稳定性。

## 0.12.94 — 2026-12-03

**删掉 README 顶部的架构图。**

- 那张 `docs/architecture.png` 画的是旧流程（魂引 / 五源），与现在的实现已经对不上；留着比没有更误导。
- 图片文件一并删除，README 不再引用。

## 0.12.93 — 2026-12-03

**README 全面对账：数字、工具数、导出数、CI 矩阵都改成现状。**

- 自检 131 → 151，check badge 同步。
- 真库统计更新到 2026-12-03（frag 45 010 / summary 9 557 / 词 23 082 / 词边 77 328 / 记忆 775 / 记忆边 5 934）。
- 工具 14 → 15，补 `soul_open` / `soul_day`；`soul_recall` 表述从「五源」改为多源（记忆库·封存段·笔记·场景卡·规则原文·原文库）。
- SDK 导出 19 → 20，主入口 146 → 31（20 承诺 + 11 装配/默认导出）。
- CI 四格 → 五格（Windows / Ubuntu / macOS × Node 22 / 24）。


## 0.12.92 — 2026-12-03

**封存插件的常驻「档案目录」注入删掉（数据不动）。**

伊纳：「封存还占用了每轮的档案目录，是坏东西，可以不删，但占目录没必要，有 soul_recall。」

- `dsh-sealed-segments` 0.1.1：删除 B1（`renderArchiveIndex` / `formatIndexItem` / `sealedDay` /
  `MESSAGE_KIND` / `state.injections` / `maxIndexTokens` / `maxListedSegments` / `refreshTurns`）。
  `agent/pre-step` 现在只保留 B3 的一行封存建议；`archive_search` / `archive_open` 不变，封存原文一个字节没动。
- 该插件的 check.mjs 相应删掉 B1 断言，新增「首轮不注入目录 / 别的注入保留 / aborted 不注入 / reject 透传」，
  192/192 通过。
- soulweave `core/constants.mjs` 的注入分类 `archive` 从「封存目录」改为「封存建议」，kinds 只留 `archive-seal-hint`。

验证：`node check.mjs`（soulweave）151/151；`node check.mjs`（sealed-segments）192/192。

## 0.12.91 — 2026-12-03

**召回片段以命中词为中心，注入指令块不再冒充记忆。**

真事（t6915）：问「还记得亡国的女骑士吗」，兜底注入的却是一条原文句——开头是
`<system-reminder> The following workspace instructions are relevant...`。原文（frag）存的是整条消息，
harness 把工作区指令附在用户消息里，而 `searchSentences` 一直 `text.slice(0, 200)` 从头截，
于是把指令块当记忆递了出去。

- `core/text.mjs` 新增 `stripDirectives`（清 `<system-reminder>` 块，含未闭合）与 `focusSnippet`
  （先清指令，再以命中词为中心取窗；只剩指令块时返回空串，宁可不注入）。
- `core/search.mjs` 的 `snippetAround` 改为调用 `focusSnippet` —— 记忆库/原文库/情境检索同一条路。
- `core/tree/retrieve.mjs` 的 `searchSentences` 用 `focusSnippet` 生成片段，空片段直接丢弃。
- `check.mjs` 新增 `R11f`（命中词居中 / 指令块清除 / 空片段丢弃）。

验证：`node check.mjs` → 151/151；`node tools/check-layers.mjs` → PASS 72 文件；
真实库探针 `searchSentences('亡国的女骑士')` → 5 条全含命中词、`BAD_REMINDER=false`。

## 0.12.90 — 2026-12-03

**召回查询被上一轮的注入块污染**：纳问「小汐还记得纳说游戏被收录的事吗」，小汐还是手动调了 `soul_recall`。这次兜底确实跑了，但日志是：

```
recall-gate q=78 tail="…只能是你… 那小汐还记得纳说游戏被收录的事吗？"
remember-fallback q=【记忆·过去】2026-10-30 · 练胆子… words=记忆|过去 pre=1 take=2 ms=70
```

`q` 开头是**上一轮注入的【记忆·过去】块**，不是纳的问句；`pickRememberWords` 从块里抽到「记忆 / 过去」，捞回一条无关原文。

根因：`form=snapshot` 的注入消息（`soul-recall` / `soul-state` / `time-context` / meow 快照）被 events 兜底当成了「用户原话」。旧 `isSnapshotMessage` 只认 meow 那一种，其余全漏。

改法（结构性判据，不是加开关）：
- `core/budget.mjs` `lastUserTexts`：`source.form === 'snapshot'` 一律跳过——带这个字段的都不是人写的。
- `core/triggers.mjs` `pickUserTexts` / `pickTriggerText`：同一条判据，messages 路径也加上。

证据：`probe-prestep-game.mjs`（真配置真库，events 里先放一条 soul-recall 快照再放真问句）——查询 `q=17` 干净，`words=游戏|收录`，注入 `【记忆·过去】142122 · 之前写的游戏被收录了`，日志 `src=原文句:1 … take=1 ms=73`。`check.mjs` 150/150 + O* 11/11（新增 R11e：注入块不进召回查询）；`check-layers` PASS。

## 0.12.89 — 2026-12-03

**「记得」兜底真的接上了**：纳问「小汐还记得纳说开关没用是什么时候的事吗」，小汐还是自己调了 `soul_recall`——自动兜底没注入。查下来两个洞：

- **主链一命中就 return**（`prestep.mjs`）：矩阵召回命中了另一条泛记忆，兜底整段被跳过。可「记得」问的是具体某句话，主链命中不等于答得上。
- **兜底只查封存段/笔记**：今晚那句在**原文库**（soul-index）里，封存段 manifest 里根本没有；原文句也没查。

改成：`记得` 问句**一律**补查「原文句 / 原文库 / 封存段 / 笔记」四源（直接复用 `createRecallSources`，不另写检索），命中就排到主链最前面——注入只挑第一条。四源各最多 1 条，片段里至少命中 2 个词才收。

细节：
- **回音过滤**：原文库整条 user 消息都入库，第一版直接命中「压好啦，小汐还记得…」这句问题本身；片段里带「还记得/之前说」的候选在还有别的候选时丢掉。
- **优先 user 原话**：原文库同时收 assistant 的行，先挑 `role=user`；取前 5 条再挑 1，否则真正的原话排在第 3 位拿不到。
- `pickRememberWords` 从 adapter 移进 `core/remember-fallback.mjs`（可测），停用词补「小汐/蓝汐/伊纳/自己」——带上称呼会让封存段必须同时含名字，命中率掉一半。
- 日志改成一行能定位：`remember-fallback q=… words=开关|没用 pre=0 src=原文句:0,封存段:0,笔记:0,原文库:1 take=1 ms=760`。

证据：`probe-prestep-live.mjs`（真配置真库）注入 `【记忆·过去】216873`，正文正是「开关什么的最没用了，要么忘了要么误导」；日志 `src=原文库:1 take=1`。`check.mjs` 149/149 + O* 11/11（新增 R11d：主链命中也要补查、旧档排第一）；`test-remember-fallback` 7/7；`check-layers` PASS。

遗留：原文库走 python `query.py` 时约 760ms，宿主内 sqlite 直连会快得多；只在「记得」问句上付这笔钱。
## 0.12.88 — 2026-12-03

**`wordsOf` 中文整句切词修复**：以前只按空白切，中文问句会变成**一个词**，下游 `hitAll` 等于要求整句出现在正文里——`soul_recall` 的 ①记忆库 ②封存段 ③笔记 ⑤规则 ⑥场景卡 对自然中文查询**全部查空**（只有词图/原文库两路是好的）。

- `core/search.mjs`：已用空格分好的照旧；含中文的整句交给词图同一个分词器（`core/tree/terms.mjs`），去掉「记得/之前/上次/什么/怎么」等停用词，取最长的 3 个内容词。上限 3 是因为下游是 AND，词越多越难命中。
- 实测同一句「你还记得场景卡回填的事吗」：修前 `soul_recall` 头部是整句、①②③⑤⑥ 全 0；修后切成 `场景 回填`，头部即显示切词结果。
- 对「记得兜底」也是必需的（否则兜底永远命中不了）。
- 测试：`check.mjs` 148/148 + O* 11/11；`check-layers` PASS。

## 0.12.87 — 2026-12-03

**「记得」类问题补一段旧档兜底**：自动召回三路全空时，查封存段与笔记（这两处此前只有 `soul_recall` 工具会查）。

- 新增 `core/remember-fallback.mjs`（纯函数，检索器注入）：只有问句带「记得 / 之前说 / 上次说」这类词、且有效词 ≥2 时才走；封存段、笔记各最多取 1 条，片段里**两个词都要出现**才收——实测只命中一个词的往往是计划/代码文件里的 SQL，注进去是噪声。
- `adapters/dsh/prestep.mjs`：链路改成「场景卡 → 矩阵 → 旧记忆后端 → 记得兜底」；查询词用**词图同一个分词器**（`wordsOf` 只按空白切，中文整句会成一个词，兜底永远命中不了）；记 `remember-fallback` 日志（archive/notes/take/ms）。
- 真实数据观察：`lanxi/notes` 里 5 条「记得」类查询只有 1 条命中，且片段是计划文件里的 SQL——所以门槛保持严格，宁可少注入。
- 测试：`scripts/test-remember-fallback.mjs` 7/7；`check.mjs` 148/148 + O* 11/11；`check-layers` PASS（72 文件）。

## 0.12.86 — 2026-12-03

**修「小汐说完了，这一轮还要卡十几秒」**：`turn/end` 落库从 11.0 s 降到 ~30 ms。

- **根因**：`kw_pair_au` / `kw_pair_ad` 触发器里的 `DELETE FROM kw_pair WHERE n <= 0`、`kw_expand_au` / `kw_expand_ad` 里的同类删除，在 `n` 上没有索引，每次触发都是全表扫（kw_pair 63.7 万行 / kw_expand 65.1 万行）。一轮 ingest 触发几十次，累计 11 s。
- **修法**：加两条**partial index**（`kw_pair_n`、`kw_expand_n`，只索引 `n <= 0` 的行，实际近乎空表），查询计划从 `SCAN` 变 `SEARCH ... USING INDEX`。语义零改动，不动触发器。
- **实测**（真实库副本，`ingestTurn` 单轮）：修前 **11 048 ms**；只加索引后 **43.8 / 32.7 / 29.4 ms**（约 340×）。线上库已补索引，计划已确认走索引。
- **日志**：`adapters/dsh/tree-ingest.mjs` 的 `flush` 现在计量并 `warn` 超过 300 ms 的落库（带轮数与库路径）——这段是同步跑在 `session/event` 里的，它慢多久，「说完了」到「轮次结束」就隔多久。
- **测试**：`node check.mjs` 148/148，O* 11/11。

## 0.12.85 — 2026-12-03

命题门从运行时**彻底移除**（不是加开关）：代码里不再有任何 `prop_claim` / `room_projection` 读取。

- **A/B 结论**（gold-blind-30，同进程温态）：有门 top1 6/30、top3 6/30、top5 6/30、空结果 13；无门 top1 6/30、top3 **7/30**、top5 **7/30**、空结果 **11**；延迟 11.82ms vs 11.54ms（约 2.4%，噪声量级）。逐条对比：30 条里 top5 有 6 条不同，有门更好 0 条、更差 1 条。门既没提准确率也没省时间，只多一层误差。
- **`core/tree/recall-bridge.mjs`**：删除 `loadClaimsByFrag` / `roomsOfSummary` / `filterHitsByApproved` / approved 行缓存；`searchClaimRecall` 更名 `searchMatrixRecall`，条目不再输出 `room` / `verified`。词图召回 + 摘要正文种子覆盖（`coverage >= 0.4`）是唯一置信判定；时间窗偏好、`same_fact` 合并、`fact_edge` 1 跳邻居保持原样。
- **调用方同步**：`core/recall.mjs`、`core/recall-state.mjs`、`adapters/dsh/prestep.mjs`（`claimSearcher` → `matrixSearcher`）、`adapters/dsh/apply.mjs`（词网三路结果直接进下游）；诊断脚本 `diag-claim-recall-gold.mjs` 删除。
- **测试**：`scripts/test-recall-bridge.mjs` 重写为 6/6——故意不建 `prop_claim` 表，证明召回不依赖命题；覆盖摘要落地、项目加权、低覆盖不注入、`same_fact` 合并。
- **ingest 里的 ※校 捕捉同步停掉**（`adapters/dsh/tree-ingest.mjs`）：`captureTeach` / `captureUserCorrection` 原来每轮都往 `gate_teach` / `prop_claim` 写，门没了以后是纯死数据；运行时不再产生。
- **冗余代码一并删除**：`core/tree/claims.mjs`、`core/tree/teach.mjs`、`tools/hunxi-claims.mjs`、`tools/hunxi-project.mjs`、`tools/hunxi-teach.mjs`、`scripts/test-claims.mjs`、`scripts/test-teach.mjs`、`scripts/audit-brain-stability.mjs`、`scripts/audit-room-profile-accuracy.mjs`；`schema.mjs` 不再建 `gate_teach`；备选槽与召回展示里的 `room` 字段一并去掉。干净后 `check-layers` 71 个文件。
- 数据保留：`prop_claim` 5,333 行（approved 4,155）、`room_projection` 5,055 行**原样冻结**，作为历史证据，不写不读。

## 0.12.84 — 2026-12-03

时间窗下沉到摘要层；`same_fact` 合并进摘要去重；`phrase` 垃圾边清账。

- **时间窗在摘要层生效**（`core/tree/retrieve.mjs`）：`searchSummaries` 新增 `opts.window`，命中候选带 `inWindow`。窗内确实有摘要时整体提前，一条都没有就保持原排序退回全量——和场景卡、命题矩阵同一口径，仍是排序偏好不是硬过滤。
  - 以前 `searchClaimRecall` 先取 top24 再判窗，窗内条目排在 24 名之外就永远看不见。真库对照：`上个月 记忆 压缩` 旧路径 top24 窗内 17/24，新路径 24/24；`上个月 召回` 18/24 → 24/24；`昨天 场景卡` 窗内 0 条时两边一致（正确退回）。
  - 只在查询认得出时间说法时才走全量候选回表；真库实测 `9.39ms → 8.67ms`（同进程 20 次均值），没有可测退化。
- **`same_fact` 合并去重**（`core/tree/recall-bridge.mjs`）：新增纯函数 `mergeSameFact`；同一事实组只留正文最长的一条（信息更多），名次取组内最好的，带 `mergedSameFact: true`。去重后才切片，不白占名额。老库没有 `fact_edge` 表时静默跳过。
  - 真库验证：`魂织 热重载 配置`、`纳 等了我一小时`、`删除存档 27年18周` 的重复摘要各合并为一条。
- **`phrase` 垃圾边清账**（`scripts/clean-fact-edges.mjs`）：默认预览，`--apply` 先 `VACUUM INTO` 备份并核对行数再删。生产库 61 条 phrase 已删，`co_topic 132 / same_fact 21` 保留；备份 `soul-memory.db.bak-fact-edge-20261203111241`。
- 测试：`check.mjs` **148/148** + O* 11/11（新增 A3b 时间窗摘要层、A3c same_fact 合并）；`test-time-window.mjs` 28/28；`test-recall-bridge.mjs` 8/8。
- `docs/API.md` 用 `node tools/gen-api.mjs` 重新生成（497 导出），`--check` 通过；npm 已不在发布/检查链路上，验证一律直接跑 `node`。

## 0.12.83 — 2026-12-03

scene-miss 观测：空结果时记一行，只观测不改检索行为。

- `searchClaimRecall` 在空结果 / 查询无可检索词时追加 JSONL：query、seeds、候选数，以及被哪一段挡掉（命题门 / 空正文 / 无种子命中 / 覆盖不足）。
- 落库目录旁 `recall-miss.jsonl`；`SOULWEAVE_MISS_LOG=0` 关闭；写失败静默，不影响召回。
- 默认开启；`check.mjs` 146/146、`test-recall-bridge.mjs` 8/8。

## 0.12.82 — 2026-12-02

词级物化共现 + 无 presence 时的候选回表裁剪。热点（`presence:false`）21.0 → 7.6ms。

- 新增 `kw_pair(a, b, w, n)`：把 `kw_expand` 的 kw.id 对按 term 合并；真源仍是 `kw_link`，由 `kw_expand` 触发器联动维护，`rebuildExpand` 可全量重建。查询不再 join `kw` 回表分组。
- `expandTerms` 词级路径：无 `sceneOf` 时直接扫 `kw_pair`，`expandTerms('小汐')` 14.9 → 5.3ms；有 `sceneOf` 时仍走 kw.id 粒度，避免跨语境扩散。
- 无 presence / needText 时不再回表全部候选：按分数排序只取前 `limit × 8` 条，缺的再补。3500 条候选回表 10.5ms → limit 量级。
- 等价：合成库 T1c 三路（词级 / kw.id / 实时 join）逐项一致；真库 5 条查询 top-5 一致；`rebuild-kw-expand` 重建 4.1s、integrity ok。
- `kw_pair.n` 是共现对次数，不再是 distinct summary 数；打分只用 `w`。表坏了跑 `node scripts/rebuild-kw-expand.mjs --db=...`。

## 0.12.81 — 2026-12-02

检索链路三刀通用优化（不特判任何词）：热点 35.8 → 21.0ms。

- 候选摘要二段回填：排序只需要 id/sid/t，先走覆盖索引 `summary_rank(id, sid, t)`；正文等 top-N 再逐条取。3500 条候选回填实测 10.6 → 约 3ms。
- 链接聚合下沉 SQL：一条 `GROUP BY l.summary_id` 取代 JS 逐行 Map，hits 只对最终 top-N 再查；配合覆盖索引 `kw_link_cover(kw_id, summary_id, weight)`。7.4 → 约 3ms。
- `expandTerms` 打分整体下沉 SQL：新增 `kw_df(term, df)` 物化表（触发器跟 `kw.df` 走），`sqrt/ln` 在 SQL 里算，直接 `ORDER BY score DESC LIMIT topk`；老库/空表仍退回实时 join。`expandTerms('小汐')` 27.5 → 14.7ms。
- IN 批量回填语句按（库, 列集, 批长）缓存，省一轮 9 次 prepare。
- 实测（真库 20 次均值）：`38ms 还能再压吗 小汐 记忆` 35.8 → 21.0ms；`小汐 记忆 矩阵` 34.6 → 19.7ms；`小汐今天在干什么` 18.3ms；`那个备份只留三份的设置` 1.4–1.9ms。
- 等价：8 条真实查询新旧路径 top5 全等；`node check.mjs` 146/146；`PRAGMA integrity_check` = ok。
- 还没到 10ms：像「小汐」这种全枢纽查询仍被 10,327 条共现对拖住（扩展一步 14.7ms），下一步是词级物化或枢纽限流，不特判词。

## 0.12.80 — 2026-12-02

共现物化表 `kw_expand`：把 `expandTerms` 每次查询现算的两跳 join 提前算好。

- 新表 `kw_expand(a, b, w, n)`：a/b = `kw.id`（scene 天然带在 id 里），`WITHOUT ROWID` + `(a, w DESC)` 索引。存量实测 650,014 行 / 30.5MB，全量重建 1.75s，`PRAGMA integrity_check` = ok。
- 在线一致性由三个触发器维护（INSERT / UPDATE OF weight / DELETE，只碰同一摘要内的词对）；ingest 路径不用加钩子。
- `expandTerms`：表里有数据就走物化表，候选词 df 按 400 一批查；表空/老库自动退回实时 join。`opts.expandTable=false` 只给 check 做等价对照，不是用户配置开关。
- 新增 `scripts/rebuild-kw-expand.mjs`：建表 + 填存量 + 体检；`--stats` 只看不写。
- 实测真库：`expandTerms('小汐')` 61–76ms → 29ms；7 条真实查询的表路径与 join 路径 top5 完全一致。整条 `searchSummaries` 40.3 → 35.8ms——扩展开销已不是大头，剩下的在候选摘要回填与 presence 计算。
- 回归：`node check.mjs` 146/146（新增 T1c：触发器增删改后 w/n 正确、表查询与实时 join 逐项深等）。
- 说明：10ms 还差一步；下一刀按剖面拆候选回填和 presence 计算，不再动共现层。

## 0.12.79 — 2026-12-02

高频词不当扩散跳板 + 检索热点三处小优化。

- 问题（真账）：`小汐` 在 `kw_link` 有 3366 条，展开一跳 join 出 20493 行、聚成 10094 组，单这一步实测 80ms；整条 `searchSummaries('38ms 还能再压吗 小汐 记忆')` 是 137.9ms，不是之前记的 38ms。
- `expandTerms`：种子词的 df 超过 `N × maxDfRatio`（默认 0.2，与候选词同门槛）就不当扩散跳板——它跟谁都能共现，扩出来全是噪声。种子自己仍参与检索打分。全部种子都是枢纽时保底扩散最不枢纽的那个（否则「小汐」这类单词查询会整条落空，实测前五退化成泛泛提及）。
- `expandTerms`：去掉 `k1.term` 的 df 相关子查询（种子的 df 查一次即可）。
- `searchSummaries`：候选摘要回填由逐条点查改成 400 一批 `IN`（3000 条实测 20ms → 8ms）。
- `searchSummaries`：最近活跃 sid 按库路径缓存 30s（`ORDER BY t DESC LIMIT 1` 在 9476 条上 4ms，`summary.t` 无索引）。
- 实测：`38ms 还能再压吗 小汐 记忆` 137.9 → 40.3ms；`小汐 记忆 矩阵` 136.2 → 38.2ms；`那个备份只留三份的设置` 8.3 → 1.8ms。
- 回归：gold-50 逐臂 R@5/Hit@1/MRR 全等（金标问法里没有枢纽词，这一项只证明没退化）；新增 `T1b` 用合成库验证「有信息词时跳过、纯枢纽保底」；`node check.mjs` 145/145。
- 说明：要进 10ms 还得上物化共现表（`kw_expand`），这次没做。


## 0.12.78 — 2026-12-02

备份轮转：DB 快照只留最近 3 份。

- 问题（真账）：`~/.dsh/soulweave` 两天堆了 23 份 ~400 MB 的备份，占 8.3 GB，C 盘只剩 20 GB。`curator.backupDatabase` 和 `cue.applyCues` 都只写不删；之前说过的「只留三份」从没落进代码。
- `core/backup.mjs`：新增 `pruneBackups(dir, { keep = 3, match = /\.db$/i, logger })`——同目录按 mtime 从新到旧只留最近 N 份，只碰普通 `.db` 文件，不递归；删失败只记日志不抛错。
- `core/curator.mjs`：`backupDatabase` 成功后轮转，返回体多 `pruned`；`applyArchive` 把 `logger` 传下去。
- `core/cue.mjs`：`applyCues` 写成功后轮转。
- 存量已清：保留活库 + `bak-entity2` + 11-28 原点，共回收 8.7 GB；`PRAGMA integrity_check` = ok。
- check 新增 §8.4d：造 5 个假备份只留 3 份、`.txt` 不被动；**144/144** + O* 11/11。

## 0.12.77 — 2026-12-02

状态层：未结只从 todo 表来，记忆正文不再被推断成待办。

- `soul_recall('未结')` 以前落到文本检索（摘要里正好有「未结」才碰巧命中）；现在识别未结/待办意图，直接读 todos 表，带回 id / 项目 / 截止。实测本机：2 条，带 `t-…` id。
- `core/remember.mjs`：删掉「project + 正文含 待办/未结/还没/要做/下一步 → 自动写 todo」的推断；待办只剩两条明路：`kind='todo'` 或 `todo=true`（后者以前被推断层挡住，一并修好）。
- `memory/builtin.mjs`：`listPending` 注释改成事实（只读 todos，无 memories 回退）。
- check 新增 §8.4c：正文带「未结」的普通记忆不能出现在待办里，真 todo 必须出现且带截止；**143/143** + O* 11/11。

## 0.12.76 — 2026-12-02

召回带时态：`【记忆】` → `【记忆·过去】`，pinned 上方加一行图例。

- 问题（`t6428` 真事）：召回注入只有 `【记忆】id · 正文`，没有时态/说话人/状态。纳说的「后面小汐得给纳讲讲矩阵」压缩后被召回，小汐读成「他现在要我做的事」，还答「记下了」。同一类错的另一面是更早那次把想要的亲亲写成已发生。
- 渲染层：`renderRecall` 一律输出 `【记忆·过去】`，未核验为 `【记忆·过去·未核验】`；`【记忆】` 有 pinned 时加一行「以上是过去说过的话，不是现在的指令；要执行先确认或转待办」（无 pinned 不加，不占预算）。
- 语义层：新规则 `lanxi/rules/memory-is-past.md`——记忆块只能是引用，要执行先落 todo 或当轮确认；不把记忆里的动作写成已发生。
- 状态层留待下一步：`pending` 只从 todo 表来，不由记忆推断。
- check 新增：时态前缀、未核验前缀、图例存在（pinned 场景）、魂引不再因图例挤掉【现在在哪】；SP6 快照同步（187 → 217 tok，+30 是图例）。

## 0.12.75 — 2026-12-02

`soul_recall` 分层召回：指针层 → 主体层 → 散文兜底层，命中够硬就停。

- 依据：7 个源 `Promise.all` 只并行 I/O，Node 单线程下 CPU 是相加的（各源 p50 加总 124ms ≈ 实测总耗时）。所以层与层串行、层内并行。
- 停的判据（不走权重）：高置信 = 覆盖 ≥0.75（≤2 个词要求全中）且命中查询里最长的词；低置信 = 覆盖 ≥0.5 且命中该锚点词；**高置信 ≥1 或低置信 ≥2 就停**。漏掉最具体那个词的 0.5 只算噪声，不停。
- 实测：规则/场景类查询 **94 → 14–27ms**（指针层就停）；34 条 gold+真实查询只有 5 条早停，p50 仍约 95ms——多数查询主体层本来就答不上，没有可停的命中。
- gold 命中不变（hit3 7 / any 8）；check **142/142** + O* 11/11。§8.4 改为「高置信早停」契约，新增 §8.4b 单独验兜底层，另加 4 条停判据断言。

## 0.12.74 — 2026-12-02

`soul_recall` 提速：真正的延迟地板是 `createTokenizer()`，不是查询。

- 抽词缓存（`core/tree/terms.mjs`）：10 万词表每次重建实测 **85ms**；改按「词表路径 + mtime/size + extraWords」缓存，`learnTerms` 追加后 mtime 变会自动重建，另给 `clearTokenizerCache()`。
- 原文句 N 缓存（`core/tree/retrieve.mjs`）：`COUNT(*) FROM sent` 在 25 万句上 20ms，按库路径缓存 60s；内存库不缓存（测试会换内容）。
- 笔记正文缓存（`core/recall.mjs`）：每次检索重读 notes 下所有 md（25ms），改按 path+mtime+size 缓存，上限 400 份。
- 实测（gold-30 查询）：裸矩阵 p50 **85.1 → 21.8ms**；`soul_recall` 全源 p50 **124 → 94ms**。7 个源是 CPU 串行相加，`Promise.all` 只并行 I/O——这条测出来推翻了「深层源慢」的假设。
- 行为不变：gold 命中 hit3 7 / any 8，与改动前一致；check 141/141 + O* 11/11（新增词表缓存断言）。

## 0.12.73 — 2026-12-02

`fact_edge` 的第一个消费者：召回命中摘要后沿边取 1 跳邻居，只做补充上下文，不动排序。

- 先实测再动手：`bench-edge-expose`（gold-120、有向量排序）沿边扩展 Top5 **变化题数 0**——边由词重叠生成，能沿边到的本来就能用同样的词召回到，扩展不增召回。
- 所以消费者选「展示」而非「重排」：`core/tree/recall-bridge.mjs` 新增 `relatedByEdges`，只吃 `co_topic`/`same_fact`，`phrase`（寒暄语重复）丢弃；最多 3 条、不与命中重复、摘要截 80 字，老库无 `fact_edge` 表时静默返回空。
- 渲染带证据：`｜相关：共享词:魂织|热重载→…`；`soul_recall` 行、宿主注入块、`recall-state` 正文三处都拼；`matrix-hit` 日志加 `related=N`。
- 覆盖诚实记录：真库 214 条边 / 342 节点（9425 条摘要）；10 条真实查询只有「阶段衰退」燃起 1 条邻居——邻居是对的（同一次落地的记录）。
- 验证：`check.mjs` 141/141 + O* 11/11（新增 `relatedByEdges` 断言：phrase 不消费、`why` 原样带出、已在命中里排除、空 id、老库无表）。

## 0.12.72 — 2026-12-02

工具调用兜底：`soul_recall` 新增「⑦ 原文句」腿，直接查 25.6 万句原文（`sent_term` 倒排 + IDF），记得关键词就一定落到原话，不靠摘要改写。

- `core/tree/retrieve.mjs` 新增 `searchSentences`：按词打分、按 frag 去重、回填 `substr(frag.text, off, len)`，纯只读无向量；出现率 >20% 的词不参与打分。
- `core/recall.mjs` 把该腿放在**第一位**：工具预算 1200 字有限，先保「找得回来」。
- 实测：「之前去pixiv存的suica的图放到哪个文件夹了」直接命中原句「小汐还记得之前去pixiv存的suica的图被小汐放到哪个文件夹了吗」；「插件装上没反应」命中「不在 bundles 里的插件加了也不会有任何动静」。
- gold-blind-30 端到端：真问题 8 条 **8 条都能召回、7 条进前 3 行**（改前 0）；semantic 17 条仍 0（改题刻意只留 ≤1 个实词重叠，属无语义模型不可达，不是工具 bug）。
- 验证：`check.mjs` 141/141 + O* 11/11（O5 启用源更新为含 sent）；召回桥 8/8。

## 0.12.71 — 2026-12-02

命题门改三态：approved 开门，rejected 关门，没有命题 = 未核验（放行、标出来、排后）。以前把「没核验」和「判过不可信」一起拦掉，76% 的摘要永远召不回来。

- 根因复核：全量重跑投影也只能从 5055 句涨到 5700 句——不是没跑，是投影规则本身窄，覆盖不可能靠回填补齐。
- `core/tree/recall-bridge.mjs`：`loadApprovedByFrag` → `loadClaimsByFrag`（approved/rejected 两套房间集合）；`filterHitsByApproved` 与 `searchClaimRecall` 都按三态处理，未核验条目 `verified:false`、排序乘 0.6、`loc` 标 `未核验`。
- 标记一路带到注入与工具：`renderRecall` 输出 `【记忆·未核验】`，`soul_recall` 词网/记忆库行带「（未核验）」。
- 验证：`check.mjs` 141/141 + O* 11/11；`scripts/test-recall-bridge.mjs` 8/8（新增未核验召回/排序/关门用例）。
- gold-blind-30 端到端（不含宿主向量块）：真问题 8 条从 0 条进前 3 行提到 **6 条**；semantic 17 条仍 0（词图词面够不着），ambiguous 0/5。

## 0.12.70 — 2026-12-02

`soul_recall` 的「① 记忆库」并上魂汐矩阵层——以前它只查旧记忆后端，summary / prop_claim 这条树在工具里完全够不着。

- `core/recall.mjs`：`memoryBoth` 并行跑旧后端 + `searchClaimRecall`，矩阵命中排前、旧后端补位，按 id/loc 去重；矩阵失败只打日志、不影响旧路。
- 验证：`check.mjs` 141/141 + O* 11/11；真实工具调 `soul_recall("飞机杯 拖出")`，① 记忆库出现 3 条 `摘要/...` 命中（之前 0 条）。
- 顺带量到两个瓶颈（只读，不改）：gold-blind-30 上纯词图 top10 命中 10/30、top50 12/30；但 30 条里只有 6 条有 approved 命题覆盖，词图前十里只有 2 条过得了 approved 门。也就是说「找到了却被门拦掉」比「找不到」影响更大。

## 0.12.69 — 2026-12-02

矩阵命中不再只给一句摘要：摘要被截断时，把主片段的原文补在后面。

- `core/tree/recall-bridge.mjs` 新增 `originOfSummary`：取 `frag_summary` 的主片段（优先 `primary_frag_id`），按 `sid + seq±1` 取前后原文，拼成「纳：… / 汐：…」，截 160 字。
- 新增 `originAdds` 判据：原文确实补上摘要缺的内容（包含摘要且多 ≥4 字，或二元组重合度 25%–85%）才注入；摘要本就从同一句原文摘的、memprobe 这类原文与摘要无关的，一律不贴，避免白花预算。
- 注入侧 `core/recall-state.mjs` 把原文拼进 `【记忆】`，带原文时上限 220 字；`prestep` 的 `matrix-hit` 日志加 `origin=yes(n字)/no`。
- `soul_recall` 词网块同样带原文（`filterHitsByApproved` 补 origin，格式化截 80 字）。
- 验证：`check.mjs` 141/141 + O* 11/11；生产库只读实测「小汐 性格 演化」「记忆 原文 日记」等 5 组查询，截断摘要能带出完整原句，同句不再重复贴。

## 0.12.68 — 2026-12-02

矩阵召回基线拆开看：1/30 不是「检索坏了」，是两个已知上限叠在一起。

- `scripts/diag-claim-recall-gold.mjs` 改为双口径：摘要级（返回 id 严格等于 gold summary id）+ 子句级（返回项覆盖到的 frag 与 gold summary 的 frag 有交集）；并按 `type` 和「gold 摘要是否有 approved 命题覆盖」分层统计。
- 生产实测（只读）：`prop_claim` 5333 行，approved 4155、覆盖 3114/39749 个 frag（7.8%）、2233/9389 条 summary（23.8%）。
- gold-blind-30：gold id 30/30 都在 `summary` 表，不是旧格式；overall hit1 1/30、empty 20。分层后：covered 6 条中 1 命中、5 条空；uncovered 24 条全 0。
- 空的直接原因是 `searchClaimRecall` 的词面门槛 `coverage >= 0.4`（semantic 题造题时硬要求与 summary 实词重叠 ≤1），外加 approved 覆盖只有约四分之一。这条通道的语义题在当前无 embedding 架构下不可达，不应合并成单一命中率。

## 0.12.67 — 2026-12-02

亲密词表收窄：名字不再触发势能下降，日常的亲昵称呼也不再单独算。

- 旧词表里 `纳`、`小汐` 几乎每句都命中，`睡`、`梦`、`软`、`暖`、`抱`、`亲` 也全是日常词，结果正常对话也会把 momentum 一路压到 0.20；生产日志出现过 `0.60 -> 0.45 -> 0.30 -> 0.20` 连降三轮。
- `memory/scene.mjs` 拆成两张表：强信号（`涩涩`/`做爱`/`射`/`插`/`舔`/`裸`/`胸`/`穴`/`湿`/`喘` 等）单个即计数；弱信号（`爱你`/`想你`/`亲亲`/`抱抱`/`宝宝`/`心跳`/`脸红`/`乖乖`/`摸摸`/`揉揉`）必须同时出现两个不同词才算一次。
- 名字与 `睡`/`梦`/`软`/`暖`/`乖` 从词表移除。
- 测试：S1 覆盖「名字不算」「睡/梦 不算」「单个弱词不算」「强词计数」；`check.mjs` 141/141 + O* 11/11。

## 0.12.66 — 2026-12-02

场景卡锚点能直接落到原文，不用再猜路径。

- `memory/origin-anchor.mjs`：`vault/self/2026-11-11.md §19:36` → `{date,hh,mm}`，再翻成 frag 的查询时段（带时刻前后各留 3 / 6 分钟，时区默认 +8）；纯函数，不碰 DB。
- `soul_day` 新增 `anchor` 参数：给场景卡的「原文」行，一次返回该时段全部原文（默认最多 12 条，带 frag id），每条可再用 `frag` 参数单读。
- 生产实测：`soul_day({anchor:'vault/self/2026-11-11.md §19:36'})` → 11 条原文；按时间窗查询 0.035ms、全文 LIKE 扫 39,601 条 5.69ms，都在 10ms 内。慢的是找入口，不是库。
- 测试：新增 D2（锚点解析 / 时段边界 / 无时刻整天）；`check.mjs` 141/141 + O* 11/11。

## 0.12.65 — 2026-12-02

势能落盘修复：重启后不再从 0.60 重来。

- 生产实证：重启前 `momentum value=0.80->0.80 ms=58225 tools=18`，重启后第一轮 `0.60->0.60 ms=0 tools=0`——`observe()` 只改内存，`save()` 从没被调用，`momentum.json` 等于没写。
- `adapters/dsh/prestep.mjs`：每轮 `observe` 后 `momentumStore.save()`；失败只是不持久化，不影响注入。
- 测试：A2 增加「落盘值 = 当前势能」断言；`check.mjs` 140/140 + O* 11/11。

## 0.12.64 — 2026-12-02

两件收尾：命题矩阵也认时间窗；哑火能出报告。

- **时间窗扩到命题矩阵**（`core/tree/recall-bridge.mjs`）：`searchClaimRecall` 用 `parseTimeWindow(query)` 认「上个月 / 去年冬天 / 这个月」这类说法，按摘要 `t` 算 `inWindow`；纯函数 `preferInWindow` 决定「窗内有命中只留窗内，窗内一条都没有退回全量」。以前只有场景卡认时间窗，矩阵完全无视时间说法。
- 真库探针：`上个月 文件夹 加密` → `win=上个月(2026-11-01~2026-11-30) inwin=0/1 -> 退回全量`；显式宽窗 → `inwin=8/8` 且条目带 `inWindow=true`。
- **`scripts/recall-miss-report.mjs`**：读 `<stateDir>/recall-miss*.jsonl`（含轮转存档），输出总数 / 按天 / 按原因 / 高频查询词 / 最近 N 条；`--json` 出结构化结果。生产目录现在 0 条，脚本如实说「还没有哑火记录」，不编数据。
- `scripts/diag-claim-recall-gold.mjs`：补 `storage/node-sqlite.mjs` 装配（1.0 存储层拆分后漏了，之前一直报「记忆库打不开」）。
- 回归面：`bench/gold-blind-30.jsonl` 30 条里 0 条带时间说法，这批命中不受本次改动影响。
- 测试：新增 A3（窗内优先 / 空窗退回 / 无窗不动）；`check.mjs` 140/140 + O* 11/11。

## 0.12.63 — 2026-12-02

势能接线：写完了没通电的那一半，现在通了。

- `memory/scene.mjs` 新增 `momentumSignalsOf(events, {at,text})`：从会话事件现算「近 60s 工具耗时 / 调用数」+「最近一句的亲密强度」，与 scene 同口径（相邻 `tool/call` 间隔近似单次耗时，是估算不是真值）。
- `adapters/dsh/prestep.mjs`：每轮 `momentumStore.observe(sessionKey, signals)`，落 `<stateDir>/momentum.json`；`reload`（压缩后第一轮）作为 `compacted:true` 喂给 `nextMomentum` 做回弹。
- PPR 的 `alpha` 接到当前会话势能：工作态抬高 → 更保守；亲密态压低 → 更发散。
- 每轮写一行 `momentum value=a->b ms=… tools=… intimacy=…` 到 soul.log；失败只写 `momentum-warn`，绝不打断注入。
- 测试：新增 A2（工具密集 → 0.68；亲密句 → 0.53；alpha 与势能逐轮相等）；§8.11 改为「注入行 3 + 势能行 3」。`check.mjs` 139/139 + O* 11/11。

## 0.12.62 — 2026-12-01

`recall-miss` 按体积轮转（64KB ≈ 300 条），测试不再往生产目录写。

- 轮转：`recordRecallMiss` 写前看一眼文件大小，超过 `ROTATE_BYTES`（64KB）就改名成 `recall-miss.<ISO时间>.jsonl`，不删任何一条；报告侧读同目录所有 `recall-miss*.jsonl`。
- 污染修复：第一次跑 `check.mjs` 时，测试的 `stateDir` 落到了生产目录，往 `C:\Users\Lenovo\.dsh\soulweave\recall-miss.jsonl` 写了 3 行假记录（`recall-empty` / `recall-badrows` / `recall-cool`）。已清掉，并在 check 的基础 config 里显式 `stateDir: join(root, 'state-base')`；重跑后生产文件不存在。
- 顺带确认：生产 `autoRecall` 是开的——19:45 那轮 `matrix-hit n=1`，所以今天没有 miss 可记，不是没跑。
- 验证：`check.mjs` 138/138 + O* 11/11；跑完生产 `recall-miss.jsonl` 仍不存在。

## 0.12.61 — 2026-12-01

召回哑火要留证据：`recall-miss` 日志 + `<stateDir>/recall-miss.jsonl`。

- 为什么：只记命中的日志只能证明系统说过话，记不住它哑火的回合。命题层要从「本来该被想起、却没被想起」的时刻里长出来，没有这份语料就是凭空造。
- `core/recall-miss.mjs`（新）：`recordRecallMiss(stateDir, record)`，一行一个 JSON 追加，写盘失败只返回 null、绝不抛；走 `io.mjs` 单入口，不直连 `node:fs`。
- `adapters/dsh/prestep.mjs`：
  - 场景卡目录在、却一张都没对上时写 `scene-miss`（带查询、bigram 数、时间窗）——「卡没对上」和「卡目录没配」从此分得开。
  - 矩阵召回整轮没注入时写 `recall-miss` + JSONL：时间、session、turn、原查询（截 160）、查询词、原因（`empty` / `all-cooling` / `bad-rows`）。
- 测试：`check.mjs` 内新增断言（召回空 → 日志有 `recall-miss … reason=empty`，JSONL 的 kind/reason/terms/q 齐全）；138/138 + O* 11/11。
- 生产落点：`C:\Users\Lenovo\.dsh\soulweave\recall-miss.jsonl`。

## 0.12.60 — 2026-12-01

实体层整层删除。不留开关——关掉的开关就是明天的死代码。

- 起因：同一天里补了五道闸（拉丁名、单链接、日期、编号前缀、共享汉字），每道只堵一个形状，下一个洞立刻冒出来。伊纳一句「一个小功能 bug 好多好多」定案。
- 删除：`core/tree/entities.mjs`（整份）、`scripts/test-entities.mjs`、`scripts/build-entity-index.mjs`；`core/tree/recall-bridge.mjs` 不再做实体的匹配/注入/编号排序；`core/tree/ingest.mjs` 不再在入库后增量建索引。
- 数据保留：`entity` / `entity_alias` / `entity_link` 三张表和已建的 424 个实体原样躺在库里，不删不改，将来做命题层可以当零件翻出来；代码本身在 `3eef8c3` 之前的 git 历史里。
- 代价说清楚：名字不再救场。「上个月看的亡国的女骑士」现在 `n=0`（此前靠实体近似命中）。宁可诚实地说没想起来，也不猜一个名字塞进上下文。
- 验证：`check.mjs` 138/138 + O* 11/11；生产库回放四条查询无异常、无实体注入。
- 魂汐回忆的三条腿回到：原文库 / 场景卡 / 记忆矩阵。

## 0.12.59 — 2026-12-01

近似匹配再补两道闸：只共享数字的串不算名字，编号前缀不算同一本。

- 实证：19:34 那轮用户说「刚刚小汐不是提到了书引号，有自己工作吗？」实体层注入 `明书-2026-11-13`，证据 `26120119:3≈明书20261113(8/10)` —— 撞的是时钟行里的日期，共有的 8 个字符全是数字。
- `core/tree/entities.mjs`：新增 `sharedCjk()`，近似命中要求窗口与别名**至少共享 2 个汉字**；纯数字/编号串一律不做近似。
- 同文件：`kind === 'id'` 的别名子串命中要求**整段相等**，前后都不能紧接数字 —— `xaya869625` 不再把 `xaya86962` 一起带出来。
- 测试：`test-entities` 36→38（日期串近似、编号前缀各一条）；`check.mjs` 138/138 + O* 11/11。
- 生产库实查：时钟行 → `[]`；「刚刚小汐不是提到了书引号…」→ `[]`；「xaya869625 那本」→ 只中 `xaya-869625[id]`；「上个月看的亡国的女骑士」→ `亡国姬骑士[file]/near 4/5` 不变。

## 0.12.58 — 2026-12-01

查询清洗补漏 + 拉丁名禁近似：运行上下文不再冒充用户原话。

- 实证：19:29 那轮用户只说「真实对话注入，这个有点难测哦」，实体层却注入了 `realtime-clock-review`，证据 `realtimeclockattur≈realtimeclockreview(14/19)` —— 撞的是运行时时钟行 `Realtime clock at turn 6705…`，不是用户的话。
- `core/triggers.mjs`：`pickUserTexts` 的 **events 兜底**也过 `isHarnessContext` 闸。此前 messages 尾部只有 1 条真人消息、需要补第 2 条时，会从 events 里把运行上下文捡回来。
- `core/tree/entities.mjs`：近似匹配只对**含中日文的别名**开放；拉丁技术名（`realtime-clock-review`）只做精确别名。即使它有多条链接，`realtimeclockattur` 也不会再命中。
- 测试：`test-entities` 36/36；`test-prestep-scene` 增加 events 兜底断言；`check.mjs` 138/138 + O* 11/11。
- 端到端回放（`createPreStepHandler` + 真库 + 时钟行）：负例「真实对话注入，这个有点难测哦」→ `matrix-hit n=5 entity=no`；正例「上个月看的亡国的女骑士」→ `matrix-hit n=2 entity=yes note=矩阵命中 0 条·实体 亡国姬骑士`。

---

## 0.12.57 — 2026-12-01

实体层收紧：把「缝补」从能命中变成不乱命中。

- 线上实证过一次误命中：查「会不会重复建一样的东西」注入 `iirose-bridge-spec`（`step≈spec`）。根因是拉丁文件名的尾后缀别名（`spec`/`pec`/`iew`/`ion`）+ 单链接实体也开放近似。
- 抽取过滤：通用技术文档名（README/HANDOFF/INDEX/CHANGELOG…）不进实体；纯英文名要有辨识度（全大写或单词名直接跳过）；文件名必须从路径/空白/引号/反引号处开始，避免整句中文被当成 `.md`；占位符（`YYYYMMDD-xxx`）跳过；盘符粘连跳过；书名号里的反引号/`on` 引用串跳过；作者名加「像名字」闸（动词/代词/量词混入即弃）。
- 别名只对纯中日文名做尾后缀；带拉丁/数字/点号的（`清单.20261119.bak`）不做，通用文书尾词（交办单/回执单/清单…）也不做。
- 同源变体合并：同 kind、前缀或后缀包含、长度差 ≤3、共 ≥3 字 → 保留链接多的一个，另一个降为别名。
- 近似匹配只对 `entity_link ≥ 2` 的实体开放；单链接实体只做精确别名。
- 测试：`test-entities` 35/35（新增噪声闸/变体合并/近似门槛断言）；`check.mjs` 138/138 + O* 11/11；`test-prestep-scene` PASS。
- 现网重建：38 513 frag → **424 实体 / 510 别名 / 1 601 链接**（上一版 685 / 1 540 / 3 400）；别名指向多实体的从 120 条降到 **1** 条（`六小时`）。
- 验证：「会不会重复建一样的东西 step」→ 无命中；「xaya869625 那本」→ `xaya-869625[id]/alias`；「上个月看的亡国的女骑士」→ `亡国姬骑士[file]/near`。

---

## 0.12.56 — 2026-12-01

实体层：作品名/文件名不靠分词，随口说的名字也能命中。

- `core/tree/entities.mjs`（新）：从 frag 文本里按模式抽实体——书名号、文件名（剥日期/`读后感-`/站点编号前缀）、站点编号、作者名；生成别名（全名 + 尾部短名，编号不做短名）。查询侧两招：别名子串，以及 ≥4 字别名的滑窗近似（允许一个字之差，证据可打印，如 `亡国女骑士≈亡国姬骑士(4/5)`）。编号只做精确别名，避免「625」匹配一切数字。
- 为什么：实测 `kw` 表里没有「姬骑士」，分词只留「骑士」；`summary` 里含「姬骑士」的 0 条。矩阵不是没排上，是从来没被要求记住「这是什么」。
- `entity` / `entity_alias` / `entity_link` 三张表；`tree_meta.entity_index_upto` 记增量位置。
- `core/tree/ingest.mjs`：每次入库 COMMIT 之后增量索引新 frag（失败不影响入库）。
- `core/tree/recall-bridge.mjs`：实体命中的原文 frag 排在矩阵摘要之前；实体条目带实体名、日期、命中的别名/近似证据，以及文件路径这类指针。实体层出错只当没命中，不拖垮召回。
- `adapters/dsh/prestep.mjs`：新增 `matrix-hit` 日志（条数 / entity=yes|no / note / id）。
- `scripts/build-entity-index.mjs`：`--rebuild` 全量重建（增量默认）。现网：38 289 frag → 685 实体 / 1 540 别名 / 3 400 链接。
- 测试：新增 `scripts/test-entities.mjs`（25）；`check.mjs` 138/138 + O* 11/11。
- 已知边界：用户完全不提名字（「那个漫画」）时实体层管不了，要等命题层；近似匹配会撞名（两本「女骑士」），靠时间窗消歧。

---

## 0.12.55 — 2026-12-01

召回可见性 + 场景卡时间窗：浮出来的记忆能指回原文，问「上个月」能落到上个月。

- `core/time-window.mjs`（新）：把「上个月那阵子 / 去年冬天 / 上周 / 最近 3 天 / 2026年11月」这类说法换成可审的 `[from, to]` 日期区间；认不出返回 null，不猜。冬天按跨年算（12 月 + 次年 1、2 月）。
- `core/recall.mjs`：场景卡条目带 `anchor`（卡上的 `- 原文：`）并注入；`maxChars: 180`（默认 120 会切掉锚点或动作）；标题不再重复日期；时间窗**只改排序**——窗内优先，窗里一张卡都没有就退回全量并在 note 里写明；同一天多张卡时第二张起 id 用 `日期#2`，避免共用一个冷却键。
- `core/recall-state.mjs`：`pickRecallEntry` / `renderRecall` 支持条目自带 `maxChars`。
- `core/triggers.mjs`：`pickUserTexts` 跳过 harness 运行上下文（`Realtime clock at turn …` / `Current runtime context.`）——它曾是 role=user，吃掉 80 字查询预算里的 60 字。
- `core/time-window.mjs`：解析前先剥 ISO 时间戳，避免 `2026-12-01T11:02` 被当成「今天」顶掉「上个月」。
- `adapters/dsh/prestep.mjs`：新增 `scene-hit`（卡/anchor/命中词/长度）与 `scene-window`（窗口/窗内数/查询头）日志。
- 测试：新增 `scripts/test-time-window.mjs`（28）、`scripts/test-prestep-scene.mjs`（端到端）；`test-scene-cards` 扩到 31；`check.mjs` 138/138 + O* 11/11。

---

## 0.12.54 — 2026-11-29

召回反馈闭环第一步：**记账 + 一轮备选**，默认注入行为不变。

- `core/tree/schema.mjs`：新增 `recall_event` 表（at/session/turn/query_sha/query_terms/summary_id/rank/score/channel/injected）和两个索引；只记 id/排名/分数，不复制原文。
- `core/tree/feedback.mjs`：`recordRecallEvents()` 写记账，任何异常都吞掉、不影响对话。
- `core/tree/recall-candidates.mjs`：进程内单槽备选，top2..N 只活一轮（10 分钟 TTL），不写库、不进上下文。
- `adapters/dsh/prestep.mjs`：召回查询从 3 条扩到 20 条，只为填备选槽；注入仍由 `pickRecallEntry` 从最前面挑 1 条，原有预算/冷却/日志不变。
- 新增 MCP 工具 `soul_open`：不带参数列上一轮备选；带 `ids` 展开最多 5 条摘要并给 1–2 条 frag 原文指针。`core/tree/open-summary.mjs` 是只读读路径。
- check.mjs：工具数 15→16，R11 断言 20 条，新增 R40 覆盖记账与单槽。`138/138 PASS`；check-layers 66 文件 PASS；gen-api PASS。

## 0.12.53 — 2026-11-29

`sweep-fusion.mjs` 加 `--folds=N` 多分片协议：固定配置集，在 N 次随机 30/20 分片上估计均值±方差和相对向量基线的胜率。

20 次分片结果（seed 20261129）：
- 向量基线：R@5 0.810±0.070 / Hit@1 0.565±0.087。
- 普通融合的最高分：R@5 0.865（Δ+0.055，W/L 16/2），但 **Hit@1 掉到 0.49–0.51（Δ−0.06～−0.08）**——是「拿 top1 换 R@5」。
- 加 `pin1`（向量 top1 永远保第一位，词网只争 2–5 名）后：R@5 0.865±0.078 / Hit@1 0.580±0.084，ΔR +0.055、ΔH +0.015，W/L 16/2。**第一个两维都不掉的稳定候选。**
- 结论：词网适合做「辅助召回」，不适合参与榜首竞争；融合时把向量 top1 钉住，是这轮唯一稳定增益的形状。

## 0.12.52 — 2026-11-29

新增 `scripts/sweep-fusion.mjs`：词网 × 向量融合的多路扫描，一条命令跑 570 个配置；按 id 哈希做 dev/test 分层（30/20），只在 dev 选 top-N，再在 test 验一次，并逐题报 win/loss。

首轮结果（重要，是负结果）：
- dev：向量基线 R@5 0.767，最佳融合 0.833（+2 题，win 3 / loss 1），但 Hit@1 从 0.600 掉到 0.533–0.567。
- test：向量基线 R@5 0.900，top5 融合全部 0.900（0 涨 0 跌），Hit@1 0.550 → 0.500–0.550。
- 结论：dev 上的 +2 题没有在 test 复现；当前融合方式拿不到稳定增益。多路扫描在 50 题上很容易扫出假阳性，判定标准必须是跨分片稳定，不是某次最高。

## 0.12.51 — 2026-11-29

**更正 0.12.50 的结论：词网不是「没有补召回」，是「我上一轮没按补召回测」。** 伊纳指出：稀有词和精准锚点不只是冗余，甚至互斥——锚点是情景专属的组合，不代表其中每个词都稀有；把两者绑在一起会过滤掉很多不该过滤的东西。

- 把词网从「向量候选池里的稀有词加成」改成「独立召回通道」：不按 df 硬过滤（`minDf:1, maxDfRatio:1`），按查询词覆盖打分。
- 诊断（gold-50）：向量 top5 漏掉的 9 题里，词网 top20 能捞回 **7 题**；oracle 并集 R@5 = **0.96**（向量 0.82）。上一轮的 `anchorUnion` 只加到 0.08 分，低相似度 gold 根本浮不上来，测的是错的接法。
- 朴素 RRF 融合反而掉到 0.78–0.80（词网 top1 噪声压过向量），说明瓶颈在**融合精度**，不是词网没有召回。
- 按「多查询词共现」收紧词网通道后，最佳 `cw31`（向量 RRF 权重 3 : 词网 1，至少 2 个查询词共现）= R@5 0.840 / Hit@1 0.580 / MRR 0.686 / nDCG 0.725；向量 0.820/0.580/0.681/0.716。+1 题，方向为正但仍在噪声内，暂不进产品默认。
- 单靠向量 top1 相似度做门控无效：50 题 top1 sim 全部 ≥ 0.50，误召回时也「自信」。
- 保留结论：B/C 语义合并对 gold-50 零增益，`clusterExpand` 保持默认关。

## 0.12.50 — 2026-11-29

锚点通道裁定：**词网不是独立召回通道**。用 gold-50 把「稀有词加成」和「稀有词补召回」分开测，df × boost 扫了 20 个臂。

- 最佳锚点臂 a5b08：R@5 0.860 / Hit@1 0.600；现役 vg10 0.880 / 0.600；纯向量 0.820 / 0.580。对 vg10 未过「一项涨、另一项不掉」。
- 真正的补召回臂（向量 top50 ∪ 稀有词命中摘要）= 0.820 / 0.580，与纯向量完全相同；win 4 / loss 4，p=1。
- 诊断：31/50 题 gold 与 query 共享稀有词，其中 28 题本来就在向量 top5；top5 外的 6 题只救回 2 题。
- 语义合并 B/C 对 gold-50 零增益（graph 与 graphExpand 全等），只保留 A 档归一化。
- `clusterExpand` 默认改为关（显式 `true` 才开）；`build-term-clusters.mjs` 默认只落 A 档，`--tier=ab` 复现旧行为。
- 新增 bench 臂：`rareTerms` df 截断 × boost 扫描、`anchorUnion`、`fullVectorRank`、逐题配对符号检验（`report.compare`）。
- 局限：gold-50 的向量 R@5 已 0.82，且题目多为有词面重叠的真实提问，天花板太低；要判词网对「零词面重叠」的补召回，需另造改写题子集。

## 0.12.49 — 2026-11-29

下位词修正：伊纳裁定「CDP验证 ≠ 验证通过，验证范围很广，CDP 只是其中一种」。回头查发现 B 档（canonical 包含）确实把 `验证` 和 `验证通过`/`CDP验证` 并进了一个簇——包含关系不等于同义，短词是上位词。

- `scripts/build-term-clusters.mjs`：B 档加 `safeExtra` 闸——只放行「短词 + 虚词/量词/语气」或「短词里的字重复」，修饰语是实词（CDP、通过）一律不并。合并数 49 → 18；`验证` 簇现在只剩引号变体。
- 新增 `bench/term-merge-labels.jsonl`：伊纳逐对裁定的判决档（40 对），只增不删。
- 新增 `scripts/learn-merge-rules.mjs`：从裁定里归纳可判定规则并回放全部历史，误判即报。当前 3 条（反义语素/否定前缀/结果-方向补语），40 对回放 0 误判。
- 基准（gold-50）：graph **R@5 0.500 / Hit@1 0.320 / MRR 0.391**（收紧前是 0.500/0.340/0.406，差 1 条，噪声内）。按「准 > 覆盖」接受。


## 0.12.48 — 2026-11-29

噪声词簇第一版：**只并冗余，不并互补**。查询词的标点/形态变体一起当种子，词网再不用因为「同一个词被切成不同写法」漏召回。

- 新增 `kw_vec`（词级向量，只离线用）与 `term_cluster`（簇表，检索只读）两张表；`scripts/build-term-vectors.mjs` 给 df>=2 的 5340 个词建 bge 向量（本地，零 API 花费，36s）。
- 新增 `scripts/build-term-clusters.mjs`：向量只做候选，分三档 —— A 归一化同形（`"CDP`/`CDP"`/`["CDP`，合并 452 对）、B 中文形态变体（canonical 包含 + cos>=0.90，合并 49 对）、C 语义候选仅报告。
- 为什么不能只看向量：裸 cos>=0.90 会把反义词并一起 —— 左边/右边 0.954、上午/下午 0.932、三分之一/三分之二 0.919；英文短缩写在 bge 里退化（PowerShell × CDP = 1.0000）。C 档 41 对里混着这些，一律不自动并。
- `core/tree/retrieve.mjs`：`clusterExpand` 默认开启（同簇变体作种子，权重 ×0.7）；`clusterCap` 实验开关保留但默认关（实测无收益）。
- 基准（gold-50）：graph **R@5 0.460 → 0.500，Hit@1 0.300 → 0.340，MRR 0.365 → 0.406**；real 子集 R@5 0.367 → 0.400、Hit@1 0.200 → 0.267；连带 vg10 0.860/0.560 → 0.880/0.600。样本小，±1 条约 2 分，别当大跃迁。
- `check.mjs`：R19 断言同簇变体召回、关掉开关后不召回。


## 0.12.47 — 2026-11-29

词网查询词按 IDF 加权：查询里的 `小汐/今天` 这类高频词不再和 `矩阵/gate` 同权。只在「噪声里挑信号」，不加边、不改结构。

- `core/tree/retrieve.mjs`：`seedIdf` 默认开启（`seedIdf:false` 可回旧行为），种子词权重 = `log(1+N/df)`。
- `scripts/bench-gold.mjs`：graph 臂直接测新默认。
- 基准（gold-50，同一张图、同一批标签）：graph **R@5 0.440 → 0.460，Hit@1 0.220 → 0.300，MRR 0.310 → 0.365**；real 子集 R@5 0.333 → 0.367、Hit@1 0.133 → 0.200。
- 走过的弯路记一笔：试过「只按命中词做余弦归一」，R@5 塌到 0.200（把长摘要压得太狠），已撤，不留死代码。


## 0.12.46 — 2026-11-29

修矩阵刻度：`kw_link.weight` 之前只在写入那一刻按当时的 N / df 算一次，语料长大后从不更新。实测 50955 条边里 **99.8% 与当前公式不符**：早期写下的边被压到 0.86，新边是 9.0，排序实际变成了「按写入年代」。

- 新增 `core/tree/weights.mjs`：`kwWeight(tf, df, N)` 作为唯一公式，`kwWeightStats` 报偏差，`recalibrateKwWeights` 在事务里重算全表。
- `core/tree/ingest.mjs`：修剪掉 topk 之外的边之后，按最终 df 重算保留下来的边，不再把「修剪前」的刻度留在库里。
- 新增 `scripts/recalibrate-kw.mjs`：默认 dry-run，`--apply` 先 `VACUUM INTO` 备份再重算。
- `check.mjs` 新增 R18（旧刻度 → 重算 → 误差清零）。
- 真库已执行：备份 `soul-memory.bak-20261129070910.db`，复核 stale=0。
- 基准（gold-50）：重算前后 `graph` 整体 R@5 0.440（前 0.46，差 1 条，属噪声），**召回没有变好**——说明瓶颈不在刻度，在结构稀疏（每条 summary 平均 5.8 个词，63% 的词只出现一次）。


## 0.12.45 — 2026-11-29

修 CI：`docs/API.md` 导出统计过期（连续三次推送都挂在 `gen-api --check`）。

- 重新生成 `docs/API.md`。
- `package.json` 加 `npm run ci`：check-layers → check → gen-api --check → clean-install，推送前本地跑一遍，不再让 CI 当第一道检查。


## 0.12.44 — 2026-11-29

待办链路砍短：`soul_todo list` 自带截止与创建时间，新增 `show` / `remove`，两次调用内能看清一条待办的来龙去脉。

- `list` 每行加：截止时间（含过期/今天/还有 N 天）+ 创建时间。
- `show`：一条待办的完整字段 + 创建时间前后 ±3 分钟的原文 frag（角色、时间、正文），不用再翻库。
- `remove`：物理删除一条待办（测试样例、误记），回显被删正文。
- `memory/builtin.mjs` 新增 `removeTodo` / `todoEvidence`；check R17 覆盖读来源与删除。
- 同时修 memprobe：代码围栏里的 `※记/※办` 是示例，不再落库（这正是「交材料」假待办的来源）。


## 0.12.43 — 2026-11-29

加固：`※校` 只认「整条消息都是校准行」，正文里顺手写一行不再算校准。

- 新增 `isStandaloneTeachMessage`：除空行外每一行都必须以 `※校` 或 `/teach` 开头，超过 12 行整条拒绝。
- `captureTeach` 改为先过准入再解析；含机制解释词的整条跳过保留为双保险。
- 用户亲手打的 `※校` 也纳入捕捉（此前只收 assistant 正文）。
- 新增 5 条回归：独立一条收、正文夹一行不收、`/teach` 前缀可用、用户消息可用、多行校准可用。
- `test-teach` 31/31；`check.mjs` 136/136 + O* 11/11。


## 0.12.42 — 2026-11-29

修复：小汐讲解 `※校` 时，示例被自己当成真校准收进去了。

- `extractTeachLines`：跳过 ``` 代码围栏；只认行首（列表/引用前缀可）的 `※校`；带反引号的行不算；没有「原话」的行不算。
- `captureTeach`：正文命中 `输出即输入/gate_teach/被动捕获/记号/示例…` 时整段跳过；无锚点不再写 `invalid` 行。
- 真库清理：重启后 20 条自说自话的假校准（0 条改过判定），已清空；`unresolved` 0 条。
- `scripts/test-teach.mjs` 扩到 26/26；`check.mjs` 136/136 + O* 11/11。

## 0.12.41 — 2026-11-29

被动纠偏：用户不用学任何记号，自然说「不是/我是说」也能被收到。

- `core/tree/teach.mjs`：新增 `extractCorrection`（去引号再判、排除「是不是/要不是」）、`textCoverage`、`resolveCorrectionClaims`、`captureUserCorrection`。
  - 命中上一轮助手唯一命题 → 只标 `gate_status='unresolved'`（关门、等重判），**不替用户改判**；写 `gate_source='user_correction'`，队列 `needs_rejudge`。
  - 找不到/多条 → `queued`，不动任何判定。
- `adapters/dsh/tree-ingest.mjs`：`turn/end` 同时跑主动 `※校` 与被动纠偏。
- `replayTeaches` 扩到 `needs_rejudge`，`hunxi-claims --apply` 重建后 unresolved 也保住。
- `scripts/test-teach.mjs` 扩到 22/22；`check.mjs` 136/136 + O* 11/11。

## 0.12.40 — 2026-11-29

`※校` 输出即输入：把「这句该判哪个房间/过不过」从词表猜测变成可回流的校准。

- `core/tree/teach.mjs`（新）：解析 `※校 [房间] [通过|驳回] 「原话」`；只在 `prop_claim.evidence` 里找锚点。
  - 唯一命中 + 只带房间/状态 → 立即改 `room`/`gate_status`，写 `gate_source='teach'`、`adjudicated_at`。
  - 锚点找不到 / 命中多条 / 带角色改写 → 落 `gate_teach` 排队，不猜。
- `core/tree/schema.mjs`：`TREE_SCHEMA_VERSION=6`；新增 `gate_teach` 表，给 `prop_claim` 补 `gate_source`/`adjudicated_at`。
- `adapters/dsh/tree-ingest.mjs`：`turn/end` 落库后顺手捕捉助手正文里的 `※校`，fail-open。
- `core/tree/ingest.mjs`：`※校` 行进 `assistant_meta`，不参与投影。
- `tools/hunxi-teach.mjs`（新）：`--resolve` / `--apply <id> [--claim id]` / `--reject <id>` / `--replay`。
- `tools/hunxi-claims.mjs`：重建后自动 `replayTeaches`，人工裁决不会被 --apply 冲掉。
- `scripts/test-teach.mjs`（新）：16/16；全量 `check.mjs` 136/136 + O* 11/11，`test-claims` 29/29，`test-recall-bridge` 7/7，`test-presence` 5/5。

## 0.12.39 — 2026-11-29

在场权重：近期 + 最近活跃会话 + 当前项目，只影响「先想到谁」。

- `core/tree/retrieve.mjs`：`searchSummaries` 排序加 `presence`（默认 30 天半衰期、最近会话 +0.3、`projectTerms` +0.5）；`score` 仍是纯词图分，`presence` 单列，频次不参与对错。
- `core/tree/recall-bridge.mjs`：`searchClaimRecall` 接受 `opts.project`，摘要命中当前 workspace 名时质量 ×1.5；召回层显式 `presence:false`，避免和自身 age 归一化双重惩罚。
- `adapters/dsh/prestep.mjs`：每轮把 `projectName` 传给 claimSearcher。
- `scripts/test-presence.mjs`（新）：5/5；`test-recall-bridge` 扩到 7/7。
- 真库 smoke：`场景卡 召回` 中 soulweave 相关条目上移一位；`记忆 矩阵` 项目相关条目上移。加权保守，先观察。

## 0.12.38 — 2026-11-29

下游也过命题门：`soul_recall` 的词网块不再让「像」直接算「准」。

- `core/tree/recall-bridge.mjs`：导出 `filterHitsByApproved(db, hits, dbPath)`，复用 approved 行缓存与 summary→frag→room 判定；没有 approved 就直接空。
- `adapters/dsh/apply.mjs`：`wordnetRecall` 的 `searchSummaries` 候选先过门再注入；结果行显示 `[zone·room]`。
- `scripts/test-recall-bridge.mjs`：新增「词网候选也过 approved 门」，6/6。
- 真库 smoke（只读，同一检索 + 门函数；未经过 embed 判官）：`记忆 召回` 5→1、`文件夹 加密` 5→1、`日记 场景卡` 5→4、`gate 判据` 5→1。
- 回归：`check.mjs` 136/136，O* 11/11；net-bridge ALL PASS。
- 语义：词图负责「像不像」，命题矩阵负责「算不算数」；上游去自指噪声，下游只认 approved。

## 0.12.15 — 2026-11-28

矩阵审计第一项落地：summary 加主来源 frag，不再让文本搜索兼职定位。

- `core/tree/schema.mjs`：schema v4，`summary` 新增 `primary_frag_id` /
  `primary_method` / `primary_confidence`，老库启动时幂等补列。
- `core/tree/ingest.mjs`：
  - 新增 `pickPrimaryFrag()`，只用完全相等 / 原文前缀，不猜语义。
  - `buildTurnRecord()` 与 `buildEntryRecord()` 落主来源；
    `ingestTurn()` 写入三列。
- `tools/build-tree.mjs`：全量回填同步写主来源。
- `scripts/backfill-primary-frag.mjs`（新）：默认 dry-run，`--apply`
  先 VACUUM INTO 备份再回填；只动 primary_* 三列。
- 真库回填：8997/9019 有主来源；16 条 `※记` 拼接摘要标
  `landing_only`（落点型，不要求召回原文），6 条路径/图片元数据摘要暂留空；
  `PRAGMA integrity_check=ok`。
- 审计报告：`docs/AUDIT-MATRIX-2026-11-28.md`。

## 0.12.14 — 2026-11-28

回放消融首轮：把「词网有没有增量」从感觉变成数字，结果是**没有证明**。

- `scripts/bench-replay.mjs`：
  - 新增「区纯度」指标（top5 与查询同 zone 的比例），三种方法都一起量。
  - 新增 `C2 kw 图 + scene`，对齐产品 `wordnetRecall` 的真实路径（先 scenePicker 再检索）。
- `docs/BENCH-REPLAY-2026-11-28.md`（新）：weak / semantic / mixed 三张表。
  - weak：FTS 0.367 > 图 0.316（Recall@5）
  - semantic：向量 0.522，图和 FTS 都是 0（正例不共享词）
  - mixed：向量 0.333 > 图 0.236；RRF 融合只把 MRR 从 0.371 拉到 0.380
  - 结论：矩阵当前是语境层/补充召回，不是默认召回主路；不宣传「一键矩阵」。
- 下一步：扩 scene 覆盖（df≥5）、图扩展加 IDF 门槛、建 50 条真人判定 query 集。

## 0.12.13 — 2026-11-28

历史原文冷启动：把旧会话按 turn 切回词网，并用备份 + 幂等重跑补上安全闸。

- `tools/build-tree.mjs`：
  - `--apply` 写前自动 `VACUUM INTO` 备份（冷启动是全量重写，事务保不了误删）。
  - 重建 summary 前先删它的旧 frag，再删 `frag_summary`；重切后块数变少不会留下
    没人引用的孤儿片段。
  - 只取 `user/assistant`，tool 不进 frag，session summary 不二次切。
- `scripts/build-scenes.mjs`：同一 scene 由多个簇合并时去重，修
  `UNIQUE constraint failed: kw_scene.term, kw_scene.scene`。
- `check.mjs`：新增 R39（源库切 turn/frag、tool 排除、写前备份、重跑不产生孤儿）。
- 文档：README 补历史原文补图命令；`tools/build-tree.mjs` 的 `--db` 也认
  `SOULWEAVE_SOUL_INDEX_DB`。
- 真机回填：165 会话 / 8230 turn / 26944 frag / 35231 link；`summary_vec` 补齐到
  8985 条；语境中心重算 205 词。
- 现有测试：`check.mjs` 136/136、`check-layers` PASS、`gen-api --check` PASS。

## 0.12.12 — 2026-11-28

触发词条目接进词网：手写关键词真的长成 kw 节点。

- `core/tree/ingest.mjs`：新增 `buildEntryRecord`。和 `buildTurnRecord` 的区别是
  没有对话轮，frag 就是条目本身；关键词直接抬 tf（缺省 6），保证正文抽词切不出来
  的词也能进图；`topk` 随关键词数量放宽到至少 16。
- `adapters/dsh/net-bridge.mjs`（新）：`bridgeEntries(dbPath, entries)`。
  memory 层不许 import core（分层硬规矩），装配放在 adapters：落库成功的记忆/待办
  各补一条 `sid='memprobe'` 的 summary，重算 df 与权重。summary id 用
  `memprobe:<记忆/待办 id>`，重复消费同一事件只覆盖同一行，不翻倍。
- `memory/route.mjs`：`written.todos` 补上 `keywords`，桥接才能拿到待办手写词。
- `adapters/dsh/records.mjs` + `apply.mjs`：落库后调桥接；词网默认跟记忆库同库，
  `records.dbPath` 被单独改过时用 `netDbPath` 指回 `memoryDbPath`。桥接失败只吞掉，
  不打断记录本身。
- 测试：`scripts/test-net-bridge.mjs`（关键词成节点 / 待办也桥 / 重复幂等）；
  `check.mjs` 新增 R38。

- `scripts/backfill-net.mjs`（新）：把库里已有的 memories / todos 补进词网。
  默认 dry-run；`--apply` 写前先 `VACUUM INTO` 备份，靠 summary id 幂等可重跑。
  本机真实库已跑：746 记忆 + 9 待办 = 755 条，10.7 秒，0 失败。
- `memory/builtin.mjs`：导出 `parseKeywords`，回填脚本复用同一套分词，不再各写一份。

已知边界：`scene` 仍交给离线聚类（`scripts/build-scenes.mjs`）沉淀，低频词落在
`scene=''` 是设计；桥接只保证词进图，不保证新词立刻有语境中心。

## 0.12.11 — 2026-11-28

写入侧长出手：触发词行可以顺手带关键词。

- `core/keywords.mjs`（新）：`normalizeKeyword` 做 NFKC / 全半角 / 大小写 /
  常用繁简 / 包裹标点归一；`extractKeywordSuffix` 只认行尾
  `｜关键词：甲、乙` 或 `（关键词：甲, 乙）`，不误伤正文。
- `core/record-extract.mjs`：`TRIGGER_VERBS` 动词表数据化（kind / verb /
  trigger / handler），`TRIGGER_KINDS` 由它派生；额外 kind 可以直接从
  `triggers` 选项注册，解析层不再写死三种。触发词条目多带 `keywords`。
- `memory/route.mjs` + `memory/builtin.mjs`：写入前读一次
  `listKeywordVocabulary()`（从 `memories.keywords` / `todos.keywords` 长出来的
  归一化词表），命中已有写法就复用，没有才新建；`todos` 加 `keywords` 列
  （老库自动迁移）。
- `adapters/dsh/records.mjs`：records.jsonl 和落库都带上关键词。
- 实测：`※记：…… ｜ 关键词：重啟、DeepSeek` → 正文干净、关键词
  `重启` / `deepseek`；第二条用 `重启` / `记忆库` 写入会复用第一次的写法；
  `※办` 的关键词进 `todos.keywords`。check 134/134（新增 R37）、
  `scripts/test-keywords.mjs` 全过。

## 0.12.10 — 2026-11-28

正名：它不是树，是网。

- 用户可见文案「树检索」→「词网检索」：`soul_recall` 的结果块标题、工具 description、日志；
  结果里的 `sources.tree` / `active` 同步改成 `wordnet`。
- 本地标识 `treeRecall` / `treeRecaller` 一并改成 `wordnetRecall` / `wordnetRecaller`。
- 结构事实：`frag ↔ summary ↔ kw` 是多对多二部图，检索是一跳词扩散 + 多入口路径，
  `scene` 是词图上的语境分区；没有根、没有父子、没有唯一路径。
- 目录 `core/tree/`、`TREE_SCHEMA`、`tree-query`、`tree_meta` 暂留历史名，等 0.13 做完整重命名
  （带兼容转发），避免和写入协议改动混在一起。

## 0.12.9 — 2026-11-28

运行时 recall 接上树检索：`soul_recall` 最前面多一块「树检索 · 词图 + 语境」。

- `adapters/dsh/apply.mjs`：新增懒加载的树检索器——只读打开 `memoryDbPath`，
  调外部 `embedModule` 的 `createSceneJudge()` 拿 query 向量，`scenePicker` 判各词语境，
  再用 `searchSummaries` 在词图里检索；模型加载一次后进程内常驻。
  没有 `embedModule` / 库不存在 / 模块没导出 `createSceneJudge` 时静默跳过，原有三源不受影响。
- 外部模块 `embed.mjs` 追加 `createSceneJudge({ modelDir, cachePath }) -> { modelId, embed(text), close() }`，
  与 `createVectorRecall` 共用本地模型与向量缓存。
- `soul_recall` 结果新增 `sources.tree` / `active` 里的 `tree`；树块放在最前，整体仍压到
  `RECALL_MAX_CHARS`（1200 字）以内。带 zone/tags 的分区查询不跑树检索。
- 实测：`soul_recall("小小纳 卡住 重启")` 返回 3 条树命中，首条正是「掏出小小纳」那条，
  其余两条是重启语境；单次调用含模型加载约 0.7s。check 133/133、check-layers、gen-api 全绿。

## 0.12.8 — 2026-11-28

语境中心沉淀成表：检索端不再每次现算向量，重建不再靠簇大小碰运气保标签。

- `core/tree/schema.mjs`：新增 `kw_scene`（term/scene/n/dim/centroid/model/updated_at，
  主键 `(term, scene)`），`TREE_SCHEMA_VERSION` 2 → 3。
- `scripts/build-scenes.mjs`：聚类后把每个簇的归一化中心写进 `kw_scene`；
  重建时先按余弦把新簇匹配到旧中心（默认阈值 0.8，`--remap-min` 可调），
  匹配上的沿用旧 scene 名，匹配不上的取最小空闲 `cN`。
- `core/tree/retrieve.mjs` `sceneGroups`：优先读 `kw_scene`；老库/缺词才回退现算。
  同时明确 staging 规则：只要该词已有正常 scene，`scene=''` 不再被当成一个候选语境；
  全都未分簇时才回退成单组（`pickScenes` 返回 null，不限制）。
- 实测：全量重跑 177 词 / 12,346 link，`kw_scene` 393 行；labeled 14/14、96.2% vs 86.0%，
  blind 15/15、97.7% vs 75.0%。交换某词 c0/c3 中心后重跑，大簇正确沿用 c3 名，
  小簇沿用 c0——标签跟着语义走，不再跟着 k-means 下标走。

## 0.12.7 — 2026-11-28

语境判断接进检索端：向量只判断「这个词在这里是哪个意思」，图只在该语境里检索。

- `core/tree/retrieve.mjs`：
  - `expandTerms` 新增 `sceneOf`，扩散按 `k1.scene` 分组过滤——只过滤种子词不够，
    扩张词会把语境带偏（实测「复制/转达」压过「掏出/喉咙」）。
  - `searchSummaries` 新增 `scenePick`，link 查询同时按 `k.scene` 收窄。
  - 新增 `sceneGroups`（按词读 `summary_vec` 求各 scene 中心）、`pickScenes`
    （query 向量挑 1–2 个 scene，头两名差 < `minGain` 时都留）、`scenePicker`（惰性 + 缓存）。
- `tools/tree-query.mjs`：新增 `--scene` / `--embedder` / `--model` / `--maxScenes` / `--minGain`。
- `core/tier.mjs`：预算来源新增魂织自己的 `soulMaxTokens`，优先于 meow 的
  `injectBudgetChars`（profile 没引用 meow-memory 时不再误退兜底 600）。
- 实测（2026-11-28，blind 15 条）：语境判断 15/15，检索纯度 **97.7% vs 基线 75.9%**；
  labeled 14/14、96.2% vs 86.0%。典型单例「小小纳」基线 top5 有 4 条外包工作语境，
  限定 scene 后 5/5 全亲密。样本小、词是挑过的，不当作普适提纯器。
- 新增开发脚本（不进运行时）：`bench-replay` / `build-vectors` / `build-scenes` /
  `cluster-scenes` / `dump-scenes` / `probe-scene` / `test-scene-retrieve`。

## 0.12.6 — 2026-11-28

日视图：把某天的 summary 聚成 5–10 个事件，每段回指原文。

- `core/tree/dayview.mjs`（新）：`buildDayView` / `renderDayView` / `parseDayRange` 等纯函数。
  摘要按时间聚段；段太少时把最长段按条数二分（不伪造语义边界）；段太多时合并间隔最近的两段。
  每段带 frag id 指针；当天有原文却无摘要的时段单独列出，明确标「未覆盖」。
- `adapters/dsh/apply.mjs`：新增第 15 个工具 `soul_day`（只读 `soul-memory.db`）；
  参数 `date` / `tzOffsetMinutes` / `maxEvents`；传 `frag:<sid:seq:idx>` 直接展开那一条原文。
- `check.mjs`：D1 工具数 14 → 15，并给 `soul_day` 补 execute 参数。check **133/133**。
- 实测：2026-11-28 → 5 段 / 45 摘要 / 250 原文；`frag` 展开取回「午安小汐~」。
- `check-layers` / `gen-api --check` 全绿；API 导出总数 459 → 460。

## 0.12.5 — 2026-11-26

两个「第一眼」的缺口：新装看到空人格，DSH 设置面板认不出配置。

- `index.js`：新增 `export const Config`（DSH / cordis 约定），列出用户会改的 11 个原始键并给默认值；
  `default` 导出也带上。MCP / SDK 宿主不读这个导出，行为不变。
- `core/soul.mjs`：新增 `MINIMAL_SOUL` 最小人格骨架（身份 / 认知 / 禁令 / 反哺）。
- `core/config.mjs`：新增 `autoInitSoul`（默认 `true`）。
- `adapters/dsh/prestep.mjs`：没有任何 `soul.md` 时，把骨架写到 `soulPath` 并立即重读注入；
  **只写一次、绝不覆盖**，写失败只 warn 不中断本轮。
- `check.mjs` 新增 **R35 / R36**：骨架可解析、开关默认值、真落盘并注入本轮。check **133/133**。
- check-layers / gen-api --check 全绿；API 导出总数 458 → 459。

## 0.12.4 — 2026-11-26

记录捕获：一行里的多个触发词不再互相吞。

背景：`※办：明天交材料 ※记：别用裸文件名` 这种写法，以前只认行首第一个 `※办`，
`※记` 整段被吞进 todo 正文——记没录上，办的内容也脏了。

- `core/record-extract.mjs`：新增 `splitTriggers(line, triggers)`，按触发词出现位置切段；
  一行可以产出多条记录，每段各自做引文判定。`extractRecords` 改用它，空段按行去重上报。
- 切分规则：行首必须是触发词（允许前置空白 / 列表符）；之后的触发词前面要有空白才算分隔；
  `※记： ※办：B` 这种上一段为空的也能切出来并记进 `emptyLines`。
- `check.mjs` 新增 **R34**：一行三词、空段、行首非触发词、引用块、整段引文各一条断言。
- check **131/131**；check-layers / gen-api --check / clean-install 全绿。

## 0.12.3 — 2026-11-26

Context Momentum 参数放宽，压缩重置改成窗口夹取。

- `memory/momentum.mjs`：软区间 `0.50~0.85` → **`0.20~0.80`**；压缩不再固定归 `0.60`，改为夹进 `[0.40, 0.60]`——高于 0.6 压回 0.6，低于 0.4 抬回 0.4，落在中间保持。新增 `MOMENTUM_RESET_MIN / MOMENTUM_RESET_MAX`。
- `check.mjs` MO1：断言同步（0.5 亲密压到 0.35、0.2 托底、0.85 封顶到 0.8、压缩三条边界各一条）。
- check **130/130**；check-layers / gen-api --check 全绿。
- 只改状态机常量，仍未接入生产（接线是下一步）。

## 0.12.2 — 2026-11-26

第六路接注入：本轮已注入的记忆当种子，沿 L1 图 2 跳扩散，补一条联想（默认关、默认 dry-run）。

- `core/recall-state.mjs`：新增 `SOUL_ASSOC_KIND = 'soul-assoc'`。
- `core/config.mjs`：新增 `assocInjection`（默认 false）/ `assocDryRun`（默认 true）/ `assocBudgetTokens`（100，夹 40–240）/ `assocCooldownMinutes`（10，夹 0–1440）/ `assocLimit`（3，夹 1–5）。
- `adapters/dsh/prestep.mjs`：trigger / recall / when 三处注入成功时把记忆 id 收进 `assocSeeds`；when 之后跑 `associateByPPR`，2 跳内、去掉种子本身、按冷却过滤；每轮最多 1 条；dry-run 只写 `assoc-dry` 日志，真发写 `assoc`。PPR 失败静默降级，不挡本轮注入。
- check **130/130**（新增 A1：种子来自本轮注入 / dry-run 只记日志 / 真发 1 条 / 同轮不重复 / 默认关零调用）。
- 下一步：开 `assocInjection=true` + `assocDryRun=true` 实测注入率（目标 10%–50%），再决定是否真发。

## 0.12.1 — 2026-11-26

修 CI 红：`memory/graph.mjs` 违反依赖方向守卫（0.12.0 带着这条上去了，本地没拦住）。

- `memory/graph.mjs`：删掉 `node:fs` / `node:path` / `node:sqlite` 导入与 `openGraphDb`；DB 句柄改由调用方用 `storage/index.mjs` 的 `openDatabase()` 打开后传入。memory/ 层回到零 `node:` 依赖。
- `check.mjs` R23：扫描范围从「core/ 顶层」扩到 `core` / `memory` / `storage` 全递归，`node:sqlite` 只放行 `storage/driver.mjs`。这条本地早该拦住。
- check **129/129**；`check-layers` / `gen-api --check` / `clean-install` / `npm pack --dry-run` 四项全绿。
## 0.12.0 — 2026-11-26

L1 记忆图：PPR 扩散 + Context Momentum + 建边。第六路的算法层齐了（还没接进注入）。

- `memory/ppr.mjs`（新）：个人化 PageRank，**死守 2 跳**（BFS 跳数 > 2 的节点权重强制归零，不靠阻尼衰减）；枢纽惩罚 `deg > P95` 时乘 `1/log(deg)`；种子接受 Map / 数组 / 裸对象 / 单 id；边接受 `{from,to}` 和 `{a,b}` 两种形状。
- `memory/momentum.mjs`（新）：分会话势能状态机。工作（60s 内 >30s 且 ≥2 次）`+0.08`，亲密 `-0.15`，压低后转工作「覆写回拉」，压缩归 `0.60`，软区间 `0.50~0.85`。`createMomentumStore` 落 `state/momentum.json`，重载按 `lastAt` 回弹一次。
- `memory/graph.mjs`（新）：`same-scene`（when 的 tool/pathPattern/timeWindow 任一相等）+ `same-source`（同一会话，时间滑窗）建边；`maxDegree` 限流（默认 16），边表 `memory_edge(a,b,relation)`，a<b 归一化，hits/bad 留 §6 反馈口；`graphStats` 算连通分量。
- `memory/assoc.mjs`（新）：查询壳。给种子记忆沿图扩散 2 跳，只补召回、不替代相似度检索；裸 id 自动补 `memories#` 前缀。
- `tools/build-graph.mjs`（新）：默认 dry-run，`--apply` 写库；`--all` 把七层老表的 when 也收进来。
- 真实库实测：606 节点 / 5934 条 same-source 边 / 46 个分量 / 最大分量 **37.4%**（验收线 30%）；PPR 从一条种子扩散出 2 跳 33 个邻居，联想内容语义相关。
- check **129/129**（新增 P1 / MO1 / G1 / L1）。

## 0.11.4 — 2026-11-26

记忆侧接 scene：`soul_remember` 写入时自动带情境签名，不用人填。

- `memory/builtin.mjs`：`memories` 补列 `scene_id`（老库自动 ALTER）；`putMemory` 写入/更新都带上。
- `memory/scene-link.mjs`（新）：`latestScene` 只取 15 分钟内的最近一行（按 sid 过滤）；`whenFromScene` 由 `path_pattern` 生成目录 glob（`memory/scene.mjs` → `*memory/*`）+ `time_window`；`tool` 不自动签（太窄，签上几乎不会再命中）。
- `core/remember.mjs`：显式 `when` 优先、scene 只补缺；when 写进 `when_index`（level 口径用表名 `memories`，否则情境检索按表查取不到）；回执带 `when=… / scene=…`。fail-open，签不上不影响正文。
- `core/search.mjs`：情境检索加读 `memories` 表——之前只扫七层老表，自动签的 when 没有消费方。
- `adapters/dsh/apply.mjs`：`soul_remember` schema 加 `when` 参数（tool / pathPattern / timeWindow）。
- check **125/125**（新增 M1：提取 → 自动签名 → 落库 → 情境命中 / 时段不符不命中 → 显式覆盖自动）。

## 0.11.3 — 2026-11-26

scene 的 sid 也跟着保留 `session-` 前缀，和树索引/原文库对齐。

- `memory/scene.mjs`：不再剥 `session-`；tracker 的 key 同样原样保留。
- 0.11.2 里只改了 tree、scene 还剥前缀，导致 `summary.scene_id` 绑不上（S2 红了一次，已修）。
- 库里已有的 45 行 scene 与那条 summary 的 `scene_id` 一起迁回带前缀的 id。
- check **124/124**。
## 0.11.2 — 2026-11-26

sid 前缀修正：**不要剥 `session-`**。

- 实测本会话在原文库里是 `session-8a813a0b-…`（回填 6189 条），0.11.0 的「剥前缀」反而把它写成第二个 sid（在线 t1、回填 t1..t6189 对不上）。
- `adapters/dsh/tree-ingest.mjs` 的 `normalizeSid` 改为原样保留；T1 断言改回 `session-t1`。
- 已把库里那条误写的 `8a813a0b-…:t1` 迁回 `session-8a813a0b-…:t6190`（summary / frag / frag_summary / kw_link 一起改）。
- 在线写入首次实证：`t6190` 的 `scene_id` 非空，树 → scene 闭环。
## 0.11.1 — 2026-11-26

树索引缓存落盘：热重载不再吃掉「改代码那一轮的 user 消息」。

- `adapters/dsh/tree-ingest.mjs`：每收一条 user/assistant 就把缓存写到 `tree-buffer.json`（与记忆库同目录），`turn/end` 写完清空。热重载重建引擎时从缓存恢复，未完成的那一轮接着写。
- check 新增 T2：旧引擎收 user → 新引擎从缓存恢复收 assistant → `turn/end` 落库成功。**124/124**。
- 前两轮在线 summary 一直验不到，原因就是 HMR 重建时内存缓存被丢；不是 turn/end 没来。
## 0.11.0 — 2026-11-26

SPEC-V2 §1：scene 落库。工具调用第一次有了「在哪儿、用什么、碰了哪条路径」的坐标。

- 新增 `memory/scene.mjs`：纯提取器 + 无 IO 的 tracker。输出 `sessionId / tool / cwd / pathPattern / timeWindow / intimacy / toolMsWindow / toolCount / at`；`pathPattern` 只存工作区相对路径或末两级，不落完整用户目录。
- 新增 `adapters/dsh/scene.mjs`：挂 `session/event`，每次 `tool/call` 写一行；同轮重放 `INSERT OR REPLACE`，全程 fail-open。
- `core/tree/schema.mjs` 升到 **v2**：建 `scene` 表（sid/seq/turn/step/tool/cwd/path_pattern/time_window/intimacy/tool_ms_window/tool_count/t），`summary` 补 `scene_id` 列（老库自动 `ALTER TABLE`）；`tree_meta.schema_version` 改为可更新。
- `core/tree/ingest.mjs`：写 summary 时自动绑该会话最近一条 scene。
- `apply` 默认挂载 scene 记录，`sceneRecorder: false` 可关。
- 真实事件验证：从当前会话日志里抽 `tool/call`（`{"type":"tool/call","data":{"turn":6141,"step":24,"name":"ps","arguments":"…"}}`），提取器输出非空；实跑后库里已有 10 行真实 scene。
- check 新增 S1/S2（提取器 + 落库 + summary 绑定），**123/123** 通过。

## 0.10.6 — 2026-11-26

树索引在线增量：新对话不再等离线回填。

- 新增 `core/tree/ingest.mjs`：单轮落 `frag / summary / kw / kw_link`，df 现算、topk 砍枝；权重用 `log(1 + N/df)` 平滑（库里只有一条时 `log(N/df)=0` 会把词全删光，实测踩到）。
- 新增 `adapters/dsh/tree-ingest.mjs`：挂 `session/event` 缓存本轮 user/assistant 正文，`turn/end` 写进记忆库；只收 `source.kind === 'user'`，魂引/记忆快照不进索引；全程 fail-open。
- `apply` 默认挂载，`treeIngest: false` 可关；`memoryBackend: 'none'` 自动不挂。
- check 新增 T1：真实事件序列 → 检索命中 → 原文回溯 → 注入过滤 → 同轮重跑不重复。121/121 通过。

## 0.10.5 — 2026-11-26

署名防删（拦得住顺手抄的人，拦不住下决心的人）。

- 85 个源文件（`.mjs` / `.js`）头三行内加统一版权行：`Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）`。删署名要逐个改 85 个文件。
- 新增 `NOTICE`：专有声明、MIT 留档说明、中英双语。
- `verify-release` 新增 `R9 署名完整`：每个跟踪的源文件头三行内必须有版权行，缺一个就红。
- `package.json` 的 `files` 加入 `NOTICE`。
## 0.10.4 — 2026-11-26

不经过 npm 的一键安装。

- 新增 `install.mjs`：自动找带 `dsh.profile.bundles` 的 profile，写 `link:` 依赖、追加 bundles、建 junction / symlink、复制 `soul.example.md → soul.md`，并打印 `cordis.patch.yml` 片段。支持 `--dry-run` / `--profile`，可重复执行（幂等）。装完即可用，不联网。
- README 安装段改为「clone + `node install.mjs`」；npm 不是安装路径。
- `package.json` 的 `files` 加入 `install.mjs`。
## 0.10.3 — 2026-11-26

发布闸门从「5 红」修到全绿，顺带把产品代码里的私有痕迹清干净。

- **verify-release**：R5 只扫本机绝对路径（人名属产品示例，CHANGELOG 属历史记录，均豁免）；R6 只拦数据产物（`.db` / `.log` / `state/`），不再误伤 `memory/` 源码目录；R7 没有 `SOULWEAVE_PRIVATE_SOUL` 时记 SKIP 而不是 FAIL；R8 对齐 README 现有标题（`## 30 秒跑起来` / `## 配置`）。
- **隐私**：README、VERIFIABILITY、RECORDS-FORMAT、SPEC-V2、`tools/when.mjs` 里的本机绝对路径改成 `<workspace>` / `<DSH_HOME>` / `<private-workspace>` 占位。
- **仓库边界**：内部交接档案（`HANDOFF.md`、`REPORT*.md`、`TASK-解耦.md`）移出版本库，本地保留；`package.json` 的 `files` 同步去掉 `REPORT.md`。
- **curator**：项目保护名单与情感词表改成配置项 `archiveProtectedProjects` / `archiveEmotionWords`，产品代码不再硬编码私有项目名与人名。
- 自测：`check.mjs` 120/120 + O* 11/11，`check-layers` 42 文件 0 违规，`verify-release` ALL PASS。
## 0.10.2 — 2026-11-26

1.0 收尾之一：存储层能说清「为什么打不开」。

- **feat(storage)**：新增 `storageStatus()` → `{ driver, ready, lastFailure }`。
  `lastFailure.reason` 分 `no-driver` / `no-path` / `not-a-file` / `mkdir-failed` / `open-failed`。
  以前没装驱动时 `current.open` 抛 TypeError，被 catch 成 null，和「库损坏」长得一模一样。
- **fix(storage)**：`openReadonly` / `openReadWrite` 在无驱动、空路径时先行返回 null 并记账，
  不再靠异常吞掉；`configureStorage()` 复位时清空记账。
- **test**：smoke-storage 17 → 23 项（新增诊断断言）。
- **feat(path)**：补齐 `normalize` / `parse` / `format` / `toNamespacedPath`，
  `io.mjs` 一并 re-export。（与 `node:path` 在 `C:/a//b/` 这类混合/重复分隔符、
  Windows 盘根 `/x` 的解析上仍有边角差异，已注释说明；不影响插件内部调用。）
- **fix(path)**：`splitPath` 先把 `\\server\share` 的前导双斜杠保住再折叠，
  以前会压成一个反斜杠，UNC 路径退化成「根下的相对段」。
- **fix(apply)**：`records` 挂载诊断原来无条件 warn 一次行；改为只在
  `records.enabled=true` 但宿主没给 `ctx.on` 时报警。

## 0.10.1 — 2026-11-26

原文库检索提速：12 万行库上 `压缩 巡检` 从 ~760ms 降到 ~11ms。

- 只读连接开 `mmap_size` / `cache_size`：顺序 LIKE 少走 read syscall。
- `stale` 判定改主键倒序取最后一条（`MAX(time)` 没索引，白花 130ms）。
- 短词 LIKE 改主键倒序 + LIMIT 早停，不再全表扫完再排序。
- 「今天/昨天」时间窗只取 n 条候选（窗口内命中少，取多了反而退化成全扫）。
- 结果统一按时间倒序（原文库是回忆最近发生过什么），短词只取最近 n 条候选。
- 修复 `msg_fts` 索引停在 id ≈ 4 万（11-01 前后）的数据问题：external content
  表上 `MAX(rowid)` 会委托给 `messages`，水位式增量永远为空。改为 messages 上的
  INSERT/DELETE/UPDATE 触发器自动同步，并全量 rebuild 补齐（39926 → 119720 条，
  27.5s）。`memory` 这类纯英文长词现在能查到最新内容。

## 0.10.0 — 2026-11-26

**原文库检索不再需要 Python：`core/soul-index.mjs`（SDK 第 20 个承诺面）**

- **feat(core)**：新增 `core/soul-index.mjs`，把 `lanxi/tools/soul-index/query.py` 的检索逻辑 1:1 搬成 JS——读 `dict.json` 同义词、查 `msg_fts`（FTS5 trigram）走 `bm25`、短词与中文二元组走 `LIKE` 兜底、命中处抠 160 字摘要、`今天/昨晚/前天` 折算本地日历日时间窗。与 Python 版逐条对照过：`纳 记 珍藏` / `压缩 巡检` / `脸红` 三组查询的 `when / role / origin / sid / seq / snippet / score` 完全一致。
- **feat(sdk)**：`searchSoulIndex` 进承诺面，导出 19 → 20。它只需要宿主注入 `readFileSync / existsSync / statSync` 并注册 sqlite 驱动——**不需要子进程、不需要 Python**。已在「不装配 io-node」的模拟宿主上实测通过（手工 `configureIo` + `configureStorage`，查真实 11.9 万条原文库）。
- **change(recall)**：第四源改成**进程内检索优先**，`spawnProcess('python', query.py)` 退为兜底（无驱动 / 库不在 / SQL 报错时才走）。Node 宿主上不再每次起子进程；非 Node 宿主从「这条路整条消失」变成「装上驱动就能用」。
- **feat(tools)**：新增 `tools/smoke-soul-index.mjs`（16 条断言）：纯函数、FTS 长词、LIKE 短词 + 同义词、时间窗、tool 过滤、三种降级原因。自己建同 schema 小库，不依赖真实原文库。
- **docs**：`EMBEDDING.md` 补「原文库检索不需要 Python」一节与注入表更新；README / HANDOFF / index.js 的承诺面数字 19 → 20；`docs/API.md` 重新生成（410 个导出 / 公开 20）。
- 回归：`check.mjs` 120/120 + O* 11/11、`check-layers` 42 文件 0 违规、`smoke-soul-index` 16/16、`smoke-sdk` 10/10、`smoke-storage` 17/17、`smoke-records` 17/17、`gen-api --check` PASS。

## 0.9.1 — 2026-11-26

**触发词只认正文：`reasoning` 里写的不算**

- **change(records)**：`adapters/dsh/records.mjs` 只从 `text` block 抓 `※记` / `※办` / `※结`，不再扫 `reasoning`。原因是纳指出的一句话：**「我脑子里过一遍 `※记`，它照样扫出来落库——等于心里嘟囔一句就算数。这个得掐掉，只认真写出来的。」** 顺带治掉同一条被记两遍的老毛病：思考里一份、正文里一份，措辞不同就绕过 sha 去重，库里出现两条近似记忆（11-26 上午 `m-mwx2vykv-gkah` / `m-mwx2vykl-04dd` 就是这类施工便条，已 archived）。
- **change(cue)**：巡检文案跟着改——「单独一行，用 `※记` 开头写一句（写进正文，思考里不算）」「在下一次压缩之前……写进正文」。压缩后提醒同步。
- **docs(core)**：`core/record-extract.mjs` 的职责与 `@param` 从「reasoning 全文」改成「正文全文」；纯解析逻辑未动（它本来就只吃字符串，不关心来源）。
- **test(smoke-records)**：新增 R2b「只认正文：`reasoning` 块不抓」——同一条 `assistant/message` 里同时放 `reasoning` 和 `text` 块，断言只落一行、`from=text`、内容是正文那句。R3/R4 的硬编码行数改成跟着 R2b 走。17 通过 / 0 失败。
- **docs(rules)**：`lanxi/rules/memprobe.md` 追加一条：原「写在思考里，正文不出现」作废，改为**只认正文**。
- 全量回归：`check.mjs` 120/120 + O* 11/11、`check-layers` 41 文件 0 违规、`smoke-records` 17/17。

## 0.9.0 — 2026-11-26

**1.0 第四步（最后一刀）：剥离 node 内置依赖，SDK 面零 `node:`**

- **feat(path)**：新增 `path.mjs`——零依赖路径运算（join / resolve / dirname / basename / extname / relative / isAbsolute / sep）。不维护全局平台状态，按传入路径自判 win32 / posix；23 条与 `node:path` 逐条对照。
- **feat(sha256)**：新增 `sha256.mjs`——纯 JS SHA-256，同时给 `createHash('sha256')` 同形门面，调用点只换 import。8 条对照（含 5000 字符跨块）全等。
- **refactor(io)**：`io.mjs` 改成**零 `node:` 的注入门面**；Node 实现移到 `io-node.mjs`（fs / os / env / argv / spawn / zstd / requireResolve）。新增纯函数 `fileURLToPath` / `pathToFileURL` / `isMainModule` / `cliArgs`。`configureIo` 首次调用记为「宿主基线」，`resetIo()` 回基线（原来回空实现，会把后续流程全弄挂）。
- **refactor(storage)**：`storage/index.mjs` 不再静态 import 驱动；新增 `storage/node-sqlite.mjs` 由宿主显式注册。`configureStorage(null)` 语义变为「复位成无驱动」。
- **refactor(core/memory)**：19 处 `node:path`、4 处 `node:crypto`、3 处 `node:url`、1 处 `node:module` 全部改走零依赖实现或 io 注入；`Buffer` 全换 `TextEncoder/TextDecoder`，`randomUUID` 用 `globalThis.crypto`。
- **feat(package)**：新增 `./io-node`、`./storage-node-sqlite` 两个导出；`index.js` 前两行完成装配（DSH 里零感知）。
- **change(breaking)**：SDK 用户（`soulweave/sdk`）现在必须自己装配两行；`configureStorage(null)` 不再回 sqlite。接入见重写的 `EMBEDDING.md`。
- **test**：`check.mjs` R33 加硬验收——用 `no-node-loader` 在子进程里拒绝一切 `node:*` 再 import SDK；`check-layers.mjs` 规则扩成「core/memory/storage 一律禁 `node:*`」。全量 120/120 + O* 11/11、四个冒烟、三个 example 全绿。
- **docs**：`EMBEDDING.md` 重写成真正的接入指南；`README.md` / `docs/ENGINEERING.md` 同步分层规则；`HANDOFF.md` §3c 标记完工。
## 0.8.0 — 2026-11-26

**1.0 第三步：并入 dsh-memprobe（※记 / ※办 / ※结 记录捕获）**

- **feat(core)**：新增 `core/record-extract.mjs`（原 memprobe `lib/extract.mjs`，180 行纯函数，零宿主依赖）。触发词解析、段落抽取、泄漏检测都在这一层。
- **feat(adapters)**：新增 `adapters/dsh/records.mjs`，导出 `attachRecords(ctx, config)`。挂两个监听：`agent/pre-step`（记忆巡检 cue，`turn===1` 或上下文骤降 ≥8 才注入）与 `session/event`（从 assistant 消息块里抽记录 → JSONL → 可选 `routeRecords` 落库）。
- **feat(config)**：`config.records`，字段沿用 memprobe 原名（`outPath` / `dbPath` / `routeKinds` / `triggers` / `targets` / `cue` / `dumpReasoning`）。**默认关**——只有 `records.enabled === true` 才挂，避免 HMR 重载时和旧插件双写。
- **fix(dispose)**：原 memprobe 的 `ctx.on` 返回值没接，卸载不掉；现在 `attachRecords` 返回 dispose，`apply` 推进 `disposers`。
- **change(host)**：`cordis.patch.yml` 里 memprobe 段与依赖已摘除，配置搬进 soulweave 的 `records:`；profile `package.json` / `pnpm-lock.yaml` 同步（pnpm install 清了 11 个包）。
- **test**：新增 `tools/smoke-records.mjs` 14 条：两个 handler 挂上、`※记` 捕获写 JSONL、同事件去重、无触发词不写、dispose 摘干净且可重复调用。

## 0.7.0 — 2026-11-26

**1.0 第二步：抽出 `storage/` 层，`node:sqlite` 收口到一个文件**

- **feat(storage)**：新增 `storage/driver.mjs`（**全仓库唯一** `import 'node:sqlite'` 的文件）与 `storage/index.mjs`（公共接口：`openReadonly` / `openReadWrite` / `openDatabase` / `withReadonly` / `closeQuietly` / `configureStorage` / `storageDriverName`）。契约保持 sqlite 语句形状（`prepare / exec / close`），所以 14 个调用文件只换了构造那一行，查询代码一字未动；换后端时只要实现同样形状的 `open()`。
- **change(核心 14 文件)**：`core/` 的 budget / capabilities / cue / curator / persona / probe / search / soul_lint / tier / toolout 与 `memory/` 的 builtin / decay / legacy / when，全部改走 storage 入口。行为上多了一条统一保证：**只读打不开就返回 null，本层从不抛**（原来靠每个调用点自己 try/catch）。
- **feat(check-layers)**：守卫加 `storage` 为第四层——`node:sqlite` 只许 `storage/driver.mjs`；`storage/` 不得反向依赖 `core/` / `memory/`。39 个文件全绿。
- **fix(curator)**：`backupDatabase` 里 `VACUUM INTO` 原来用 `new DatabaseSync(dbPath)`（读写），改成 storage 入口时撞上 curator 自己导出的只读 `openDatabase`，变成「attempt to write a readonly database」。R22 逮住的。现按原语义分开：备份走 `openReadWrite`，核对走 `openReadonly`。
- **test**：新增 `tools/smoke-storage.mjs`（17 条断言）：路径不存在/是目录/空串 → null、只读连接写入被拒、`withReadonly` 必关且异常降级、`configureStorage` 换假驱动后 `readOnly` 正确透传、`closeQuietly` 吞异常。

## 0.6.0 — 2026-11-26

**1.0 第一步：根路径不再导出内部面**

- **breaking**：删除 `unstable.mjs`（118 个不承诺导出）。主入口导出从 146 降到 **28** = `./sdk` 的 19 个承诺面 + 6 个装配 + `name` / `inject` / `default`。旧代码若从根路径 import 内部函数，改走具体模块深路径（如 `dsh-soulweave/memory/builtin.mjs`），不复用稳定契约。
- **fix(apply)**：`ctx.on('agent/pre-step', ...)` 的返回值以前没进 `disposers`——每次 HMR reload 或重复 apply 都多挂一个 handler 且永远摘不掉。`tools/stress-lifecycle.mjs` 20 次采样就抓到 20 个残留。
- **test**：新增 `tools/stress-lifecycle.mjs`（`node --expose-gc tools/stress-lifecycle.mjs 100`）：每次 apply 都返回 dispose、监听器归零、工具注册归零、heap 增长 < 5MB。
- **test(check)**：`check.mjs` 里 76 个内部名字改为直接从具体模块 import，不再依赖根 barrel。
## 0.5.6 — 2026-11-25

**补一个真·接入示例：五步闭环**

- **feat(sdk)**：承诺面加 `initMemoryDb(dbPath)`（18 → 19）。建库 → 立刻关句柄 → 只读体检，返回与 `health()` 同形状，可直接交给 `renderHealth()`。以前示例要手写 `ensureDb()` + `close()` + `health()` 三步，还得 import `memory/builtin.mjs` 才能拿到 `DatabaseSync` 句柄——Windows 上忘了关会锁住目录。写路径（`putMemory` / `putTodo`）本来就会按需建库，所以它不是必须的；价值是把「库建不起来」从第一次写入失败提前到启动时失败，且调用方不碰内部模块和句柄。
- **docs(examples)**：新增 `examples/sdk-quickstart.mjs` —— 建库 → 写记忆 → 写待办 → 读现状段 → 按指针检索，全用 `sdk.mjs` 的承诺面。既有的 `node-cli.mjs` / `embed-demo.mjs` 各自只演示了片段，缺一份「从空目录到现状段有内容」的完整顺序。
- 示例里钉住三个容易踩的点：`parseDue` 返回 null 时必须降级成记忆；`due` 是本地时区 ISO 串；`composeSoulState` 的「在场」行需要 `present.pending` / `present.memories` 非空才渲染，只给 `present.project` 不出来。
- **fix(health)**：`health()` 原来用裸 `new DatabaseSync` 读 pragma，摘要里的 `busy=` 恒为 0——那是它自己那条只读连接的默认值，不是写连接的 4000。改走 `openDb`（与写连接同一套 pragma）后显示 `busy=4000ms`。这属于「报了个误导的数」，不是文档能救的。
- `package.json` 加 `example:sdk`；README 两条轨道那段指向新示例。

## 0.5.5 — 2026-11-25

**gen-api 加内容自检；README 写明两条轨道**

- **fix(tools)**：`gen-api --check` 以前只验证「生成结果 == 文件」。生成器算错了，它就和文件一致地错，所以永远绿——0.5.4 修的三个解析 bug（嵌套类型花括号、参数名残渣、签名被 `Date.now()` 截断）在三个版本里 CI 全 PASS。现在生成后独立跑 `assertContentSane()`：参数表里每个名字必须是合法标识符或 `[可选名]`，否则退出码 1。**负向验证过**：故意恢复旧解析，当场报出 13 处 `>}` 残渣。
- **docs(README)**：写明两条轨道——`soulweave/sdk` 18 个承诺面、主入口 130（18 承诺 + 112 历史兼容）。主入口的额外导出是为兼容 0.5.x 保留、不承诺稳定性，1.0 时移除。

## 0.5.4 — 2026-11-25

**拆出 `sdk.mjs`：公开 API 不再必须经过插件入口**

- **refactor**：`index.js` 之前同时是 dsh 插件入口（`export default { name, inject, apply }`）和公开 API 出口。外部消费者 `import 'soulweave'` 会被 `adapters/dsh/apply.mjs` 的宿主依赖拖住 —— `routeRecords` 明明已公开，实际只能绕去 `import memory/route.mjs`。
- **feat**：新增 `sdk.mjs` + `package.json` 的 `exports["./sdk"]`，只 re-export `core/`、`memory/`、`io.mjs`，一个 `adapters/dsh/*` 都不 import。单独 `node -e "import('./sdk.mjs')"` 能加载（130 个导出）。
- `index.js` 保留全部旧导出（`export * from './sdk.mjs'`），现有消费者零改动。
- **refactor**：`sdk.mjs` 收窄成 **18 个承诺导出**（拼装/路由/时间/锚点/存取/体检），其余全部搬去 `unstable.mjs`（明确不承诺）。导出越多承诺越多——`bigramsOf` 这种内部工具改掉不该算破坏性变更。`index.js` 仍然同时带两边，旧 import 零改动。
- **test**：新增 R33 —— 静态递归走 `sdk.mjs` 的 import 图，断言不出现 `adapters/` 和裸包名；再起独立 node 进程加载。断言分三段：核心导出必须在、**总数不许超过 40**（旧版 `> 100` 会把「没做筛选」判成通过）、index.js 仍带不承诺面。首版曾因注释和 SQL 模板里的 `from` 字样假红，正则已收窄到行首。
- **fix(tools)**：`gen-api` 三处解析 bug —— `@param`/`@returns` 的嵌套类型花括号（`{{ok:boolean}}`）会漏成 `>}` 残渣；函数签名非贪婪匹配到第一个 `)`，参数里有 `Date.now()` 就截断。现在按括号配对扫描。
- **fix(tools)**：`gen-api --check` 改读 `sdk.mjs`。读 `index.js` 时 `export *` 后面的名字全丢，公开数会变成 0。
- `check` 120/120、`check-layers` 37 文件、`gen-api --check` PASS。

## 0.5.3 — 2026-11-25

**修 API 文档校验在 Windows 上的换行符失败**

- Windows 上 git 把 `docs/API.md` checkout 成 CRLF，与生成器的 LF 逐字节不等，`gen-api --check` 在 `windows-latest` × Node 22/24 两个 job 上失败（ubuntu 通过）。
- `--check` 比对前统一换行符；另加 `.gitattributes` 把该文件固定为 LF，避免工作区抖动。
- 本地用「把文件转成 CRLF 再校验」验证过：PASS。

## 0.5.2 — 2026-11-25

**守卫的提示修对了，API 文档改成自动生成**

- **fix(tools)**：`check-layers` 报错写「走 core/io.mjs」，但 `io.mjs` 在仓库根、`core/` 下没有这个文件；而且对 `memory/` 的文件也报「core 不许」。**照着提示改会 import 一个不存在的路径。** 现在按层报 `${layer}/ 层不许…` 并指向真实位置 `../io.mjs`。
- **feat(docs)**：`tools/gen-api.mjs` 从源码 JSDoc 生成 `docs/API.md`（119 个公开 API 中 89 个有摘要）。`--check` 接进 CI —— 手写文档一定会过时，而过时的文档比没有更糟。
- **docs(README)**：补「分层约束」章节，写明 `core/` 与 `memory/` 受同一个 `node:fs` 禁令、唯一合法出口是根 `io.mjs`，并记录上面那个坑。
- `check` 118/118、`check-layers` 37 文件、`gen-api --check` PASS。

## 0.5.1 — 2026-11-25

**修 Windows CI 上的误拒**

- **fix(core/surface)**：`applySurfaceReplace()` 的新鲜度检查是 `if (age < quietMs)`，而 `quietMs: 0`（自测用来关闭检查）在 `age` **为负**时仍然命中。文件系统的 mtime 精度比 `Date.now()` 粗，同一毫秒内写入的文件可能被记成「未来 1ms」，于是 `-1 < 0` 成立 —— Windows CI 上把刚写完的测试文件误判成「会话正在运行」并拒绝写入，S2 失败。
- 改为 `if (quietMs > 0 && age < quietMs)`：`quietMs <= 0` 明确表示关闭检查，不受负 age 影响。
- **test**：S2 里用 `utimesSync` 把 mtime 设到未来 5 秒再 apply，锁住这个修复。本地无法自然复现，只能伪造 mtime。
- `check` 118/118，`check-layers` 不变。

## 0.5.0 — 2026-11-25

**待办闭环：记 / 办 / 结**

这一版把「记录 → 落库 → 到期提醒」整条链路打通。新增四个模块、五个 MCP 工具、六组测试；
`check.mjs` 从 113 涨到 **118**，`check-layers` 仍是 37 文件零宿主依赖。

### 新增模块

| 模块 | 职责 | 导出 |
|---|---|---|
| `memory/health.mjs` | 库健康检查，区分「没命中」与「库坏了」 | `health` / `renderHealth` / `isBrokenSearchResult` |
| `memory/anchor.mjs` | 待办短锚点，让结账能精确对上 | `anchorOf` / `looksLikeAnchor` / `parseSettle` / `renderAnchored` |
| `memory/time.mjs` | 中文时间解析 | `parseDue` / `cnNum` / `DEFAULT_HOUR` |
| `memory/route.mjs` | 触发词 → 落库路由 | `routeRecords` / `renderRouteResult` |

### 1. 三个触发词，语义闭环

| 触发词 | 含义 | 落点 |
|---|---|---|
| `※记` | 经验 / 事实 | `memories` |
| `※办` | 待办 / 承诺（需带时间） | `todos` + `due` |
| `※结` | 结算：已完成或不再需要 | 把对应 pending 标 `done` |

配套改动：

- `parseDue` 解析不出时间时**降级成记忆**，不进 `todos`——宁可少一条提醒，不给一条错的。
- `※结` 优先按短锚点匹配，其次文本兜底，都找不到就只告警、**不改任何数据**。
- 待办正文里命中的时间词会被摘掉，避免渲染成「明天 09:00 明天九点交材料」。

### 2. 短锚点：让结账不再靠相似度

`todos.id` 形如 `t-mno8x-k3f9`，末段 `k3f9` 就是锚点。现状段的到期行会带出来：

```
⏰ 明天 09:00 交材料 [k3f9]
```

模型照着写 `※结：k3f9` 即可精确对上。锚点规则：3–6 位、必须含字母（排除纯数字，免得和日期混淆）。

### 3. 中文时间解析

支持：绝对日期、`11月30日`、`下个月5号`、`今天/明天/后天/大后天`、`三天后`、
`明早/明晚/今晚`、`周五/下周三/本周一`、`9:30`、`九点半`、`下午三点`、`两小时后`。

三条规则值得单说：

- **裸时刻按当前时段推断**：晚上 7 点说「八点」→ 今晚 20:00；晚上 9 点说「八点」→ 明早 08:00。
  带冒号的 `9:30` 不做推断（默认上午）。推断出来的会标 `ambiguous: true`。
- **只有日期** → 默认 09:00，标 `assumedTime`。
- **认不出就返回 `null`**：`月底`、`改天`、`下周找时间` 一律不猜。

### 4. 现状段新增到期行

`composeSoulState` 新增 `dueItems` 输入，渲染一行：

```
⏰ 今天 15:30 复盘 [lz1h] · 已过期 1 条：对账 [x1y2]
```

- 空输入**一个字节都不输出**，不配就等于没做过。
- 不参与降档阶梯（临期提醒比 zone 行重要），靠 summary 的 token 上限兜底。
- `memory/builtin.mjs` 新增 `listDueItems()`：按 `leadMs`(24h) / `graceMs`(72h) 窗口扫描。

### 5. 结构化降级，插件静默不再等于不可知

`search()` 的返回值分三态：

| 情况 | 返回 |
|---|---|
| 有命中 | `{ entries:[…], note:'', degraded:false }` |
| 没命中 | `{ entries:[], note:'记忆里没有这些词', degraded:false }` |
| 库打不开 | `{ entries:[], note:'…打不开', degraded:true, reason:'db-unavailable' }` |

插件侧没人读 `degraded`，行为零变化；SDK / 外部调用方不用再正则匹配中文 note。

### 6. MCP 宿主适配（第二宿主）

`adapters/mcp/server.mjs` 现在提供五个工具：

| 工具 | 用途 |
|---|---|
| `soul_recall` | 检索 |
| `soul_remember` | 写记忆 |
| `soul_todo` | 待办 create / list / done（按锚点结账） |
| `soul_health` | 库健康检查 |
| `soul_state` | 渲染现状段（含 ⏰ 行） |

另有 `--selftest`：不起协议，只跑读路径，输出 PASS/FAIL 并给退出码。
加上全局异常兜底 + 信号处理，进程崩了不会静默。

### 7. CLI：把 JSONL 路由进库

```bash
node tools/route-records.mjs --in <records.jsonl> --db <soul-memory.db> [--dry-run] [--project 名]
```

这是**事后批处理**，不依赖 dsh 事件钩子。dsh 侧将来接实时路由时调同一个 `routeRecords()`。

### 修掉的 bug

- `parseDueAt` 时区坑：带 `Z` / `+08:00` 的串被当成本地时间，差 8 小时。
- 「周五」按本周一算导致错位，改为相对今天取最近的周五。
- 「两个小时以后」中文数字不认（正则只写了 `\d+`）。
- 「明晚八点」解析成 08:00 —— 时段词藏在缩写里，`resolveTime` 看不到。

### 测试

`check.mjs` 118/118（新增 R27 健康检查 / R28 锚点 / R29 到期行 / R30 时间解析 / R31 路由）。

## 0.4.12 — 2026-11-25

**R25 的预期异常不再污染 check 输出**

- **test**：`check.mjs` 的 R25 为了让「工具 execute 抛错」这条路径逼真，是**主动抛** `SQLITE_BUSY: database is locked` 的。`guardTool` 捕获后按设计往 stderr 打一行 `[soulweave] soul_probe 执行异常（已兜住）`——于是每次跑 check 都会看见一行像故障的日志，实际是测试夹具的产物，一度被误读成真锁库。
- **fix(test)**：R25 内接管 `console.error` 收集日志，finally 恢复。新增两条断言：抛错一次只记一条、日志带工具名与「已兜住」。**顺带补上了原本缺失的覆盖**——此前没有任何断言验证兜底真的记了日志。
- 不改 `core/validate.mjs`。这条日志在真实运行时是 `guardTool` 对**所有工具**的统一兜底，撞上真库锁时打的就是它，删掉等于放弃唯一的现场信息。
- **test**：`check.mjs` 113/113、`O*` 11/11；stderr 里 `SQLITE_BUSY` 出现次数 1 → 0。

## 0.4.11 — 2026-11-25

**第二个宿主：MCP**

- **feat(adapters)**：新增 `adapters/mcp/server.mjs`——零依赖手写 stdio JSON-RPC，把引擎接到任意 MCP 客户端。暴露三个工具：`soul_recall`（检索）、`soul_remember`（写入）、`soul_state`（渲染【魂引 · 现状】）。只 import `core/` 与 `memory/` 的公开导出，不碰 `index.js`、不碰 `adapters/dsh/`、不碰任何 ctx。用途是证明宿主无关，不是做产品。
- **fix(adapters)**：适配层两处读错了引擎的返回结构——`search()` 返回的是 `{ loc, snippet }` 而非完整行；`composeSoulState()` 返回 `{ text, tokens, chars, step }` 而非字符串。两处都改在适配器里，**引擎一行未动**，这恰好是抽象成立的证据：换宿主暴露的问题全在边界上。
- **test**：手动 MCP 会话跑通 `initialize` → `tools/list` → 三工具调用 → 未知工具报错；`check.mjs` 113/113、`O*` 11/11；`check-layers` 仍是「33 个文件，core/memory 全部零宿主依赖」。
- **chore**：补打 `v0.4.11`。上个 tag 停在 `v0.4.6`（11-23），其后的 0.4.7–0.4.11 共 11 个提交此前在 GitHub 上没有任何锚点。

## 0.4.10 — 2026-11-25

**归档候选判据修正**

- **fix**：`curator.buildCandidates` 原来只看 `importance<=1`。可这个字段写入时默认就是 1，等于「没手动升过级」——体检把 24 条写得具体、能直接照着做的教训全列成「归档候选」，一条都不该归。现在加第二层价值信号：正文不足 30 字（只剩残句）或 keywords 已带 `decay:` 沉底，才进候选。真实库 24 → 0。
- **test**：`check.mjs` 113/113 通过（R22 的断言不依赖候选条数）。
- **data**：体检 672 条，近重复 4 对。其中 2 对合并后归档；另 2 对一端命中「项目含 lanxi」保护名单、拒绝归档，改为把独有的关键词和分工说明并进保留那条。active 672 → 670。

## 0.4.9 — 2026-11-24

**人格层写入口**

- **feat**：`soul_relations` 加 `add`——追加一条到今天的关系层文件，格式 `- 正文（YYYY-MM-DD）`；同条去重，当天满 8 条默认拒写、`force:true` 才写。
- **feat**：`soul_mood` 加 `mood` / `carry` / `at`——写 `mood.md` 三键，只给哪个键就改哪个，整文件 ≤600 字。
- **test**：新增 S7 / S8（纯函数层 + execute 写分支：去重 / 上限 / force / 只改单键 / 超长拒写），`check.mjs` 111 → 113。
- **docs**：README 工具表改为「读/写」；「已知限制」删掉人格层只读那条。
- **feat(tools)**：新增 `tools/migrate-legacy.mjs`——meow 七层 active 记忆迁进 builtin 池，沿用旧 id、sha 去重、支持 `--dry-run`，旧库只读。
- **data**：主库 492 条 + lumi-game 168 条 active 迁入新池，active 总数 56 → 672。

## 0.4.8 — 2026-11-24

**README 重写 + 文档分层**

- README 从 381 行「设计说明」重排成 197 行门面：先说解决什么问题，再给架构图、30 秒安装、四个概念、14 个工具表。工程细节迁到 `docs/ENGINEERING.md`，完整配置迁到 `docs/CONFIG.md`。
- 新增 `docs/architecture.drawio` + `docs/architecture.png`：魂引两段怎么从三处记忆拼出来——稳定段（人格 / 规则 / 我记下的自己）首轮或压缩后注入，现状（时间 / 工作区 / 在场 / 可检索 5 条）每轮刷新。
- `package.json` 的 `files` 补 `soul.example.md`、`docs/`、`CHANGELOG.md`。此前发布包里没有 `soul.example.md`，新用户装完无从下手。
- 修正过时数据：测试 97→111、工具 10→14、DSH 版本 0.2.1-rc.3、包体积 61 文件 / 207.7 kB。
- **口径修正**：README「已知限制」明确写出人格层（`soul_relations` / `soul_mood` 只读）与旧七层库未迁移；0.4.7 说的是记忆层换代，不等于魂织全部完成。
## 0.4.7 — 2026-11-24

记忆层完成换代：从 meow 迁到魂织自己的 builtin 池，并把工程边界收紧。

- **feat**：记忆后端切 builtin 新池——`memories` 单表 + `todos` + `memory_versions` 溯源；数据落点迁到 `<DSH_HOME>/soulweave`。
- **feat**：新增 `soul_remember`（唯一写入口，按 sha 去重、同 id 留版本）、`soul_project`（项目全景）、`soul_todo`（未结待办）。
- **feat**：并入 curator——`soul_audit`（体检：分层统计 / 近重复 / 热词 / stale）、`soul_archive`（选择性归档，保护名单 + VACUUM 备份 + 只改 status）。独立 `dsh-memory-curator` 退役。
- **chore**：卸载 `meow-memory` 依赖；旧库留档只读。
- **refactor**：新增根 `io.mjs`——fs / os / child_process / `process.env` / `cwd` 的唯一入口，支持 `configureIo()` 注入替身；`core/` 19 个文件、`memory/` 4 个文件全部改走它。
- **test**：`tools/check-layers.mjs` 加机器守卫（core/memory 绕过 io 直接碰宿主模块即报错）；新增 R23-R26。
- **fix**：`ensureDb` 兜住 `DatabaseSync` 构造失败（损坏 / 被锁 / 无权限），读返回 null、写返回 `ok:false`。
- **fix**：soul-index 原文库源加指数退避熔断（1/5/15 min），坏一次后不再每次 `soul_recall` 白等 15 秒。
- **feat**：`tools/bench-recall.mjs`——实测 10k 条召回 26.6ms（增量 2.4µs/条）。
- **fix(pack)**：`files` 白名单补 `io.mjs`；`clean-install.mjs` 的库路径断言跟进数据落点迁移。
- `check.mjs` 107 → 111/111。

## 0.4.6 — 2026-11-23

- **fix**：`composeSoulStable` 的 ctx 白名单漏了 `personaText`，稳定段（缓存命中路径）一直没注入人格快照，只有非稳定段有。补上后两条路径一致。
- **fix**：人格快照裁剪优先在标点处收口，不再把句子砍成半截。
- **tune**：`personaMaxChars` 60 → 400（取全文），`personaMaxItems` 仍 3；稳定段预算同步提到 2000 tok，实测不削魂引条数。
- **feat(panel)**：设置页加入人格快照三项——开关 / 条数 / 单条字数。

## 0.4.5 — 2026-11-21

- 新增 `core/persona.mjs`：人格塑型快照。从记忆库 `soul` 表读 active、importance≥2、未沉底（`decay:沉底@`）、非 daily 的条目，带日期渲染成【我记下的自己】。不存新设定；读不到库 / 非 meow 结构就返回空，绝不自己编。
- `core/soul.mjs`：`composeSoul` / `composeSoulStable` 接受 `personaText`，插在禁令/外交之后、记忆指针之前。core 仍零宿主依赖，读库在 adapters。
- `core/config.mjs`：新增 `personaInjection`（默认 true）、`personaMaxItems`（3）、`personaMaxChars`（60）。
- `adapters/dsh/prestep.mjs`：每次 pre-step 读快照并传入。轻量版现场查库、不落盘；`stale` 钩子已占位，正式版换实现不动调用方。
- `check.mjs` 新增 R15：只取合规条目、带日期、可裁剪、无库/非 meow 结构不崩。100/100 + O* 11/11。

## 0.4.4 — 2026-11-21

- **阶段衰退（记忆系统第 4 条）**：`memory/decay.mjs`，两档沉底、永不删。
  - 判据：`status=active`、`lifecycle` 不是 pinned/daily、`importance ≤ 2`、`last_accessed_at || created_at` 超过 `minIdleDays`（默认 45 天）。lesson 额外排除 `corrected=1`。
  - 第一档 sink：`importance-1`（最低 1），keywords 追加 `decay:沉底@YYYY-MM-DD`。
  - 第二档 stale：沉底满 `relabelDays`（默认 30 天）且期间没再命中 → `status='stale'`，原文一字不动。
  - **标记带 `decay:` 前缀**：dsh-toy「潮」的八档里正好有一档叫「沉底」，裸词被当成衰退标记会误杀真实条目（真库预览时当场撞到）。裸词原样保留，只追加自家标记。
  - 动手前 `VACUUM INTO` 备份并逐表核对行数，对不上就停；apply 前重新预览校验，名单过期直接拒绝；事务写，失败回滚。
  - `tools/decay.mjs`：默认只预览，`--apply` 才动；`--days / --relabel-days / --max-importance / --tables / --json`。
  - 兼容 meow 七层表与 builtin 单表 `memories`。
  - 自测：`tools/selftest-decay.mjs` 12 条；`check.mjs` R14；99/99 + O* 11/11；依赖方向 27 文件 PASS。


## 0.4.3 — 2026-11-21

- **when 命中计数（记忆系统第 3 条前半：先把数据架子搭起来，暂不调权）**。
  - `when_index` 加三列 `hit_count` / `bad_count` / `last_hit`；`ensureWhenTable` 先用 `pragma table_info` 判缺哪列再 `alter table add column`，老库原地升，不重建、不动旧行。
  - `memory/when.mjs` 新增 `bumpWhenHit` / `markWhenBad` / `readWhenStats`；`putWhen` 的 upsert 不碰计数列。
  - `adapters/dsh/prestep.mjs`：命中就记账，**dry-run 也记**；并且 dry-run 也进冷却。原来 dry-run 跳过冷却，同一条每步都命中，日志里的命中数是假的——数据失真比没数据更糟。
  - `tools/when-stats.mjs`：`--db` 看排行（命中/误报/最近命中）；`--bad <level>#<id>` 手动标误报；`--json` 给机器读。
  - 自测：`selftest-when` 23→31 条（计数 / 误报 / 缺 id / 老表补列 ×3）；R13 加「dry-run 也要记账」断言；`check.mjs` 98/98。
  - **日志降噪**：未命中的 `when-scan` 每 10 步一行（行内带 `steps=` 累计 / `miss=` 累计，命中率的分母不丢）；`no-tool-call` 同样首次照写、之后每 10 步一行。soul.log 实测已 10 MB / 36 002 行，每步一行的写法撑不住。
  - 为什么先只做计数：调权没有 hit/bad 样本就是拍脑袋。dry-run 这几天顺手把数据攒了，有样本再定权重怎么改。




## 0.12.16 — 2026-11-28

矩阵审计第三项：脑区投影 own 判据准确性抽样。

- `scripts/audit-room-profile-accuracy.mjs`（新，只读）：按支持句数分层，
  同时抽样 `room_profile(kind='own')` pair 与 `room_projection` 证据句。
- 报告 `docs/AUDIT-ROOM-ACCURACY-2026-11-28.md`：
  - 句级投影抽样判对 34/48（70.8%）；salient 12/12，executive 8/12，
    procedural 6/12，spatial 8/12。
  - own pair 仅 19.4% 至少一个词命中房间锚词；pair 是索引，不是判据。
  - 假阳性来源：`要不要` 含 `不要`、表格行、截断片段、`从…到…` 数值/比喻。
- 方向修正：核心判据落「命题记录」层（anchor/trigger/evidence），
  `room_profile` 的 pair 降级为索引；频次不参与正确性判断。

## 0.12.17 — 2026-11-28

脑区投影边界收紧，句级抽样准确率 70.8% → 87.5%。

- `tools/hunxi-project.mjs`：
  - `CONSTRAINT` 排除 `要不要`、`能不能`、`不要求`、`我记得`、
    `别人 / 别的 / 特别`；去掉描述性 `只能`，保留规范性 `只许`。
  - 表格行、截断片段（`：」「（` 等结尾）不进投影。
  - `PROC_TRIGGER` 改为「触发 + 就/动作」，`每次` 必须跟动作；
    去掉裸 `默认 / 习惯 / 总是`。
  - `SPATIAL_REL` 去掉泛化 `从…到…`；`放在…之前` 不算空间位置。
- 真库重建：`room_projection` 10,007 → 5,017 句；
  `room_profile(own)` 37,505 → 17,823 pair。
- 同 seed 复测：句级判对 34/48 → **42/48（87.5%）**；
  executive 11/12、procedural 8/12、salient 12/12、spatial 11/12。
- pair 锚词承载率仍只有 23.0%：pair 继续只当索引，核心判据落命题层。
- 报告：`docs/AUDIT-ROOM-ACCURACY-2026-11-28.md`。

## 0.12.18 — 2026-11-28

命题级过审门槛 `gate-v1`：pair 降级为索引，误判不再直接过审。

- `core/tree/claims.mjs`（新）：`gateSentence(text, terms, {rooms})`，
  G0 证据形态 / G1 论元结构 / G2 脑区判据 / G3 语气四道闸；
  `approved` 才进核心，`rejected` 留作负样本。
- `tools/hunxi-claims.mjs`（新）：读 `room_projection`，按 `sent_id#off`
  回原文切证据，重建 `prop_claim`；默认 dry-run，`--apply` 先
  `VACUUM INTO` 备份再写。
- `scripts/test-claims.mjs`（新）：把已误判过的真实句子固化成 17 条回归：
  疑问句、表格行、截断、`一旦…就…` 因果、`写进记忆` 元话语；
  同时保住 `必须先确认`、`先提交再开工`、`怕黑`、`放到目录` 等真命题。
- 真库：`prop_claim` 5,060 行；approved 2,795 / 124 / 485 / 80
  （executive / procedural / salient / spatial），覆盖率低处显示未审，
  不拿 pair 频次补。
- 报告：`docs/PROP-CLAIM-GATE-2026-11-28.md`。

## 0.12.19 — 2026-11-28

查询侧接上 approved 命题：pair 只召回，命题才开门。

- `tools/hunxi-project.mjs`：
  - `--report` 的随机句级联改为「approved 命题是门票」：
    `pair / contain / source` 只能加证据，不能单独让房间进入级联。
  - `--queries` 只拿 `room_profile` pair 去查 `claimPairsByRoom`；
    没有 approved 命题匹配就不开门；老库无 `prop_claim` 时回退旧行为。
- 全库 dry-run：随机 1000 句 approved 14 · 三判据 11 · 两判据 0 ·
  单判据(联想) 2 · 无 986；最近 100 条 user 查询开门 17 条。
- 报告：`docs/PROP-CLAIM-GATE-2026-11-28.md` 增「查询侧接线」。

## 0.12.20 — 2026-11-28

`prop_claim.evidence` 敏感串遮蔽：派生表不复制号码/邮箱/密钥。

- `core/tree/claims.mjs`：新增 `redactEvidence()`；手机号、QQ/微信号、
  邮箱、`sk-/pk-/api-` 密钥串写入前替换成占位符。
- `tools/hunxi-claims.mjs`：`prop_claim.evidence` 统一走遮蔽；
  精确定位仍靠 `sent_id + offsets`，原文 frag 不动。
- `scripts/test-claims.mjs`：加一条遮蔽回归。

## 0.12.21 — 2026-11-28

命题门槛收口：兜底论元必须落在原文内，负数/比喻/负向指令不过审。

- `pickLiteral()` 改为只返回 span 的子串，修掉 `anchorRel=-1` 的假偏移。
- 空间房排除 `没有/并没/没写/没放/没存` 与 `同一个道理/就像/比喻`。
- 程序房排除整句含 `不用/不必/无需` 的负向表达。
- 真库重跑：approved executive 2,823 / procedural 124 / salient 485 / spatial 76。
## 0.12.22 — 2026-11-28

命题门槛 gate-v2：pair_a/pair_b 升级成依存角色，谓词不再冒充宾语。

- `core/tree/claims.mjs`：
  - `gate-v2`；新增 `predicate` 与 `role_a/role_b`，`pair` 按角色排序。
  - 执行房改「约束词所在小句找 subject + 右小句 predicate/object」；
    程序房 `(condition, object)` / `(condition, action)` / `(action, action)`；
    空间房 `(theme, place)`；显著房 `(affect, object)`。
  - 单字谓词命中不再依赖分词器；被更长词包住时跳过（`包括` 里的 `包`）。
  - 名词短语取后（`大段日志` → `日志`），宾语限定在谓词所在小句。
- `tools/hunxi-claims.mjs`：表结构加 `predicate*` / `role_a` / `role_b`。
- `scripts/test-claims.mjs`：加 4 条依存角色回归。
- 真库重跑：`prop_claim` 5,493 行；approved executive 2,618 /
  procedural 131 / salient 523 / spatial 82。
- 偏移回指：8,955 个角色偏移逐条回原文切片，`bad=0`。
- 验证：test-claims 17/17 + 角色回归；查询侧 `--queries 100`
  两判据 19 / 单判据 0 / 无门 81。
- 报告：`docs/PROP-CLAIM-GATE-2026-11-28.md` 更新到 gate-v2。

## 0.12.23 — 2026-11-28

查询侧部分词候选：只召回，不自己开门。

- `tools/hunxi-project.mjs`：从 approved `prop_claim` 建 `claimTermsByRoom`；
  `--queries` 里只有命中完整 claim pair 才进入 `hits`；
  额外部分词命中只加 `partial` 第二判据，孤立的 partial 只计候选、不投票。
- 最近 100 条 user 消息：两判据 19 · 单判据 0 · 无门 81；
  部分词候选未开门 68；开门 executive 14 / spatial 4 / procedural 3。
- 文档补「partial 不能自己开门」的边界。

## 0.12.24 — 2026-11-28

执行房一句多命题：按小句拆约束，不再让第一条吞掉后面。

- `core/tree/claims.mjs`：`executive()` 先按 `，,。；;\n` 切小句，
  每个小句独立跑 `CONSTRAINT_RE`；`gateSentence` 统一接收数组。
- `tools/hunxi-claims.mjs`：一条投影句可写多条 claim；
  `claim_id` 第二条起加 `#2` 后缀，主键仍唯一。
- `scripts/test-claims.mjs`：加「核心必须保留，日志必须删掉」2 条回归。
- 真库重跑：`prop_claim` 5,622 行；approved executive 2,629 /
  procedural 131 / salient 523 / spatial 82。
- 偏移回指 8,845 个，`bad=0`；claim_id 无重复；integrity ok。
- 查询侧 `--queries 100`：两判据 21 · 单判据 0 · 无门 79；
  部分词候选未开门 67；开门 executive 16 / spatial 4 / procedural 3。

## 0.12.25 — 2026-11-28

文档术语统一：技术表述用「脑区 / region」，界面词保留「房间」。

- `docs/HUNXI.md`：把「房间/同房/跨房/情景房/空间房/程序房/执行房/显著房」
  统一成「脑区/同脑区/跨脑区/情景脑区/空间脑区/程序脑区/执行脑区/显著脑区」；
  不改代码里的房间 key，也不改 UI 文案。
- 对应待办：`t-mwz4a5q9-9ktk`。

## 0.12.26 — 2026-11-28

发布验收收口：R5 隐私扫描只扫发布面，R9 补齐版权头。

- `scripts/verify-release.mjs`：
  - R5 改为只扫 `package.json files` 白名单里的发布面文件；
    内部 `scripts/` 审计/基准工具不再参与，避免误报私有工作区路径。
  - R5 现在会展开 `files` 里的目录项。
- `docs/*.md`：本机绝对路径替换为 `<用户目录>` / `<工作区>` / `<仓库>` / `<私有目录>`。
- `scripts/test-keywords.mjs`：补版权头，R9 通过。
- `tools/tree-query.mjs`：`--scene` 的 embedder/model 默认值改读环境变量，
  不再硬编码私有目录。
- `node scripts/verify-release.mjs` → ALL PASS（R7 本机私人 soul 验收仍按设计 SKIP）。

## 0.12.27 — 2026-11-28

程序房一句多命题：按句号/分号/换行切段，各段独立匹配触发规则。

- `core/tree/claims.mjs`：`procedural()` 拆成 `proceduralOne()` + 分段 wrapper；
  `PROC_ACTION` 补 `改/动`，避免「先看日志再改代码」被误判为没有动作。
- `scripts/test-claims.mjs`：加「先提交一次再开工；先看日志再改代码」2 条回归。
- 真库重跑：`prop_claim` 5,622 行；approved executive 2,629 /
  procedural 165 / salient 523 / spatial 82；shape_missing 1,711。
- 偏移回指 8,931 个，`bad=0`；claim_id 无重复；integrity ok。
- 查询侧 `--queries 100`：两判据 21 · 单判据 0 · 无门 79；
  部分词候选未开门 67；开门 executive 16 / spatial 4 / procedural 3。

## 0.12.28 — 2026-11-28

空间房一句多命题：按句号/分号/换行切段，段内可匹配多个位移关系。

- `core/tree/claims.mjs`：`spatial()` 拆成 `spatialOne()` + 分段 wrapper；
  每个 `SPATIAL_REL` 匹配各成一条主题-处所命题。
- `scripts/test-claims.mjs`：加「备份放在目录里；日志移到缓存里」2 条回归。
- 真库重跑：`prop_claim` 5,625 行；approved executive 2,629 /
  procedural 165 / salient 523 / spatial 85；shape_missing 1,710。
- 偏移回指 8,940 个，`bad=0`；claim_id 无重复；integrity ok。
- 查询侧 `--queries 100`：两判据 21 · 单判据 0 · 无门 79；
  部分词候选未开门 67；开门 executive 16 / spatial 4 / procedural 3。
