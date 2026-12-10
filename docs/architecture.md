# AstraCut 架构

## 1. 一句话

AstraCut = **Concat（Rust 引擎 + Slint 窗口，AGPL-3.0-or-later）** 作底座 + **astra-ai（Node 侧车）** 作分析与决策层，两者之间只有一条边界：Concat 的 MCP 工具面（50 个工具）。

没有第二套时间线，没有"AI 预览工程"。Agent 生成的每一个片段都落在 Concat 的真实 `concat-doc` 文档里。

## 2. 分层

```
┌──────────────────────────────────────────────────────────────┐
│ 用户界面   Concat 窗口（Slint / wgpu 30 / Skia）              │
│            素材池 · 播放器 · 多轨时间线 · 检查器 · 导出        │
└───────────────┬──────────────────────────────────────────────┘
                │ 同一进程内调用
┌───────────────▼──────────────────────────────────────────────┐
│ concat-api  唯一调度层                                        │
│  ├─ concat-doc      文档模型（时间/轨道/片段/关键帧/撤销）     │
│  ├─ concat-render   时间线 + 时间戳 → 一帧（GPU，CPU 回退）    │
│  ├─ concat-media    解码/编码（D3D11 硬解，nvenc→qsv→amf）     │
│  ├─ concat-export   渲染循环 + 封装                            │
│  ├─ concat-text     标题/字幕排版                              │
│  ├─ concat-effects  效果包（104 条管线）                       │
│  └─ concat-sched / concat-worker   调度 / 独立进程             │
└───────────────▲──────────────────────────────────────────────┘
                │ stdio JSON-RPC（MCP）
┌───────────────┴──────────────────────────────────────────────┐
│ astra-ai 侧车（tools/astra-ai，Node ≥20，零运行时依赖）        │
│  analyze → plan → apply                                       │
│  ├─ python/transcribe.py     faster-whisper 逐字时间戳         │
│  ├─ python/analyze_scenes.py PySceneDetect 镜头切分            │
│  ├─ lib/scenes.mjs           ffmpeg silencedetect 静音检测     │
│  ├─ lib/roughcut.mjs         分句/候选/规则评分/去重/覆盖      │
│  ├─ lib/pipeline.mjs         分析→候选→排序→方案               │
│  ├─ lib/apply.mjs            方案 → MCP 工具 → 真实时间线      │
│  └─ lib/mcp.mjs              MCP stdio 客户端                  │
└───────────────▲──────────────────────────────────────────────┘
                │ 可选：OpenAI 兼容 /v1（MAGPIE）
        ┌───────┴────────┐
        │ LLM 只做排序    │  只能从候选表里挑 index，不许编时间戳
        └────────────────┘
```

## 3. 为什么把 AI 放在侧车而不是塞进 Rust

| 方案 | 结论 |
|---|---|
| 在 Concat 的 Rust 里直接写 Python 推理 | 需要跨语言 FFI 或子进程，仍然要维护两套；改一次要重编译 97 万行 Slint |
| 侧车只产出文本建议 | 违反"Agent 必须操作真实时间线" |
| **侧车通过 MCP 操作真实工程（采用）** | 决策层可独立迭代、可换模型、可换语言；编辑能力完全复用 Concat；失败时工程仍然完好 |

侧车是**可替换件**：只要新实现能说 MCP，就能替掉 `tools/astra-ai`，底座不动。

## 4. 数据流（一次真实粗剪）

1. `media_probe` → 时长/分辨率/帧率/音轨。
2. `transcribe.py` → 逐字时间戳（faster-whisper，CPU int8）。
3. `analyze_scenes.py` → 镜头切点（PySceneDetect）。
4. `ffmpeg silencedetect` → 静音区间。
5. `buildUnits` → 按标点/停顿切成语义单元。
6. `buildCandidates` → 合成 4–12 s 的候选节拍（不重叠）。
7. `scoreCandidate` → 语速、钩子词、问句、完整句、数字堆、打赏念稿、悬空句。
8. `shortlist` → 分数优先 + 时间覆盖，最多 40 条进提示词。
9. （可选）`judgePicks` → LLM 只返回 `{i, score, reason}`。
10. `composePlan` → 去重（跨时间戳 bigram 包含）、覆盖补位、开头钩子、时长约束。
11. `apply` → `project_create` → `media_import` → 每段 `clip_add` + `clip_trim`×2 + `clips_move` → `captions_add` → `project_save` → `preview_frame` → `export_start`/`export_wait`。
12. 用户随时打开同一个工程手工接管。

## 5. 模块边界与替换点

| 边界 | 现在 | 可替换为 |
|---|---|---|
| 分析 | faster-whisper + PySceneDetect + silencedetect | 任意 ASR / VAD / 镜头检测，只要产出同样 JSON |
| 决策 | `roughcut.mjs` 规则 + 可选 LLM | 任意排序器；输入是候选表，输出是 index |
| 执行 | MCP 50 工具 | 换底座时只需重写 `lib/apply.mjs` 这一层 |
| 模型接入 | `MAGPIE_BASE_URL` / `MAGPIE_API_KEY` / `MAGPIE_MODEL`，或 `ASTRA_JUDGE_*` | 任意 OpenAI 兼容 `/v1` |
| 底座 | Concat fork | 上游更新用 `git merge upstream/main`，见 `UPSTREAM.md` |

## 6. Agent 接入约定

- Agent 不持有时间线状态，**每次都从 `timeline_read` 读**。
- 所有写操作走 MCP 工具，失败要能看到引擎原文（`lib/mcp.mjs` 会把 1200 字符错误原文抛出）。
- LLM 的时间戳一律来自候选表；模型返回的 `i` 越界直接丢弃。
- 工程被窗口占用时引擎会拒绝并说明原因，Agent 不重试、不覆盖。

## 7. 已知架构缺口

- 侧车目前是 CLI，不是常驻服务：没有增量分析、没有"边聊边改"的会话状态。
- 没有视觉理解（`concat-vision` 未接），人物/物体/情绪这一层是空的。
- 没有说话人分离（ASR 只有一条轨）。
- 分析结果按素材哈希缓存（`--cache`），但没有断点续跑清单。