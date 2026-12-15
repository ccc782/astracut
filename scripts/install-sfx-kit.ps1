# SPDX-License-Identifier: AGPL-3.0-or-later
# Installs the CC0 SFX Kit into AstraCut's native Audio library.
[CmdletBinding(SupportsShouldProcess)]
param(
    [string] $DataDirectory = (Join-Path $env:LOCALAPPDATA 'app.astracut.editor'),
    [switch] $Preview
)

$ErrorActionPreference = 'Stop'
$revision = '92780e7ab0cdfb557497a988089c47f46e8c7412'
$audioDirectory = Join-Path $DataDirectory 'audio'
$temporaryDirectory = Join-Path ([System.IO.Path]::GetTempPath()) ('astracut-sfx-kit-' + [guid]::NewGuid())

$categoryNames = @{
    whooshes = '呼啸'
    'swishes-and-zips' = '快速掠过'
    swipes = '滑动'
    'reverse-whooshes' = '反向呼啸'
    'risers-and-fallers' = '渐强与渐弱'
    'bounce-spin-and-zoom' = '弹跳与缩放'
    impacts = '撞击'
    'cinematic-hits' = '电影重击'
    'booms-and-bass' = '低音冲击'
    pops = '弹出'
    'appear-and-vanish' = '出现与消失'
    'shape-changes' = '形状变化'
    interface = '界面交互'
    keyboard = '键盘'
    'writing-and-drawing' = '书写与绘画'
    phone = '电话'
    mechanical = '机械'
    foley = '拟音'
    'everyday-props' = '日常物件'
    notifications = '通知'
    tones = '提示音'
    shimmers = '闪光'
    'logo-stings' = '标志音效'
    celebration = '庆祝'
    time = '时间'
    money = '金钱'
    digital = '数字效果'
    data = '数据效果'
}

try {
    if ($Preview) {
        [pscustomobject]@{
            Repository = 'wyzowl/sfx-kit'
            Revision = $revision
            License = 'CC0-1.0'
            Sounds = 320
            Destination = $audioDirectory
            Action = 'Preview only; no files changed.'
        }
        return
    }

    $manifestUri = "https://raw.githubusercontent.com/wyzowl/sfx-kit/$revision/sounds.json"
    $manifest = Invoke-RestMethod -Uri $manifestUri -Headers @{ 'User-Agent' = 'AstraCut-SFX-Installer' }
    if ($manifest.license -ne 'CC0-1.0' -or $manifest.sounds.Count -ne 320) {
        throw "Unexpected SFX Kit manifest: license=$($manifest.license), sounds=$($manifest.sounds.Count)."
    }

    if (-not $PSCmdlet.ShouldProcess($audioDirectory, "Install $($manifest.sounds.Count) CC0 sound effects")) { return }

    New-Item -ItemType Directory -Path $temporaryDirectory -Force | Out-Null
    $archive = Join-Path $temporaryDirectory 'sfx-kit.zip'
    Invoke-WebRequest -Uri "https://api.github.com/repos/wyzowl/sfx-kit/zipball/$revision" -OutFile $archive -Headers @{ 'User-Agent' = 'AstraCut-SFX-Installer' }
    Expand-Archive -LiteralPath $archive -DestinationPath $temporaryDirectory -Force
    $sourceRoot = Get-ChildItem -LiteralPath $temporaryDirectory -Directory |
        Where-Object Name -ne 'sounds' |
        Select-Object -First 1
    if ($null -eq $sourceRoot) { throw 'The downloaded SFX Kit archive has no root folder.' }

    New-Item -ItemType Directory -Path $audioDirectory -Force | Out-Null
    $indexPath = Join-Path $audioDirectory 'library.json'
    $existing = if (Test-Path -LiteralPath $indexPath) {
        Get-Content -LiteralPath $indexPath -Raw | ConvertFrom-Json
    } else {
        [pscustomobject]@{ sounds = @() }
    }
    if ($null -eq $existing.sounds) { $existing | Add-Member -NotePropertyName sounds -NotePropertyValue @() -Force }

    $metadata = @()
    $installed = 0
    foreach ($entry in $manifest.sounds) {
        $relative = [string]$entry.file
        if ($relative -notmatch '^sounds/[a-z0-9-]+/[a-z0-9-]+\.wav$' -or $entry.sha256 -notmatch '^[0-9a-f]{64}$') {
            throw "Unsafe or invalid SFX Kit entry: $($entry.id)"
        }
        $sourcePath = [System.IO.Path]::GetFullPath((Join-Path $sourceRoot.FullName ($relative -replace '/', [System.IO.Path]::DirectorySeparatorChar)))
        $rootPrefix = [System.IO.Path]::GetFullPath($sourceRoot.FullName) + [System.IO.Path]::DirectorySeparatorChar
        if (-not $sourcePath.StartsWith($rootPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
            throw "SFX Kit path escapes the archive: $relative"
        }
        if (-not (Test-Path -LiteralPath $sourcePath -PathType Leaf)) { throw "Missing sound file: $relative" }

        $actualHash = (Get-FileHash -LiteralPath $sourcePath -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($actualHash -ne $entry.sha256) { throw "SHA-256 mismatch for $($entry.id)." }

        $localFile = "sfxkit-$($entry.id)-$($entry.sha256.Substring(0, 12)).wav"
        $destination = Join-Path $audioDirectory $localFile
        if (Test-Path -LiteralPath $destination) {
            $cachedHash = (Get-FileHash -LiteralPath $destination -Algorithm SHA256).Hash.ToLowerInvariant()
            if ($cachedHash -ne $entry.sha256) { throw "The existing SFX Kit copy is damaged: $localFile" }
        } else {
            Copy-Item -LiteralPath $sourcePath -Destination $destination
        }

        $category = $categoryNames[[string]$entry.category]
        if (-not $category) { $category = [string]$entry.category }
        $soundId = "sfxkit-$($entry.id)"
        $sound = [pscustomobject]@{
            id = $soundId
            name = [string]$entry.name
            file = $localFile
            duration = [double]$entry.duration
            category = $category
            bars = @()
            added = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
        }
        $existing.sounds = @($existing.sounds | Where-Object id -ne $soundId) + $sound
        $metadata += [pscustomobject]@{
            id = $soundId
            file = $localFile
            description = $entry.description
            use_for = $entry.use_for
            avoid_for = $entry.avoid_for
            tags = $entry.tags
            sync = $entry.sync
            timing = $entry.timing
            fits_seconds = $entry.fits_seconds
            level = $entry.level
            under_voiceover_db = $entry.under_voiceover_db
            adapt = $entry.adapt
            pairs_with = $entry.pairs_with
            sha256 = $entry.sha256
        }
        $installed++
        Write-Progress -Activity '安装免费音效库' -Status "$installed / $($manifest.sounds.Count)" -PercentComplete (100 * $installed / $manifest.sounds.Count)
    }

    $metadataPath = Join-Path $audioDirectory 'sfx-kit-metadata.json'
    $indexPartial = "$indexPath.partial"
    $metadataPartial = "$metadataPath.partial"
    $utf8NoBom = [System.Text.UTF8Encoding]::new($false)
    [System.IO.File]::WriteAllText($indexPartial, ($existing | ConvertTo-Json -Depth 40), $utf8NoBom)
    [System.IO.File]::WriteAllText(
        $metadataPartial,
        ([pscustomobject]@{ repository = 'wyzowl/sfx-kit'; revision = $revision; license = 'CC0-1.0'; sounds = $metadata } | ConvertTo-Json -Depth 40),
        $utf8NoBom
    )
    if (Test-Path -LiteralPath $indexPath) {
        Copy-Item -LiteralPath $indexPath -Destination "$indexPath.bak" -Force
    }
    if (Test-Path -LiteralPath $metadataPath) {
        Copy-Item -LiteralPath $metadataPath -Destination "$metadataPath.bak" -Force
    }
    Move-Item -LiteralPath $indexPartial -Destination $indexPath -Force
    Move-Item -LiteralPath $metadataPartial -Destination $metadataPath -Force

    [pscustomobject]@{
        Repository = 'wyzowl/sfx-kit'
        Revision = $revision
        License = 'CC0-1.0'
        Installed = $installed
        Destination = $audioDirectory
        Metadata = $metadataPath
        Next = 'Restart AstraCut; open 音频 > 我的音效 to preview or place a sound on the timeline.'
    }
}
finally {
    if (Test-Path -LiteralPath $temporaryDirectory) {
        Remove-Item -LiteralPath $temporaryDirectory -Recurse -Force
    }
}
