# AstraCut Round 12 交付报告

- 日期：2026-12-15（Asia/Shanghai）
- 版本：AstraCut fork / Concat 0.2.14
- 目标：把用户提供的 SFX Kit 资源变成可进入 AstraCut 原生音频库、可预听、可放上真实时间线的免费音效包。

## 实现

- 新增 `scripts/install-sfx-kit.ps1`：按 GitHub commit 下载仓库 ZIP，将 320 个 CC0 WAV 安装到 AstraCut 音频库，合并现有索引并稳定去重。
- 安装器校验 CC0-1.0、音效路径和每个 WAV 的 SHA-256；保留现有音效，并为原有索引创建 `.bak`。
- 完整用途、避用场景、标签、同步点、推荐时长、对白下混量、适配范围和校验值写入 `sfx-kit-metadata.json`，给后续 Agent 检索音效提供数据基础。
- 音频库里的分类显示在每条音效上；现有 Concat 播放、拖入和加入时间线操作继续复用。
- 安装是显式操作，不会首次启动自动下载约 67 MB。

## 来源与许可证

- 上游：`wyzowl/sfx-kit`，GitHub API 返回 commit `92780e7ab0cdfb557497a988089c47f46e8c7412`。
- 上游 `sounds.json` 声明 CC0-1.0，包含 320 条音效。
- 上游 WAV 为 48 kHz、24-bit PCM；本轮实际下载 `whoosh-fast-hard.wav` 并验证其 SHA-256 与 manifest 一致。
- 安装器和 AstraCut 适配代码遵守项目 AGPL-3.0-or-later；复制的素材及其描述按上游 CC0-1.0 使用。

## 验证

- `scripts/install-sfx-kit.ps1 -Preview` 实际执行成功，解析到 320 条音效、CC0-1.0 和目标数据目录；无文件写入。
- 抽取 `whoosh-fast-hard.wav` 进行实下载；真实 SHA-256 与上游 manifest 匹配。
- `cargo +1.95.0-x86_64-pc-windows-msvc fmt --check --package concat` 通过。
- 本轮未安装整包，未修改用户的音频数据；尚未在 GUI 里观察分类或预听/上时间线操作。
- 本轮 Windows Quick 重建未完成：`whisper-rs-sys` 的 bindgen 找不到 `libclang.dll`。尝试通过 winget 安装 LLVM，但安装源连接 GitHub 失败（`0x80072efd`）；所以当前本机便携 exe 没有包含本轮“分类文字”UI 改动。既有 exe 的音频库可读取兼容索引，但界面需重建后才会显示分类。
- Debian quick profile 因首次编译完整依赖耗时较长而停止；未得到成功或失败的构建结论。
- Linux Concat crate 测试链接先前被实例内存限制以 SIGKILL 终止；本轮代码没有宣称该测试通过。

## 文件

- `scripts/install-sfx-kit.ps1`
- `src/crates/concat/src/panes/sounds.rs`
- `docs/SFX_KIT.md`
- `docs/round-12-report.md`

## 尚未完成

- 需要在 AstraCut GUI 中验证完整音效包导入、搜索/预听/入轨，并确认每个音效的时间线同步点和对白下混值由 Agent 正确使用。
- 当前安装器把丰富元数据保存为独立 sidecar；Agent MCP 还没有查询这些元数据的工具。
- 新建项目直接进入工作台的 Windows GUI 实际点击验收仍未完成。
