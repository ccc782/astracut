# 测试报告（Round 4）

测试日期：2026-12-10　机器：Windows 11 Pro 25H2 (26200.9711) / Ryzen 5 7500F (6C12T) / 31.61 GB / AMD RX 7650 GRE 7.94 GB

## 1. 测试矩阵

| # | 素材 | 时长 / 规格 | 结果 | 结论 |
|---|---|---|---|---|
| A | `D:\BaiduNetdiskDownload\1.飘柔直接宣告倒闭？.mp4` | 220.45 s / 4K50 HEVC / AAC 44.1k | 8 段 63.48 s，24 条字幕，4K50 导出成功 | **主测通过**，详见第 2 节 |
| B | `_audit\fixtures\raw-takes\raw-takes.mp4`（合成原始 take：5 条 take + 重复 + 长停顿） | 73.2 s / 1080p | 3 段 23.22 s，正确丢弃重复 take 与未说完的 t1 | 通过（去重能力） |
| C | `Videos\黄少天.mp4`（直播录屏） | 201.4 s / 60 fps | 8 段 61.06 s，21 条字幕，导出 50 MB | 通过 |
| D | `Videos\屏幕录制 2026-11-28 190548.mp4` | 532.8 s，仅 8.1 s 语音 | 只出 4 段 ASR，方案 1 段 8.56 s | **失败样本**：长静音录屏退化 |
| E | `Videos\Edigent\...AI后台实况....mp4` | 272.1 s，无语音 | ASR 误判 en，0 段 | **失败样本**：无语音素材无方案 |
| F | `test-output\round2-export.mp4`（成品片） | 47.98 s | 3 段 27.92 s，17 条字幕 | 仅作冒烟；成品片不作为粗剪证据 |

## 2. 主测：`1.飘柔直接宣告倒闭？.mp4`

### 2.1 源素材

| 项 | 值 |
|---|---|
| 容器 | MP4，48.0 Mbps，1,322,607,827 B（1.23 GiB） |
| 视频 | HEVC Main，3840×2160，50 fps，yuv420p |
| 音频 | AAC LC，44.1 kHz，2 声道 |
| 时长 | 220.451 s |

### 2.2 分析

| 引擎 | 参数 | 结果 | 耗时 |
|---|---|---|---|
| faster-whisper | `small`，CPU int8 | 62 段 / 835 词，`language=zh`，置信 0.999 | 50.39 s |
| PySceneDetect | ContentDetector 默认阈值 | 0 个切点（单机位直播，正常） | 含在上面的总耗时内 |
| ffmpeg silencedetect | -32 dB / ≥0.45 s | 51 段静音，累计 44.2 s | <1 s |

缓存：`_audit\astra-cache-piaorou`（按素材哈希），第二次运行直接命中。

### 2.3 方案

24 个候选 → 8 段 / 63.48 s（目标 60 s）。

规则层本轮加了一条：**打赏念稿惩罚**（`THANKS` 计数，6 次以上扣满 0.5）。加之前与加之后：

| 版本 | 结果 |
|---|---|
| 加之前 | 8 段里含两段纯念稿：`39.35–48.87`（5 个"感谢"+1 个"送的"）、`111.96–121.04`（全段感谢） |
| 加之后 | 两段被替换成 `54.18–61.84`、`185.68–192.24` 等有内容的段落 |

两份方案都留在 `_audit`：`astra-plan-piaorou.before-thanks.json` 与 `astra-plan-piaorou.json`。

### 2.4 执行（MCP → 真实工程）

`project_create` → `media_import` → 8 × (`clip_add` + `clip_trim`×2 + `clips_move`) → `captions_add` 24 条 → `project_save` → `preview_frame` → `export_start`/`export_wait`。

工程落盘：`_audit\projects\astra-ai-piaorou\project.concat`（8,474 B，5 轨，32 个 item）。GUI 打开耗时 7.4 ms。

### 2.5 导出

| 项 | 值 |
|---|---|
| 文件 | `_audit\astra-ai-piaorou.mp4` |
| 大小 | 190,595,585 B（181.8 MiB） |
| 视频 | H.264 **Main**，3840×2160，50 fps，yuv420p，3174 帧，24.02 Mbps |
| 音频 | AAC LC，48 kHz，2 声道 |
| 时长 | 63.480 s |
| 封装 | `Lavf62.12.103` |

第二次导出到 `astra-ai-piaorou-bench.mp4`，字节数完全相同（190,595,585），说明导出是确定性的。

### 2.6 质量检查

| 检查 | 命令 | 结果 |
|---|---|---|
| 黑帧 | `blackdetect=d=0.08:pix_th=0.10` | **0 处**（无 `black_start` 输出） |
| 静音段 | `silencedetect=n=-45dB:d=1.2` | **0 处** |
| 音画时长 | ffprobe 两轨时长 | 均 63.48 s，无漂移 |
| 画面内容 | 抽 5 s / 25 s / 45 s / 60 s 四帧目视 | 均为正确源画面，字幕烧录正确 |
| 错误裁切 | 逐段核对 `sourceStart/sourceEnd` 与 ASR 边界 | 无越界；切点都在句子边界上 |
| 重复片段 | 人工比对 8 段文本 | 无重复 |

## 3. 性能实测（4K50 导出）

采样脚本每 2 s 采一次，22 个样本：

| 指标 | 均值 | 峰值 |
|---|---|---|
| CPU（全机） | 81.5% | 100% |
| GPU 引擎占用（所有引擎求和） | 82.9% | 150% |
| Concat 进程内存 | 1,936 MB | 2,584 MB |
| 导出墙钟 | 59.5 s（3174 帧 → **53.3 fps**） | — |

编码器：1080p 冒烟导出日志实证为 `h264_nvenc` 失败 → `h264_qsv` 失败 → `h264_amf`（硬件）成功。4K 这次 53.3 fps 与 83% GPU 占用与该链路一致，但 headless MCP 不写 GUI 日志，**这条导出本身没有留下编码器名**，只能标"推断为硬件 AMF"。

## 4. 回归

| 项 | 命令 | 结果 |
|---|---|---|
| 侧车单测 | `node --test test\roughcut.test.mjs` | **5 / 5 通过**（新增"打赏念稿低于同长度正文"用例） |
| GUI 启动 | `concat.exe --project <dir>` | 通过，标题栏项目名正确，时间线 5 轨 32 item |
| 项目锁 | GUI 打开时让 MCP 打开同一工程 | 被拒绝，错误原文准确 |
| 导出可重复 | 同工程导出两次 | 字节数一致 |
| Rust 构建 | `cargo build --profile quick -p concat`（gnu） | **失败**：`ort-sys: no prebuilt binaries available for target x86_64-pc-windows-gnu` |
| Rust 构建 | `cargo xwin build --target x86_64-pc-windows-msvc` | **失败**：MSVC CRT 下载被本机网络 TLS 中间人打断（`HTTP GET https://aka.ms/vs/17/release/channel failed: unexpected end of file`，重试 4 次） |
| winget 装 VS BuildTools | `winget install Microsoft.VisualStudio.2022.BuildTools` | **失败**：`InternetOpenUrl() failed 0x80072f19`，同一个网络原因 |

构建失败与代码无关，是环境问题：本机 HTTPS 存在 TLS 重协商中间人，`rustls` / WinHTTP 客户端握手被截断；`curl --ssl-no-revoke` 和 `curl -x socks5h://127.0.0.1:7890` 能通，说明证书链本身是可信的。

## 5. 已知问题

1. **无语音 / 长静音素材退化**（D、E 两个失败样本）：规则层没有画面信号可用，只能给出空方案或极短方案。
2. **直播念稿仍然漏网**：`132.42–137.78` 段含"我直播完了礼物给你分一半"，属于半内容半念稿，规则层分不清。
3. **ASR 专有名词错误**：`东东丁丁`（应为"东东电竞"）、`乐不私属`（应为"乐不思蜀"）、`非法拘金`（应为"非法拘禁"）。这些直接进了字幕和标题。
4. **尾段价值低**：`185.68–213.38` 三段是闲聊（"这大聪明是谁啊"/"挺大个"），规则层给了 0.39–0.40 分，只因为要凑够 60 s 才被选进来。
5. **音频重采样**：源 44.1 kHz → 导出 48 kHz（引擎默认），不是错误，但要在文档里说清楚。
6. **构建未验证**：品牌改动（标题/图标/标识/二进制名）只在源码里，没有编译产物可验证。