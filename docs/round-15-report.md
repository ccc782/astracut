# AstraCut Round 15 交付报告

- 日期：2026-12-23（Asia/Shanghai）
- 版本：AstraCut / Concat 0.2.14
- 本轮目标：不改功能清单，只降低手动剪辑的操作摩擦，让时间线手感接近剪映 / Resolve / Premiere。

## 本轮完成

| 改动 | 效果 |
|---|---|
| 时间线滚轮改为推时间轴 | 鼠标停在时间线上滚动，画面沿时间前后滑动；此前默认滚的是轨道堆叠，属于列表逻辑，不是剪辑软件手感 |
| `Shift` + 滚轮滚轨道堆叠 | 轨道多于一屏时用 `Shift` + 滚轮上下看轨道 |
| 触控板横向滑动也推时间轴 | 两指斜向滑动不再被丢弃一半，按主方向推时间轴 |
| 新增 `Shift` + `Z` 一键适配 | 整条时间线缩放铺满当前 pane，深缩放后一键回到全局视野 |
| `Ctrl` + 滚轮保持不变 | 仍以指针为中心缩放时间线 |

本轮没有假装新增剪辑能力。剪映式的模板、花字库、自动成片管线仍未接；本轮只把已有时间的交互摩擦改小。

## 修改文件

- `src/crates/concat/ui/timeline/lanes.slint`：重写 `wheel` 的 `scroll-event` 分支。
- `src/crates/concat/src/keymap.rs`：新增 `zoom-fit` 动作，默认键 `shift+z`，并接上名称 `tray.zoomToFit`。
- `src/crates/concat/src/lib.rs`：`zoom-fit` 加入两处快捷键派发白名单，并在 app menu 分支调用 `TimelineMsg::ZoomToFit(lanes.width)`。
- `docs/KEYBOARD_SHORTCUTS.md`：记录滚轮语义与 `Shift+Z`。

## 验证

| 检查 | 结果 |
|---|---|
| `cargo fmt --all -- --check` | 通过，退出码 0 |
| `git diff --check` | 通过，退出码 0 |
| `cargo test -p concat --lib keymap` | 15 个测试全部通过，0 失败 |
| `cargo check -p concat --profile quick` | Finished，未报错（存在既有 `whisper-rs-sys` unused_mut 与 Slint `viewport-height` 弃用警告，非本轮引入） |
| `cargo build -p concat --bin astracut --profile quick` | Finished，1 分 55 秒，产出 `src/target/quick/astracut.exe`（235,086,848 bytes，2026-12-23 15:39:34） |
| 新可执行文件 `--version` | 输出 `astracut 0.2.14` |

## 未验证 / 边界

- 没有在 Windows 桌面用真实鼠标滚动验证手感：本轮不操作用户正在使用的桌面。滚轮分支通过编译与静态审查，未做人工触感验收。
- `Shift+Z` 走的是已有 `TimelineMsg::ZoomToFit`，逻辑此前已被托盘按钮使用；本轮只新增了快捷键入口，未做 GUI 点击/按键实测。
- 没有做 J/K/L 变速播放：`concat-host` 的播放器目前没有播放速率接口，硬塞会是空功能，因此本轮不做。
- 自动成片管线、模板/花字库、音乐智能踩点仍未实现。

## 便携包

- 目录：`audit/round-15/portable/AstraCut/`（341 个文件，486,401,737 bytes），Round 14 包未覆盖。
- 压缩包：`audit/round-15/AstraCut-Windows-x64-0.2.14-round15-quick.zip`，225,949,628 bytes；SHA-256 `21b6191739406ccd3619965f98de2db5a9490a39b4bf321713dbea66a10c3ad5`。
- 便携包为 Quick 构建，不是 `app`/Release profile；未重新生成安装器。

## Git

- 分支：`main`。
- 代码提交与推送结果在提交后回填。
