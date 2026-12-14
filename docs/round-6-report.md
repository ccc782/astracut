# AstraCut 第六轮交付报告：智能切点、字幕纠错闭环与工程状态治理

- 版本：AstraCut 0.5.0-dev（Concat 0.2.14 fork 底座）
- 日期：2026-12-14（Asia/Shanghai）
- 代码提交：`896bba27`（本报告为后续 docs 提交）
- 素材：`D:\BaiduNetdiskDownload\1.飘柔直接宣告倒闭？.mp4`（3840×2160 / 50fps / HEVC / 220.45s）
- 运行方式：Concat MCP 无窗口（`concat.exe --mcp headless`），全程未启动 GUI，未抢占桌面焦点

---

## 0. 一句话结论

切点、字幕确认回写、轨道治理、重复执行四件事都真的跑通了，而且是在同一条 4K 素材、同一个真实 Concat 工程上跑通的。
但成片质量的上限现在卡在 ASR 文本本身，不在剪辑逻辑：评审模型仍然指出 7 号段开头疑似断句、13 号句被纠错合并成整句重复。

---

## 1. 本轮完成情况

### 1.1 本轮目标

1. 智能切点：区分内容边界 / 语音切点 / 画面切点 / 导出边界，逐段给出切点质量。
2. 低置信度字幕纠错闭环：候选 → 待确认 → 用户裁决 → 写回真实字幕轨 → 可撤销。
3. 重复运行留下的空轨道：查清来源，安全清理，可恢复，不误删用户轨。
4. 可重复执行的工程更新：稳定素材/片段 ID、轮次 ID、识别旧 AI 结果、不重复堆叠。
5. 说话人结果可用性：聚类稳定性、切换点、短语音误判。
6. 真实验收：同一条飘柔素材全流程重跑，并与 Round 5 对比。

### 1.2 实际完成（全部有真实运行证据）

| 项 | 状态 | 证据 |
| --- | --- | --- |
| 词级切点判断模块 | 已实现并真实运行 | `tools/astra-ai/lib/cutpoints.mjs`、`astra-ai/cutpoints-before.json`、`cutpoints-final.json` |
| id7 不再从半句切入 | 已验证 | 起点 61.72 → 58.42（回补 3.30s 到本句语音起点） |
| 每段切点质量评估 | 已实现并真实运行 | `plan.json` 内 `cutpoint.quality`（opening/closing/boundary/score/adjusted） |
| 纠错候选进待确认 | 已验证 | `captions --list-pending` 返回 5 条（`_audit/r6-pending.json`） |
| 接受/拒绝/写回/撤销 | 已验证 | `caption-decisions.json`；`--apply` 后 MCP 读回字幕轨文本；`edit_undo` 轨道数 4→5→4 |
| 确认后字幕进入导出 | 已验证 | 成片抽帧 29.6s 显示「OK兄弟来通知通知全网啊…」`_audit/r6-final-frame-notify.png` |
| 空轨道治理 | 已验证 | 3 轮运行 + 3 次字幕写回后仍 4 轨；清理只动 `ownedLanes` 中的空轨 |
| 重复执行不堆叠 | 已验证 | `manifest.json` 最新 run `repeatOf` 指向前一轮 runId；clip 4/字幕 9 无重复 |
| 说话人稳定性度量 | 已实现并真实运行 | 44/44 turn 取得声纹向量，within 0.6006 / between 0.2912 / margin 0.3094 |
| 真实 4K50 导出 | 已验证 | 38.16s / 1908 帧 / H.264 + AAC 48k 立体声 / 116,211,917 字节 |
| Round 5 工程与成片保留 | 已验证 | `astra-ai-piaorou-r5b.mp4` 与 `project.concat` 时间戳仍为 2026-12-10 |

### 1.3 本轮额外修掉的真实缺陷（不是新功能，是不修就废的 bug）

接手时上一轮留下的代码有 7 处会直接导致验收失败的问题，全部实测复现后修复：

| 缺陷 | 现象 | 根因 | 修复 |
| --- | --- | --- | --- |
| `diarize.mjs` 语法错误 | 启动即 `SyntaxError` | 文件尾部多一个 `}` | 删除多余括号 |
| `round5.mjs` 常量重赋值 | 规划完成后崩溃 | `const chosen` 被重新赋值 | 改 `let` |
| `diarize.py` API 不兼容 | 说话人分离退出码 1 | 该版 sherpa-onnx 无 `extractor.sample_rate` | `getattr(..., None) or 16000` |
| `diarize.py` 向量取值错误 | 声纹全为 None、稳定性为空 | 该版 `compute()` 直接返回 list，不是带 `.embedding` 的对象 | 兼容两种返回形态 |
| `cutpoints.mjs` 末词索引反向 | 每段结尾被拉到整段转录末尾（220s），6.4s 片段变 121.88s | `while (words[i].start < to)` 条件写反 | 改为跳过边界之后的词 |
| `tracks.mjs` 快照文件名错误 | 清理前快照抛「找不到工程文件」 | 快照读的是 `concat.json`（150 字节元数据），真实文档是 `project.concat` | 改回 `project.concat`，并在快照前 `project_save` |
| `captions.mjs` 写回失败 | `--apply` 删掉旧字幕轨却加回 0 条 | 未传 `analysis`；且结尾没有 `project_save`，close 后改动全丢 | 传 analysis、补 save、只删自有轨、manifest 重指向 |
| `correct.mjs` 统计 NaN | 日志「语义候选 NaN」 | 重建 `semanticMeta` 时丢掉 `proposals` | 补 `proposals: 0` |
| `cutpoints.mjs` 回补计数恒 0 | 日志「回补 0 段」与实际不符 | 读 `report.adjusted`，字段在 `report.quality.adjusted` | 修正取值路径 |
| `llm.mjs` 限流即整轮失败 | HTTP 429 三次 1.2s 重试后抛错 | 退避太短、次数太少 | 429 指数退避至 15s、重试 5 次 |

其中 `cutpoints.mjs` 末词索引反向是本轮最严重的一个：它会让每个片段的结束时间跳到全片末尾，直接把 35 秒方案变成 221 秒方案，并且让后续修剪、评审、导出全部建立在错误边界上。已补两条回归测试锁死。

### 1.4 未完成 / 未解决

| 项 | 状态 | 说明 |
| --- | --- | --- |
| 7 号段语义完整性 | 未彻底解决 | 机械边界已回到本句起点，但 ASR 文本本身破碎，独立评审仍标「开头疑似断句」 |
| p22「软禁」在成片可见 | 未达到 | 10 号段止于 93.12s，被纠正的词位于该行 93.4s 之后，字幕按词裁剪后不含该词；决策已存，边界外 |
| ASR 纠错过度合并 | 未解决 | 13 号句纠错把上一句整句并入，导致 4.16s 字幕整句重复；导出成片可见 |
| 独立评审确定性 | 未解决 | 三轮分别移除 0 / 1 / 0 段，成片 41.46 / 31.56 / 38.16s |
| 字幕轨 ID 稳定 | 未解决 | MCP wire 层无 `EditCaptions`，只能删轨重建，ID 递增（t5→t21→t32→t59）；轨数不增 |
| GPU 加速 | 未实现 | 见 §4.4，本机无 CUDA 设备、ffmpeg 无 AMF/nvenc/qsv，Concat MCP 不回报编码设备 |
| Rust 侧改动 | 本轮不需要 | 轨道删除用官方 `edit_apply removeTrack` 即可，未改 Rust；本机 Rust 链接仍受阻（无 MSVC linker） |

### 1.5 当前软件版本

AstraCut 0.5.0-dev。Concat 底座 0.2.14（官方安装版二进制，`%LOCALAPPDATA%\Programs\Concat\concat.exe`），Rust 源码本轮零改动。

---

## 2. 技术实现

### 2.1 新增文件

| 文件 | 行数级职责 | 性质 |
| --- | --- | --- |
| `tools/astra-ai/lib/cutpoints.mjs` | 词级切点判定、四类边界拆分、受限回补、只读审计 | 自研 |
| `tools/astra-ai/lib/captions.mjs` | 待确认收集、裁决生效文本、字幕 cue 构造、写回真实字幕轨 | 自研（走 Concat 原生 `captions_add`） |
| `tools/astra-ai/lib/manifest.mjs` | 素材键、轮次 ID、已应用对象登记、方案归档、决策存储、轨重指向 | 自研 |
| `tools/astra-ai/lib/tracks.mjs` | 轨道分类、自有空轨清理、快照/回滚、引擎删轨、陈旧锁清理 | 自研（编辑走 Concat MCP） |
| `tools/astra-ai/test/round6.test.mjs` | 切点/轨道/清单/字幕决策 12 条单测 | 自研 |

### 2.2 修改文件

| 文件 | 变化 |
| --- | --- |
| `lib/round5.mjs` | 轮次开始登记、切点应用、终态只读审计、清理参数、决策与 runId 透传、结果新增字段；修 `const chosen` |
| `lib/apply.mjs` | 图片轨选择改为读 `project_get` 元数据、按 manifest 幂等替换、旧 AI 字幕轨先删后加、可选清理、快照前先保存、关闭时 `project_close save:true` |
| `lib/correct.mjs` | 新增第二遍语义审校（只产低置信候选，不自动改），修 `semanticMeta.proposals` |
| `lib/diarize.mjs` | 新增聚类稳定性、说话人切换点、短 turn 标记；修语法错误 |
| `lib/llm.mjs` | 429/5xx 退避加强（指数、上限 15s、5 次） |
| `lib/trim.mjs`、`lib/round5.mjs` | ASR 主键 `id`/`index` 兼容（此前纠错结果被静默丢弃） |
| `lib/pipeline.mjs`、`python/transcribe.py` | 记录 ASR 实际设备、computeType、可见 CUDA 设备数 |
| `python/diarize.py` | 每 turn 声纹向量 + 簇内/簇间余弦稳定性；两处 sherpa-onnx API 兼容修复 |
| `bin/astra-ai.mjs` | 新增 `captions` 子命令（`--list-pending/--accept/--reject/--accept-all-above/--apply/--undo/--note`）；工程存在性判定改为看 `concat.json` 而不是目录 |

### 2.3 复用与许可证

| 组件 | 来源 | 许可证 | 复用方式 |
| --- | --- | --- | --- |
| Concat 编辑器与项目模型 | jub0t/Concat 0.2.14 | AGPL-3.0-or-later | 完整 fork，直接二次开发；本轮全部编辑通过其 MCP 命令，未绕过数据模型 |
| MCP 工具面（`project_*`/`edit_apply`/`captions_add`/`export_*`） | 同上 | AGPL-3.0-or-later | 直接调用官方能力 |
| faster-whisper（small, int8） | SYSTRAN | MIT（代码）/ 权重 MIT 兼容 | 既有能力，本轮补设备记录 |
| PySceneDetect | Breakthrough | BSD-3-Clause | 既有能力，未改动 |
| sherpa-onnx + pyannote 分割模型 + 3D-Speaker 嵌入模型 | k2-fsa | Apache-2.0（运行时与模型按各自许可） | 既有能力，本轮补齐逐 turn 声纹与稳定性 |
| FFmpeg | 构建自带 | LGPL/GPL 构建 | 仅用于音频抽取与探针/校验；导出由 Concat 内部编码 |
| LLM 推理 | MAGPIE 本地网关 `127.0.0.1:3425/v1` | 第三方服务 | 可配置云端接口，未内置模型管理中心 |

本轮没有引入新的第三方依赖，没有引入来源不明二进制或权重。

### 2.4 复用 / 适配 / 自研 边界

- 复用：时间线数据模型、轨道与片段命令、字幕轨、导出、撤销栈——全部是 Concat 原生。
- 适配：`lib/tracks.mjs`、`lib/captions.mjs` 把「AI 轮次」概念翻译成 Concat 命令序列；`lib/manifest.mjs` 维护 AI 产物与原生对象 ID 的映射。
- 自研：切点质量判定、纠错确认闭环、自有轨归属与清理策略、声纹稳定性度量。
- 明确没有做：没有另造字幕系统，没有直接写 `project.concat`，没有另建时间线数据结构。

---

## 3. AI 能力验证

### 3.1 模型与调用

| 角色 | 模型 | 说明 |
| --- | --- | --- |
| 内容分析/排序 analyst | `kiro/deepseek-3.2` | 经 MAGPIE 网关 |
| ASR 纠错 corrector | `kiro/deepseek-3.2` | 严格同音遍 + 语义遍两次调用 |
| 独立评审 evaluator | `workbuddy/minimax-m4` | 与 analyst 不同模型，满足「不自评」 |

本轮真实调用记录：`llm-calls.jsonl` 共 14 次，全部 `ok=true`（analyst 7、corrector 2、evaluator 5）。
最慢五次耗时：123.6s / 107.5s / 101.7s / 84.5s / 71.9s。

必须记录的环境事实：原计划使用的 `trae-cn/deepseek-v4.1-flash-max` 在本机网关上被硬限流，每次约 39s 后返回 HTTP 429 `rate_limit_error`，连续失败，整轮中断。该失败记录已保留在 `astra-ai/llm-calls.failed-runs.`（归档，未删除）。换用上述模型后全部成功。**没有伪造任何一次调用。**

### 3.2 输入素材与理解结果

- 素材 220.45s，62 条 ASR 句段，词级时间戳齐全。
- 说话人：2 个声纹簇（S1/S2）、44 turn，全部取得声纹向量。
- 标题（模型生成）：「飘柔倒闭，老大留守怀南」。
- 候选 24 段，模型判定保留 4 段，淘汰 20 段；三档方案：高质量精简 3 段 / 27.56s，信息完整 4 段 / 35.02s，相对丰富 4 段 / 35.02s。
- 独立评审结论：`pass_with_notes`，判定 `needs_work`，逐条给出问题（见 §5.4）。

### 3.3 切点前后对照（本轮核心）

| 段 | 内容边界（方案给出） | 最终边界（导出用） | 开头判定 | 结尾判定 | 边界落点 | 质量分 |
| --- | --- | --- | --- | --- | --- | --- |
| id7 | 61.72 – 68.12 | **58.42 – 69.28** | extended（回补 3.30s） | extended（+1.16s） | word-boundary | 0.76 |
| id10 | 86.20 – 93.66 | 86.20 – **93.12** | complete | mid-utterance | pause | 0.70 |
| id14 | 121.24 – 132.50 | **124.54 – 135.02** | complete（客套前缀剪 3.30s） | extended（+2.52s） | word-boundary | 0.84 |
| id16 | 140.00 – 149.90 | 140.00 – 149.90 | complete | complete | speaker-change（落在说话人切换） | 1.00 |

Round 5 的 id7 起点就是 61.72（半句「人过来学习了一直」中段）。本轮切点机制把它拉回 58.42，即该句 ASR 语音起点，并在 `cutpoint.adjustments` 里记录了依据（「开头不是完整句子（代词/连接词或断在句中），回补到本句语音起点」）。

关键约束已实现并验证：回补上限 4.0s；回补区间若含感谢/打赏词（感谢、火箭、点赞、关注…）直接拒绝；与相邻片段重叠则拒绝。**不是给每段加固定缓冲。**

### 3.4 字幕纠错闭环（真实记录）

自动应用（高置信、词表/同音严格规则）：10 句，例：

- 「东东丁丁」→「东东电竞」（词表，7 处词表命中）
- 「乐不私属」→「乐不思蜀」
- 「非法拘金」→「非法拘禁」
- 「开艇」→「开庭」

进入待确认（语义遍，不自动改原话）：5 条。本轮裁决并写回：

| ID | ASR 原话 | 候选 | 置信度 | 裁决 | 结果 |
| --- | --- | --- | --- | --- | --- |
| p22 | 搞搞的对吧**这软件了**… | 搞搞的对吧**这软禁了**… | 0.85 | 接受 | 已写入决策与字幕数据 |
| p33 | OK兄弟来**通电通电**全网啊… | OK兄弟来**通知通知**全网啊… | 0.90 | 接受 | 已写回真实字幕轨并渲染进成片 |
| p36 | 来来来来**绑一**要开艇… | 来来来来**板一**要开庭… | 0.65 | 拒绝 | 保留原话 |
| p39 | 少少电竞开艇明星 | 东东电竞开庭明星 / 少少电竞开庭明星 | 0.85 / 0.80 | 未裁决 | 两条候选互相冲突，留人工 |

被模型自己挡掉的一次过度改写也留了痕：idx39 的「东东电竞开庭明星」相似度 0.43，标记 `rejectedBecause: 改动过大（相似度 0.43），疑似改写而非纠错`。原始 ASR 文本永久保留在 `corrections.json` 的 `original` 字段。

### 3.5 Agent 实际执行的操作（全部经 MCP，界面可见）

`project_create` → `project_open` → `media_import` → `edit_apply(addTrack)` → `clip_add` ×4 → `captions_add`（9 条）→ `project_save` → 空轨清理 `edit_apply(removeTrack)` → `preview_frame` → `export_start` / `export_wait` → `project_close(save)`。
字幕确认回写：`project_open` → `edit_apply(removeTrack)` 删旧 AI 字幕轨 → `captions_add` → `project_save`。
一致性验证：`edit_apply(moveClips)` 把 c55 从 0 移到 1.5s，`timeline_read` 立即反映，`edit_undo` 复位为 0。

### 3.6 容易出错的情况（实测）

1. 网关限流：任一角色被限流即整轮失败（已加强退避，但仍依赖网关配额）。
2. 评审不确定性：同一素材三轮移除段数不同，成片时长随之变化。
3. 修剪越界：修剪器给出的行号若被当作全局行号使用，会把 6.4s 片段拉成 121.88s（本轮已修）。
4. 主键不一致：ASR 用 `id`、纠错用 `index`，任何一处忘记兼容就会静默丢掉全部纠错（本轮已修并加测试）。
5. 未保存即快照：Concat 编辑在 `project_save` 前只在内存，快照会备份到旧文档（本轮已修）。
6. 字幕轨只能整轨替换：MCP wire 层无 `EditCaptions`，逐条改文本做不到。

---

## 4. 真实测试

### 4.1 测试素材与前置

同一条飘柔 4K50 素材（220.45s）。Round 5 工程与成片只读保留，未覆盖。

### 4.2 测试步骤与结果

| # | 步骤 | 结果 |
| --- | --- | --- |
| 1 | `node --test` 单测 | 24 通过 / 0 失败 |
| 2 | 全流程首轮（含方言、纠错、评审、写工程、导出） | EXIT=0，4 段 / 41.46s / 10 字幕 |
| 3 | 重复执行同一素材同一工程 | EXIT=0，轨数不变、字幕不重复，`repeatOf` 指向前轮 |
| 4 | 定稿轮（决策已持久化后重跑并导出） | EXIT=0，4 段 / 9 字幕 / 38.16s |
| 5 | 字幕待确认列表 | 5 条，含 p22 / p33 |
| 6 | 接受 p22、p33，拒绝 p36 | 决策落盘 `caption-decisions.json` |
| 7 | `captions --apply` 写回真实轨 | 字幕轨重建，MCP 读回含「通知通知全网」「乐不思蜀」 |
| 8 | 成片抽帧核验字幕 | 29.6s 帧显示「OK兄弟来通知通知全网啊…」 |
| 9 | 同工程二次导出复现性 | `r6-perf.mp4` 与 `r6-final.mp4` 字节数一致（116,211,917），时长均 38.16s |
| 10 | 黑帧 / 长静音检测 | `blackdetect d=0.1` 无命中；`silencedetect -40dB d=2.0` 无命中 |
| 11 | 撤销可逆 | 加轨 4→5，`edit_undo` 回 4 |
| 12 | 人工/Agent 共享状态 | `moveClips` 0→1.5→undo→0，`timeline_read` 一致 |
| 13 | Round 5 工程回归 | 仍可打开：9 轨 / 16 段 / 37.6s |
| 14 | Concat 默认轨探针 | 新建工程默认 4 轨（t2/t3/t4/t5），证明 t2/t3 非本工具遗留 |

### 4.3 耗时

| 阶段 | 耗时 | 备注 |
| --- | --- | --- |
| 素材分析（ASR + 镜头 + 静音） | 命中缓存 | 首轮真实耗时见 Round 5 报告 |
| 说话人分离（含逐 turn 声纹） | 33.82s | CPU，本轮新增声纹提取 |
| 纠错（严格 + 语义两遍模型） | 50.4s + 32.3s | 真实调用 |
| 内容理解（24 候选批量判定） | 107.5s | 单次最大调用 |
| 边缘修剪模型判定 | 约 30–70s | 每轮一次 |
| 独立评审 | 约 10–70s | 每轮一次 |
| 工程写入 + 字幕 + 预览 | 数秒 | MCP 无窗口 |
| 导出 1908 帧 4K50 | 约 26s（工程内）/ 约 55s（含 MCP 启动的复现导出） | CPU x264 |
| 全流程端到端（缓存命中） | 116s / 117s / 137s | 三轮实测 |

### 4.4 CPU / GPU / 内存（实测，不是配置声明）

- 显卡：AMD Radeon RX 7650 GRE（驱动 32.0.21001.9024），另有虚拟显示适配器。
- `ctranslate2.get_cuda_device_count()` = **0** → faster-whisper 无 CUDA 可用，ASR 实跑 CPU int8（已写入 `engines.asr.device/computeType/cudaDevices`）。
- 说话人分离：sherpa-onnx，`device: cpu`（`diarization.json` 实测字段）。
- 视频编码：`D:\ffmpeg` 构建中 `nvenc / qamf / qsv` 编码器 **一个都没有**；Concat MCP 导出参数说明其 preset 为 x264 速度档 → 本轮导出为 CPU 软件编码。
- Concat 的 MCP 导出结果只回报 `state/stage/frame/total/width/height`，**不回报编解码设备**，因此无法证明其 GPU 合成路径是否生效。这是底座可观测性缺口，已列入下一轮。
- 导出期间采样（`_audit/r6-perf.csv`）：concat.exe 峰值工作集 **1995 MB**，峰值私有内存 **2901 MB**，采样窗口内累计 CPU **168.8s**（约 16s 窗口，即多核满载），系统物理内存占用峰值 53.7%。

### 4.5 导出文件信息

| 文件 | 时长 | 大小 | 视频 | 音频 |
| --- | --- | --- | --- | --- |
| `astra-ai-piaorou-r6.mp4`（首轮） | 41.46s | 125,499,239 | H.264 3840×2160 50fps | AAC 48kHz 立体声 |
| `astra-ai-piaorou-r6-repeat.mp4`（重复执行轮） | 31.56s | 93,790,276 | H.264 3840×2160 50fps | AAC 48kHz 立体声 |
| `astra-ai-piaorou-r6-final.mp4`（定稿） | 38.16s | 116,211,917 | H.264 3840×2160 50fps，1908 帧，24.36 Mbps | AAC 48kHz 立体声，1790 帧 |
| `r6-perf.mp4`（复现校验） | 38.16s | 116,211,917 | 与定稿逐字节同尺寸 | 同上 |

工程自校验（`measurements.json`）：`durationMatchesPlan: true`（偏差 0）、`noBlackFrames: true`、`noLongSilence: true`、`hasVideo/hasAudio: true`。

### 4.6 证据与截图位置

- 运行日志：`C:\Users\xinwang\Documents\ChatGPT\_audit\r6-run1.log` ~ `r6-final.log`（含失败轮，未删）
- 工程产物：`_audit\projects\astra-ai-piaorou-r6\astra-ai\`（`plan.json`、`plan-proposed.json`、`plans.json`、`cutpoints-before.json`、`cutpoints-final.json`、`trim.json`、`corrections.json`、`caption-decisions.json`、`understanding.json`、`apply.json`、`evaluation.json`、`measurements.json`、`manifest.json`、`llm-calls.jsonl`、`llm-calls.failed-runs.`、`manifest.failed-runs.`、`snapshots\`）
- 帧截图：`_audit\r6-final-frame-notify.png`（确认后字幕）、`_audit\r6-frame-33s.png`（首轮导出仍为「通电」，证明导出早于确认）、`_audit\r6-preview.png`、`r6-final-preview.png`、`r6-repeat-preview.png`
- 待确认列表快照：`_audit\r6-pending.json`；资源采样：`_audit\r6-perf.csv`
- 校验脚本：`_audit\r6-inspect.mjs`、`r6-inspect2.mjs`、`r6-captions-now.mjs`、`r6-undo-regress.mjs`、`r6-shared-state.mjs`、`r6-lane-probe.mjs`、`r6-cue-check.mjs`

---

## 5. 成片质量

### 5.1 与 Round 5 对比

| 指标 | Round 5（r5b） | Round 6（定稿） |
| --- | --- | --- |
| 段数 / 时长 | 5 段 / 37.6s | 4 段 / 38.16s |
| id7 起点 | 61.72（半句中段） | 58.42（本句语音起点） |
| 时间线对象 | 16 段（视频+字幕混排） | 13（4 视频 + 9 字幕） |
| 字幕轨 | `captionLane: null`（字幕被放到非字幕轨上） | 独立字幕轨 t59 |
| 轨道数 | 9（其中 7 条空） | 4（2 条为 Concat 默认轨） |
| 说话人稳定性 | 无（未取声纹向量） | margin 0.3094，44/44 turn 有向量 |
| 纠错待确认 | 1 条 | 5 条，且 3 条已裁决并写回 |
| 切点质量记录 | 无 | 每段 opening/closing/boundary/score/adjustments 齐全 |

Round 5 的「视频片段被放进字幕轨」这个真实缺陷，本轮通过读 `project_get` 元数据选图片轨已修复：定稿工程 4 条视频片段全部在 `t4`（order `v`），9 条字幕全部在 `t59`（captions 轨）。

### 5.2 错误裁切 / 黑帧 / 静音 / 音画同步

- 黑帧：`blackdetect` 无命中。
- 长静音：`silencedetect -40dB/2s` 无命中。
- 音画同步：导出时长与工程时长偏差 0（38.16s = 38.16s），字幕时间轴由词级时间戳换算，抽帧核对 29.6s 处字幕与语音一致。
- 错误裁切：本轮未再出现「片段被拉到全片末尾」的裁切；但 id10 结尾判定仍为 `mid-utterance`（0.70 分），因为回补会把低价值内容带回来，机制上主动拒绝。

### 5.3 叙事连贯性与重复

- 开头吸引力：以「人过来学习了一直大将军来的第一天就跟我说…」进入，比 Round 5 的半句完整。
- 结尾：以「老大已经…在怀南留下了」收束，语义上是结果句。
- 明显问题（评审指出，非自评）：
  1. 7 号段开头仍疑似断句，且存在整句重复（「人过来学习了一直大将军来的第一天就跟我说」出现两次）——根因是 ASR 纠错把上一句并入 13 号句，属于 §1.4 未解决项。
  2. 10 号段「回不去西安」与结尾「明天就回西安了」互相冲突，摘要未覆盖该反转。
  3. 14 号段「还哪几倍有飘柔」不通顺，需回听。
  4. 7→10 跳跃：从「大将军来学习」直接跳到「核心人物留在怀南等于收编」，缺人物关系桥接。
- 低价值片段：感谢打赏段（39.35–48.87、111.96–121.04）未被选入；第 5–7 段闲聊未被选入；成片没有为凑 60s 填充（实际 38.16s，`meetsTarget: false` 如实记录）。

### 5.4 独立评审原文要点（`evaluation.json`）

`verdict: pass_with_notes`，`review: needs_work`，移除 0 段。问题清单见 §5.3。评审模型与生成模型不同，结论独立。

### 5.5 目前剪辑质量的主要不足

1. 上限在 ASR：错字、断句、合并重复直接进字幕与切点判定。
2. 决策不稳定：评审三轮给出不同删段结果，缺少可复现的评审温度/种子控制。
3. 缺少画面维度价值判断：切点只用了镜头边界做对齐，没有用「人物出镜/动作/表情」影响取舍。
4. 转场与包装仍为空：本轮没做花字/音效/转场，成片是干净粗剪，不是成品包装。
5. 时长偏短：38s 对 220s 素材的信息覆盖率有限，缺桥接段。

---

## 6. 回归测试

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 单元测试 | `npm test`（= `node --test`） | **24 通过 / 0 失败**（Round 5 基线 12 条，本轮新增 12 条） |
| JS 静态检查 | `node --check` 遍历 `lib/`、`bin/`、`test/` | 0 失败 |
| Python 语法 | `ast.parse` 全部 `python/*.py` | OK |
| TypeScript | 本侧车为纯 ESM JS，无 TS 源；底座 Concat 为 Rust | 不适用，未谎报 |
| Concat Rust 构建/测试 | `cargo` 1.97.1 存在，但本机缺 MSVC 链接器（`cargo xwin` 报符号链接错误 1314） | **受阻**；本轮零 Rust 改动，使用官方 0.2.14 二进制，故不影响验收 |
| Round 5 功能回归 | 打开 r5b 工程 | 正常：9 轨 / 16 段 / 37.6s |
| 原有能力回归 | 导入、播放定位、多轨、片段移动、字幕、保存、导出 | 全流程三轮重跑均成功 |
| 新增能力测试 | 切点、纠错回写、空轨清理、重复执行、撤销 | 见 §4.2 步骤 2–14 |

---

## 7. Git

| 项 | 值 |
| --- | --- |
| 分支 | `main` |
| 实现提交 | `896bba27` — feat(ai): round 6 - judged cut points, caption decision loop, lane hygiene |
| 报告提交 | `c9f0d745`（docs: round 6 delivery report），另有本报告的最后一次 docs 修正提交 |
| 远端 | `https://github.com/ccc782/astracut` |
| 推送 | 已成功：`39e74b40..c9f0d745 main -> main` |
| 工作区 | 提交后干净（`git status --short` 为空） |

### 7.1 推送结果

`git push origin main` 实际输出：

```text
To https://github.com/ccc782/astracut.git
   39e74b40..c9f0d745  main -> main
```

推送后 `git status --short` 无输出（工作区干净），分支 `main`。

---

## 8. 下一轮

### 8.1 当前最重要的缺陷

1. **ASR 质量决定成片上限**：错字、断句、合并重复会同时污染字幕与切点判定。
2. **评审不确定**：同素材三轮三种结果，工程无法稳定复现一个方案。
3. **字幕只能整轨重建**：缺 `EditCaptions` 级能力，逐条改字幕做不到，ID 还会漂移。
4. **GPU 与设备可观测性缺失**：无法证明 Concat 用了哪条渲染/编码路径。

### 8.2 下一轮建议（按优先级）

1. ASR 质量层：词级置信度门限 + 强制对齐（word-level alignment）复核，把「不确定」显式化，而不是静默进字幕；禁止跨句合并改写。
2. 决策可复现：评审固定温度/种子、保留多轮评审投票，产出「方案差异说明」而不是随机删段。
3. 在 Concat 合法开源代码上补 `EditCaptions` 级 MCP 能力（逐条改字幕文本/时间），让字幕写回不再删轨重建；需先解决本机 Rust 链接环境。
4. 画面价值入决策：人物出镜/动作/镜头稳定性参与评分，而不只是对齐边界。
5. 设备与性能可观测：Concat 导出回报实际编码设备；本机补 AMD AMF/SVT-AV1 可用性或明确记录 CPU 回退原因。
6. 包装能力：花字/字幕动画/音效模板接入（ADu 方向），仍走 Concat 原生对象模型。
7. 长素材与多素材：分段缓存、断点续跑、参考视频风格对比。

### 8.3 尚未完成（沿列）

- 60s 目标未达（38.16s，主动不凑时长）。
- p39 两条冲突候选待人工裁决。
- 花字、贴纸、音效、转场、关键帧动画：本轮未做。
- 说话人与画面人物关联：未做（只有声纹簇，无视觉证据）。

---

## 9. 结论（四态区分）

### 已真实实现并运行验证

- 词级智能切点判定与受限回补；id7 从半句起点修正为整句语音起点；每段切点质量评估落盘。
- 字幕纠错确认闭环：待确认列表、接受/拒绝、写回真实 Concat 字幕轨、导出使用确认后文本（成片抽帧证明）。
- 空轨道治理：自有空轨才清理、不误删用户轨、清理前保存并快照、`edit_undo` 可逆；三轮运行 + 三次字幕写回后轨数稳定为 4。
- 可重复执行：稳定素材键/片段 ID/轮次 ID，重复运行识别旧 AI 结果并原地更新，不重复堆叠字幕与片段。
- 说话人稳定性度量、切换点、短 turn 标记。
- 4K50 真实导出与工程一致性、无黑帧、无长静音、时长零偏差、导出可复现。
- 人工编辑与 Agent 编辑共享同一工程状态（move + undo 实测）。
- Round 5 工程与成片保留且仍可打开。

### 已实现但本轮未充分验证

- `--accept-all-above` 批量接受阈值路径（代码与单测覆盖，未在真实工程上批量跑）。
- `captions --undo` 作为「恢复上一版字幕」的产品语义（撤销的是单步引擎操作，多步场景未逐一验证）。
- 陈旧工程锁清理在并发场景下的行为。
- ASR 设备字段的新增记录（改动后未强制重跑 ASR，现有缓存文件里没有该字段）。

### 仅有设计或接口

- 画面人物与说话人关联（无视觉证据实现）。
- 参考视频风格对比、多素材组合分析。
- 花字/贴纸/音效/转场模板与 Agent 调用方式。

### 尚未实现

- GPU 解码/编码/推理的实际启用与设备回报。
- Concat 侧 `EditCaptions` 级字幕逐条编辑能力。
- 评审确定性（种子/温度/多轮投票）。
- 长视频分段续跑与失败恢复的完整工程化。

### 阻塞原因（如实）

- `trae-cn/deepseek-v4.1-flash-max` 被上游网关限流（HTTP 429），已换可用模型并保留失败记录。
- 本机 Rust 链接环境缺 MSVC linker，无法编译 Concat；本轮无需 Rust 改动，故未阻塞验收，但阻塞 §8.2 第 3 项。
- 本机无 CUDA 设备、ffmpeg 无硬件编码器，GPU 相关项无法验证。

---

当前:AstraCut Round 6 / 切点+字幕确认回写+轨道治理+重复执行已在 4K 飘柔素材上真跑真导出并留证 / 下一步先修 ASR 质量层与评审确定性，再补 Concat 逐条字幕编辑能力
