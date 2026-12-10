# astra-ai — AstraCut's rough-cut sidecar

`astra-ai` is the bridge between raw footage and a real Concat project. It
does three things and nothing else:

1. **Understand** a file: faster-whisper transcript with word timestamps,
   PySceneDetect shot boundaries, FFmpeg `silencedetect` pauses.
2. **Decide** what to keep: deterministic sentence/beat segmentation,
   rule scoring, optional LLM ranking over a fixed candidate table, repeat
   detection, narrative coverage and a duration budget.
3. **Apply** the plan to the real editor: every edit is a Concat MCP tool
   call (`clip_add`, `clip_trim`, `clips_move`, `captions_add`,
   `project_save`, `preview_frame`, `export_start`). The result is a normal
   `.concat` project the human can keep editing.

It never builds a second timeline and never invents timestamps: the LLM may
only choose indices from the candidate table produced by the deterministic
layer.

## Requirements

- Node.js 20+
- Python 3.10+ with `faster-whisper` and `scenedetect`
- FFmpeg / FFprobe on `PATH` (or `ASTRA_FFMPEG` / `ASTRA_FFPROBE`)
- Concat / AstraCut executable (or `--concat` / `ASTRACUT_CONCAT`)

## Commands

```bash
# 1. analysis only (cached by path + size + mtime + model)
node bin/astra-ai.mjs analyze --video raw.mp4 --cache .astra-cache --out analysis.json

# 2. plan from an existing analysis
node bin/astra-ai.mjs plan --analysis analysis.json --target 60 --out plan.json

# 3. apply a plan to an existing project
node bin/astra-ai.mjs apply --plan plan.json --analysis analysis.json \
  --project /path/to/Project --captions --preview preview.png --export out.mp4

# 4. the whole chain, creating the project when it does not exist
node bin/astra-ai.mjs run --video raw.mp4 --location /path/to/projects --name MyCut \
  --target 60 --captions --export out.mp4
```

`run` writes `analysis.json`, `plan.json` and `apply.json` under
`<project>/astra-ai/`.

## Model configuration

The optional ranker is any OpenAI-compatible `/v1/chat/completions`
endpoint. MAGPIE is the preferred gateway when configured:

```bash
export MAGPIE_BASE_URL=https://gateway.example/v1
export MAGPIE_API_KEY=...
export MAGPIE_MODEL=magpie
```

Fallbacks: `ASTRA_JUDGE_BASE_URL` / `ASTRA_JUDGE_API_KEY` / `ASTRA_JUDGE_MODEL`,
or `--judge-base-url` / `--judge-api-key` / `--judge-model`. With no endpoint
the deterministic rule scorer runs; the plan records `judge: "rules"`.

## What is reused, and under which licence

| Part | Source | Licence |
|---|---|---|
| `lib/roughcut.mjs`, `lib/pipeline.mjs`, `lib/scenes.mjs`, `python/*.py` | AstraCut v0.1–v0.3 (this project's own code) | AGPL-3.0-or-later |
| faster-whisper | SYSTRAN | MIT |
| PySceneDetect | Breakthrough | BSD-3-Clause |
| FFmpeg `silencedetect` | FFmpeg | LGPL/GPL depending on build |
| Concat MCP tools | jub0t/Concat | AGPL-3.0-or-later |

The sidecar is AGPL-3.0-or-later, like the editor it drives.
