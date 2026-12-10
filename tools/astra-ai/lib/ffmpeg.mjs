// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 AstraCut contributors
//
// The small part of the old AstraCut ffmpeg helper the AI sidecar needs:
// probing and running a process. Timeline rendering is Concat's job now;
// nothing here builds a second timeline.

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';

export function ffmpegBin(settings = {}) {
  return settings.ffmpegPath || process.env.ASTRA_FFMPEG || process.env.ASTRACUT_FFMPEG || 'ffmpeg';
}

export function ffprobeBin(settings = {}) {
  return settings.ffprobePath || process.env.ASTRA_FFPROBE || process.env.ASTRACUT_FFPROBE || 'ffprobe';
}

export function run(bin, args, { onStdout, onStderr, cwd } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { cwd, windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      const text = chunk.toString();
      stdout += text;
      onStdout?.(text);
    });
    child.stderr.on('data', (chunk) => {
      const text = chunk.toString();
      stderr += text;
      onStderr?.(text);
    });
    child.on('error', (err) => reject(new Error(`${bin} 启动失败: ${err.message}`)));
    child.on('close', (code) => {
      if (code === 0) resolve({ code, stdout, stderr });
      else reject(Object.assign(new Error(`${path.basename(bin)} 退出码 ${code}\n${stderr.slice(-4000)}`), { code, stdout, stderr }));
    });
  });
}

function parseRate(rate) {
  if (!rate || typeof rate !== 'string') return 0;
  const [a, b] = rate.split('/').map(Number);
  if (!b) return Number(a) || 0;
  return a / b;
}

export async function probeMedia(filePath, settings = {}) {
  if (!existsSync(filePath)) throw new Error(`素材不存在: ${filePath}`);
  const { stdout } = await run(ffprobeBin(settings), [
    '-v', 'error',
    '-print_format', 'json',
    '-show_format',
    '-show_streams',
    filePath,
  ]);
  const data = JSON.parse(stdout);
  const streams = data.streams || [];
  const video = streams.find((s) => s.codec_type === 'video' && s.disposition?.attached_pic !== 1);
  const audio = streams.find((s) => s.codec_type === 'audio');
  const duration =
    Number(data.format?.duration) ||
    Number(video?.duration) ||
    Number(audio?.duration) ||
    0;
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new Error(`无法读取时长: ${path.basename(filePath)}`);
  }
  return {
    duration,
    width: Number(video?.width) || 0,
    height: Number(video?.height) || 0,
    fps: parseRate(video?.r_frame_rate) || parseRate(video?.avg_frame_rate) || 0,
    hasVideo: Boolean(video),
    hasAudio: Boolean(audio),
    size: Number(data.format?.size) || 0,
    codec: video?.codec_name || audio?.codec_name || 'unknown',
    videoCodec: video?.codec_name || null,
    audioCodec: audio?.codec_name || null,
  };
}

export async function makeThumbnail(filePath, cacheDir, settings = {}, atSec = 0.5) {
  mkdirSync(cacheDir, { recursive: true });
  const out = path.join(cacheDir, `thumb_${Date.now()}.jpg`);
  await run(ffmpegBin(settings), [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-ss', String(Math.max(0, atSec)),
    '-i', filePath,
    '-frames:v', '1',
    '-vf', 'scale=320:-2',
    '-q:v', '4',
    out,
  ]);
  return out;
}
