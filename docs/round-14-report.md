# AstraCut Round 14 交付报告

- 日期：2026-12-17（Asia/Shanghai）
- 版本：AstraCut / Concat 0.2.14
- 本轮目标：让 Agent 能检索本机音效库的语义元数据，并把选择的真实音效作为素材加入真实 Concat 时间线。

## 本轮完成

- 新增只读 MCP 工具 `sound_library_search`。它搜索现有 AstraCut 音频库和可选的 SFX Kit metadata sidecar，返回真实本地文件路径、类别、时长以及描述、标签、推荐和避免场景、同步点、时机、响度建议等信息。
- 工具描述中明确了后续动作：用返回路径调用 `media_import`，再用导入结果的 `mediaId` 和时间线音轨调用 `clip_add`。这些工具共享 Concat 的现有项目模型；没有另外维护一套音效时间线。
- 新增 MCP schema、分发处理、工具样例和回归覆盖；更新 MCP 使用文档。
- Windows headless 新构建程序通过真实 stdio JSON-RPC 顺序完成：搜索掌声 → 新建工程 → 导入真实 WAV → 读取音轨 → 将素材放入音轨 → 保存 → 再次读取时间线。保存后的 `project.concat` 中可见音频媒体和真实片段。

## 技术实现与来源

| 类型 | 内容 |
|---|---|
| 直接复用 | `concat-host::sounds::Library` 用来读取现有音效库索引和文件路径；Concat API 的 `media_import`、`timeline_read`、`clip_add`、`project_save` 承担工程编辑和持久化。 |
| 适配 | `concat-mcp` 将本地音效搜索暴露为 MCP 工具，并把 metadata sidecar 中的语义信息按真实 sound ID 关联。 |
| 自研 | MCP 输入 schema、大小写不敏感类别精确筛选、文本搜索、限制条数、结果结构、调用说明以及本轮 MCP 客户端验收脚本。 |
| 外部模型 | 本轮未调用 LLM 或多模态模型。工具提供给 Agent 可检索的真实证据；Agent 选择音效的语义判断仍由配置的外部 Agent/模型负责。 |
| 许可证 | AstraCut/Concat MCP 代码沿用 AGPL-3.0-or-later。底层音效库资产来源与许可见 Round 13；本轮没有引入新的模型、二进制或 Rust 依赖，`concat-host` 是仓库内 crate。 |

## 真实验收

- 测试对象：Round 13 Windows portable 音效库中的 `sfxkit-celebration-applause-big-d70a80dec149.wav`。FFprobe 识别为 PCM S24LE、48 kHz、双声道、4.5765 秒。
- 软件：Windows x64，AstraCut/Concat 0.2.14 `quick` 构建；通过 `astracut.exe --mcp headless` 启动，没有打开或操作桌面 GUI。
- Agent 接口：真实子进程 stdio JSON-RPC，旧版 MCP `2025-06-18` 初始化握手。完整原始调用摘要见 `audit/round-14/evidence/mcp-sound-flow.txt`；可复跑脚本见 `audit/round-14/sound-library-flow-smoke.py`。
- 结果：搜索返回的音频路径存在；`media_import` 生成素材 ID `m6`；`clip_add` 将音频片段 `c7` 放入音轨 `t5`，起点为 0；保存后重新读取时间线得到 1 个片段；工程文件大小 921 bytes；MCP 进程退出码 0。
- 工程证据：`audit/round-14/evidence/run/projects/AI音效工具验收/project.concat`。工程结构中 `m6` 是带音频流的媒体，`c7` 引用 `m6` 并位于 `t5`。该工程是本轮隔离验收副本，不是用户项目。
- 资源路径：验收用 `AppData` 通过 Windows junction 指向 Round 13 的便携音效库；没有复制、覆盖或改动用户全局数据。

## 检查结果

| 检查 | 结果 |
|---|---|
| `cargo +1.95.0-x86_64-pc-windows-msvc fmt --manifest-path ../astracut/src/Cargo.toml --all -- --check` | 通过 |
| `git diff --check` | 通过 |
| `cargo +1.95.0-x86_64-pc-windows-msvc test --manifest-path ../astracut/src/Cargo.toml --profile quick -p concat-mcp` | 通过：11 个单测、3 个 E2E；doc tests 0 项 |
| 本轮 Windows headless MCP 真实工具链 | 通过：8 个顺序请求，结果保存后回读，退出码 0 |
| Round 14 便携包解压验收 | 通过：解压后运行 `--version` 得到 `astracut 0.2.14`，再完成同样 8 个 MCP 请求并保存真实工程 |
| Windows Quick 程序构建 | 使用当前源代码对应的本机 `quick` 可执行文件完成真实运行；此前 Round 14 代码构建已成功，测试再次编译 MCP crate。 |

首次执行 `cargo fmt` 未加 workspace 所需的 `--all`，cargo 返回 `Failed to find targets`；补上 `--all` 后格式检查通过。首次 headless smoke 使用 PowerShell 同步读取管道未能取得首个回复，未创建工程；随后换成带超时的 Python JSON-RPC 客户端完成完整验收。首次在 Python 创建目录符号链接受 Windows 权限限制，改用 Windows junction 后通过。上述尝试都在独立临时/验收目录中，没有影响用户数据。

## 未完成与边界

- 本轮没有让任一 LLM 自行理解视频并决定该放什么音效；只打通了 Agent 可查询音效元数据并能编辑真实项目的执行接口。
- 本轮没有做 GUI 预听、听感主观评分或从该验收工程导出视频；Round 13 的独立 GUI 音效验收仍是已有证据，不等同于本轮 Windows MCP 调用链。
- 新工具只读取已安装的本地音效库，不下载音效；未安装的音效不会出现在结果中。
- Windows GUI 验收未进行。Linux/Xvfb 结果不能替代 Windows 桌面人工验收。
- 可分发包是 Quick 构建，不是 `app`/Release profile；本轮没有生成新的安装器。
- 之前的临时 smoke 因同步读取阻塞而停止；没有遗留项目写入。有效项目及日志保存在上述隔离证据目录。

## Git

- 分支：`main`。
- 实现提交：`bc4f0a2d`（`Expose installed sound library to MCP agents`）。
- 报告和便携包交付信息在后续提交中补齐。
- `audit/` 下可复现脚本和验收产物受仓库忽略规则管理，不会进入源码提交；报告和代码会提交。

## 便携包

- 新包目录：`audit/round-14/portable/AstraCut/`；启动文件仍为 `启动 AstraCut.cmd`，Round 13 包未覆盖。
- 压缩包：`audit/round-14/AstraCut-Windows-x64-0.2.14-round14-quick.zip`，225,956,077 bytes；SHA-256 `2ef8a3d008c92e4c68abea8a993a107c1379ff7b44453fc16fab8910c696c19e`。压缩包包含新版 `AstraCut.exe`、320 个 WAV 音效、启动脚本、许可证及第三方声明。
- 实际解压压缩包后，从解压目录启动 `AstraCut.exe --version`，输出 `astracut 0.2.14`；随后直接从该解压目录程序启动 MCP，真实执行搜索、建项、导入、入轨、保存及回读，退出码 0。日志在 `audit/round-14/evidence/mcp-sound-flow-zipped.txt`。
- 便携包文件由忽略的 `audit/` 产物保存，不会随源码 commit 上传 GitHub。源码和报告已提交到 `main`；包可从本机工程目录直接使用。
