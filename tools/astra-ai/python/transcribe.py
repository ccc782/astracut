#!/usr/bin/env python3
"""AstraCut ASR bridge.

Wraps faster-whisper (MIT, https://github.com/SYSTRAN/faster-whisper) behind a
small JSON contract so the Electron main process never needs Python knowledge.

Protocol (stdout, one JSON object per line):
  @@PROGRESS {"percent": 12.5, "seconds": 4.2, "duration": 219.0}
  @@RESULT   {"path": "C:/.../asr.json"}
  @@ERROR    {"message": "..."}

Exit code 0 = success, anything else = failure.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
import traceback


def _emit(tag: str, payload: dict) -> None:
    sys.stdout.write(f"@@{tag} {json.dumps(payload, ensure_ascii=False)}\n")
    sys.stdout.flush()


def _load_job(args) -> dict:
    if args.job:
        with open(args.job, "r", encoding="utf-8") as fh:
            job = json.load(fh)
    else:
        job = {}
    if args.input:
        job["input"] = args.input
    if args.output:
        job["output"] = args.output
    if args.model:
        job["model"] = args.model
    if args.language:
        job["language"] = args.language
    if not job.get("input"):
        raise SystemExit("missing input path")
    if not job.get("output"):
        raise SystemExit("missing output path")
    return job


def _cuda_device_count() -> int:
    """How many CUDA devices ctranslate2 can actually see (0 = CPU only)."""
    try:
        import ctranslate2

        return int(ctranslate2.get_cuda_device_count())
    except Exception:
        return 0


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--job", help="path to a JSON job file")
    parser.add_argument("--input")
    parser.add_argument("--output")
    parser.add_argument("--model", default="small")
    parser.add_argument("--language", default="")
    parser.add_argument("--device", default="cpu")
    parser.add_argument("--compute-type", default="int8")
    parser.add_argument("--beam-size", type=int, default=5)
    args = parser.parse_args()

    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass

    try:
        job = _load_job(args)
        from faster_whisper import WhisperModel

        started = time.time()
        model = WhisperModel(
            job.get("model", "small"),
            device=job.get("device", args.device),
            compute_type=job.get("computeType", args.compute_type),
            cpu_threads=max(2, (os.cpu_count() or 4) - 1),
        )

        segments_iter, info = model.transcribe(
            job["input"],
            language=(job.get("language") or None),
            beam_size=int(job.get("beamSize", args.beam_size)),
            vad_filter=True,
            vad_parameters={"min_silence_duration_ms": 350},
            word_timestamps=True,
            condition_on_previous_text=False,
        )

        total = float(getattr(info, "duration", 0.0) or 0.0)
        out_segments = []
        words_total = 0
        last_emit = 0.0
        for idx, seg in enumerate(segments_iter):
            words = []
            for w in seg.words or []:
                words.append(
                    {
                        "start": round(float(w.start), 3),
                        "end": round(float(w.end), 3),
                        "word": w.word,
                        "prob": round(float(getattr(w, "probability", 0.0) or 0.0), 4),
                    }
                )
            words_total += len(words)
            out_segments.append(
                {
                    "id": idx,
                    "start": round(float(seg.start), 3),
                    "end": round(float(seg.end), 3),
                    "text": (seg.text or "").strip(),
                    "words": words,
                }
            )
            now = time.time()
            if total > 0 and now - last_emit > 0.8:
                last_emit = now
                progress = min(99.0, (float(seg.end) / total) * 100.0)
                _emit(
                    "PROGRESS",
                    {
                        "percent": round(progress, 1),
                        "seconds": round(float(seg.end), 2),
                        "duration": round(total, 2),
                        "segments": len(out_segments),
                    },
                )

        result = {
            "engine": "faster-whisper",
            "model": job.get("model", "small"),
            # Record the device that actually ran, plus whether CUDA exists at
            # all, so a CPU fallback carries its reason instead of a claim.
            "device": job.get("device", args.device),
            "computeType": job.get("computeType", args.compute_type),
            "cudaDevices": _cuda_device_count(),
            "language": getattr(info, "language", None),
            "languageProbability": round(
                float(getattr(info, "language_probability", 0.0) or 0.0), 4
            ),
            "duration": round(total, 3),
            "elapsedSec": round(time.time() - started, 2),
            "segmentCount": len(out_segments),
            "wordCount": words_total,
            "text": "".join(s["text"] for s in out_segments),
            "segments": out_segments,
        }
        os.makedirs(os.path.dirname(os.path.abspath(job["output"])), exist_ok=True)
        tmp = job["output"] + ".tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(result, fh, ensure_ascii=False)
        os.replace(tmp, job["output"])
        _emit("PROGRESS", {"percent": 100.0, "seconds": round(total, 2), "duration": round(total, 2)})
        _emit("RESULT", {"path": job["output"], "segments": len(out_segments), "elapsedSec": result["elapsedSec"]})
        return 0
    except Exception as exc:  # noqa: BLE001 - report every failure to the caller
        _emit("ERROR", {"message": str(exc), "trace": traceback.format_exc()[-3000:]})
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
