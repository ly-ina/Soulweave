# 已关闭方向（代码已删，结论留此）

> 2026-12-05。工作树里不再保留没人 import 的旧路线文件；需要原文时用
> `git show 3ae16e0:core/tree/<文件名>` 找回。删代码不是抹掉判断。

## 1. 房间判据自进化（grow.mjs + rooms.mjs）

- **它想做什么**：判据不写死，从结构锚定的样本里长出来。三条防自我强化：
  无锚不学、跨房不学、可撤销；外加「复现才收」。
- **为什么关**：方向被证伪——从证据句抽词把「文本里出现的词」当判据来源，
  方向是反的；判据来源只能是矩阵（见 `docs/HUNXI.md` §11、`docs/ROADMAP-V2-STATUS.md`）。
  后续 A/B 也显示房间投影不涨召回准确率（2026-12-03，`recall-bridge.mjs` 头注）。
- **留下的东西**：那三条防自我强化规则本身是对的，以后若重做「判据可解释」
  可以直接复用，不必再踩一次。

## 2. 原文级记忆矩阵（matrix.mjs）

- **它是什么**：判据原子从 term 换成 pair（句内两两共现）。2026-11-27 实测
  单词无信息、pair 有 18–22× 信号，方向本身有效。
- **为什么不用**：`recall-bridge.mjs` 重写后，运行时链路改为「词图检索 + 摘要
  种子词覆盖」，没再接它。属于被新实现替代，不是被证伪。
- **注意**：`tools/hunxi-matrix.mjs` 只依赖 `terms.mjs`，不依赖此文件；
  文档里的 `cascade()` / `isArtifactTerm()` 设计仍在 ROADMAP 里可查。

## 3. 事实键（fact-key.mjs）

- **它想做什么**：把「同一件事的 N 次表达」归到同一个 key——常驻注入按内容
  标识归并、完全同文按归一化文本归并；措辞不同的事实明确不猜语义，交上层
  fact-nodes。
- **为什么没生效**：fact-nodes 那层一直没落地，它没有调用方。半截工程，
  不是证伪。以后要做 fact-nodes 时按 `git show` 捞回。

## 不动的

- `core/hybrid.mjs` + `memory/hybrid.mjs`：分层折中，同哈希副本有
  `tools/check-layers.mjs` 守卫，删任一份都会破 `./memory` 子入口或分层规则。
- `memory/decay.mjs`、`core/tree/expand.mjs`：离线工具，按需手动跑，不是死代码。
