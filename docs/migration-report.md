# 迁移报告：旧 AstraCut（Electron/React）→ Concat 底座

## 0. 保留与备份

| 对象 | 位置 | 状态 |
|---|---|---|
| 旧 AstraCut v0.1 工程 | `C:\Users\xinwang\Documents\ChatGPT\AI 视频剪辑软件` | 原样保留，未删除 |
| 旧工程安全备份 | `C:\Users\xinwang\Documents\ChatGPT\AstraCut-backup-20261210` | 完整拷贝 |
| 新底座 | `C:\Users\xinwang\Documents\ChatGPT\astracut`（fork of jub0t/Concat） | 本轮工作树 |
| 上游参考仓库 | `C:\Users\xinwang\Documents\ChatGPT\concat-upstream` | 只读参考，不被污染 |

## 1. 迁移原则

1. 只迁移**跑通过**的能力，不迁移"写过但没验证"的代码。
2. 旧 Electron/React UI **不迁移**。新 UI 就是 Concat 的 Slint 窗口。
3. 迁移后只允许一套时间线：Concat 的 `concat-doc`。旧工程的 JSON 时间线不进入新系统。
4. 旧工程的测试素材与回归用例保留，迁移后重新跑。

## 2. 能力对照表

| 能力 | 旧工程实现 | 新位置 | 处理方式 | 状态 |
|---|---|---|---|---|
| 语音转录（逐字时间戳） | `python/transcribe.py`（faster-whisper） | `tools/astra-ai/python/transcribe.py` | 原样迁移，改为 JSON job + `@@PROGRESS` 协议 | 已迁移并实测（62 段 / 220 s 素材） |
| 镜头切分 | `python/analyze_scenes.py`（PySceneDetect） | `tools/astra-ai/python/analyze_scenes.py` | 原样迁移 | 已迁移并实测（该素材 0 切点，单机位直播正常） |
| 静音检测 | ffmpeg `silencedetect` 封装 | `tools/astra-ai/lib/scenes.mjs` | 重写为独立模块 | 已迁移并实测（51 段静音） |
| 语义分句 | 旧 `pipeline` | `tools/astra-ai/lib/roughcut.mjs::buildUnits` | 重写，按标点 + 停顿 | 已迁移，5 个单测覆盖 |
| 候选片段生成 | 旧 `pipeline` | `roughcut.mjs::buildCandidates` | 重写为不重叠节拍 | 已迁移，单测覆盖"不重叠、不越界" |
| 规则评分 | 旧 `pipeline` | `roughcut.mjs::scoreCandidate` | 重写 + 新增打赏念稿惩罚 | 已迁移，单测覆盖 |
| 粗剪计划 JSON | 旧 `plan.json` | `astra-ai/plan.json`（`version` / `segments[]`） | 重新定义 schema | 已迁移 |
| LLM 片段排序 | 旧 OpenAI 调用 | `roughcut.mjs::judgePicks` | 重写为"只挑 index"，兼容 OpenAI `/v1` 与 MAGPIE | 已实现，本轮未接模型（未验证） |
| 片段去重 | 旧简单文本比对 | `roughcut.mjs::dedupeRepeats` | 重写为 bigram 包含度 ≥0.72 | 已迁移，单测覆盖跨时间戳重复 |
| 叙事覆盖 / 时长约束 | 旧 `pipeline` | `composePlan` 的补位逻辑 | 重写 | 已迁移 |
| Agent 粗剪工具 | 旧 Electron IPC | MCP 50 工具 | **不复用旧 IPC**，改用 Concat MCP | 已替换并实测 |
| 视频导出 | 旧 FFmpeg 直接调用 | Concat `export_start` | 换成引擎导出 | 已替换并实测（4K50） |
| 时间线编辑 | 旧自研数据模型 | Concat `concat-doc` | 全部丢弃重来 | 已替换 |
| Electron UI | React 工作台 | Concat Slint 窗口 | 不迁移 | 已废弃 |

## 3. 关键决策：为什么丢掉旧时间线

旧工程的时间线是自研 JSON，编辑能力只有"切/删/排"。要在它上面补齐多轨、关键帧、效果、字幕样式、变速、遮罩，等于重写一个 NLE。Concat 已经把这些做完了，而且它的一套文档模型被窗口、MCP、socket 三条入口共用。

所以迁移的是**决策层**（分析 → 候选 → 方案），不是编辑层。编辑层整体换成 Concat。

## 4. 迁移后如何保证只有一套时间线

- `lib/apply.mjs` 里没有任何本地时间线结构，只有 `clip_add` / `clip_trim` / `clips_move` / `captions_add` 这些 MCP 调用。
- 方案里的 `sourceStart` / `sourceEnd` 是**素材时间**，写进工程后由 Concat 自己维护。
- 工程被窗口打开时，Agent 会被引擎拒绝（实测），不存在双写。

## 5. 旧工程遗留资产

| 资产 | 处理 |
|---|---|
| 旧测试素材（`Videos\黄少天.mp4` 等） | 保留，本轮用作回归素材 |
| 旧合成 take 夹具 `_audit\fixtures\raw-takes\raw-takes.mp4` | 保留，用于验证去重与"未说完的 take" |
| 旧回归结论 | 迁移后重跑，见 `docs/test-report.md` |

## 6. 迁移遗留问题

1. 旧工程的"字幕对齐"只是按 ASR 段直接铺字幕，没有做断句美化；新系统沿用同一策略。
2. 旧工程的 LLM 排序在本轮未接真实模型端点（没有可用 Key），只验证了"规则层 + 接口存在"。
3. 旧工程没有说话人分离，新系统也没有——这是下一轮的事。