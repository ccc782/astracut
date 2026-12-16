# AstraCut Round 13 交付报告

- 日期：2026-12-16（Asia/Shanghai）
- 版本：AstraCut / Concat 0.2.14
- 目标：把 Round 12 的音效能力变成可运行的 Windows 版本，安装并校验真实音效素材，完成隔离环境启动验证。

## 本轮结果

- Windows MSVC Quick 构建成功，生成 `astracut.exe`。工具链固定为仓库要求的 Rust 1.95.0 MSVC；单任务构建耗时 17 分 38 秒。
- 可运行包已放在 `audit/round-13/portable/AstraCut/`，大小约 418 MB。包含 AstraCut、FFmpeg 8.1 DLL、ONNX Runtime 1.28.0、VC++ runtime、许可证文件及便携数据目录。
- `AstraCut.exe --version` 实际运行，输出 `astracut 0.2.14`，退出码 0。
- SFX Kit 安装到 `%LOCALAPPDATA%\app.astracut.editor\audio`；320 个音效和 320 条元数据均在索引中，缺失文件 0、重复 ID 0。逐项检查 320 个文件的 SHA-256，全部与上游 manifest 匹配。
- 另将已安装的音效库复制进独立便携包的 `portable/audio`，便携版不依赖本机全局数据目录。完整包大小约 0.39 GiB。
- `cargo +1.95.0-x86_64-pc-windows-msvc fmt --manifest-path src/Cargo.toml --all -- --check` 通过；`git diff --check` 通过。
- 完整便携压缩包：`audit/round-13/AstraCut-Windows-x64-0.2.14-quick.zip`，SHA-256 `43f554490c7579abba551b0fef4c825e81c7a4d746f1b313d65aa8387e81e6cf`。压缩包重新列目录确认有启动脚本、程序、320 WAV、音效索引及 metadata。
- 在隔离 Linux/Xvfb 环境完成一次真实 GUI 验收：点击“新建项目”、打开音频页看到“我的声音 320”、单击首条音效进入源预览、点击加号导入并加入真实时间线、正常退出、重启并从欢迎页重新打开工程。重新打开后素材池有时间线片段，`project.concat` 保存了 `m6` 音频素材和 `c7` 时间线片段。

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
| Linux/Xvfb 工作台 smoke | 通过，`--smoke` 退出码 0；日志记录工作台启动至首帧约 766 ms |
| Linux/Xvfb 导出 smoke | 通过，真实输出 1920×1080、24 fps、H.264、48 帧、31,163 bytes；libopenh264 软件编码，llvmpipe 绘制 |
| Linux/Xvfb 截图 | `audit/round-13/screenshots/ui-round13.png`，可见 AstraCut 标题及简体中文工作台入口 |
| 导出文件检查 | `audit/round-13/xvfb-smoke-export.mp4`，2 秒，1920×1080 H.264 24 fps + AAC 48 kHz 立体声，31,163 bytes；SHA-256 `c9f3b74d59bdab8c78902831861b19e1dd6a8580149eab5366b5830e74cf8895` |
| Rust 格式检查 | 已验证通过 |
| 音效库索引 | 320 条，缺失 0，重复 ID 0 |
| 音效文件 SHA-256 | 320/320 通过 |
| 音效 WAV 编码抽查 | PCM S24LE，48 kHz，2 声道 |
| 隔离 Linux/Xvfb 新建项目 | 已验证：欢迎页点击“新建项目”，日志显示打开 `未命名项目 4`，4 轨、0 片段，工作台正常显示 |
| 隔离 Linux/Xvfb 音频页 | 已验证：点击顶部“音频”，截图可见“我的声音 320”、导入按钮及 Whoosh 音效行 |
| 隔离 Linux/Xvfb 音效预听 | 已触发：单击首条音效进入源预览 `源 · Whoosh, fast and hard`，日志记录 24 fps 画面推进；因实例没有音频输出设备，无法做听感验收 |
| 隔离 Linux/Xvfb 加入时间线 | 已验证：点击首行加号，日志记录 `Import media sfxkit-whoosh-fast-hard-c215bf14e1a0.wav` 与 `Add to timeline at 0.00 s`，项目文件出现音频素材和片段 |
| 关闭与重新打开工程 | 已验证：`Ctrl+Q` 正常关闭（日志 `run ended cleanly`）；重启后在欢迎页点击最近项目，日志显示打开 `未命名项目 4`，4 轨、1 片段；素材池和时间线仍可见 |
| Windows GUI 工作台视觉验收 | 未执行：不启动或操作正在使用的 Windows 桌面窗口；隔离 Linux/Xvfb 的建项、音频页、入轨和重开截图已留证 |
| Windows 新建工程、音效预听、入轨 | 未通过 Windows GUI 操作验证；`AstraCut.exe --version` 已实际运行，Linux GUI 验收不等价于 Windows 桌面人工验收 |
| `cargo test` / npm test | 未运行；此仓库是 Rust workspace，没有 npm 工程 |
| 生产 `--profile app` | 未构建，本轮可用包是 `quick` 开发构建 |

Linux/Xvfb 构建首次因 `No space left on device (os error 28)` 失败。将上一轮生成的 6.9 GB 编译缓存保留并迁移至实例系统盘、释放数据盘空间，修正 ONNX Runtime linker symlink 后，第二次构建通过。`--smoke` 和 `--smoke-export` 随后真实通过。虚拟环境无硬件 GPU/音频设备，所以使用 llvmpipe 和软件编码；不把它写成 GPU 验收。

### 隔离 Linux/Xvfb GUI 验收记录

- 启动参数：`DISPLAY=:99`，`XDG_DATA_HOME=/tmp/astracut-round13-accept/data`，`XDG_CONFIG_HOME=/tmp/astracut-round13-accept/config`，使用已构建的 Linux `quick` 可执行文件；窗口标题为 `AstraCut`，用 `xdotool` 模拟真实鼠标点击和 `Ctrl+Q`。
- 欢迎页点击“新建项目”后日志：`opened 未命名项目 4 in 1.6 ms · 4 tracks, 0 clips`；对应截图 `audit/round-13/screenshots/new-project-ui.png`。
- 音频页显示“我的声音 320”，320 个 WAV 来自隔离实例的 `data/app.astracut.editor/audio`；对应截图 `audit/round-13/screenshots/audio-tab.png`。
- 点击首条 `Whoosh, fast and hard` 后源预览显示 `源 · Whoosh, fast and hard`，日志出现 24.000 fps 的 playback 帧推进；对应截图 `audit/round-13/screenshots/audio-preview.png`。实例无 ALSA 输出设备，日志持续报 `audio output unavailable: no default output config`，所以**不能声称听到了真实声音**。
- 点击加号后日志：`Import media sfxkit-whoosh-fast-hard-c215bf14e1a0.wav`、`Add to timeline at 0.00 s`；对应截图 `audit/round-13/screenshots/audio-added.png`。真实工程 `未命名项目 4/project.concat`（798 bytes）含 `m6` 音频素材，路径指向工程内 `audio/sfxkit-whoosh-fast-hard-c215bf14e1a0.wav`，2 声道、48 kHz、`pcm_s24le`，以及位于 `t2`、`start: 0` 的片段 `c7`。
- `Ctrl+Q` 后日志：`close by Close Window`、`project closed 未命名项目 4`、`run ended cleanly after 2 m 48 s`。重启后点击欢迎页的 `未命名项目 4`，日志：`opened 未命名项目 4 in 938 µs · 4 tracks, 1 clip`；对应截图 `audit/round-13/screenshots/reopen-project.png`，素材池显示该音频缩略图，时间线保留真实片段。
- 工程文件 SHA-256：`ece3b2585656e5a5f35f25f4ac3b31bc01135b5e5c89fe9c3f2e2048d9ce6750`；工程内 WAV SHA-256：`c215bf14e1a09401f07869ed20f38f272681fbfbf176f1eaeba5a039d25006cd`。
- 证据副本：`audit/round-13/linux-xvfb-acceptance/audio-ui.log`、`reopen-ui.log`、`project.concat`；截图位于 `audit/round-13/screenshots/`。

## 软件包

- 目录：`audit/round-13/portable/AstraCut/`
- 启动：双击 `启动 AstraCut.cmd` 或运行 `AstraCut.exe`。
- `portable/` 使设置、模型和音频库保存在包目录内；Round 12 安装的全局音效仍保留在 `%LOCALAPPDATA%\app.astracut.editor\audio`，未覆盖项目或工程。
- `AstraCut.exe` SHA-256：`61887e00f3859987f25f5697fecaa8a9054bea93b38fe9dc6f3049267abd3948`。
- 可直接解压的完整包：`audit/round-13/AstraCut-Windows-x64-0.2.14-quick.zip`（约 281 MB）。

## 未完成和边界

- 未在用户可见 Windows 桌面弹窗，因此没有 Windows 截图，也没有在 Windows 用鼠标验证分类卡片、预听、加号入轨。隔离 Linux/Xvfb 的建项、音频页、入轨和重开截图已留证。
- Quick 构建证明 Windows 可执行文件可编译并能处理 `--version`；Windows 桌面 GUI/声卡听感验收仍需用户在 Windows 实际环境中完成。隔离 Linux 的 ALSA 无输出设备，只能验证源预览与播放状态机，不能验证实际发声。
- Linux 最终构建日志已下载到 `audit/round-13/build-linux-xvfb.log`；smoke 和导出日志分别为 `audit/round-13/smoke-linux-xvfb.log`、`audit/round-13/export-linux-xvfb.log`。Xvfb 无硬件 GPU/音频输出设备。
- 本轮隔离 Linux GUI 已实际验证 320 条音效列出、首条预听触发、加号入轨、保存和重开；本轮没有从该新建音频工程重新导出视频，导出链路由既有 `--smoke-export` 记录单独覆盖。

## Git

- 开发源分支：`main`
- 前期 Windows Quick 构建与便携包证据提交 `589270c9`、`ddedf0b6` 已推送到 `origin/main`；本轮补充隔离 Linux GUI 验收记录后再次提交。
- 构建产物及依赖下载放在 `audit/` 或用户级构建目录，不纳入源代码 Git 变更。
