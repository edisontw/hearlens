"""Exercise the actual MeetingFlow Edison adapter with a supplied synthetic sample."""
import argparse
import json
import shutil
import sys
import tempfile
from pathlib import Path

sys.dont_write_bytecode = True


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--meetingflow-root", required=True, type=Path)
    parser.add_argument("--ffmpeg", required=True, type=Path)
    parser.add_argument("--input", required=True, type=Path)
    args = parser.parse_args()
    root = args.meetingflow_root.resolve(strict=True)
    if not (root / "app" / "worker_transcriber.py").is_file():
        raise ValueError("MeetingFlow adapter not found")
    sys.path.insert(0, str(root))
    from app.worker_transcriber import make_edison_qwen_transcriber

    with tempfile.TemporaryDirectory(prefix="hearlens-meetingflow-") as directory:
        source = Path(directory) / ("synthetic" + args.input.suffix)
        shutil.copyfile(args.input, source)
        transcribe = make_edison_qwen_transcriber(
            ffmpeg=args.ffmpeg.resolve(strict=True),
            normalize_timeout_seconds=120, request_timeout_seconds=900)
        print(json.dumps({"event": "starting"}), flush=True)
        segments = transcribe(source, lambda: None)
        print(json.dumps({"event": "completed", "segments": len(segments)}), flush=True)


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(json.dumps({"event": "failed", "errorType": type(error).__name__}), flush=True)
        raise SystemExit(1)
