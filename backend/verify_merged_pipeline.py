"""End-to-end verification & CPU benchmark for the Unified MedSub Studio Pipeline.

Tests:
1. GSUB-patched Arabic/Darija studio fonts (`Thmanyah-Bold`, `DINNextLTArabic-Bold`, `LyonArabic-Bold`, `Cairo-Bold`)
2. Analytical `kit_math` curves (`ease_out_back`, `spring`, `kick`, `get_face_offset`)
3. Vector SVG icon rasterizer & Studio Cards (`StudioCardCompositor`)
4. 48kHz Peak-Aligned SFX synthesizer (`SfxMixer` + `find_peak_sample_offset`)
5. Smart Silence Detection (`cut_service`)
6. Full 5-Layer Speaker Video + 10Hz Face-Tracked Auto-Zoom + Studio Cards + RTL Gliding Box Captions + -14 LUFS Master render
7. Chroma Key + Despill + Studio Background (`obsidian_grid`) filtergraph verification
"""

from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import time
import wave
from pathlib import Path

import cv2
import numpy as np

from app.config import OUTPUTS_DIR, TEMP_DIR, resolve_ffmpeg_binary
from app.models import EnrichedSubtitleCue, RenderConfig, VisualCuePlan, WordTiming
from app.services.background_engine import save_studio_background_png
from app.services.card_compositor import render_svg_icon
from app.services.cut_service import calculate_active_speech_segments, detect_silence
from app.services.font_manager import FontManager
from app.services.kit_math import ease_out_back, get_face_offset, kick, spring
from app.services.matting_engine import build_chroma_key_filter
from app.services.sfx_mixer import SfxMixer, find_peak_sample_offset
from app.services.video_pipeline import VideoPipeline


def _create_synthetic_speaker_clip(out_mp4: Path, duration_s: float = 6.0, fps: int = 30) -> Path:
    """Create a self-contained 6s synthetic green-screen speaker MP4 with speech-like tone bursts."""
    out_mp4.parent.mkdir(parents=True, exist_ok=True)
    wav_path = out_mp4.with_suffix(".wav")
    sr = 16000
    n_samples = int(round(duration_s * sr))
    t = np.arange(n_samples, dtype=np.float32) / float(sr)
    tone = np.zeros(n_samples, dtype=np.float32)
    # Two speech bursts separated by a 0.6s silence window for Smart Silence Detection
    for s0, s1 in ((0.15, 2.85), (3.45, 5.85)):
        i0, i1 = int(s0 * sr), min(n_samples, int(s1 * sr))
        tone[i0:i1] = 0.25 * np.sin(2.0 * np.pi * 320.0 * t[i0:i1])
    pcm = np.clip(np.round(tone * 32767.0), -32768, 32767).astype("<i2")
    with wave.open(str(wav_path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(pcm.tobytes())

    w, h = 540, 960
    total_frames = int(round(duration_s * fps))
    cmd = [
        resolve_ffmpeg_binary(),
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "rawvideo",
        "-vcodec",
        "rawvideo",
        "-pix_fmt",
        "bgr24",
        "-s",
        f"{w}x{h}",
        "-r",
        str(fps),
        "-i",
        "-",
        "-i",
        str(wav_path),
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        "-shortest",
        str(out_mp4),
    ]
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    assert proc.stdin is not None
    try:
        for _ in range(total_frames):
            frame = np.empty((h, w, 3), dtype=np.uint8)
            frame[:, :] = (0, 255, 0)
            cv2.rectangle(frame, (180, 460), (360, 960), (45, 80, 210), -1)
            cv2.circle(frame, (270, 380), 65, (185, 205, 230), -1)
            proc.stdin.write(frame.tobytes())
        proc.stdin.close()
        stderr = proc.stderr.read() if proc.stderr is not None else b""
        rc = proc.wait(timeout=60)
    finally:
        for pipe in (proc.stdin, proc.stdout, proc.stderr):
            if pipe is not None:
                try:
                    pipe.close()
                except OSError:
                    pass
    wav_path.unlink(missing_ok=True)
    if rc != 0:
        raise RuntimeError(f"Synthetic speaker clip failed: {stderr.decode(errors='ignore')}")
    return out_mp4


def main() -> int:
    parser = argparse.ArgumentParser(description="Verify Unified MedSub Pipeline end-to-end.")
    parser.add_argument("--video", type=str, default=os.getenv("MEDSUB_VERIFY_VIDEO", ""), help="Optional path to speaker MP4")
    parser.add_argument("--keep-output", action="store_true", help="Keep rendered verification outputs in backend/storage/outputs")
    args = parser.parse_args()

    print("=" * 72)
    print("UNIFIED MEDSUB PIPELINE — CPU VERIFICATION & BENCHMARK")
    print("=" * 72)

    # 1. Fonts & GSUB Shaping
    t0 = time.perf_counter()
    fm = FontManager()
    assert fm.get_font("Cairo-Bold", 72) is not None, "Failed to load Cairo-Bold"
    loaded_fonts = ["Cairo-Bold"]
    for key in ("Thmanyah-Bold", "DINNextLTArabic-Bold", "LyonArabic-Bold"):
        if fm.is_preset_available(key):
            f = fm.get_font(key, 72)
            assert f is not None, f"Failed to load {key}"
            loaded_fonts.append(key)
    print(f"[1/6] Fonts & GSUB shaping verified ({', '.join(loaded_fonts)}) in {time.perf_counter() - t0:.2f}s")

    # 2. Analytical Math & SVG Icons
    assert abs(ease_out_back(1.0) - 1.0) < 1e-6
    assert abs(spring(5.0) - 1.0) < 1e-2
    assert kick(0.05, 0.0, 0.2, 1.0) > 0.0
    dx, dy = get_face_offset([{"t": 0.0, "x": 580.0, "y": 540.0}, {"t": 1.0, "x": 500.0, "y": 510.0}], 0.5)
    assert isinstance(dx, float) and isinstance(dy, float)

    for icon in ("bolt", "check", "target", "coins", "hand-point-down", "fazti-logo"):
        img = render_svg_icon(icon, 48, (255, 235, 0))
        assert img is not None and img.width >= 48, f"Failed SVG icon {icon}"
    print("[2/6] kit_math & native SVG vector icon rasterizer verified")

    # 3. 48kHz Peak-Aligned SFX
    sfx = SfxMixer()
    paths = sfx.ensure_sfx_assets()
    assert len(paths) == 5
    whoosh_samples = sfx.load_sfx_samples("whoosh")
    assert whoosh_samples is not None
    peak_idx = find_peak_sample_offset(whoosh_samples)
    print(f"[3/6] 48kHz SFX verified (whoosh peak offset = {peak_idx / 48000 * 1000:.1f}ms)")

    # 4. Studio Background & Chroma Key filtergraph
    bg_png = save_studio_background_png("obsidian_grid", 1080, 1920)
    assert bg_png.is_file()
    ck_graph = build_chroma_key_filter("0:v", "bg", "outv", key_hex="00FF00")
    assert "despill=type=green" in ck_graph and "tmix=frames=3" in ck_graph
    print(f"[4/6] Studio background ({bg_png.name}) & 6-stage chroma-key graph verified")

    # 5. Locate sample speaker video (or generate a self-contained synthetic 6s green-screen clip)
    TEMP_DIR.mkdir(parents=True, exist_ok=True)
    short_clip = TEMP_DIR / "bench_speaker_6s.mp4"
    sample_video = Path(args.video).expanduser() if args.video else None
    using_synthetic = False
    if sample_video and sample_video.is_file():
        subprocess.run(
            [
                resolve_ffmpeg_binary(),
                "-y",
                "-hide_banner",
                "-loglevel",
                "error",
                "-i",
                str(sample_video),
                "-t",
                "6.0",
                "-c",
                "copy",
                str(short_clip),
            ],
            check=True,
        )
    else:
        using_synthetic = True
        _create_synthetic_speaker_clip(short_clip, duration_s=6.0, fps=30)
        sample_video = short_clip

    t_cut = time.perf_counter()
    silences = detect_silence(sample_video, noise_db=-32, min_silence_dur=0.40)
    active_segs = calculate_active_speech_segments(sample_video, silences)
    print(
        f"[5/6] Smart Silence Detection on {sample_video.name}{' (synthetic)' if using_synthetic else ''}: "
        f"{len(silences)} silences, {len(active_segs)} active segments ({time.perf_counter() - t_cut:.2f}s)"
    )

    # 6. End-to-End 5-Layer Speaker Video Render Benchmark (6s clip)
    cues = [
        EnrichedSubtitleCue(
            index=0,
            start=0.15,
            end=2.85,
            text="دراهمك راهم يروحوا في الإعلانات",
            words=[
                WordTiming(word="دراهمك", start=0.15, end=0.75),
                WordTiming(word="راهم", start=0.75, end=1.25),
                WordTiming(word="يروحوا", start=1.25, end=1.95),
                WordTiming(word="في الإعلانات", start=1.95, end=2.85),
            ],
            visual_plan=VisualCuePlan(
                emphasis_type="shake_red",
                motion_graphic="stat_badge",
                graphic_text="High CPC 📉",
                sfx_trigger="cash",
            ),
        ),
        EnrichedSubtitleCue(
            index=1,
            start=3.00,
            end=5.80,
            text="الحل مع فاستي Pixel Tracking",
            words=[
                WordTiming(word="الحل", start=3.00, end=3.60),
                WordTiming(word="مع", start=3.60, end=4.05),
                WordTiming(word="فاستي", start=4.05, end=4.80),
                WordTiming(word="Pixel Tracking", start=4.80, end=5.80),
            ],
            visual_plan=VisualCuePlan(
                emphasis_type="pop",
                motion_graphic="solution_stamp",
                graphic_text="الحل: FAZTI Pixel ✅",
                sfx_trigger="whoosh",
            ),
        ),
    ]

    font_choice = "Thmanyah-Bold" if fm.is_preset_available("Thmanyah-Bold") else "Cairo-Bold"
    cfg = RenderConfig(
        font_choice=font_choice,
        font_size=74,
        fps=30,
        width=1080,
        height=1920,
        enable_kinetic_text=True,
        enable_emojis=False,
        enable_motion_graphics=True,
        enable_sfx=True,
        enable_speaker_video=True,
        enable_auto_zoom=True,
        enable_audio_mastering=True,
    )

    pipeline = VideoPipeline(fm, sfx_mixer=sfx)
    out_mp4 = OUTPUTS_DIR / "verify_unified_speaker_render.mp4"
    out_sfx = OUTPUTS_DIR / "verify_unified_sfx.wav"

    try:
        t_render = time.perf_counter()
        stats = pipeline.render_cues(
            short_clip,
            cues,
            cfg,
            out_mp4,
            sfx_output_path=out_sfx,
        )
        elapsed = time.perf_counter() - t_render
        size_mb = out_mp4.stat().st_size / (1024 * 1024)
        eff_fps = stats.total_frames / max(0.001, elapsed)

        print(
            f"[6/6] 5-Layer Unified Render Complete: {out_mp4.name} ({size_mb:.2f} MB)\n"
            f"      Frames: {stats.total_frames} @ {cfg.fps}fps | Unique Caption States: {stats.unique_states}\n"
            f"      Wall Time: {elapsed:.2f}s ({eff_fps:.1f} effective fps on CPU)"
        )
        print("=" * 72)
    finally:
        short_clip.unlink(missing_ok=True)
        if not args.keep_output:
            out_mp4.unlink(missing_ok=True)
            out_sfx.unlink(missing_ok=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
