# astra-ai — AstraCut's AI cut sidecar

`astra-ai` is the bridge between raw footage and a real Concat project. It
never builds a second timeline and never invents timestamps: every edit is a
Concat MCP tool call, and every time position comes from the media analysis.

Round 5 turns it from a rule scorer into a content pipeline:

1. **Analyse** — faster-whisper transcript with word timestamps, PySceneDetect
   shots, FFmpeg `silencedetect` pauses.
2. **Diarise** — sherpa-onnx (pyannote segmentation + 3D-Speaker embedding)
   produces speaker clusters; each transcript line gets a stable `S1/S2/...`
   or `unknown`. Clusters are voice clusters, not identities.
3. **Correct** — a glossary of known mis-hearings plus a model pass. Every
   change keeps `original / corrected / reason / evidence / confidence`;
   anything under 0.75 is kept as a suggestion for a human, not applied.
4. **Understand** — a model reads a fixed candidate table (id, source time,
   speaker, corrected text, line shape) and answers per beat: summary,
   category, information value, interest, emotion, completeness, context
   dependency, redundancy, keep/drop, reason, confidence.
5. **Plan** — three plans (tight / standard / rich) built from those verdicts.
   The target length is a hint: a plan is allowed to come in short and is never
   padded with material the model judged worthless.
6. **Trim** — the model names the outer courtesy lines of each kept beat
   ("thanks for the gift", "XX姐干啥呀"); a deterministic checker only allows a
   contiguous prefix/suffix, keeps ≥45% and ≥3 s. Trailing fillers
   ("反正就是", "你知道吗") are cut at word level.
7. **Review** — a *different* model grades the trimmed cut and can remove what
   it calls worthless (capped at 40%). Its verdict, scores and per-segment
   issues are stored next to the plan.
8. **Apply** — `clip_add` / `clip_trim` / `clips_move` / `captions_add` /
   `project_save` / `preview_frame` / `export_start`, then ffprobe +
   `blackdetect` + `silencedetect` on the exported file.

Subtitle text is clipped to the words that survived a trim, so a cut never
leaves words on screen that were removed from the audio.

## Requirements

- Node.js 20+
- Python 3.10+ with `faster-whisper`, `scenedetect`, `sherpa-onnx`, `numpy`
- FFmpeg / FFprobe on `PATH` (or `ASTRA_FFMPEG` / `ASTRA_FFPROBE`)
- Concat / AstraCut executable (or `--concat` / `ASTRACUT_CONCAT`)
- Diarization models (optional): `ASTRA_DIARIZATION_DIR` pointing at a folder
  with `sherpa-onnx-pyannote-segmentation-3-0/model.onnx` and `embed.onnx`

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

# round-5 options
#   --ai auto|on|off        use the model layer (default auto)
#   --profile tight|standard|rich
#   --speakers N            force a speaker count
#   --diar-threshold 0.6    clustering threshold
#   --analyst-model <id>    override the understanding model

# 5. inspect or create immutable project versions
node bin/astra-ai.mjs versions --project /path/to/Project
node bin/astra-ai.mjs versions --project /path/to/Project --create before-hand-edit
# Restore a version as a new branch (the Concat project must be closed)
node bin/astra-ai.mjs versions --project /path/to/Project --restore <version-id>
```

Each AI run records a checkpoint before editing and after saving. A checkpoint
contains `project.concat`, `concat.json`, AI decisions, model-call records and
archived plans; source media is referenced, never copied. Every file is
SHA-256 checked. Restoring first saves the current state as a recovery
checkpoint, then writes the selected checkpoint as a new branch. Restore is
refused while `concat.lock` exists so an open editor cannot be overwritten.
Manual checkpoints also require a closed project so they cannot capture stale
disk bytes instead of the editor's in-memory document.
If a restore is interrupted, `astra-ai/versions/restore-in-progress.json`
identifies both the requested version and its rollback checkpoint.

`run` writes under `<project>/astra-ai/`: `analysis.json`, `diarization.json`,
`corrections.json`, `understanding.json`, `plans.json`, `plan-proposed.json`,
`trim.json`, `plan.json`, `apply.json`, `measurements.json`, `evaluation.json`
and `llm-calls.jsonl`.

## Model configuration

Three roles share one OpenAI-compatible `/v1/chat/completions` client:
`analyst` (understanding + edge trim), `corrector` (ASR repair) and
`evaluator` (independent review). Each role can point at a different model, and
the evaluator must not be the model that wrote the plan.

```bash
export MAGPIE_BASE_URL=https://gateway.example/v1
export MAGPIE_API_KEY=...
export MAGPIE_MODEL=some-model

# per role
export ASTRA_ANALYST_MODEL=...
export ASTRA_CORRECTOR_MODEL=...
export ASTRA_EVALUATOR_MODEL=...
```

`ASTRA_LLM_BASE_URL` / `ASTRA_LLM_API_KEY` / `ASTRA_LLM_MODEL` apply to every
role. When nothing is configured the client probes a local MAGPIE gateway on
`http://127.0.0.1:3425/v1`; `ASTRA_LLM_AUTODETECT=0` disables that probe.

A failed call throws and is recorded as failed — it is never turned into a
plausible-looking answer. `llm-calls.jsonl` keeps endpoint, model, status,
latency, token usage and whether the call was answered.

## What is reused, and under which licence

| Part | Source | Licence |
|---|---|---|
| `lib/*.mjs`, `python/*.py` | AstraCut v0.1–v0.5 (this project's own code) | AGPL-3.0-or-later |
| faster-whisper | SYSTRAN | MIT |
| PySceneDetect | Breakthrough | BSD-3-Clause |
| FFmpeg `silencedetect` | FFmpeg | LGPL/GPL depending on build |
| sherpa-onnx | k2-fsa | Apache-2.0 |
| pyannote segmentation-3.0 (ONNX) | pyannote / CNRS | MIT (`LICENSE` shipped with the model) |
| 3D-Speaker `eres2net_base` embedding | ModelScope / Alibaba | Apache-2.0 (upstream repo) |
| Concat MCP tools | jub0t/Concat | AGPL-3.0-or-later |

The sidecar is AGPL-3.0-or-later, like the editor it drives.
