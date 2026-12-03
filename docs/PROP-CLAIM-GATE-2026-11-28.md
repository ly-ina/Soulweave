# 命题过审门槛（prop_claim gate-v2）

日期：2026-11-28
状态：实验落地，`prop_claim` 已写入真库
口径：准确率优先；覆盖率不够就显示「未审」，不拿频次补。

## 为什么不在 pair 上校准

pair 只记录「两个词在同一句出现过」。它没有主语、宾语、否定、语气、
论元关系——`不要·合并` 可以来自「要不要我把这份合并成规格」，
也可以来自真正的「不要合并」。这不是 pair 不够干净，是 pair 这一层
根本没有判断真假所需的字段。

所以改成：

```text
pair 命中  →  只能拉出候选
命题过审  →  才能进脑区核心
```

`room_profile` 继续保留，但降级为倒排索引；`room_projection` 是候选句；
`prop_claim` 是唯一带过审状态的命题记录。

## 表结构

`prop_claim` 每行一条命题（当前每个投影句、每个房间最多一条）：

| 字段 | 含义 |
|---|---|
| `claim_id` | `sent_id#room` |
| `sent_id` / `frag_id` | 回指原文，不复制整轮 |
| `room` | 脑区 |
| `evidence` | 证据句（敏感串已遮蔽） |
| `anchor` / `anchor_off` / `anchor_len` | 角色起点：主语/主题/条件/动作 |
| `trigger` / `trigger_off` / `trigger_len` | 约束词/触发词/位移词 |
| `object` / `object_off` / `object_len` | 真宾语或处所；谓词不再写进这里 |
| `predicate` / `predicate_off` / `predicate_len` | 谓词（动词/动作） |
| `pair_a` / `pair_b` | 这条命题映射出的 pair，供倒排索引使用 |
| `role_a` / `role_b` | `pair_a` / `pair_b` 各自的依存角色 |
| `modality` | `asserted` / `question` / `hypothetical` / `quoted` / `meta` |
| `gate_status` | `approved` / `rejected` |
| `gate_rule` | 过/不过的具体规则 |
| `gate_version` | 当前 `gate-v2` |
| `reject_reason` | 人可读原因 |

`pair_a/pair_b` 按词排序，`role_a/role_b` 跟着排序走。
角色名目前有：`subject` / `object` / `predicate` / `condition` / `action` /
`theme` / `place` / `experiencer` / `affect`。

`rejected` 不删除：它是负样本，也是「未过审」的证据。

## gate-v2 改了什么

gate-v1 是「约束词左右各挑一个词」：左边叫 anchor，右边叫 object。
中文里谓词常常出现在右边开头（`核心两节不许砍`），于是 `砍` 被当成宾语；
词表没收录时还会退回原文短片段，出现 `是·再往里搬` 这种兜底锚点。

gate-v2 改成最小依存角色抽取，不引外部句法分析器：

- `executive`：约束词所在小句找 subject；右小句找 predicate 与 object；
  没有宾语时允许 `(subject, predicate)`。
- `procedural`：触发/顺序词切出条件段与动作段，优先 `(condition, object)`，
  其次 `(condition, action)` / `(action, action)`。
- `salient`：情绪词 + 人；优先 `(affect, object)`，没有对象时
  `(experiencer, affect)`。
- `spatial`：位移词前的 theme + 位移词后的 place，谓词由 `SPATIAL_REL` 锁定。
- 单字谓词（动/砍/贴/收/跑/看/写…）不再依赖分词器收录；
  但单字命中若被更长的词包住（`包括` 里的 `包`）就跳过。
- 名词短语中心语取后：`贴大段日志` 的宾语是 `日志`，不是 `大段`。
- 宾语只在谓词所在小句里找；跨 `，/（/——` 去拉后文会配错命题。

## 四道闸

| 闸 | 查什么 | 挡什么 |
|---|---|---|
| G0 证据形态 | 非空、非表格行、非截断、非代码块、非纯 ASCII | Markdown 表格、半句、代码片段 |
| G1 论元结构 | 至少两个不同角色节点；谓词不能冒充 object | `不要·合并` 这种邻近词、同词自证 |
| G2 脑区判据 | 执行=约束+对象；程序=触发/顺序+动作；显著=情绪+人；空间=主题+位移+处所 | 跨房借词、因果陈述冒充程序、比喻当空间 |
| G3 语气 | 必须是断言；疑问/假设/整句引用/元话语不算 | `要不要…`、`如果…`、`它把…误判成…` |

程序房额外要求第二段是动作（`PROC_ACTION`），
并排除 `不是 / indexOf / 等价 / 坐标 / 原因 / 说明 / 动作` 这类解释性动作段。

空间房额外要求位移词后面紧跟的是处所，而不是后面的另一个从句；
带约束或否定式的「写进/放进」归执行房，不算空间关系。

## 真库首跑结果（2026-11-28 16:20）

`room_projection` 5,493 行，`prop_claim` 写入 5,625 行（一句多命题已展开；
其中 1,710 行连命题脚手架都没识别出，记 `G2:shape_missing`）。按房间：

| 房间 | approved | rejected | 通过率 |
|---|---:|---:|---:|
| executive | 2,629 | 1,374 | 65.7% |
| procedural | 165 | 473 | 25.9% |
| salient | 523 | 141 | 78.8% |
| spatial | 85 | 235 | 26.6% |

通过率不是目标。procedural / spatial 通过率低，说明门槛在「宁可漏，不可脏」，
这两间本来就需要更细的命题拆分；不足的覆盖显示为「未审」，不拿 pair 频次补。

主要拒绝原因：

- executive：`G2:shape_missing` 984、`G3:question` 191、`G0:table_row` 67、
  `G3:meta` 65、`G3:hypothetical` 39。
- procedural：`G2:shape_missing` 438、`G2:order` 142、`G3:question` 12。
- salient：`G2:shape_missing` 68、`G3:question` 53。
- spatial：`G2:shape_missing` 221、`G2:place` 82。

## 验证

- `node scripts/test-claims.mjs`：17/17 + 4 条依存角色回归 + evidence redaction。
- 偏移回指：3,402 条 approved 里 8,940 个 anchor/object/predicate 偏移
  逐条回原文切片，`bad=0`；claim_id 无重复。
- `PRAGMA integrity_check=ok`。
- 查询侧 `--queries 100`：两判据 21 · 单判据 0 · 无门 79；
  部分词候选未开门 67；开门 executive 16 / spatial 4 / procedural 3。

## 命令

```bash
# 只读统计与抽样
node tools/hunxi-claims.mjs

# 备份后重建 prop_claim
node tools/hunxi-claims.mjs --apply

# 回归测试（已误判过的真实句子）
node scripts/test-claims.mjs
```

## 查询侧接线（2026-11-28 下午）

`tools/hunxi-project.mjs` 的 `--report` / `--queries` 已切到 approved 命题：

- 报告侧：随机 1000 句，只有 `prop_claim(gate_status='approved')` 命中的房间才进入级联；
  `pair / contain / source` 只能加证据，不能单独开门。
- 查询侧：`room_profile` 的 pair 只用来查 `claimPairsByRoom`；
  查不到 approved 命题就不开门。老库没有 `prop_claim` 时回退旧行为。
- 部分词候选：query 只命中某条 approved claim 的一侧时，只记「候选」，
  不进入 `hits`；必须完整 pin 到一条 approved 命题后，额外的部分词命中
  才能作为 `partial` 第二判据。也就是说 **partial 不能自己开门**。
- 最近 100 条 user 消息：两判据 21 · 单判据 0 · 无门 79；
  其中部分词候选但未开门 67 条。开门 executive 16 / spatial 4 / procedural 3。
- 这组数字的含义：门槛把入口收得很窄，先保证「开门的都有 approved 命题」，
  覆盖不足就显示无门，不拿 pair 补。

## 已知边界

- `prop_claim` 目前是 `room_projection` 的下游，不是全量重新切命题；
  执行房/程序房/空间房已按小句支持一句多命题，显著房仍只取第一条。
- 角色抽取是确定性规则，不是完整依存分析：
  多谓词、跨小句、省略主语、把字句/被字句仍会漏或配得不够漂亮。
  漏了记 `G2:shape_missing` 或 `G1:missing_argument`，不硬凑 pair。
- 查询侧已加部分词候选召回，但它只做候选/第二判据，不能单独开门；
  真正确认仍必须落到一条完整的 approved 命题。
- 原文 `frag` 不改；派生表 `evidence` 已遮蔽手机号/QQ/微信/邮箱/密钥，
  精确定位仍靠 `sent_id + offsets`。

## 下一步

- 查询侧补「部分词命中 approved claim」的候选召回，但确认仍必须落到整条命题。
- 把一句多命题从执行房/程序房/空间房扩到显著房。
- 继续观察 `G2:shape_missing`：区分真缺判据，还是 `room_projection` 漂移。
