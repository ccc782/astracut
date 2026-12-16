# AstraCut Round 13 交付报告

- 日期：2026-12-16（Asia/Shanghai）
- 版本：AstraCut / Concat 0.2.14
- 目标：把 Round 12 的音效能力变成可运行的 Windows 版本，安装并校验真实音效素材，完成隔离环境启动验证。

## 本轮结果

- Windows MSVC Quick 构建成功，生成 `astracut.exe`。工具链固定为仓库要求的 Rust 1.95.0 MSVC；单任务构建耗时 17 分 38 秒。
- 可运行包已放在 `audit/round-13/portable/AstraCut/`，大小约 418 MB。包含 AstraCut、FFmpeg 8.1 DLL、ONNX Runtime 1.28.0、VC++ runtime、许可证文件及便携数据目录。
- `AstraCut.exe --version` 实际运行，输出 `astracut 0.2.14`，退出码 0。
- SFX Kit 安装到 `%LOCALAPPDATA%\app.astracut.editor\audio`；320 个音效和 320 条元数据均在索引中，缺失文件 0、重复 ID 0。逐项检查 320 个文件的 SHA-256，全部与上游 manifest 匹配。
- 另将已安装的音效库复制进独立便携包的 `portable/audio`，便携版不依赖本机全局数据目录。
- `cargo +1.95.0-x86_64-pc-windows-msvc fmt --manifest-path src/Cargo.toml --all -- --check` 通过；`git diff --check` 通过。

## 本轮使用的素材及许可证

- 上游：`wyzowl/sfx-kit`，revision `92780e7ab0cdfb557497a988089c47f46e8c7412`，声明 CC0-1.0。
- 声音：320 条 WAV；抽查文件由 FFprobe 识别为 PCM S24LE、48 kHz、立体声，样例时长 0.2515 秒。
- 安装脚本已逐个比对上游 SHA-256；报告中的 320/320 为真实本地文件校验结果。

## 构建过程和失败修复

- 最初默认 Rust 工具链是 `stable-x86_64-pc-windows-gnu`，构建触发缺少 `dlltool.exe`。改用已安装的 MSVC 工具链解决。
- 第一次重试的 ONNX Runtime 路径指向 `src/` 下不存在的位置；按 `ort-sys` 约定把由 CI helper 生成的目录放到 workspace 根目录后继续。
- whisper 构建脚本没有从 PATH 找到 CMake；明确设置 Visual Studio 内置的 CMake 路径和 `CMAKE` 环境变量后继续。
- Windows 最终构建命令：

  ```powershell
  cargo +1.95.0-x86_64-pc-windows-msvc build --profile quick -p concat --bin astracut
  ```

- Quick 构建禁用 Whisper Vulkan backend 和 CPU variant DLLs，只为缩短本机可用版本的构建路径；不宣称该包完成 GPU ASR 验证，也不把它说成优化过的 Release。
- LLVM 与 FFmpeg 依仓库 `scripts/ci/deps.lock` 的 SHA-256 验证通过；ONNX Runtime NuGet 包也经锁定 SHA-256 验证。

## 真实测试

| 项目 | 结果 |
|---|---|
| Windows Quick 构建 | 已验证通过，17 分 38 秒 |
| AstraCut `--version` | 已验证通过，退出码 0 |
| Rust 格式检查 | 已验证通过 |
| 音效库索引 | 320 条，缺失 0，重复 ID 0 |
| 音效文件 SHA-256 | 320/320 通过 |
| 音效 WAV 编码抽查 | PCM S24LE，48 kHz，2 声道 |
| Windows GUI 工作台视觉验收 | 未执行：不启动或操作正在使用的 Windows 桌面窗口 |
| 新建工程、预听音效、入轨、导出 | 本轮未通过 GUI 操作验证 |
| `cargo test` / npm test | 未运行；此仓库是 Rust workspace，没有 npm 工程 |
| 生产 `--profile app` | 未构建，本轮可用包是 `quick` 开发构建 |

Linux/Xvfb 构建与隔离 GUI smoke 已启动，以单任务编译方式运行；当前会话中若未在报告提交前得到退出结果，保留为未验证项，并在日志注明状态，不冒报通过。

## 软件包

- 目录：`audit/round-13/portable/AstraCut/`
- 启动：双击 `启动 AstraCut.cmd` 或运行 `AstraCut.exe`。
- `portable/` 使设置、模型和音频库保存在包目录内；Round 12 安装的全局音效仍保留在 `%LOCALAPPDATA%\app.astracut.editor\audio`，未覆盖项目或工程。
- `AstraCut.exe` SHA-256 在最终打包后补录。

## 未完成和边界

- 未在用户可见桌面弹窗，因此没有本轮工作台截图，也没有用鼠标验证分类卡片、预听、加号入轨或导出。
- Quick 构建证明改动已可编译并能处理 `--version`，不能代替最终 Release 包和视觉/音频验收。
- Linux/Xvfb 构建结果待补；如果本轮资源受限，将其明确记录为未完成，不将正在编译说成成功。
- 测试截图和控制台证据需在隔离 Xvfb 实际运行后补入 `audit/round-13/`。

## Git

- 开发源分支：`main`
- 本报告提交和推送状态：待提交。
- 构建产物及依赖下载放在 `audit/` 或用户级构建目录，不纳入源代码 Git 变更。
