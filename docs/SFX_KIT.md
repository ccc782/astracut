# SFX Kit 音效库

AstraCut 可以把 [wyzowl/sfx-kit](https://github.com/wyzowl/sfx-kit) 的 CC0 音效装入自己的音频库，并通过现有的预听、拖入和“+”按钮放到真实时间线上。

## 安装

Windows PowerShell 7：

```powershell
pwsh -File .\scripts\install-sfx-kit.ps1 -Preview
pwsh -File .\scripts\install-sfx-kit.ps1
```

默认安装到 `%LOCALAPPDATA%\app.astracut.editor\audio`。便携版可以指定它的应用数据目录：

```powershell
pwsh -File .\scripts\install-sfx-kit.ps1 -DataDirectory 'D:\AstraCutData'
```

安装器会锁定本次 GitHub commit，校验总许可证、每个 WAV 的 SHA-256 和目标路径；已有音频索引会先备份为 `library.json.bak`，不会删除或覆盖其他音效。重复运行会更新同一 SFX Kit 条目，不会重复添加。安装完成后重启 AstraCut，在“音频 → 我的音效”里预听或加入时间线。

安装器同时把用途、避免场景、标签、同步点、对白下混量、推荐时长和 SHA-256 存在 `sfx-kit-metadata.json`，供后续 Agent 检索和决策使用。AstraCut 的音效行会显示中文分类。

## 来源与许可证

- 仓库：`wyzowl/sfx-kit`
- 上游许可证：CC0-1.0
- 上游格式：48 kHz、24-bit PCM WAV
- 素材数：320
- AstraCut 的安装器和 UI 适配代码：AGPL-3.0-or-later
- 上游音频文件及描述只按 CC0 条款复制；安装时的 commit 写入 SFX 元数据索引。

安装为可选操作，不会在首次启动时静默下载约 67 MB 的音效文件。
