# 许可证审计

审计日期：2026-12-10。本文只写**核查过的**条目，没查到许可证文件的写"未确认"。

## 1. 底座

| 组件 | 版本 | 许可证 | 核查方式 | 结论 |
|---|---|---|---|---|
| Concat（整仓） | v0.2.14 @ `91daf339` | **AGPL-3.0-or-later** | 仓库根 `LICENSE` + `LICENSING.md` 第 1 节 | 可用；衍生作品必须以 AGPL 提供完整源码 |
| Concat 商业许可 | — | 单独书面协议 | `LICENSING.md` 第 2 节 | **不使用**。AstraCut 走开源路线 |
| Slint | 1.19.1 | GPL-3.0-only（上游选此选项）或商业 | `crates/concat/Cargo.toml` 注释 + `THIRD_PARTY_NOTICES.md` | 与 AGPL 并存合法（上游已论证），我们沿用同一选择 |
| FFmpeg（随包） | n8.1.3 LGPL shared | LGPL-2.1-or-later（构建为 LGPL，无 GPL 组件） | 上游 `THIRD_PARTY_NOTICES.md`；本地 `_deps\ffmpeg-expanded\...\LICENSE.txt` | 动态链接，可再链接；分发时保留 LICENSE |
| ONNX Runtime | 1.28 | MIT | 上游 notices | 随包分发需保留版权声明 |
| whisper.cpp / ggml | 随包 | MIT | 上游 notices | 同上 |
| Robust Video Matting 权重 | 按需下载 | **GPL-3.0** | 上游 notices 明示 | 与 AGPL 兼容；本轮未下载、未使用 |

## 2. 我们新增的部分

| 组件 | 位置 | 许可证 | 说明 |
|---|---|---|---|
| astra-ai 侧车 | `tools/astra-ai/**` | **AGPL-3.0-or-later** | 每个文件带 SPDX 头；与底座同许可，整仓一个许可证，最简单 |
| 品牌资源 | `assets/icons/astracut_logo_*.png`、`astracut.ico` | AGPL-3.0-or-later | 本轮自制，无第三方素材 |
| 文档 | `docs/*.md`、`UPSTREAM.md`、`NOTICE` | AGPL-3.0-or-later | — |

## 3. 侧车的运行时依赖（Python / Node）

| 依赖 | 用途 | 许可证 | 分发方式 |
|---|---|---|---|
| faster-whisper 1.2.1 | ASR | MIT | 用户本机 pip 安装，**不随仓库分发** |
| CTranslate2 | 推理后端 | MIT | 同上 |
| PySceneDetect 0.7.3 | 镜头切分 | BSD-3-Clause | 同上 |
| OpenCV（scenedetect 依赖） | 读帧 | Apache-2.0 | 同上 |
| faster-whisper `small` 模型权重 | ASR | MIT（OpenAI Whisper 权重） | 首次运行自动下载到用户缓存 |
| Node.js | 侧车运行时 | MIT | 用户自备（`engines: node >= 20`） |
| 侧车 npm 依赖 | — | — | **零依赖**（`package.json` 无 `dependencies`） |

## 4. AGPL 义务清单（我们这边要做的）

- [x] 保留上游 `LICENSE`、`NOTICE`、`LICENSING.md`、`THIRD_PARTY_NOTICES.md` 原样。
- [x] 根目录新增 `NOTICE`，写明这是 Concat 的衍生作品、上游地址、我们的修改范围。
- [x] 根目录新增 `UPSTREAM.md`，记录 fork 基线 commit 与同步方法。
- [x] 全部修改与新增代码公开在 <https://github.com/ccc782/astracut>。
- [x] 每个新增源文件带 SPDX 标识。
- [ ] 发布二进制时附对应源码（tag + 源码包）。**本轮未发布二进制**，故未触发。
- [ ] 若将来以网络服务形式提供，需向用户提供完整对应源码的获取方式。**当前是本地桌面软件，未触发**。

## 5. 编解码器与专利

Concat 通过系统/硬件编解码器处理 H.264 / HEVC / AAC，`LICENSING.md` 明确两个许可证都不授予格式专利许可。AstraCut 沿用同一立场：本仓库不分发编解码器二进制，分发构建产物的人自行承担专利许可责任。

## 6. 未确认项

- 上游 `THIRD_PARTY_NOTICES.md` 里逐条依赖的许可证文本本轮没有全部复核（共 21 KB），只抽查了 Slint / FFmpeg / ONNX Runtime / whisper.cpp / RVM 五项。
- 中文界面文案来自上游 `locales/zh-Hans.json`，未逐句核对翻译版权归属（属上游仓库内容，随 AGPL 一并授权）。