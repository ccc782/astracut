# Round 4 交付报告

版本：**AstraCut 0.4.0-dev**（底座 Concat v0.2.14 @ `91daf339`）
日期：2026-12-10

---

## 1. 本轮完成情况

### 本轮目标

1. 以 Concat 为底座建立新主工程，保留旧工程。
2. 审计 Concat 的真实能力（不许拿 README 当证据）。
3. 把旧 AstraCut 已验证的 AI 能力迁到新底座。
4. 用真实原始素材跑通「导入 → 理解 → 决策 → 操作真实时间线 → 预览 → 导出」。

### 实际完成

| # | 内容 | 状态 |
|---|---|---|
| 1 | fork `jub0t/Concat` → `ccc782/astracut`，公开仓库 | 完成 |
| 2 | 上游源码独立保存（`concat-upstream`），不污染 | 完成 |
| 3 | Concat 0.2.14 实测：GUI / 50 个 MCP 工具 / 导出 / 冒烟 | 完成 |
| 4 | 品牌改造：窗口标题、图标、应用标识、二进制名、`--version`、中英文案 | **代码完成，未编译验证** |
| 5 | astra-ai 侧车：分析 / 规划 / 执行三段，零 npm 依赖 | 完成 |
| 6 | 迁移 faster-whisper / PySceneDetect / silencedetect / 分句 / 候选 / 去重 / 覆盖 | 完成并重测 |
| 7 | 用 `1.飘柔直接宣告倒闭？.mp4` 跑通 4K 全链路 | 完成 |
| 8 | 规则层新增"打赏念稿惩罚"并加单测 | 完成 |
| 9 | 六份文档 | 完成 |
| 10 | Rust 源码构建出 `astracut.exe` | **阻塞**（见 §6） |

### 未完成

- 没有编译出带 AstraCut 品牌的二进制（环境网络问题，与代码无关）。
- 没有接真实 LLM 端点做排序（没有可用 Key），`judgePicks` 只有接口和规则兜底。
- 没有说话人分离、没有视觉理解（`concat-vision` 未接）。
- 没有做"人在环"的会话式修改（侧车目前是 CLI，不是常驻服务）。

### 当前版本

- 侧车：`astra-ai 0.1.0`
- 底座源码：Concat `0.2.14` + 本轮 9 个文件改动
- 实际运行的二进制：官方 Concat `0.2.14`（`ef21b1520bb7`）

---

## 2. 技术实现

### 新增文件

| 路径 | 作用 |
|---|---|
| `tools/astra-ai/bin/astra-ai.mjs` | CLI：`analyze` / `plan` / `apply` / `run` |
| `tools/astra-ai/lib/mcp.mjs` | MCP stdio JSON-RPC 客户端 |
| `tools/astra-ai/lib/apply.mjs` | 方案 → 真实时间线（clip_add/trim/move/captions/preview/export） |
| `tools/astra-ai/lib/pipeline.mjs` | 分析 → 候选 → 排序 → 方案 |
| `tools/astra-ai/lib/roughcut.mjs` | 分句、候选、评分、去重、覆盖补位 |
| `tools/astra-ai/lib/scenes.mjs` | PySceneDetect + silencedetect 封装 |
| `tools/astra-ai/lib/ffmpeg.mjs` | probe / run |
| `tools/astra-ai/lib/python.mjs` | Python 桥（JSON job + `@@PROGRESS`） |
| `tools/astra-ai/python/transcribe.py` | faster-whisper，逐字时间戳 |
| `tools/astra-ai/python/analyze_scenes.py` | PySceneDetect |
| `tools/astra-ai/test/roughcut.test.mjs` | 5 个单测 |
| `tools/astra-ai/README.md` | 用法 / 环境变量 / 许可证 |
| `assets/icons/astracut_logo_{16..512}.png`、`astracut.ico` | 新图标 |
| `UPSTREAM.md` | fork 基线、同步方法、改动清单 |
| `NOTICE` | AGPL 声明与上游版权 |
| `docs/concat-audit.md` `architecture.md` `migration-report.md` `license-audit.md` `test-report.md` `round-4-report.md` | 本轮文档 |

### 修改文件

| 路径 | 改动 |
|---|---|
| `src/crates/concat/ui/app.slint` | 窗口标题 → `AstraCut`，图标 → `astracut_logo_256.png` |
| `src/crates/concat-host/src/dirs.rs` | `IDENTIFIER` → `app.astracut.editor`（不污染 Concat 的配置/缓存） |
| `src/crates/concat/build.rs` | 图标 `astracut.ico`、ProductName/FileDescription → AstraCut；新增 `ASTRACUT_SKIP_ICON`（无 rc.exe 时跳过 .exe 图标资源） |
| `src/crates/concat/Cargo.toml` | `[[bin]] name = "astracut"` |
| `src/crates/concat/src/main.rs` | `--version` → `astracut {version}` |
| `src/crates/concat/src/launch.rs` | usage 文本 → `astracut` |
| `src/crates/concat/locales/en.json` / `zh-Hans.json` | 欢迎语与设置项文案 → AstraCut |

### 架构

见 `docs/architecture.md`。核心一句话：**决策层在 Node 侧车，编辑层是 Concat，两者之间只有 MCP 50 个工具这一条边界，不存在第二套时间线。**

### 复用 / 适配 / 自研

| 类别 | 内容 |
|---|---|
| **复用（未改一行）** | Concat 的文档模型、渲染、解码编码、导出、效果、字幕、时间线、MCP 服务、项目锁 |
| **复用（改配置/品牌）** | 窗口标题、图标、应用标识、二进制名、文案（9 个文件） |
| **适配（新写胶水）** | `lib/mcp.mjs`（MCP 客户端）、`lib/apply.mjs`（方案 → 工具调用） |
| **自研** | 分句/候选/评分/去重/覆盖补位（`roughcut.mjs`）、分析编排（`pipeline.mjs`） |
| **迁移** | `transcribe.py`、`analyze_scenes.py` 从旧工程原样搬过来 |

许可证细节见 `docs/license-audit.md`：底座 AGPL-3.0-or-later，Slint 走 GPL-3.0 选项，FFmpeg 为 LGPL 动态链接，侧车同为 AGPL。

---

## 3. AI 能力验证

### 使用的模型

| 环节 | 模型/工具 | 版本 | 设备 |
|---|---|---|---|
| 语音识别 | faster-whisper `small`（int8） | 1.2.1 | CPU |
| 镜头切分 | PySceneDetect ContentDetector | 0.7.3 | CPU |
| 静音检测 | ffmpeg silencedetect | 7.1 | CPU |
| 剪辑决策 | 规则层（本轮） + 可选 LLM（未接） | — | — |

### 输入素材

`1.飘柔直接宣告倒闭？.mp4`，4K50 HEVC，220.45 s，AAC 44.1 kHz 立体声。

### AI 实际识别到的内容

- 62 段中文语音、835 词，语言判定 `zh` 置信 0.999。
- 内容类型判定（人工复核）：**单人直播录屏**，主题是"某位朋友在主播处住了三天不走"，夹杂大量打赏感谢与闲聊。
- 51 段静音，累计 44.2 s。
- 0 个镜头切点（单机位，正确）。

### 生成的剪辑方案

8 段 / 63.48 s（目标 60 s）：

| # | 源区间 | 时长 | 内容 |
|---|---|---|---|
| 0 | 0.00–6.08 | 6.08 | 开场：朋友来了三天不走 |
| 1 | 54.18–61.84 | 7.66 | "人过来学习，第一天就跟我说…" |
| 2 | 61.64–68.24 | 6.60 | "啥时候开庭啊，我在你旁边学习一下" |
| 3 | 121.16–132.62 | 11.46 | "要啥给他啥…现在还坐在我旁边" |
| 4 | 132.42–137.78 | 5.36 | "直播完了礼物给你分一半" |
| 5 | 185.68–192.24 | 6.56 | "小小婷已经找不到这个人了" |
| 6 | 192.72–202.90 | 10.18 | "这大聪明是谁啊" |
| 7 | 203.80–213.38 | 9.58 | 闲聊收尾 |

### Agent 实际执行的操作

`project_create` → `media_import` → 8×(`clip_add` + `clip_trim` + `clip_trim` + `clips_move`) → `captions_add`(24) → `project_save` → `preview_frame`(t=2s) → `export_start`/`export_wait`。

全部落在 `_audit\projects\astra-ai-piaorou\project.concat` 这一个真实工程里，GUI 打开即可看到并手工继续编辑。

### 不能完成 / 容易出错的地方

1. 无语音素材直接空方案（`Edigent` 样本实测）。
2. 长静音录屏只剩 1 段（532 s 录屏实测）。
3. 半内容半念稿的段落分不出来（第 4 段）。
4. 尾段为了凑时长塞进闲聊（第 5–7 段）。
5. 专有名词 ASR 错误直接进字幕（"东东丁丁"/"乐不私属"/"非法拘金"）。
6. 规则层对"内容价值"的理解仍然浅：它看语速、钩子词、句子完整性，不理解"这件事到底讲了什么"。

---

## 4. 真实测试

### 测试素材

见 `docs/test-report.md` 第 1 节（6 个素材，2 个故意保留的失败样本）。

### 测试步骤

```powershell
cd tools\astra-ai
node bin/astra-ai.mjs run `
  --video "D:\BaiduNetdiskDownload\1.飘柔直接宣告倒闭？.mp4" `
  --location "...\_audit\projects" --name astra-ai-piaorou `
  --target 60 --cache "...\_audit\astra-cache-piaorou" `
  --captions --preview "...\_audit\astra-ai-piaorou-preview.png" `
  --export "...\_audit\astra-ai-piaorou.mp4"
```

### 测试结果

- 全链路一次通过，无人工干预。
- 分析 50.4 s（首次）/ 0 s（缓存命中）；应用 + 导出合计约 38 s（首次）/ 59.5 s（单独重导）。
- 导出 4K50 3174 帧，成片 63.48 s。

### 实际耗时

| 阶段 | 耗时 |
|---|---|
| ASR（CPU int8，220 s 素材） | 50.39 s |
| 场景 / 静音 | <1 s |
| 规划（24 候选） | <0.1 s |
| 落时间线 + 字幕 + 预览 | ~13 s |
| 4K50 导出（3174 帧） | 59.5 s |

### CPU / GPU / 内存

导出期间 22 次采样：CPU 均值 81.5%（峰值 100%），GPU 引擎占用均值 82.9%（峰值 150%），Concat 进程内存均值 1,936 MB（峰值 2,584 MB）。

### 导出文件信息

`_audit\astra-ai-piaorou.mp4`：H.264 Main / 3840×2160 / 50 fps / 3174 帧 / yuv420p / 24.02 Mbps / AAC LC 48 kHz 2ch / 63.480 s / 190,595,585 B。

### 截图与日志

| 内容 | 路径 |
|---|---|
| 工作台截图（工程 + 时间线 + 预览） | `_audit\astracut-piaorou-gui.png` |
| 预览帧（3840×2160） | `_audit\astra-ai-piaorou-preview.png` |
| 成片抽帧 | `_audit\frames-piaorou\f{5,25,45,60}.png` |
| GUI 启动日志 | `%LOCALAPPDATA%\app.concat.editor\logs\concat-20261210-062422.log` |
| MCP 全链路日志 | `_audit\mcp-full-log.json` |
| 50 工具 schema | `_audit\tools.json` |
| 性能采样 | `_audit\bench-samples.csv` |
| 构建失败日志 | `_audit\cargo-gnu-build.log`、`_audit\cargo-xwin-build.log` |

---

## 5. 成片质量

| 检查项 | 结论 |
|---|---|
| 与原素材对比 | 画面/音轨均来自原片，无重编码伪影异常；字幕为引擎烧录 |
| 错误裁切 | 无。8 段切点全部落在句子边界 |
| 黑帧 | 0 处（`blackdetect` 无输出） |
| 静音 | 0 处（`-45 dB / ≥1.2 s` 无命中） |
| 音画不同步 | 未发现；两轨时长均 63.48 s |
| 叙事连贯性 | **弱**。段落之间是跳跃的，没有起承转合 |
| 重复片段 | 无 |
| 无价值片段 | **有**：第 5–7 段是"这大聪明是谁啊"这类闲聊 |
| 字幕质量 | 有专有名词错误，标点依赖 ASR 原始输出 |

**结论：能剪、能出片、能落地到真实工程，但"剪得好"还差得远。** 当前是"规则粗剪"，不是"理解后剪辑"。

---

## 6. 回归测试

| 项 | 结果 |
|---|---|
| `node --test test\roughcut.test.mjs` | **5 / 5 通过** |
| TypeScript 检查 | 不适用：侧车是纯 ESM JavaScript，无 TS |
| 构建测试（Rust） | **失败**，原因见下 |
| 原有功能回归 | GUI 启动、工程打开/保存、时间线编辑、导出：通过 |
| 新增功能测试 | 打赏念稿惩罚：单测通过，真实素材前后对比有效 |

构建失败原文：

```
error: ort-sys@2.0.0-rc.13: no prebuilt binaries available for target x86_64-pc-windows-gnu
```

```
⏬ Downloading MSVC CRT...
Error: Failed to setup MSVC CRT
Caused by: HTTP GET request for https://aka.ms/vs/17/release/channel failed: io: unexpected end of file
```

诊断：本机 HTTPS 存在 TLS 重协商中间人，`rustls` 与 WinHTTP 客户端握手被截断；`curl --ssl-no-revoke`、`curl -x socks5h://127.0.0.1:7890` 均可通，说明证书链可信，问题在客户端实现与网络中间层。`winget` 装 VS BuildTools 同样失败（`0x80072f19`）。

**这是环境阻塞，不是代码问题。** 换一台无中间人的机器，或用 `ORT_LIB_LOCATION` 指向本地 ONNX Runtime，即可继续。

---

## 7. Git

- 仓库：<https://github.com/ccc782/astracut>（public，fork of jub0t/Concat）
- 分支：`main`
- 本轮提交：`6abd7f89` — `feat: AstraCut on the Concat base - branding, AI rough-cut sidecar, round 4 docs`
- 上游基线：`91daf339`（`v0.2.14-6-g91daf339`）
- 推送：**成功**（`91daf339..6abd7f89  main -> main`）
- 工作区：提交后 `git status --porcelain` 为空

---

## 8. 下一轮

### 当前最重要的缺陷

1. **决策层不理解内容**。规则层只能看语速/钩子词/句子完整性，选不出"这件事为什么值得看"。
2. **没有画面信号**。4K 素材的视觉信息完全没用上（人物、动作、场景、字幕板）。
3. **没有说话人分离**。双人/多人素材无法按人切片。

### 下一轮建议

1. 接真实 LLM（MAGPIE / OpenAI 兼容）跑 `judgePicks`，用同一素材做 A/B：规则 vs 规则+LLM，人工打分。
2. 接 `concat-vision` 或外部视觉模型：关键帧 → 画面描述 + 人物出现时间 → 作为候选特征进入评分。
3. 说话人分离（pyannote 或 whisperX），把 ASR 段打上 speaker 标签。
4. 解决构建：把 ONNX Runtime 换成 `ORT_LIB_LOCATION` 本地链接，或换网络环境装 MSVC。
5. 侧车改成常驻服务，支持"改这一段""再短 10 秒"这类增量指令。

### 尚未完成的任务

- 编译出 `astracut.exe` 并截图验证品牌。
- 字幕断句美化（当前直接铺 ASR 原文）。
- 断点续跑（长视频分段分析）。
- 导出预设（码率/分辨率/硬件编码选择）暴露给用户。

---

## 9. 结论

### 已实际完成并验证

- Concat 作为底座可运行：GUI、50 个 MCP 工具、4K 导入预览、多轨时间线、字幕、导出、项目锁、代理媒体。
- astra-ai 侧车能对真实 4K 素材做 ASR / 镜头 / 静音 / 分句 / 候选 / 评分 / 去重，并把方案落到真实工程。
- 4K50 导出成片 63.48 s，无黑帧、无长静音、音画同长、画面正确。
- 工程可被 GUI 打开继续手工编辑。
- 5 个单测通过；导出确定性可复现。

### 已实现但尚未验证

- 品牌改造（标题/图标/标识/二进制名）：代码已改，未编译。
- `judgePicks` LLM 排序：接口与解析已写，未接真实端点。
- `ASTRACUT_SKIP_ICON` 无 rc.exe 构建路径：未跑过。

### 仅有设计或接口

- 说话人分离、视觉理解、增量会话式修改、断点续跑。
- 导出预设暴露给用户。

### 尚未实现

- Rust 源码构建产物。
- 面向用户的安装包。
- 多模态素材理解（人物/物体/情绪/音画关联）。