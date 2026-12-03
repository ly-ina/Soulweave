# 融合扫描 · 5 seed 复现报告（2026-11-29）

仓库：`E:\dsh_work\plugins\dsh-soulweave`（HEAD `ba541b2`）
脚本：`scripts/sweep-fusion.mjs`
数据库（只读）：`C:/Users/Lenovo/.dsh/soulweave/soul-memory.db`
gold：`bench/gold-50.jsonl`（未改动）
参数：`--folds=20`，K=5，1140 个配置（540 rrf + 30 add，各带 pin 版），每 fold 30/20 分片、在 20 题上评测。

## 1. 五次汇总

| seed | vector 基线 R@5 / Hit@1 | Top1 | Top2 | Top3 | 稳定候选数 |
|---|---|---|---|---|---|
| 20261129（基准） | 0.810 / 0.565 | pin_rrf_v1_w0.25_m1_d10_k60<br>R 0.865 · H 0.580 · ΔR +0.055 · ΔH +0.015 · W/L 16/2 | pin_rrf_v1_w0.5_m1_d10_k20<br>R 0.865 · H 0.580 · ΔR +0.055 · ΔH +0.015 · W/L 16/2 | pin_rrf_v2_w0.25_m1_d10_k100<br>R 0.865 · H 0.580 · ΔR +0.055 · ΔH +0.015 · W/L 16/2 | 16（全为 pin_*） |
| 7 | 0.823 / 0.588 | pin_rrf_v1_w0.25_m1_d10_k60<br>R 0.868 · H 0.600 · ΔR +0.045 · ΔH +0.012 · W/L 15/1 | pin_rrf_v1_w0.5_m1_d10_k20<br>R 0.868 · H 0.600 · ΔR +0.045 · ΔH +0.012 · W/L 15/1 | pin_rrf_v2_w0.25_m1_d10_k100<br>R 0.868 · H 0.600 · ΔR +0.045 · ΔH +0.012 · W/L 15/1 | 2（全为 pin_*） |
| 42 | 0.832 / 0.580 | pin_rrf_v3_w1_m1_d50_k20<br>R 0.872 · H 0.602 · ΔR +0.040 · ΔH +0.023 · W/L 13/0 | pin_rrf_v6_w2_m1_d50_k20<br>R 0.872 · H 0.602 · ΔR +0.040 · ΔH +0.023 · W/L 13/0 | rrf_v3_w1_m1_d50_k20<br>R 0.872 · H 0.547 · ΔR +0.040 · ΔH −0.032 · W/L 13/0 | 0 |
| 1234 | 0.823 / 0.597 | pin_rrf_v1_w1_m2_d10_k20<br>R 0.870 · H 0.613 · ΔR +0.047 · ΔH +0.015 · W/L 12/1 | pin_rrf_v1_w1_m2_d20_k20<br>R 0.870 · H 0.613 · ΔR +0.047 · ΔH +0.015 · W/L 12/1 | pin_rrf_v1_w1_m2_d50_k20<br>R 0.870 · H 0.613 · ΔR +0.047 · ΔH +0.015 · W/L 12/1 | 0 |
| 20261201 | 0.827 / 0.577 | pin_rrf_v1_w1_m2_d10_k20<br>R 0.870 · H 0.598 · ΔR +0.043 · ΔH +0.020 · W/L 14/0 | pin_rrf_v1_w1_m2_d20_k20<br>R 0.870 · H 0.598 · ΔR +0.043 · ΔH +0.020 · W/L 14/0 | pin_rrf_v1_w1_m2_d50_k20<br>R 0.870 · H 0.598 · ΔR +0.043 · ΔH +0.020 · W/L 14/0 | 0 |

判定规则（脚本内置，未改）：稳定 = `winR ≥ 20×80% = 16` 且 `ΔH ≥ 0`；W/L 只统计 R@5 有变化的 fold，平局既不算胜也不算负。

## 2. 稳定候选原文清单

- **seed 20261129（16 个，全是 pin_\*）**：pin_rrf_v1_w0.25_m1_d10_k60, pin_rrf_v1_w0.5_m1_d10_k20, pin_rrf_v2_w0.25_m1_d10_k100, pin_rrf_v2_w0.5_m1_d10_k60, pin_rrf_v2_w1_m1_d10_k20, pin_rrf_v3_w0.5_m1_d10_k60, pin_rrf_v3_w0.5_m1_d10_k100, pin_rrf_v3_w1_m1_d10_k20, pin_rrf_v4_w0.5_m1_d10_k100, pin_rrf_v4_w1_m1_d10_k60, pin_rrf_v4_w2_m1_d10_k20, pin_rrf_v6_w1_m1_d10_k60, pin_rrf_v6_w1_m1_d10_k100, pin_rrf_v6_w2_m1_d10_k20, pin_add_b0.1_m1_d10, pin_add_b0.05_m1_d10
- **seed 7（2 个）**：pin_rrf_v3_w1_m1_d50_k20, pin_rrf_v6_w2_m1_d50_k20
- **seed 42**：无
- **seed 1234**：无
- **seed 20261201**：无

补充：5 个 seed 里，**非 pin_\* 的配置没有任何一个**达到 80% 胜率门槛（nonPinStable 全为 0）。

## 3. 重点配置 pin_rrf_v2_w0.5_m1_d10_k60 逐 seed

| seed | ΔR | ΔH | W/L | 表内名次 | R@5 / Hit@1 |
|---|---|---|---|---|---|
| 20261129 | +0.055 | +0.015 | 16/2 | #4 | 0.865 / 0.580 |
| 7 | +0.045 | +0.012 | 15/1 | #4 | 0.868 / 0.600 |
| 42 | +0.035 | +0.023 | 12/2 | #11 | 0.867 / 0.602 |
| 1234 | +0.025 | +0.015 | 9/3 | #44 | 0.847 / 0.613 |
| 20261201 | +0.033 | +0.020 | 11/2 | #20 | 0.860 / 0.598 |

读法：这个配置在 5 个 seed 上 **ΔR、ΔH 全为正**（方向可复现），但胜率随 seed 波动，seed 1234 只有 9 胜（9/20 = 45%），达不到 80% 门槛，因此不算「稳定候选」。排名也从 #4 掉到 #44。

## 4. 判定

- 有 pin_\* 稳定候选的 seed：**2 / 5**（20261129、7）。
- 按既定判定（≥4 个 seed 出现 pin_\* 稳定候选才算可复现）：**不稳定**。
- seed 20261129 的已知数字完全复现（pin_rrf_v2_w0.5_m1_d10_k60：ΔR +0.055 / ΔH +0.015 / W/L 16/2），说明脚本与基准跑法一致，问题不在执行。
- 另：基准 seed 上 16 个稳定候选全部是 pin_\*，且 5 个 seed 中非 pin 配置从未达标 —— pin 带来的一致增益方向存在，但「稳定候选」这一状态高度依赖分片抽样，不是跨 seed 的稳定属性。

## 5. JSON 路径

- seed 20261129：`E:/dsh_work/lanxi/tmp/fusion-cv-20261129-seed20261129.json`
- seed 7：`E:/dsh_work/lanxi/tmp/fusion-cv-20261129-seed7.json`
- seed 42：`E:/dsh_work/lanxi/tmp/fusion-cv-20261129-seed42.json`
- seed 1234：`E:/dsh_work/lanxi/tmp/fusion-cv-20261129-seed1234.json`
- seed 20261201：`E:/dsh_work/lanxi/tmp/fusion-cv-20261129-seed20261201.json`
- 汇总 JSON：`E:/dsh_work/lanxi/tmp/fusion-summary.json`
- 原始日志：`E:/dsh_work/lanxi/tmp/fusion-log-seed<seed>.txt`

复现命令：

```powershell
cd E:\dsh_work\plugins\dsh-soulweave
node scripts/sweep-fusion.mjs --folds=20 --seed=<SEED> --out=E:/dsh_work/lanxi/tmp/fusion-cv-20261129-seed<SEED>.json
```


## 小汐复核（16:14）

小小汐的执行和数字都没问题，seed=20261129 与我这边完全一致。问题在**我定的判据**：

- 「每折 R@5 胜率 ≥80%」是拿一个 +0.04 量级的小效应当成大效应卡。每折只有 20 题，单折噪声就有 ±0.07；真实 +0.04 的配置胜率落在 60% 附近很正常。80% 门槛等价于要求「每折都大幅赢」。
- 真正该看的是：① 5 个 seed 的 ΔR / ΔH 是否同号；② 全量 50 题逐题配对的方向与胜负数；③ 效应量本身是否值得上产品。

补跑全量 50 题逐题配对（`sweep-fusion.mjs --all=1`）：

| 配置 | R@5 | ΔR | 逐题 W/L | p | Hit@1 | ΔH | 逐题 W/L | p |
|---|---|---|---|---|---|---|---|---|
| pin_rrf_v2_w0.5_m1_d10_k60 | 0.860 | +0.040 | 3/1 | 0.625 | 0.600 | +0.020 | 1/0 | 1.000 |

5 个 seed 的 ΔR 全为正（+0.025～+0.055）、ΔH 全为正（+0.012～+0.023）；方向一致，但幅度小，50 题判不了显著。

**结论修正**：pin1 是「方向可复现的候选」，不是「稳定候选已达标」。可以继续验证，不能进默认。下一步只有一条正路——扩 gold（尤其零词面重叠的改写题），把 n 从 50 拉到 120+；继续在 50 题上调融合就是自欺。
