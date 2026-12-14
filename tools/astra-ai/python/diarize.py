#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
# SPDX-FileCopyrightText: 2026 AstraCut contributors
"""AstraCut speaker diarization bridge.

Wraps sherpa-onnx (Apache-2.0, https://github.com/k2-fsa/sherpa-onnx) around a
pyannote segmentation model and a 3D-Speaker embedding model, both running
locally on CPU. No Hugging Face token, no network at run time.

It answers one question only: *which voice was talking when*. It does not and
must not claim to know *who* that person is.

Protocol (stdout, one JSON object per line):
  @@PROGRESS {"percent": 12.5, "seconds": 4.2, "duration": 219.0}
  @@RESULT   {"path": "C:/.../diarization.json"}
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
    if args.segmentation:
        job["segmentation"] = args.segmentation
    if args.embedding:
        job["embedding"] = args.embedding
    if args.speakers is not None:
        job["speakers"] = args.speakers
    if args.threshold is not None:
        job["threshold"] = args.threshold
    if not job.get("input"):
        raise SystemExit("missing input path")
    if not job.get("segmentation"):
        raise SystemExit("missing segmentation model path")
    if not job.get("embedding"):
        raise SystemExit("missing embedding model path")
    return job


def _read_wave(path: str):
    import wave

    with wave.open(path, "rb") as fh:
        if fh.getnchannels() != 1 or fh.getsampwidth() != 2:
            raise SystemExit("diarize.py needs mono 16-bit PCM; convert with ffmpeg first")
        rate = fh.getframerate()
        frames = fh.readframes(fh.getnframes())
    import numpy as np

    samples = np.frombuffer(frames, dtype=np.int16).astype("float32") / 32768.0
    return samples, rate


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--job")
    parser.add_argument("--input")
    parser.add_argument("--output")
    parser.add_argument("--segmentation")
    parser.add_argument("--embedding")
    parser.add_argument("--speakers", type=int)
    parser.add_argument("--threshold", type=float)
    args = parser.parse_args()

    started = time.time()
    try:
        job = _load_job(args)
        import sherpa_onnx

        samples, rate = _read_wave(job["input"])
        duration = len(samples) / float(rate)
        _emit("PROGRESS", {"percent": 5.0, "seconds": 0.0, "duration": round(duration, 2)})

        speakers = job.get("speakers")
        config = sherpa_onnx.OfflineSpeakerDiarizationConfig(
            segmentation=sherpa_onnx.OfflineSpeakerSegmentationModelConfig(
                pyannote=sherpa_onnx.OfflineSpeakerSegmentationPyannoteModelConfig(
                    model=job["segmentation"]
                ),
                num_threads=job.get("threads", 4),
            ),
            embedding=sherpa_onnx.SpeakerEmbeddingExtractorConfig(
                model=job["embedding"],
                num_threads=job.get("threads", 4),
            ),
            clustering=sherpa_onnx.FastClusteringConfig(
                num_clusters=int(speakers) if speakers else -1,
                threshold=float(job.get("threshold", 0.5)),
            ),
            min_duration_on=float(job.get("min_duration_on", 0.25)),
            min_duration_off=float(job.get("min_duration_off", 0.35)),
        )
        if config.validate() is False:
            raise SystemExit("invalid sherpa-onnx diarization config")

        diarizer = sherpa_onnx.OfflineSpeakerDiarization(config)
        if int(diarizer.sample_rate) != int(rate):
            raise SystemExit(f"sample rate mismatch: wav {rate}, model {diarizer.sample_rate}")

        _emit("PROGRESS", {"percent": 20.0, "seconds": round(time.time() - started, 2), "duration": round(duration, 2)})

        def _cb(done: int, total: int) -> int:
            # sherpa-onnx aborts on a non-zero return, so this must answer.
            if total <= 0:
                return 0
            pct = 20.0 + 75.0 * (done / float(total))
            _emit(
                "PROGRESS",
                {
                    "percent": round(pct, 1),
                    "seconds": round(time.time() - started, 2),
                    "duration": round(duration, 2),
                },
            )
            return 0

        result = diarizer.process(samples, callback=_cb).sort_by_start_time()
        turns = [
            {"start": round(float(r.start), 3), "end": round(float(r.end), 3), "speaker": int(r.speaker)}
            for r in result
        ]

        # Per-turn voice embeddings, so the parent can judge how stable the
        # clustering is. A cluster id is a voice, never a person.
        embeddings = []
        if job.get("embedding"):
            import sherpa_onnx

            extractor_config = sherpa_onnx.SpeakerEmbeddingExtractorConfig(
                model=job["embedding"],
                num_threads=job.get("threads", 4),
            )
            if extractor_config.validate():
                extractor = sherpa_onnx.SpeakerEmbeddingExtractor(extractor_config)
                # 3D-Speaker 嵌入模型按 16 kHz 采样训练；部分 sherpa-onnx
                # 版本不暴露 sample_rate 属性，取不到就按模型固有采样率处理。
                model_rate = int(getattr(extractor, "sample_rate", None) or 16000)
                rate_in = int(rate)
                for turn in turns:
                    first = max(0, int(turn["start"] * rate_in))
                    last = min(len(samples), int(turn["end"] * rate_in))
                    if last - first < max(1, int(0.25 * model_rate)):
                        embeddings.append(None)
                        continue
                    chunk = samples[first:last]
                    if rate_in != model_rate:
                        import numpy as _np

                        positions = _np.linspace(0, len(chunk) - 1, int(len(chunk) * model_rate / rate_in)).astype(int)
                        chunk = chunk[positions]
                    stream = extractor.create_stream()
                    stream.accept_waveform(model_rate, chunk)
                    stream.input_finished()
                    try:
                        computed = extractor.compute(stream)
                        # Newer sherpa-onnx returns the vector directly, older
                        # versions wrap it in an object with .embedding.
                        vector = getattr(computed, "embedding", None) or computed
                        embeddings.append([round(float(v), 6) for v in vector])
                    except Exception:  # noqa: BLE001 - a turn that refuses is not fatal
                        embeddings.append(None)

        def _cosine(a, b):
            import math

            dot = sum(x * y for x, y in zip(a, b))
            na = math.sqrt(sum(x * x for x in a))
            nb = math.sqrt(sum(y * y for y in b))
            return dot / (na * nb) if na and nb else 0.0

        labels = []
        for turn in turns:
            if turn["speaker"] not in labels:
                labels.append(turn["speaker"])
        within = []
        between = []
        for i, a in enumerate(labels):
            va = [embeddings[k] for k, turn in enumerate(turns) if turn["speaker"] == a and embeddings[k]]
            for j, b in enumerate(labels):
                if i == j:
                    continue
                vb = [embeddings[k] for k, turn in enumerate(turns) if turn["speaker"] == b and embeddings[k]]
                for x in va:
                    for y in vb:
                        between.append(_cosine(x, y))
        for i, a in enumerate(labels):
            va = [embeddings[k] for k, turn in enumerate(turns) if turn["speaker"] == a and embeddings[k]]
            for x in va:
                for y in va:
                    if x is y:
                        continue
                    within.append(_cosine(x, y))
        stability = None
        if within and between:
            stability = {
                "withinMean": round(sum(within) / len(within), 4),
                "betweenMean": round(sum(between) / len(between), 4),
                "margin": round((sum(within) / len(within)) - (sum(between) / len(between)), 4),
                "samplesWithin": len(within),
                "samplesBetween": len(between),
            }

        # A speaker id from clustering is only stable inside this run. Rename them
        # S1..Sn by first appearance so two runs on the same audio line up.
        order: list[int] = []
        for turn in turns:
            if turn["speaker"] not in order:
                order.append(turn["speaker"])
        rename = {raw: idx + 1 for idx, raw in enumerate(order)}
        for turn in turns:
            turn["speakerLabel"] = f"S{rename[turn['speaker']]}"

        payload = {
            "engine": "sherpa-onnx",
            "engineVersion": getattr(sherpa_onnx, "__version__", "unknown"),
            "segmentationModel": os.path.basename(job["segmentation"]),
            "embeddingModel": os.path.basename(job["embedding"]),
            "device": "cpu",
            "sampleRate": int(rate),
            "duration": round(duration, 3),
            "elapsedSec": round(time.time() - started, 2),
            "speakerCount": len(order),
            "turnEmbeddings": embeddings,
            "stability": stability,
            "turns": turns,
        }
        out = job.get("output")
        if out:
            os.makedirs(os.path.dirname(out) or ".", exist_ok=True)
            with open(out, "w", encoding="utf-8") as fh:
                json.dump(payload, fh, ensure_ascii=False, indent=1)
        _emit("RESULT", {"path": out or "", "speakerCount": len(order), "turns": len(turns)})
        _emit("PROGRESS", {"percent": 100.0, "seconds": round(time.time() - started, 2), "duration": round(duration, 2)})
        return 0
    except Exception as exc:  # noqa: BLE001 - the parent needs the text, not a traceback
        _emit("ERROR", {"message": f"{type(exc).__name__}: {exc}", "trace": traceback.format_exc()[-1500:]})
        return 1


if __name__ == "__main__":
    sys.exit(main())
