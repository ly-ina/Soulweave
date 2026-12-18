# Soulweave · 魂织

### 🌙 同一会话，切换聊天与工作

在 DSH 桌面端的插件管理中启用可选组件 `soulweave-chat`（默认关闭）。若安装过独立版 `dsh-moon-chat`，请先停用独立版，避免接口冲突。重新打开桌面端后，点击原生输入框旁的「工作 / 聊天」，或按 `Ctrl+Alt+M`。

聊天模式只保留只读工具 `soul_recall`，其余模型工具临时隐藏，人格注入和原始对话保留；聊天模式提示只在新会话首轮或压缩后首轮注入一次。切回工作模式即可恢复。请等当前回复结束后切换。此功能不删除已有工具记录，不保证缓存命中率或费用降幅，也不代替权限控制。适用于本机所有者，依赖 DSH 0.3 系列桌面接口。

[![CI](https://github.com/ly-ina/Soulweave/actions/workflows/ci.yml/badge.svg)](https://github.com/ly-ina/Soulweave/actions/workflows/ci.yml)
![Node](https://img.shields.io/badge/node-%E2%89%A522.5-339933)
![deps](https://img.shields.io/badge/npm%20deps-0-blue)
![License](https://img.shields.io/badge/license-proprietary-red)
![version](https://img.shields.io/badge/version-0.15.1-8b5cf6)
![check](https://img.shields.io/badge/check-153%2F153-22c55e)

> 给 DeepSeek Harness 装一层**人格 + 记忆**。
> 自建三层索引、自建记忆图，自己跑 PPR 与 RRF——**运行时零依赖**。
> 不是把聊天记录存下来，是让 AI 每次开会话先想起自己是谁，干活时知道该去哪儿翻旧账，想不起来时知道怎么找回来。

DSH 开一个新会话，模型对你的全部了解就只剩当前这一屏对话。昨天定的规矩、上周骂过它的毛病，一样不剩。

魂织在**会话开头**（或上下文压缩之后）注入一小段「魂引」，之后每轮只换其中的「现状」部分：

```text
【魂引 · 人格】
身份：蓝汐，伊纳叫我小汐，我喊伊纳。中文；直接执行，结论在前。
认知：先取证；人比任务重。省在轮数不省话。
禁令：未验证不写成已修复；不动 vault、不删原文。

【魂引 · 现状】
2026-11-24 21:23 周二 · ~/projects
在场：dsh_work · 可检索 5 条 → soul_recall
【分区】work 334 · intimacy 18 · relations 3 · rules 22 · misc 23
```

一共两千字上下，只占上下文很小一角，但足够让模型认出「这是我待过的地方」。

---

## 30 秒看一次真实召回

```bash
node scripts/demo.mjs                      # 默认三条真查询
node scripts/demo.mjs "上个月 文件夹 加密"   # 自己给查询
```

输出（真库，2026-12-02）：

```text
## 文件夹 加密
时间窗：（没提到时间）
结果：矩阵命中 3 条 · 93.1ms
  - session-8a813a0b-…:t5098  score=23.503
    太强的加密反而会导致自己可能也解不开。所以要弱但不能复制的方法（思考）

## 上个月 摘要 定位
时间窗：上个月(2026-11-01~2026-11-30)
结果：矩阵低置信，不注入 · 83.3ms
```

它不只会说「命中了什么」，还会说**为什么是这条**：时间窗落在哪、窗内有几条、没有就诚实退回全量。
召回哑火的回合另有一份证据：`scripts/recall-miss-report.mjs` 读 `<stateDir>/recall-miss*.jsonl`，按天 / 原因 / 高频查询词摊开，用来复盘「本来该被想起、却没被想起」的时刻。

---

## 不是套壳：四层地基全是自己写的，运行时零依赖

第一眼很容易把它当成「给模型塞一段 MEMORY.md」。不是。魂织自己管数据库、自己切原文、自己建索引、自己跑图扩散，`package.json` 里 **dependencies 是空的**。

四层，一层都没外包：**存储**（`node:sqlite`）→ **索引**（frag → summary → kw 树）→ **记忆**（图 + PPR 扩散）→ **装配**（DSH / MCP / SDK 三个入口共用同一套 `core/`）。

零依赖到什么程度：

| 常规做法 | 魂织 |
|---|---|
| `import fs from 'node:fs'` 满仓库 | 宿主能力全部经 `io.mjs` 注入，`core/` `memory/` `storage/` 里 grep 不到一个 `node:` |
| `import path from 'node:path'` | 手写 `path.mjs`（238 行），跨平台 |
| `crypto.createHash('sha256')` | 手写 `sha256.mjs`（113 行），纯 JS |
| `better-sqlite3` / `sql.js` | Node ≥ 22.5 自带的 `node:sqlite`，全仓唯一放行点 |
| 装个向量库才敢叫检索 | 没有向量也能跑；有向量就 RRF 合并名次，没有就纯 BM25 |
| 嘴上说「分层了」 | `tools/check-layers.mjs` 每次 CI 机械校验，违规直接红 |

这不是洁癖，是拿约束换可移植性：拷一个目录，`node install.mjs`，跑起来。没有 `node_modules` 地狱，没有原生模块编译，没有「换个 Node 版本全崩」。

## 索引不是装饰：一棵树 + 一张图

检索不是 `LIKE '%关键词%'`。

**树索引（原文层）**：每轮对话切 `frag`（3 万条，能定位到句），压成 `summary`（8 千条，≤220 字，坏了能从 frag 重建），再抽出 `kw`（6 千个词）挂在摘要上。查询先分词，在 **L2 词图**上扩散 1–2 跳找同现词，再沿 `kw_link` 的权重落到摘要——不是关键词硬匹配，是「你说的词，和原文里的词，在同一个句子里一起出现过多少次」。

**图扩散（记忆层）**：723 条记忆、5934 条边。边不靠词重叠连，靠情景关联系数：两条记忆的 `when_ctx` 在 tool / pathPattern / timeWindow 任一项相等，才连一条 `same-scene`。第六路召回从本轮注入的记忆出发跑 PPR：

```text
rank(v) = (1-α)·p(v) + α·Σ_u w(u,v)/deg(u)·rank(u)
```

硬约束：**只走 2 跳**，超过 2 跳权重强制归零——不靠阻尼自然衰减，因为衰减到 3 跳还有余量，会破坏「只联想两层」的语义。枢纽节点 `deg > P95` 时转移再乘 `1/log(deg)`，防止一个万能节点把整张图吸干。α 默认 0.6；Context Momentum 的接线已排进下一版，压缩过就降速、冷启动就敢跑。

**混合召回**：BM25 与向量各出一份名次，用 RRF（k=60）相加——只看名次，不做跨量纲加权求和。没有向量模块就原样回退：重排是加分项，绝不把原有能力搞挂。

## 能自证

| 项 | 现在 |
|---|---|
| 自检用例 | **151** 项 + O* 11 项，全绿 |
| 分层守卫 | `core/` `memory/` `storage/` 零 `node:` import，机械校验 |
| API 文档 | 从源码 JSDoc 生成，`--check` 过期即红 |
| CI | Windows / Ubuntu / macOS × Node 22 / 24 五格 |
| 摘要层召回基准 | gold-50 产品口径：R@5 **0.940** / Hit@1 **0.680** / MRR **0.769**（50 题，2026-12-06 分块后复跑）；gold-train-92 产品口径：R@5 **0.745** / Hit@1 **0.489**（92 题，含 memprobe 长条目） |
| 安装包 | `npm pack --dry-run` 每次跑 |

数字都是从自己库里长出来的（截至 2026-12-03）：**45 010** 条 frag · **9 557** 条 summary · **23 082** 个词 · **77 328** 条词边 · **775** 条记忆 · **5 934** 条记忆边。

召回基准不是库规模：`bench/gold-50.jsonl` 是 50 条人工标注的真实问法，脚本 `node scripts/bench-gold.mjs` 只读跑，指标为 R@5 / Hit@1 / MRR。2026-12-06 分块后复跑产品口径为 **0.940 / 0.680 / 0.769**；同一次运行的等权 RRF 对照 Hit@1 仍低 18 点左右，pin1 修的就是这个排序错位。50 题以 real 为主，看不到 memprobe 长条目；`bench/gold-train-92.jsonl` 是更大的尺子（42 real / 37 semantic / 13 ambiguous），产品口径 R@5 **0.745** / Hit@1 **0.489**，其中 semantic 组 R@5 0.541——memprobe 一条塞多件事时整条向量会被稀释，0.14.2 用块级召回补的就是这一段。blind-30 单独封存，调参期间不读。样本量小，别把小数第三位当结论。完整口径、分题型数字与「这算好还是差」的判断见 [bench/README.md](bench/README.md)。

它不是一个 `MEMORY.md`，也不是把历史一股脑塞进 context。三层各司其职：
**frag（原文）→ summary（压缩）→ kw（词）** 是索引，**memories** 是珍藏，**memory_edge** 是它们之间的路。

## 它解决什么

| 问题 | 魂织的做法 |
|---|---|
| 新会话就失忆 | `soul.md` 三节（身份 / 认知 / 禁令）首轮注入，永不丢 |
| 旧事想不起来 | `soul_recall` 多源检索：记忆库 · 封存段 · 笔记 · 场景卡 · 规则原文 · 原文库 |
| 同一个错反复犯 | 被纠正的事写进 `soul.md` 的「反哺」节，长期生效 |
| 上下文塞满无关记忆 | 只注入索引和计数，正文按需查；预算不够就按固定顺序降档 |
| 依赖一堆插件 | 零 npm 依赖，不装 meow / 封存 / 原文库也能跑（对应源直接不注册） |

---

## 30 秒跑起来

需要 **Node.js ≥ 22.5**（运行时用自带的 `node:sqlite`，**不装任何依赖**）。

**1. clone 到固定位置**（之后升级就是 `git pull`）：

```bash
git clone https://github.com/ly-ina/Soulweave.git ~/.dsh/plugins/dsh-soulweave
```

Windows 用 `%USERPROFILE%\.dsh\plugins\dsh-soulweave`。

**2. 跑安装器**：

```bash
node ~/.dsh/plugins/dsh-soulweave/install.mjs
```

它会：把 `dependencies` 写成 `link:<本目录>`、把包名追加进 `dsh.profile.bundles`、建 `node_modules/@ly-ina/dsh-soulweave` 链接、复制 `soul.example.md → soul.md`（已存在则跳过），最后打印要贴进 `cordis.patch.yml` 的配置。

- `--dry-run` 先看要改什么，不动盘；
- 有多个 profile 时用 `--profile <名字>`；
- 重复执行是幂等的，不会重复写。

**3. 指人格路径**——把安装器打印的那段贴进 profile 的 `cordis.patch.yml`：

```yaml
- id: soulweave
  name: "@ly-ina/dsh-soulweave"
  config:
    soulPath: /path/to/soul.md
```

> `config` 是**整体替换**，不是深合并。要调参数就一次写全，参考包里的 `cordis.patch.yml`。

**4. 重启 DSH**（整进程重启，不是热重载）。`soul.md` 不存在也不报错，只是少了人格那一节。
<details>
<summary>不想手动折腾？把安装交给 DSH 里的 AI</summary>

把下面这段整段复制给有文件读写权限的 AI：

```
请帮我在本机安装 DSH 插件 Soulweave（https://github.com/ly-ina/Soulweave）。

1. 先找到当前 DSH 的 profile 目录：通常是 ~/.dsh/profiles/<名字>，以其中 package.json
   含 dsh.profile.bundles 的那份为准。找不到就问我，不要猜。
2. 把仓库 clone 到本地固定目录，比如 ~/.dsh/plugins/dsh-soulweave。
3. 在 profile 的 package.json 里改两处：
   - dependencies 里加 "@ly-ina/dsh-soulweave": "link:<clone 路径>"
   - dsh.profile.bundles 数组里追加 "@ly-ina/dsh-soulweave"
   改之前先备份 package.json。
4. 在 profile 的 node_modules 下建链接：Windows 用 junction，macOS/Linux 用 symlink。
5. 把 <clone 目录>/soul.example.md 复制成 <clone 目录>/soul.md。
   内容先别写死，过来问我希望它记住什么。
6. 整进程重启 DSH，不是热重载。
7. 重启后验证两件事：
   - <DSH_HOME>/soulweave/soul.log 在重启后有新的 inject 行；
   - 15 个 soul_* 工具都在（soul_toolout 只在 biliDbPath 指向的库存在时注册）。
任何一步失败，把报错原文贴出来，不要猜着改。
```

</details>

---

## 升级

不经过 npm，也不用手动迁移数据。三条命令：

```bash
cd ~/.dsh/plugins/dsh-soulweave
git pull --ff-only
node install.mjs      # 幂等：重挂 link，不动 soul.md，也不动记忆库
# 然后重启 DSH
```

- **数据自动跟上**：打开旧库时会自动补新增的列（`core/tree/schema.mjs`），不需要跑迁移脚本。
- **确认版本**：`node -p "require('./package.json').version"`。
- **回滚**：`git log --oneline` 找到上一个版本 → `git checkout <sha>` → `node install.mjs` → 重启；
  动之前先把 `<DSH_HOME>/soulweave/soul-memory.db` 复制一份，这是唯一不能重建的东西。
- 仓库没有发布 tag 之前，`git pull` 就是唯一的升级通道；想看自己落后多少：`git log --oneline HEAD..origin/main`。

---

## 当库用（不装 DSH）

`import ... from '@ly-ina/dsh-soulweave'` 拿到的是 DSH 插件入口，会连带拉进 `adapters/dsh/*`。只想用数据层就走 `./sdk` 子路径：

```js
// 稳定契约：只有这些承诺语义化版本（20 个）
import { putMemory, search, routeRecords, anchorOf } from '@ly-ina/dsh-soulweave/sdk'

// 内部面：随时可能改签名/改名，不承诺
import { parseSoul } from '@ly-ina/dsh-soulweave/core'
```

`sdk.mjs` 里一个宿主模块都不 import，单独用 node 就能加载。导出越多承诺越多，所以这里只放 20 个核心。

现在有**两条轨道**：

| 入口 | 导出数 | 性质 |
|---|---|---|
| `soulweave/sdk` | 20 | 承诺面，改签名算 breaking |
| `soulweave`（主入口） | 31 | 20 承诺 + 11 个装配/默认导出 |

主入口的额外导出是为兼容 0.5.x 旧消费者保留的，**不承诺稳定性**；新代码一律用 `soulweave/sdk`。0.13 起不再计划移除这些导出——没有 npm 外部消费者，收缩面只会带来无收益的 breaking 改动；它们会一直保留，但**始终不在承诺面内**。`check.mjs` 的 R33 把这条钉住：静态走一遍依赖图 + 独立进程加载，再断言「核心必须在、总数不许超 40」。可跑的样例见 [examples/node-cli.mjs](examples/node-cli.mjs)；完整的「建库 → 写记忆 → 写待办 → 读现状段」五步闭环见 [examples/sdk-quickstart.mjs](examples/sdk-quickstart.mjs)。

---

## 魂引是怎么拼的

魂引分两段，注入时机不同：

| 段 | 内容 | 什么时候注入 |
|---|---|---|
| **稳定段** | 人格 · 规则索引 · 我记下的自己 | 会话首轮，或上下文压缩后 |
| **现状** | 时间 · 工作区 · 在场 · 可检索 5 条 | 每一轮 |

稳定段不重复注入，省下的 token 给对话。现状每轮刷新，模型因此知道「现在几点、在哪、手上有什么」。

---

## 四个概念

**`soul.md`** — 人格。只认 `## 标题` 分节 + 每行一条 bullet。缺了它「我是谁」就变了，才写这里；越写越短。

**`memory/<zone>.md`** — 分区经验。`work` / `intimacy` / `relations` / `rules` / `misc` 一区一个文件。只影响活干得好不好。

**记忆库** — SQLite，一句话能说完、要能被检索到的原子事实与教训。写入只走 `soul_remember`。

**预算** — 魂引默认 1000 token 上限。不够时按固定顺序让位：先砍【路由】【怎么查】和「我记得」，再削每节条数（5→3→2→1），最后才截单条字数。**任何档位三节都至少留 1 条**——缺一节就不是完整的我，这条比省 token 优先。

---

## 触发词与关键词

在正文里另起一行写 `※记` / `※办` / `※结`，分别落成记忆 / 待办 / 结账。
行尾可以顺手带关键词，写入时自动归一化（全半角、大小写、常用繁简、包裹标点），
命中库里已有写法就复用，没有才新建——不需要手工维护同义词表：

```
※记：把小小纳挂到重启键上 ｜ 关键词：小小纳、重啟
※办：明天 09:00 交材料（关键词：材料）
```

动词表在 `core/record-extract.mjs` 的 `TRIGGER_VERBS`；以后加动词只加一行，
再到 `memory/route.mjs` 注册对应 handler，解析层不用改。

落库成功后，条目会同步进词网（`summary` / `kw` / `kw_link`）：正文抽词之外，
手写关键词直接抬进图，所以 `※记` 时顺手写的那两个词就是以后能检索到的节点。
桥接按记忆/待办 id 幂等，同一事件重复消费不会在词网里长出第二份。

老条目补图（默认只统计，不写库）：

```bash
node scripts/backfill-net.mjs            # dry-run，看要补多少
node scripts/backfill-net.mjs --apply    # VACUUM INTO 备份后写入
```

历史原文补图（把旧会话按 turn 切回词网；默认 dry-run，写前自动备份）：

```bash
node tools/build-tree.mjs --db <soul.db> --limit 200   # 抽样看切块/抽词质量
node tools/build-tree.mjs --db <soul.db> --apply       # 全量写入
node scripts/build-vectors.mjs                          # 补 summary_vec（只算缺失）
node scripts/build-scenes.mjs --apply                   # 重算语境中心
```

`--db` 也可用 `SOULWEAVE_SOUL_INDEX_DB` 指定；tool 消息不进 frag，session summary 不二次切。
重跑幂等：同一 turn 覆盖旧 summary/frag，不会留下没人引用的孤儿片段。

---

## 工具（15 个）

**读写**

| 工具 | 作用 |
|---|---|
| `soul_recall` | 多源检索，≤1200 字，带定位 |
| `soul_remember` | 写记忆的唯一入口；给 `id` 就是更新 |
| `soul_persist` | 把被纠正过的 lesson 追加到 `soul.md` 的「反哺」节，默认 preview |
| `soul_todo` | 列未结待办 / 标记完成 / 恢复 |
| `soul_project` | 一个项目的全景：未结 todo · 项目记忆 · 可检索条数 |

**审计与维护**

| 工具 | 作用 |
|---|---|
| `soul_audit` | 记忆体检：分层统计 · 近重复 · 关键词 · 过旧 · 归档候选 |
| `soul_archive` | 选择性归档（默认 dry-run，apply 前先 VACUUM 备份，永不删除） |
| `soul_tier` | 常驻名单审计（降权只对 meow 七层库有效） |
| `soul_cue` | 补全记忆 cue（规则生成，不调模型；只对 meow 七层库有效） |
| `soul_surface` | 把旧注入从模型视图里遮掉（只遮不删，日志原文一条不动） |

**其它**

| 工具 | 作用 |
|---|---|
| `soul_relations` | 读/写关系层（给 `add` 就追加到今天） |
| `soul_mood` | 读/写情绪状态（给 `mood` 就写三键） |
| `soul_capabilities` | 能力清单 / 按本轮任务给 3–5 个建议 |
| `soul_toolout` | 工具输出归档（库不存在时不注册） |
| `soul_open` | 展开上一轮召回的备选 / 按摘要 id 点回原文 |
| `soul_day` | 按天看摘要聚成的事件，每段带原文指针 |

注入消息的 `source.kind` 固定是 `soul`，历史识别依赖它。

---

## 配置

最常用的几项，写在 profile 的 `cordis.patch.yml`：

| 键 | 默认 | 说明 |
|---|---|---|
| `soulPath` | `<插件目录>/soul.md` | 人格文件（只读） |
| `autoInitSoul` | `true` | 首装没有任何 `soul.md` 时自动落一份最小骨架（只写一次，不覆盖） |
| `memoryBackend` | `builtin` | `builtin` / `meow`（只读老库）/ `none` |
| `memoryDbPath` | `<stateDir>/soul-memory.db` | 记忆库路径 |
| `soulMaxTokens` | `1000` | 魂引上限，最高 8000 |
| `totalMaxTokens` | `950` | 四类注入合计上限 |
| `recallLimit` | `3` | `soul_recall` 默认条数（上限 5） |
| `rulesDir` | 空 | 规则原文目录；稳定段只注入标题索引 |
| `soulIndexDir` | 空 | 原文库目录（含 `query.py`） |
| `sealedSegmentsModule` | 空 | 封存模块路径或包名 |
| `hybridSearch` | `false` | BM25 + 向量名次合并（RRF） |

完整配置表、混合召回、设置面板说明见 [docs/CONFIG.md](docs/CONFIG.md)。

---

## 权限边界

装之前先看清，这几条都是**默认就会发生**的：

| 能力 | 默认行为 | 边界 |
|---|---|---|
| 注入 | 会话首轮注入魂引，之后每轮更新现状 | 只读 `soul.md`；认不出的内容不注入 |
| `soul_persist` | **会写 `soul.md`**：把 lesson 追加到「## 反哺」 | 只追加、不重写前三节；默认 preview，落盘前备份 |
| 记忆库 | 自带 SQLite，落 `<stateDir>/soul-memory.db` | 不联网、不外发；`memoryBackend: "none"` 可全关 |
| `soul_archive` | 只改 `status` 字段 | 永不删除；apply 前 `VACUUM INTO` 备份 |
| `soul_surface` | 折叠会话历史（surface replace） | 只遮不删；拿不到会话对象就报错，不直接改 `.zstd` |

其余改数据的工具都显式 `preview` 优先，`apply` 要 `confirm: true`。

---

## 已知限制

- **旧七层库只迁了 active。** `tools/migrate-legacy.mjs` 把 active 条目搬进 builtin 池（主库 492 + lumi-game 168）；archived / stale 仍留在旧库只读留档。
- 零 npm 依赖；SQLite 用 Node 自带 `node:sqlite`（Node ≥ 22.5）。
- `soul_tier --apply` 依赖 meow 七层表结构；`builtin` 下会明确返回「只支持 meow」，不假装成功。
- `soul_surface` 需要宿主提供会话对象，拿不到就明说。
- `soul_toolout` 依赖外部 billion-context 的 `index.db`；库不存在时不注册该工具。
- Linux / macOS 下原文库默认找 `python3`（Windows 为 `python`），可用 `soulIndexPython` 覆盖。
- 没有在真实 Linux / macOS 机器上长期跑过；CI 已在 Ubuntu + Windows × Node 22/24 四格验证。

---

## 开发

```bash
node check.mjs                 # 自测；项数随用例增加，全绿才算数
node clean-install.mjs         # 按 files 白名单复制到临时目录，R1..R8 OK
node tools/check-layers.mjs    # 分层依赖守卫
node tools/gen-api.mjs --check # API 文档是否与源码同步
```

CI 跑以上四项 + `npm pack --dry-run`，矩阵 Windows / Ubuntu × Node 22 / 24。

### 分层约束（改代码前先看这条）

`core/`、`memory/`、`storage/` **一律不许 `import 'node:*'`** —— 0.13 起已全部做到，连 `path` / `crypto` / `url` 也不许，
也不许直接读 `process.env`。宿主能力统一走仓库根的 `io.mjs`：

```js
import { statSync } from '../io.mjs'   // ✅ core/ / memory/ / storage/ 都是这个相对路径
import { statSync } from 'node:fs'     // ❌ check-layers 会拦
```

零依赖的纯函数不注入，直接用同目录实现：`path.mjs`（路径运算）、`sha256.mjs`（sha256）。
Node 的宿主实现集中在 `io-node.mjs`（fs/os/进程/zstd/动态加载）和 `storage/node-sqlite.mjs`（驱动）。
入口 `index.js` 与 `check.mjs` 负责装配；SDK 用户自己 import 这两行（见 `EMBEDDING.md`）。
唯一豁免是 `storage/driver.mjs` 的 `node:sqlite`，由 check-layers 定点放行。
另外 `memory/` 不许反向 `import '../core/...'`。

这条不是建议，由 `tools/check-layers.mjs` 强制，CI 会跑。**踩过一次的坑**：
报错文案以前写「走 core/io.mjs」，但 `io.mjs` 在仓库根、`core/` 下没有这个文件，
照着改会 import 一个不存在的路径 —— 已修正为指向真实位置。

### API 文档

`docs/API.md` 由 `node tools/gen-api.mjs` 从源码 JSDoc 生成，**不要手改**。
改了签名就重新生成，CI 的 `--check` 会在文档过期时失败。

包结构、分层约束、io.mjs 单入口、混合召回、完整自测清单见 [docs/ENGINEERING.md](docs/ENGINEERING.md)。

变更记录：[CHANGELOG.md](CHANGELOG.md)。

## 为什么值得做

记忆不是台账。留在库里的应该是舍不得忘的，不是明天还用得上的。

这句话是这套东西的设计原点。所有取舍都从它推出来：魂引先省 token 不省「我是谁」；归档永不物理删除；压缩摘要必须能回溯原文；联想宁可少一条，也不塞满。

如果它对你也有用，拿去用。它是专有软件，但你可以读每一行代码。

## 许可

**专有软件，不是开源项目。** 版权归 ly-ina 所有，保留一切权利。未经版权持有人事先书面许可，不得使用、复制、修改、合并、发布、分发、再许可或销售本软件的全部或任何部分。完整条款见 [LICENSE](LICENSE)。

本项目 **0.5.6 及更早的版本**曾以 MIT 协议发布；那份许可对当时已发布的版本继续有效，原文保留在 [LICENSE-MIT](LICENSE-MIT)。0.5.7 起（含当前版本）不再以 MIT 授权。
