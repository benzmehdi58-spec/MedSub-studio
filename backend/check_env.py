"""Read-only environment audit for MedSub Studio backend/.venv.

Verifies that all required libraries and the bundled FFmpeg binary exist
without installing or modifying anything.
"""

from __future__ import annotations

import importlib
import sys
from pathlib import Path

REQUIRED_PACKAGES = [
    ("fastapi", "FastAPI web server"),
    ("uvicorn", "ASGI server"),
    ("pydantic", "Data validation"),
    ("PIL", "Pillow image rendering"),
    ("numpy", "Numeric arrays & audio synthesis"),
    ("scipy", "Signal processing & WAV I/O"),
    ("cv2", "OpenCV video I/O & face detection"),
    ("onnxruntime", "ONNX Runtime (CPU matting/vision)"),
    ("arabic_reshaper", "Arabic contextual glyph shaping"),
    ("bidi.algorithm", "Unicode BiDi ordering"),
    ("fontTools", "OpenType GSUB table inspection"),
    ("faster_whisper", "Local Whisper ASR fallback"),
    ("groq", "Groq Whisper API client"),
    ("google.genai", "Gemini 2.5 Flash SDK"),
    ("imageio_ffmpeg", "Bundled FFmpeg binary"),
]


def main() -> int:
    print(f"Python executable : {sys.executable}")
    print(f"Python version    : {sys.version.split()[0]}")
    print("-" * 64)

    missing = []
    for mod_name, desc in REQUIRED_PACKAGES:
        try:
            mod = importlib.import_module(mod_name)
            ver = getattr(mod, "__version__", "ok")
            print(f"[OK] {mod_name:<18} ({ver:<10}) - {desc}")
        except Exception as exc:
            print(f"[MISSING] {mod_name:<18} - {desc}: {exc}")
            missing.append(mod_name)

    print("-" * 64)
    try:
        from app.config import resolve_ffmpeg_binary

        ffmpeg_path = resolve_ffmpeg_binary()
        print(f"[OK] FFmpeg binary     : {ffmpeg_path}")
    except Exception as exc:
        print(f"[MISSING] FFmpeg binary: {exc}")
        missing.append("ffmpeg")

    # Verify OpenCV YCrCb skin-tone tracking dependency used by camera_rig.py
    try:
        import cv2
        import numpy as np

        probe = np.zeros((16, 16, 3), dtype=np.uint8)
        _ = cv2.cvtColor(probe, cv2.COLOR_BGR2YCrCb)
        print("[OK] OpenCV YCrCb Rig  : BGR->YCrCb color space ready (camera_rig)")
    except Exception as exc:
        print(f"[WARN] OpenCV YCrCb Rig : {exc}")

    if missing:
        print(f"\nMissing packages: {', '.join(missing)}")
        return 1

    print("\nAll required packages and binaries are present in backend/.venv!")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
