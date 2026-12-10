# Round 5 交付报告：让 AI 真正理解内容

版本：**AstraCut 0.5.0-dev**（底座 Concat v0.2.14 @ `91daf339`，运行二进制 `ef21b1520bb7`）
日期：2026-12-10
回归素材：`D:\BaiduNetdiskDownload\1.飘柔直接宣告倒闭？.mp4`（3840×2160 / 50fps / HEVC / AAC 44.1kHz / 220.45s）

---

## 1. 本轮完成情况

### 本轮目标

1. 建立真实可替换的 LLM 内容判断层，不再用关键词规则冒充模型。
2. 接入真实说话人分离，每句话带稳定说话人 ID。
3. 建立 ASR 纠错机制，保留原始/修正/依据/置信度。
4. 把规则评分降级为辅助信号，重新设计粗剪决策，输出三套方案。
5. 建立独立质量评估，不能让写方案的模型自己判自己。
6. 用原始飘柔素材重跑全链路，验证用户点名的 7 条验收项。

### 实际完成

| # | 内容 | 状态 |
|---|---|---|
| 1 | `lib/llm.mjs`：OpenAI 兼容 Provider，三角色（analyst / corrector / evaluator），MAGPIE 自动探测，逐次调用落盘 | 完成并验证 |
| 2 | `lib/diarize.mjs` + `python/diarize.py`：sherpa-onnx 说话人分离，2 个声纹簇 / 44 个 turn / 6 句重叠发言 | 完成并验证 |
| 3 | `lib/correct.mjs` + `data/glossary.zh.json`：词表 + 模型纠错，10 句修正 / 1 条低置信建议 | 完成并验证 |
| 4 | `lib/understand.mjs`：候选表 → 分批 LLM 判断 → 结构化 verdict + 确定性兜底守卫 | 完成并验证 |
| 5 | `lib/plans.mjs`：tight / standard / rich 三方案，目标时长只作参考 | 完成并验证 |
| 6 | `lib/trim.mjs`：模型指定边缘客套话 + 机械校验；词级尾音修剪 | 完成并验证 |
| 7 | `lib/evaluate.mjs`：ffprobe / blackdetect / silencedetect + 独立模型评审 + 三段式 verdict | 完成并验证 |
| 8 | `lib/apply.mjs`：字幕按修剪后的词边界裁剪；重复运行时清空全部轨道，不再叠轨 | 完成并验证 |
| 9 | 真实 4K50 导出 + 抽帧目视 + 旧工程回归 | 完成并验证 |
| 10 | Rust 侧品牌二进制重新编译 | **仍阻塞**（同 round 4，MSVC CRT 下载被中间人打断） |

### 未完成

- `这软件了` → 疑似 `这软禁了`、`通电全网` → 疑似 `通知全网`：两处同音错字**没有**自动改写。置信度不足以直接进字幕，已作为待人工确认项列出（见 §5）。
- 片段 `id7` 仍从半句 `人过来学习了一直…` 切入；候选切点跟随 ASR 分段，尚未做"向前补半句"。
- 工程内会残留空轨道（Concat MCP 没有 track 删除工具），内容不重复，但轨道面板会有空行。
- 未采集峰值内存；本轮没有内存插桩。
- 本轮没有截 GUI 截图（桌面正在被使用，见 §4.6），改用引擎渲染帧与工程 JSON 作为证据。

### 当前版本

- 侧车：`astra-ai 0.1.0`（round 5 代码）
- 底座源码：Concat `0.2.14` @ `91daf339` + AstraCut 改动
- 实际运行的编辑器：官方 Concat `0.2.14`（`ef21b1520bb7`）

---

## 2. 技术实现

### 新增文件（全部在 `tools/astra-ai/`）

| 路径 | 作用 |
|---|---|
| `lib/llm.mjs` | OpenAI 兼容客户端；角色→模型解析；MAGPIE 本地探测；`llm-calls.jsonl` 审计 |
| `lib/diarize.mjs` | sherpa-onnx 调用封装、ASR↔说话人对齐（最大重叠）、说话人汇总 |
| `python/diarize.py` | 分离脚本，`@@PROGRESS` / `@@RESULT` 协议 |
| `lib/correct.mjs` | 词表替换 + 模型纠错 + 相似度守卫 + 置信度阈值 |
| `data/glossary.zh.json` | 8 条本素材已知错写（东东电竞 / 乐不思蜀 / 非法拘禁 / 抖音号 / 开庭 / 陪玩 / 收编 / 不播了） |
| `lib/understand.mjs` | 候选表构建、分批判断、评分、确定性守卫、标题生成 |
| `lib/plans.mjs` | 三套方案、门槛、丢弃理由 |
| `lib/trim.mjs` | 边缘客套话修剪（模型提议 + 机械校验）、词级尾音修剪 |
| `lib/evaluate.mjs` | 成片测量、独立评审、评审删段、三段式 verdict |
| `lib/round5.mjs` | 全链路编排 |
| `test/round5.test.mjs` | 7 个新单测（候选表错位、边缘修剪、尾音、字幕裁剪、verdict、词表） |

### 修改文件

| 路径 | 改动 |
|---|---|
| `bin/astra-ai.mjs` | 新增 `--ai/--profile/--speakers/--diar-threshold/--analyst-model` 等参数与 `run` 的 round-5 分支 |
| `lib/apply.mjs` | 字幕按窗口内词边界裁剪；`replace` 清空全部轨道；轨道选择避开字幕轨 |
| `README.md` | 重写为 round-5 流程、三角色模型、依赖与许可证 |
| `package.json` | `test` 改为 `node --test`（Windows 下目录参数不可用） |

### 核心架构

```
媒体 ──► analyze (faster-whisper / PySceneDetect / silencedetect)
      ──► diarize (sherpa-onnx)  ──► 每句 speaker
      ──► correct (词表 + 模型)   ──► 每条保留 original/corrected/evidence/confidence
      ──► candidates (确定性分句/候选，时间戳唯一来源)
      ──► understand (analyst 模型，分批) ──► verdicts
      ──► plans (tight/standard/rich)
      ──► trim (analyst 指边缘 + 机械校验 + 词级尾音)
      ──► review (evaluator 模型，独立) ──► 可删段（≤40%）
      ──► apply (Concat MCP: clip_add/trim/move/captions/save/preview/export)
      ──► measure (ffprobe/blackdetect/silencedetect) ──► verdict
```

约束：模型只做**判断**，不做定位。所有 `start/end` 都来自 ASR 词时间戳与媒体探测，模型无法凭空产生时间。

### 复用 / 适配 / 自研

| 层 | 内容 | 性质 |
|---|---|---|
| 编辑器、时间线、渲染、导出、MCP | Concat 0.2.14（AGPL-3.0-or-later） | 直接复用（fork） |
| ASR | faster-whisper 1.2.1（MIT） | 直接复用 |
| 镜头切分 | PySceneDetect 0.7.3（BSD-3-Clause） | 直接复用 |
| 静音检测 / 探测 | FFmpeg（LGPL/GPL，按构建） | 直接复用 |
| 说话人分离 | sherpa-onnx 2.0.3（Apache-2.0）+ pyannote segmentation-3.0 ONNX（MIT，随模型附 `LICENSE`）+ 3D-Speaker `eres2net_base` embedding（Apache-2.0，上游仓库） | 复用模型与运行时，自研对齐层 |
| 内容判断 / 评审 | 云端 OpenAI 兼容网关（本轮 `trae-cn/deepseek-v4.1-flash-max`、`workbuddy/minimax-m4`） | 复用模型，自研提示词与结构 |
| 候选、方案、修剪、守卫、测量 | 本项目 | 自研 |

---

## 3. AI 能力验证

### 使用的模型

| 角色 | 模型 | 端点 |
|---|---|---|
| analyst（理解 + 边缘修剪） | `trae-cn/deepseek-v4.1-flash-max` | `http://127.0.0.1:3425/v1`（MAGPIE 网关，自动探测） |
| corrector（ASR 纠错） | `trae-cn/deepseek-v4.1-flash-max` | 同上 |
| evaluator（独立评审） | `workbuddy/minimax-m4` | 同上 |

`evaluation.json` 中 `independent: true`，评审模型与分析模型不同。

### 真实调用记录（`llm-calls.jsonl`）

| 阶段 | 延迟 | 输入 token | 输出 token |
|---|---|---|---|
| understand（24 候选 / 1 批） | 25.4s / 35.8s（两次运行） | 3090 | 4650 |
| headline | 4.2s | 164 | 427 |
| correct（62 句） | 28.9s | 1205 | 4184 |
| edge-trim | 5.5–15.0s | ~1043 | 611–1949 |
| review（独立评审） | 35–101s | ~2200 | 3300–7100 |

全部 `status=200`。日志保留失败记录字段；本轮没有失败调用。分析层（ASR/分离/纠错/理解）在后续复跑中命中缓存，日志里能看到缓存命中与真实调用分开。

### AI 实际识别和理解的内容

- 主题：`大将军在东东电竞待三天不走，怀南被收编并宣告飘柔倒闭`
- 标题：`飘柔宣告倒闭？大将军留怀南`
- 摘要：`大将军待三天称乐不思蜀，核心人物留怀南被指遭收编，随后通电宣布飘柔倒闭。`
- 24 个候选里保留 5 个，逐条给出信息价值 / 趣味性 / 情绪 / 完整性 / 上下文依赖 / 重复度 / 理由 / 置信度。
- 打赏段（id3 `31.29–39.43`、id4 `39.43–48.75`、id12 `103.90–112.04`、id19 `175.22–185.76`）全部判 `shoutout` 并丢弃，理由写明"主体是连串感谢打赏"。
- 无意义闲聊（id5 `49.70–52.38`、id20 `185.76–192.12`、id21 `192.80–202.78`、id22 `203.88–213.26`）全部丢弃，id20 的理由是"纯猜人物身份"。

### AI 生成的剪辑方案（最终 standard）

| 源时间 | 时长 | 内容 | 保留理由（模型原文摘要） |
|---|---|---|---|
| `5.96–15.04` | 9.08s | 住三天不走、乐不思蜀、要啥给啥 | 交代停留事实与招待细节 |
| `61.72–68.12` | 6.40s | "啥时候开庭""明天也行" | 有具体对话与转折笑点 |
| `86.20–93.12` | 6.92s | "等于收编了""明天回西安" | 核心结论 |
| `115.62–120.92` | 5.30s | "我也没有说非法拘禁" | 全片最强笑点/辩解 |
| `140.00–149.90` | 9.90s | "飘柔一倒闭""老大留在怀南" | 标题级信息 |

合计 **37.6s**，目标 60s，**未凑满**（`meetsTarget: false`，`padding: 0`）。

三套方案：

| 方案 | 段数 | 时长 |
|---|---|---|
| 高质量精简版 | 4 | 32.74s |
| 信息完整版（选用） | 5 | 42.64s → 修剪后 37.6s |
| 相对丰富版 | 5 | 42.64s |

### Agent 实际执行的操作

全部通过 Concat MCP，不是模拟：

```
project_create → project_open → media_import → timeline_read
clips_remove(全部轨道) → clip_add ×5 → clip_trim(start) ×4 → clip_trim(end) ×5
clips_move ×4 → captions_add(11 条) → project_save → preview_frame → export_start/export_wait
```

落盘证据：`apply.json`（clipId / timeline start / sourceStart）、`project.concat`（5 个视频 item + 11 个字幕 item）。

### 不能完成 / 容易出错的情况

1. **模型有波动**：同一输入两次运行保留段不完全一致（5 段 vs 6 段），本轮通过固定候选表 + 低温度 + 单批处理降低，但未消除。
2. **评审偏严**：`minimax-m4` 会给 `needs_work`，其中部分意见（如"id1 结尾断在反正就是"）在修剪前是误判，修剪后消失；另有部分是真问题。
3. **评审会删段**：一次运行里评审把 `id10`（收编结论）判 `low` 并移除，导致核心信息丢失；`applyReview` 有 40% 上限但没有"核心信息保护"。本轮最终运行评审未删段。
4. **同音错字**：模型只改高置信项，`这软件了` / `通电全网` 未改。

---

## 4. 真实测试

### 4.1 测试素材

| 项 | 值 |
|---|---|
| 文件 | `D:\BaiduNetdiskDownload\1.飘柔直接宣告倒闭？.mp4` |
| 容器/编码 | MP4 / HEVC 视频 + AAC 音频 |
| 分辨率 / 帧率 | 3840×2160 / 50fps |
| 时长 | 220.45s |
| 大小 | 155,549,520,000（Concat 内部时长单位）/ 约 148MB |

### 4.2 测试步骤

1. 命中分析缓存（ASR / 场景 / 静音）→ 说话人分离缓存（2 簇）→ 纠错缓存（10 句）。
2. 24 个候选 → LLM 分批判断 → 5 段保留。
3. 三方案生成 → 选 standard（5 段 / 42.64s）。
4. 边缘修剪：id13 剪掉开头 2 行（`我感谢悠悠姐…`、`悠悠姐干啥呀`）3.58s；id1 剪掉尾音 `你知道吗反正就是` 0.92s；id10 剪掉 `对吧` 0.54s。
5. 独立评审（minimax-m4）→ `needs_work`，0 段移除。
6. 应用到 Concat 工程 → 5 个视频片段 + 11 条字幕 → 保存。
7. 导出 4K50 H.264 → ffprobe / blackdetect / silencedetect 测量。
8. 抽帧目视（5s / 18s / 24s / 36s）。
9. 旧工程回归：打开 / 读取 / 移动片段 / 保存 / 撤销 / 导出。

### 4.3 测试结果

| 检查项 | 结果 |
|---|---|
| 工程创建 | 成功 `_audit\projects\astra-ai-piaorou-r5b` |
| 时间线 | 5 个视频片段（t44）+ 11 条字幕（t61），共 16 个 item |
| 时间线时长 | 37.6s |
| 说话人 | 44 个 turn（S1 37 / S2 7）；62 句 ASR 对齐为 S1 59 / S2 3，6 句两人重叠 |
| 导出 | `state: done`，1880 帧 |
| 成片时长 vs 方案 | 37.6 vs 37.6，差 0s |
| 黑帧 | 0 |
| 长静音 | 0 |
| 音轨 | AAC 48kHz 立体声存在 |

### 4.4 实际耗时

| 阶段 | 耗时 |
|---|---|
| ASR（faster-whisper，62 段 / 835 词 / zh 0.999） | 50.4s（本轮命中缓存） |
| 说话人分离（sherpa-onnx，CPU） | 26.94s（本轮命中缓存） |
| 纠错（62 句） | 28.9s（本轮命中缓存） |
| 内容理解（24 候选） | 25–36s |
| 标题 | 4s |
| 边缘修剪 | 5.5–15s |
| 独立评审 | 47–101s |
| 应用 + 字幕 + 预览 | 约 20s |
| 4K 导出 37.6s | 约 60–90s |
| 测量（ffprobe/黑帧/静音） | 约 25s |
| 本轮单次 `run`（缓存命中） | 约 2 分 40 秒 |
| 冷启动全链路 | 约 5 分钟 |

### 4.5 CPU / GPU

| 项 | 值 |
|---|---|
| CPU | AMD Ryzen 5 7500F，6 核 12 线程 |
| 内存 | 31.61 GB |
| GPU | AMD Radeon RX 7650 GRE（驱动 32.0.21001.9024） |
| CUDA | 不可用：`ctranslate2.get_cuda_device_count() == 0`，机器无 NVIDIA/CUDA 运行时 |
| onnxruntime | `DmlExecutionProvider` 可用（DirectML），`CPUExecutionProvider` 可用 |
| ASR 实际设备 | **CPU int8**（CTranslate2 无 CUDA 设备，回退原因已记录） |
| 说话人分离实际设备 | **CPU**（`diarization.json` 记录 `device: "cpu"`；当前 `diarize.py` 未接 DirectML） |
| 导出编码 | 走 Concat 导出管线；本轮**未重新测量**硬件编码器占用（round 4 有 GPU 导出记录，本轮不冒充新证据） |
| 峰值内存 | **未采集**（未插桩） |

结论：本机没有 CUDA，ASR 无法上 GPU；不强行接不兼容实现。DirectML 是后续可评估的加速路径，但需要先验证 sherpa-onnx / CTranslate2 是否支持。

### 4.6 证据文件

| 类型 | 路径 |
|---|---|
| 工程 | `_audit\projects\astra-ai-piaorou-r5b\` |
| 成片 | `_audit\astra-ai-piaorou-r5b.mp4`（117,281,761 B） |
| 预览帧 | `_audit\astra-ai-piaorou-r5b-preview.png` |
| 抽帧 | `_audit\frames-r5b\t{5,18,24,36}.png` |
| 分析产物 | `...\astra-ai\{analysis,diarization,corrections,understanding,plans,plan-proposed,trim,plan,apply,measurements,evaluation}.json` |
| 模型调用日志 | `...\astra-ai\llm-calls.jsonl` |
| 运行日志 | `_audit\r5-run7.log` … `r5-run11.log` |
| 旧工程回归日志 | `_audit\r5-old-project-verify.log` |
| 旧工程渲染帧 | `_audit\old-project-frame.png` |
| 历史方案（未覆盖） | `_audit\projects\astra-ai-piaorou-r5b-attempt1/2`、`-stacked`、`_audit\evidence\r5b-notrim` |

**关于 GUI 截图**：本轮尝试启动 GUI 时先用错了参数（`--project X --software` 互斥），Concat 弹出 usage 对话框；正确用法是 `concat --project <DIR>`。随后为避免抢占正在使用的桌面，改用 MCP 无头方式验证旧工程，并用引擎渲染帧作为视觉证据。GUI 截图不是本轮结论的依据。

---

## 5. 成片质量

### 5.1 前后对比

| 项 | Round 4 | Round 5 |
|---|---|---|
| 成片时长 | 63.48s | 37.6s |
| 视频片段 | 5 | 5（换了 3 段） |
| 字幕 | 24 条 | 11 条 |
| 字幕文本 | `东东丁丁`、`乐不私属`、`非法拘金` | `东东电竞`、`乐不思蜀`、`非法拘禁` |
| 打赏段 | 进入成片 | 0 段（`shoutoutSegments: 0`） |
| 凑时长 | 有补位 | `padding: 0` |
| 决策依据 | 规则评分 | 模型逐段判断 + 独立评审 |

目视证据：`old-project-frame.png` 字幕为 `东东丁丁`；`frames-r5b\t5.png` 为 `东东电竞`。

### 5.2 错误裁切

- 无黑帧、无长静音、无音画不同步（时长逐帧对齐，1880 帧 / 37.6s）。
- `id7` 从半句 `人过来学习了一直` 切入，属于**已知的不完美切点**。
- 修剪后字幕与音频一致：`t5` 帧字幕停在 `要男的要给男的`，不再显示被剪掉的 `你知道吗反正就是`；`t24` 帧从 `我也没有说非法拘禁` 开始，不再出现感谢。

### 5.3 叙事

顺序为「住三天不走 → 开庭玩笑 → 等于收编 → 不是非法拘禁 → 飘柔倒闭」。

评审指出的真实问题：

1. `id10` 内 `回不去西安` 与 `明天就回西安了` 字面矛盾，摘要未解释。
2. `id13 → id16` 缺少"飘柔"首次出现的过渡，`飘柔倒闭` 略显突然。
3. `id1` 与 `id13` 都提到"吃喝、乐不思蜀"，有重复。
4. `id10` 字幕 `主主要`、`搞搞的`、`这软件了` 是破碎转写。

### 5.4 当前质量不足

- 同音错字仍有残留（`这软件了`、`通电全网`）。
- 候选切点跟随 ASR 分段，会出现半句开头。
- 评审能发现问题，但没有"按意见自动重排/合并"的闭环。
- 三套方案目前只在门槛上有差别，`rich` 与 `standard` 结果相同。

---

## 6. 回归测试

| 项 | 命令 | 结果 |
|---|---|---|
| 单测 | `cd tools/astra-ai && node --test` | **12 / 12 通过**（5 个原有 + 7 个新增） |
| 语法检查 | `node --check lib/*.mjs` | 通过 |
| TypeScript 检查 | 不适用：Concat 底座为 Rust + Slint，无 TS 工程 | — |
| Rust 构建 | `cargo` / `cargo xwin` | **仍阻塞**（MSVC CRT 下载被 TLS 中间人打断，与代码无关） |
| 旧工程打开 | `project_open` `astra-ai-piaorou` | 成功，5 轨 / 32 clip / 63.48s |
| 旧工程编辑 | `clips_move` + `project_save` + `edit_undo` | 位置 0 → 0.5 → 撤销回 0 |
| 旧工程导出 | `export_start` / `export_wait` | `done`，3174 帧（63.48s @50fps） |
| 新工程重复运行 | 同一工程连跑 3 次 | 不再叠轨：最终 16 个 item，旧轨清空 |
| 新功能 | 分离 / 纠错 / 理解 / 修剪 / 评审 / 字幕裁剪 | 全部在真实素材上跑通 |

单测覆盖的关键回归：

- 候选 `text` 必须来自自己的窗口（round-5 早期 bug：按候选 id 取 ASR 段，导致文本与时间错位）。
- 边缘修剪只接受连续前缀/后缀，中间挖洞会被拒绝并记录 `trimRejected`。
- 尾音修剪同时更新 `text`、`lines`、`sourceEnd`。
- 字幕按窗口内词边界裁剪。
- `needs_work` + 无硬错误 → `pass_with_notes`；时长不符 → `fail`。

---

## 7. Git

| 项 | 值 |
|---|---|
| 仓库 | https://github.com/ccc782/astracut |
| 分支 | `main` |
| 本轮代码提交 | `f5d333f1`（feat(ai): real content understanding, diarization and ASR correction） |
| 本轮报告提交 | 本文件所在提交，`git log -1 --format=%h -- docs/round-5-report.md` |
| 推送 | `git push origin main`，结果见交付回复 |
| 工作区 | 提交后干净 |

---

## 8. 下一轮

### 当前最重要的缺陷

1. **切点不完整**：候选按 ASR 段切，`id7` 这类半句开头会直接进成片。
2. **同音错字闭环缺失**：评审发现 `这软件了 → 这软禁了`，但没有"低置信建议 → 人工确认 → 回写词表"的流程。
3. **评审与决策没有闭环**：评审说"id13 与 id1 重复"，系统不会自动合并或缩短。
4. **空轨道残留**：MCP 无 track 删除，重复运行会留下空轨。

### 下一轮建议

1. 候选切点向句子边界对齐：半句开头向前补一个 ASR 段（有上限），半句结尾向后补或剪掉。
2. 评审意见结构化：`duplicateOf` / `trim` / `reorder` 三类建议变成可执行操作，而不是只写进报告。
3. 纠错建议面板：低置信建议进 `corrections.suggestions`，由 UI 或 CLI 确认后写回词表并重算。
4. 工程清理：给 Concat 补一个 `track_remove`（或保存时丢弃空轨），避免重复运行堆积空轨。
5. GPU：验证 DirectML 能否用于 embedding 模型；CTranslate2 在本机无 CUDA，只能保留 CPU int8。

### 尚未完成

- Rust 品牌二进制（环境阻塞）。
- 视觉理解（人物/动作/场景描述）尚未接。
- 说话人与画面人物的关联（本轮只有声纹簇，没有视觉证据，按要求不做猜测关联）。

---

## 9. 结论

### 已实际完成并验证

- 真实 LLM 内容判断（analyst），24 候选逐段结构化输出，无 Mock。
- 真实说话人分离：2 个声纹簇、44 个 turn（S1 37 / S2 7）；62 句 ASR 对齐为 S1 59 / S2 3，其中 6 句检测到两人重叠发言。
- 词表 + 模型纠错（10 句），字幕使用纠错后文本。
- 三套方案，目标时长只作参考，未凑时长。
- 边缘客套话修剪 + 词级尾音修剪，字幕同步裁剪。
- 独立评审（不同模型），`independent: true`。
- 真实 Concat 工程、真实 4K50 导出、真实测量。
- 旧工程打开 / 编辑 / 保存 / 撤销 / 导出回归。
- 12 个单测通过。

### 已实现但未验证

- `applyReview` 的删段路径：在一次运行中触发过（删 `id10`），但最终交付运行没有删段；删段后的成片质量未单独评估。
- 重复运行清轨：验证了 3 次连跑不叠轨，但没有验证"不同 profile 交替运行"的情况。

### 仅有设计或接口

- 低置信纠错建议的人工确认回写流程（只有 `suggestions` 字段）。
- 评审意见 → 自动重排/合并的执行器。

### 尚未实现

- 视觉理解与人物-说话人关联。
- DirectML/GPU 的 ASR 或分离加速。
- Rust 侧新二进制。

### 用户点名的 7 条验收

| # | 验收项 | 结果 | 证据 |
|---|---|---|---|
| 1 | `39.35–48.87` 感谢段不进片 | ✅ | id3/id4 判 `shoutout` 丢弃 |
| 2 | `111.96–121.04` 感谢段不被误选 | ✅（保留内容，剪掉感谢） | id13 保留 `115.62–120.92`，开头 3.58s 感谢被剪 |
| 3 | 第 5–7 段无意义闲聊 | ✅ | id5/id6 丢弃；id7 保留（有对话转折） |
| 4 | 东东电竞 / 乐不思蜀 纠错 | ✅ | 字幕与抽帧可见 |
| 5 | 不为凑 60 秒加料 | ✅ | 37.6s，`padding: 0`，`meetsTarget: false` |
| 6 | 成片与真实时间线一致 | ✅ | 37.6 vs 37.6，1880 帧 |
| 7 | 旧工程仍可打开/编辑/保存/导出 | ✅ | 无头回归日志 + 3174 帧导出 |
