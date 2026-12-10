# Concat 底座审计

审计日期：2026-12-10

| 项 | 值 |
|---|---|
| 上游 | https://github.com/jub0t/Concat |
| 审计源码 | `concat-upstream` @ `91daf339`（`v0.2.14-6-g91daf339`，upstream main） |
| 被运行的二进制 | 官方 `Concat-0.2.14-windows-x86_64-setup.exe`，构建 commit `ef21b1520bb7` |
| 两者关系 | `ef21b15` 是 `91daf339` 的祖先，官方安装包比审计源码落后 6 个提交（含 `2753e27f`：时间线起点头部被裁短后无法再拉长） |
| 许可证 | AGPL-3.0-or-later |

审计方法只有三条证据线：读源码、跑二进制、读它自己写的日志。README 里列了但没跑过的能力，本文一律标"未验证"。

## 1. 模块表

LOC 为 `*.rs` + `*.slint` 行数统计，用来判断值不值得继承。

| 模块 | 源码位置 | 职责（取自 crate 文档注释） | 实测结果 | 继承 | 需改 | 许可证 |
|---|---|---|---|---|---|---|
| `concat` | `src/crates/concat` | 编辑器窗口，Slint 前端（82.5k LOC，含 Slint 展开代码） | GUI 启动 817 ms；`AMD Radeon RX 7650 GRE · D3D12`；104 条效果管线 1.8 s 预热 | 是 | 改产品名/图标/标识 | AGPL |
| `concat-doc` | `src/crates/concat-doc` | 文档核心：时间、名称、共享表、变更校验、撤销（33.1k LOC） | 工程 `project.concat` 为 JSON，5 轨 32 片段 1m03s 在 7.4 ms 内打开 | 是 | 否 | AGPL |
| `concat-host` | `src/crates/concat-host` | 窗口需要、但编辑本身不需要的部分：作业池、代理媒体、日志、目录 | 4K HEVC 素材自动写代理 `cache/proxy/*.mp4`；12 核 11 池 | 是 | 改应用标识 `app.astracut.editor` | AGPL |
| `concat-media` | `src/crates/concat-media` | 媒体 IO：读帧、读采样、写回 | 硬件解码走 `Direct3D 11`；编码器探测 `nvenc → qsv → amf` | 是 | 否 | AGPL |
| `concat-render` | `src/crates/concat-render` | 把"时间线 + 时间戳"变成一帧（wgpu 30，CPU 合成器回退） | 4K50 预览帧正确出图；导出期间 GPU 引擎占用均值 82.9% | 是 | 否 | AGPL |
| `concat-export` | `src/crates/concat-export` | 把时间线渲染成文件 | 4K50 3174 帧 / 59.5 s（53.3 fps），AAC 48k 立体声 | 是 | 否 | AGPL |
| `concat-api` | `src/crates/concat-api` | 一个调度器，所有不开窗口驱动编辑器的方式都走它 | MCP 50 个工具全部经它分发 | 是 | 否 | AGPL |
| `concat-mcp` | `src/crates/concat-mcp` | 给 AI Agent 的 MCP 服务（stdio） | `--mcp headless` 实测 50 工具全链路通过 | 是 | 否 | AGPL |
| `concat-server` | `src/crates/concat-server` | 同一套 API 走 socket，给别的进程用 | 未测（本轮不用） | 保留 | 否 | AGPL |
| `concat-speech` | `src/crates/concat-speech` | 本机语音进出（whisper / TTS） | `--smoke` 加载 whisper CPU kernel 成功 | 保留 | 否 | AGPL |
| `concat-text` | `src/crates/concat-text` | 标题即像素 | `title_add` / `captions_add` 实测出字 | 是 | 否 | AGPL |
| `concat-effects` | `src/crates/concat-effects` | 效果包 | `effects_list` + 104 管线 | 是 | 否 | AGPL |
| `concat-vision` | `src/crates/concat-vision` | 画面理解：抠像遮罩、笔刷、去背帧（ONNX，`infer` 特性） | 未测（本轮不碰抠像） | 保留 | 否 | AGPL |
| `concat-sched` | `src/crates/concat-sched` | 唯一的调度器 | 导出期间 CPU 均值 81.5% | 是 | 否 | AGPL |
| `concat-worker` | `src/crates/concat-worker` | 危险工作放独立进程 | 导出跑在 worker 进程，日志前缀 `[export]` | 是 | 否 | AGPL |
| `concat-import` | `src/crates/concat-import` | 打开旧版 Concat 工程 | 未测 | 保留 | 否 | AGPL |
| `concat-stretch` | `src/crates/concat-stretch` | 变速不变调 | 未测 | 保留 | 否 | AGPL |
| `concat-corpus` | `src/crates/concat-corpus` | 用 API 造小工程、自己导出、读回校验 | 未跑（需要完整测试夹具） | 保留 | 否 | AGPL |
| `concat-cli` / `concat-mobile` / `concat-infer` / `concat-log` | 同名目录 | 命令行 / 手机壳 spike / 推理入口 / 日志 | 部分未测 | 保留 | 否 | AGPL |

## 2. 能力逐项实测

只在"结果"列写跑过的；没跑过的写未验证。

| 能力 | 实测方式 | 结果 | 证据 |
|---|---|---|---|
| 启动 / GPU 初始化 | 启动 GUI | 817 ms 窗口起来，D3D12 + 7.94 GB 显存，硬件解码 D3D11 | `%LOCALAPPDATA%\app.concat.editor\logs\concat-20261210-062422.log` |
| 新建 / 打开 / 保存工程 | MCP `project_create` / `project_open` / `project_save` | 通过，工程落盘 `project.concat`（JSON，8.4 KB / 32 片段） | `_audit\mcp-full-log.json` |
| 导入真实素材 | MCP `media_import` + 4K HEVC 源 | 通过，素材池出现条目 | `_audit\astracut-piaorou-gui.png` |
| 代理媒体 | 打开 4K HEVC 工程 | 自动写代理 `cache/proxy/d47044adb5bf198c.mp4` | 同上日志 `proxy written to ...` |
| 播放 / 逐帧预览 | GUI 播放 + `preview_frame` | 通过，预览帧 3840×2160 正确出图 | `_audit\astra-ai-piaorou-preview.png` |
| 多轨时间线 | GUI 时间线 | 5 轨（视频 / 字幕 / 音频 / 空轨），32 个 item | 同上截图 |
| 剪切 / 裁切 / 移动 / 分割 / 删除 | MCP `clip_trim` / `clips_move` / `clips_split` / `clips_remove` | 通过；`clip_add` 只能从素材起点进，裁到 `[start,end]` 要 trim+trim+move 三步 | `_audit\mcp-full-log.json` |
| 字幕 | MCP `captions_add` | 通过，24 条字幕，导出时烧进画面 | 预览帧 / 成片帧 |
| 标题 / 效果 / 关键帧 | MCP `title_add` / `effect_layer_add` / `keyframe_set` | 通过（冒烟链路） | `_audit\mcp-full-log.json` |
| 撤销 / 重做 | MCP `edit_undo` / `edit_redo` | 通过 | 同上 |
| 项目锁 | 开着 GUI 时让 Agent 打开同一工程 | 被拒绝并给出准确原因（`is open in a Concat window (process 30732)`） | `_audit\bench-stderr.txt` |
| 导出 | `export_start` + `export_wait` | 4K50 / 3174 帧 / 59.5 s / H.264 Main 24 Mbps / AAC 48k | `_audit\astra-ai-piaorou.mp4` |
| 硬件编码 | 1080p 冒烟导出 | `h264_nvenc` 无 N 卡失败 → `h264_qsv` 无 I 卡失败 → `h264_amf`（硬件）成功 | `logs\concat-20261210-060713.log` |
| 软件渲染回退 | 未单独测 | 未验证 | — |
| 手机壳 | — | 未验证 | — |

## 3. 读源码得到的架构结论

1. **一套文档模型，多个入口。** `concat-api` 是唯一调度层，窗口（`concat`）、`--mcp`、`--server`、CLI 全部经过它。这是能安全接 Agent 的前提：Agent 和 UI 改的是同一个 `concat-doc` 文档，不存在第二套时间线。
2. **渲染是"时间线 + 时间戳 → 一帧"的纯函数**（`concat-render`）。导出只是把它循环 3174 次，所以预览和成片同源，不会出现"预览对、导出错"。
3. **编码器是探测链而不是写死。** 日志实证：先试 `h264_nvenc`（`Cannot load nvcuda.dll`），再试 `h264_qsv`（`Error creating a MFX session: -9`），最后落到 `h264_amf`。GPU 优先、CPU 回退、回退原因可查。
4. **危险工作在独立进程**（`concat-worker`）。导出崩了不会带走窗口。
5. **工程是可读 JSON + 显式锁**。Agent 打开被窗口占用的工程会被明确拒绝，而不是两个进程互相覆盖。

## 4. 结论

- **直接作为底座继承**：`concat` / `concat-doc` / `concat-host` / `concat-media` / `concat-render` / `concat-export` / `concat-api` / `concat-mcp` / `concat-sched` / `concat-worker` / `concat-text` / `concat-effects`。
- **保留但不作为本轮依赖**：`concat-vision`（ONNX 抠像，要额外模型权重）、`concat-speech`（本机 whisper/TTS，本轮 ASR 走 Python 侧）、`concat-server`、`concat-corpus`。
- **必须改的**：应用标识（避免污染上游配置）、窗口标题、图标、二进制名、`--version` 输出、界面文案。
- **不采用**：上游自带的账号/云同步入口（`feat(account)` 那 6 个提交）——AstraCut 本地优先，不接 Concat Hub。本轮只是不使用，没有删上游代码。
- **风险**：官方安装包比审计源码旧 6 个提交，本轮所有运行证据来自旧二进制；源码侧多出的修复（尤其时间线头部裁短那条）未经运行验证。