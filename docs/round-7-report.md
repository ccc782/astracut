# AstraCut Round 7 交付报告

- 日期：2026-12-15（Asia/Shanghai）
- 工程版本：AstraCut 0.5.0-dev；编辑底座 Concat 0.2.14
- 基线：`main`，起始提交 `ed5664d7`
- 实际试剪工程：`audit/round-7/projects/AstraCut-Round7-Pilot`
- 结论：版本快照与恢复真实验证通过；真实 AI 分析、Concat 时间线和 4K 导出跑通。独立评审判定本次精简版 `needs_work`，它是测试成片，不是可发布定稿。

## 1. 本轮完成情况

### 目标

推进真实 AI 剪辑软件的可恢复版本管理，并以用户指定的飘柔视频跑通素材理解、内容选择、Concat 工程、字幕、导出和质量评估。

### 已真实实现

- 新增工程版本模块：对 Concat 工程文件和 AI 决策产物做不可变 SHA-256 检查点；不复制媒体源文件。
- AI 修改之前、保存之后自动创建版本。新建工程没有修改前检查点，已在结果中如实记录。
- 增加 `astra-ai versions` 列表、手动检查点与恢复命令。恢复会先留存当前状态，再恢复为新分支；工程有 `concat.lock` 时拒绝直接改磁盘。
- 恢复使用临时文件替换、恢复日志以及回滚检查点；恢复中断时能定位源版本和回滚版本。
- CLI `--no-diarize` 现在确实会跳过说话人分析；此前该参数虽存在但编排器没有遵守。
- 轮次 ID 现在使用传入的 `round` 前缀；先前所有轮次都错误显示 `r6`。
- 独立评审为 `needs_work` 时，质量门现在返回 `pass: false`。导出技术完整不等于剪辑质量合格。

### 未完成

- AstraCut 桌面产品层的 Agent 聊天、已安装 CLI 自动发现/连接偏好、双 Agent 交叉讨论和参与者显示尚未实现。
- MCP 仍运行独立 headless Session；Agent 还不能修改 UI 当前打开的同一 Session。没有把独立工程冒充成实时共享编辑状态。
- 鼠标/操作可视化尚未实现。本轮没有做静态 UI 代替编辑功能。
- 精简版的叙事与 ASR 字幕质量不合格，见 §5；需要继续处理粗剪选择与人工确认/纠错。
- 未完成 Windows AstraCut 新二进制构建或安装包；当前 Rust build 被工具链阻塞，见 §6。

## 2. 技术实现与复用

| 文件 | 变化 | 分类 |
|---|---|---|
| `tools/astra-ai/lib/versions.mjs` | 工程版本、SHA-256 校验、事务式恢复、锁保护 | 自研适配层；保留 Concat 项目模型 |
| `tools/astra-ai/lib/round5.mjs` | AI 剪辑前后自动留版本；遵守 `--no-diarize`；记录版本结果；传递轮次编号 | 修改既有 sidecar |
| `tools/astra-ai/lib/manifest.mjs` | 轮次 ID 前缀不再写死 `r6` | 修复 |
| `tools/astra-ai/lib/evaluate.mjs` | 独立评审 `needs_work` 阻止通过 | 修复质量门 |
| `tools/astra-ai/bin/astra-ai.mjs` | 新增 `versions` 命令 | 适配 |
| `tools/astra-ai/test/versions.test.mjs` | 快照、恢复分支、锁拒绝、无效工程测试 | 自研测试 |
| `tools/astra-ai/test/round5.test.mjs`、`round6.test.mjs` | 质量门与轮次 ID 回归测试 | 回归 |
| `tools/astra-ai/README.md` | 版本管理用法与恢复约束 | 文档 |

主时间线、字幕轨、项目数据、预览和导出继续复用 Concat 0.2.14，许可证 AGPL-3.0-or-later。本轮未改 Concat Rust 核心，未引入依赖。新增代码随仓库 AGPL-3.0-or-later 发布。

## 3. AI 能力验证

- 素材：`D:\BaiduNetdiskDownload\1.飘柔直接宣告倒闭？.mp4`，220.451 秒、3840×2160、50fps、HEVC、AAC 44.1kHz 立体声。
- ASR：faster-whisper `small`，中文，CPU `int8`，69.57 秒；62 个识别段。GPU/CUDA 设备数为 0。
- 镜头：PySceneDetect 0.7.3，0 个切点；静音：FFmpeg `silencedetect`，51 个检测点。
- 说话人分离：按本轮 `--no-diarize` 明确跳过；本轮不声称生成说话人结果。
- 本地 MAGPIE 接口真实调用：analyst `workbuddy/deepseek-v4.1-flash`；evaluator `workbuddy/minimax-m4`。
- 第一次尝试所选 `kiro/deepseek-3.2` 收到真实 HTTP 403，网关记录为账号临时停用；失败留在 `audit/round-7/run.log` 和项目模型调用日志。没有把 403 当成功，切换到预探测 200 的模型后重跑。
- 成功调用记录位于 `audit/round-7/projects/AstraCut-Round7-Pilot/astra-ai/llm-calls.jsonl`；真实内容分析判断 24 个候选，保留 5 个；ASR 修正应用 9 处，8 条候选进入待确认。
- 三个方案：精简 2 段 / 18.72 秒；信息完整 4 段 / 35.02 秒；丰富 5 段 / 45.02 秒。选用精简方案，没有为 35 秒目标硬凑素材。
- 独立评审模型不同于分析模型。它对最终成片给出 `needs_work`，指出 id10 自相矛盾及转写破碎，id14 开头缺少上下文且存在疑似错字，两个片段之间跳接。质量门修复后同一评审结果判定 `pass: false`。

## 4. 真实测试与证据

### 已执行步骤

1. 使用真实 4K 视频运行本地 ASR、PySceneDetect、静音分析。
2. 通过 MAGPIE 跑纠错、内容理解、方案生成、修剪与独立评审。
3. 创建全新 Concat 工程，导入原始素材，添加两段视频和五条字幕。
4. 生成预览帧，真实导出 H.264/AAC 文件。
5. 运行 ffprobe、黑帧和长静音检查。
6. 用 Concat MCP 再次打开已保存工程、读取时间线、保存并关闭。
7. 测试版本恢复：先恢复旧检查点，再恢复质量门修订检查点；旧状态和 `needs_work` 状态均按版本内容切换成功，并产生新分支。

### 导出信息

- 文件：`audit/round-7/final.mp4`
- 大小：61,584,001 字节；20.700 秒。
- 视频：H.264，3840×2160，50fps，1035 帧，约 23.8 Mbps。
- 音频：AAC，48kHz，双声道，972 帧。
- 同步/时长：时间线与输出时长差 0 秒。
- 黑帧：0；长静音：0。
- Concat 重开验证：4 条轨道；`timeline_read` 汇总 7 个对象（2 个视频片段 + 5 条字幕）；总时长 20.7 秒。
- 预览帧：`audit/round-7/preview.png`。该帧展示了实际字幕，但也直观暴露出 ASR 的“把他的主主要”等破碎文本。
- 运行日志：`audit/round-7/retry.log`；初次失败：`audit/round-7/run.log`；模型切换预探测：`audit/round-7/provider-probe.jsonl`。
- 版本恢复验收：`audit/round-7/projects/AstraCut-Round7-Pilot/astra-ai/versions/`，各版本 `valid=true`。

### 耗时和资源

- 完整成功运行从 12:55:38 到 13:00:55，约 5 分 17 秒；复用新生成的分析缓存后执行。
- ASR 明确记录 CPU int8 69.57 秒；没有可用 CUDA 设备。系统没有 `nvidia-smi`，没有采集 GPU 利用率或显存。
- 运行中采样观察到 FFmpeg 进程约 454 MiB 工作集；这不是峰值数据。未采集全流程峰值内存、导出编码设备或 CPU 平均占用，不做推断。

## 5. 成片质量

- **工程/媒体完整性：通过。** 实际工程可重开；导出分辨率、帧率、编解码参数与预期一致；黑帧和长静音为 0。
- **发布质量：未通过。** 独立评审结论 `needs_work`，内容分析/评审证据在 `evaluation.json`。
- 20.7 秒成片只选 id10（86.20–93.12 秒）和 id14（121.24–135.02 秒）。不为凑目标时长加入低价值内容。
- id10 字幕中出现“把他的主主要”，后续“回不去西安”与“明天就回西安”逻辑冲突；id14 出现“还哪几倍有飘柔”疑似 ASR 错字。当前字幕只生成低置信候选供确认，没有直接改原话。
- 叙事跳跃：未先交代人物关系和“非法拘禁”话题；相邻片段过渡缺失。此片段选择证明链路真实可用，但没有达成“有趣且完整的成片”。
- 本轮未完成人声情绪包装、音效设计、蒙版/区域打码、抠像、动态特效；它们没有被模拟出来。

## 6. 回归测试、构建与运行

- `npm test`：27 项通过，0 失败。
- `git diff --check`：通过。
- `cargo test -p concat-api --lib --no-run`：**未通过构建环境检查**，Rust GNU toolchain 缺少 `dlltool.exe`（`error calling dlltool 'dlltool.exe': program not found`）；不是 Rust 测试断言失败。
- Windows 新版 AstraCut 构建/安装器：未完成、未验证；本轮使用已安装 Concat 0.2.14 运行 MCP 与导出，不能据此声称 AstraCut 新桌面二进制成功构建。
- GUI 启动/新建/打开工程：本轮没有启动 GUI。通过 headless MCP 验证工程打开、读取、保存和关闭。
- TypeScript 检查：sidecar 是 JavaScript/Rust 项目，本轮不适用。

## 7. Git

- 基线分支：`main`；起始提交 `ed5664d7`。
- 实现代码提交：`fac913d7`（`feat: add recoverable AstraCut project versions`）。
- 本报告在该实现提交之后补录；报告提交 ID 以本轮最终交付回执中的 HEAD 为准。
- 未推送；本轮只提交本地 Git。
- `audit/round-7/` 是本机测试证据目录，按仓库 ignore 规则不进入 Git；成片、工程、日志和快照留在本机。

## 8. 下一轮

1. 优先解开 AI 操作当前 UI 工程的状态隔离：让 Agent 通过 UI 线程的真实 Concat Session 执行命令并立即刷新界面；保持 MCP/API 工具契约，并处理撤销、保存、导出。
2. 建立桌面 Agent 连接选择与持久化；只检查已安装的 Codex/Claude/OpenCode，不做全盘扫描。主 Agent 独占写入，第二 Agent 只审阅方案。
3. 解决成品视频粗剪中断句、字幕纠错确认和前后文衔接；以这次 `needs_work` 案例作为回归。
4. 安装/验证 Windows MSVC 或完整 GNU 工具链，构建 AstraCut fork 并打开测试工程。
5. 再做 4K 编码/内存/GPU 设备采样、长视频测试，并在修复语义质量后重新导出定稿。

## 9. 状态结论

- **已实现并测试：** 工程版本检查点、恢复为新分支、锁保护、AI 修改前后版本记录、轮次 ID、`--no-diarize`、`needs_work` 质量门；27 项测试通过。
- **已真实运行验证：** 本地 ASR、MAGPIE 模型调用、真实候选判断、Concat 工程和多轨对象、预览、4K50 导出、质量探测、无窗口重开/保存/恢复。
- **已实现但未整合/未验证：** `versions` 操作尚未加到桌面工作台 UI；未做整套新 Windows 应用安装。
- **仅有接口/现状：** 现有 Concat MCP 是 Agent 接口，但和 UI 正打开的 Session 隔离。
- **尚未实现：** 本地 CLI Agent 管理/记住选择、双 Agent 交叉讨论、可视化操作动画、复杂综艺包装与遮罩抠像自动化。
- **本轮实际成片结论：** 工程能编辑和导出；内容质量 `needs_work`，不要作为发布版。
