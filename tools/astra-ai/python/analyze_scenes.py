#!/usr/bin/env python3
"""AstraCut shot-boundary bridge.

Reuses PySceneDetect (BSD-3-Clause, https://github.com/Breakthrough/PySceneDetect)
ContentDetector to find hard cuts. Output is a flat JSON document; no stdout
noise is mixed with the payload.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import traceback


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--job", required=True, help="JSON job file: {input, output, threshold, minSceneSec}")
    args = parser.parse_args()

    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass

    with open(args.job, "r", encoding="utf-8") as fh:
        job = json.load(fh)

    try:
        from scenedetect import open_video, SceneManager
        from scenedetect.detectors import ContentDetector

        video = open_video(job["input"])
        fps = float(video.frame_rate or 30.0)
        threshold = float(job.get("threshold", 32.0))
        min_len = max(2, int(round(float(job.get("minSceneSec", 0.6)) * fps)))

        manager = SceneManager()
        manager.add_detector(ContentDetector(threshold=threshold, min_scene_len=min_len))
        manager.detect_scenes(video, show_progress=False)
        scene_list = manager.get_scene_list()

        scenes = [
            {
                "start": round(start.get_seconds(), 3),
                "end": round(end.get_seconds(), 3),
                "frames": int(end.get_frames() - start.get_frames()),
            }
            for start, end in scene_list
        ]
        result = {
            "engine": "PySceneDetect",
            "version": __import__("scenedetect").__version__,
            "fps": round(fps, 3),
            "threshold": threshold,
            "sceneCount": len(scenes),
            "scenes": scenes,
        }
        os.makedirs(os.path.dirname(os.path.abspath(job["output"])), exist_ok=True)
        with open(job["output"], "w", encoding="utf-8") as fh:
            json.dump(result, fh, ensure_ascii=False)
        return 0
    except Exception as exc:  # noqa: BLE001
        sys.stderr.write(json.dumps({"message": str(exc), "trace": traceback.format_exc()[-3000:]}, ensure_ascii=False))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
