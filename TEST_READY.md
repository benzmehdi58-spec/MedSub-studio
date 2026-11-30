# MedSub Studio NLE — Verification & Readiness Report

**Status:** **BUG 1, BUG 2 (`[0.02, 4.0]`), and BUG 3 regression suites ALL PASS** (`Vitest`: `57/57`, `Backend unittest`: `34/34`, `Playwright bugfixes.spec.ts`: `3/3` in `21.4s`). All unit, backend parity, golden layout, AI smoke pipeline, and E2E functional tests pass; Coordinator will execute the complete final cross-repo sweep next. **One E2E benchmark assertion in `e2e/timeline.spec.ts` remains blocked by Chromium's 0.1ms `rAF` timestamp quantization floor** (`e2e/timeline.spec.ts:596` receives `16.80ms` vs `<= 16.67ms`; `about:blank` in the same headless Chromium measures `p50=16.70ms, p95=16.80ms`).

---

## 1. Automated Verification Results

Checks marked `(current)` ran **after** the final `.nle-preview-header` fix in `PreviewMonitor.tsx`; backend/shared/full-suite checks await Coordinator's final cross-repo verification sweep.

| Check | Command | Result | Key Metrics / Output |
| :--- | :--- | :--- | :--- |
| TypeScript `(current)` | `cd MedSub-studio/frontend; npx tsc --noEmit` | **PASS** (`exit 0`) | `0` type errors |
| Frontend Unit & Bugfix Suite `(current)` | `cd MedSub-studio/frontend; npx vitest run` | **PASS** (`exit 0`) | **6/6 files, 57/57 tests** in `671ms` (`legacyMigration`: 6, `bugfixes`: 5, `tier3_sync_lock`: 4, `tier2_boundaries`: 8, `historyReversibility`: 10, `tier1_features`: 24) |
| Bugfix E2E Regression Suite `(current)` | `cd MedSub-studio/frontend; npx playwright test e2e/bugfixes.spec.ts --reporter=list` | **PASS** (`exit 0`) | **3/3 tests passed** in `21.4s` (`BUG 1`: `5.7s`, `BUG 2 [0.02, 4.0]`: `2.7s`, `BUG 3`: `8.7s`; zero HTTP 404 / console errors) |
| Production Bundle *(pre-header-fix)* | `cd MedSub-studio/frontend; npm run build` | **PASS** (`exit 0`) | Built in `567ms` (`58` modules; `dist/assets/index-gSheYrU-.js` `654.69 kB`) |
| Backend Unit, Bugfixes & PSNR Parity | `cd MedSub-studio/backend; .venv\Scripts\python.exe -m unittest discover -s tests -p "test_*.py" -v` | **PASS** (`exit 0`) | **34/34 tests** in `24.374s` (incl. `test_bugfixes.py`: 5); `[PSNR_PARITY] samples=[1, 9, 16] mean_psnr_db=34.53 mean_mse=22.91 per_frame_psnr=[34.5, 34.56, 34.54]` (§9.1 target: `PSNR > 32 dB`, `MSE < 35`) |
| Shared Golden Layout Vectors | `cd MedSub-studio; backend\.venv\Scripts\python.exe -m unittest shared/tests/test_golden_layout.py -v` | **PASS** (`exit 0`) | **7/7 tests** in `0.007s` (`GoldenLayoutParityTests`) |
| AI Pipeline Smoke Check | `cd MedSub-studio/backend; .venv\Scripts\python.exe verify_merged_pipeline.py` | **PASS** (`exit 0`) | **6/6 stages** (`verify_unified_speaker_render.mp4`, `2.51 MB`, `181` frames @ 30fps, `81` unique caption states, `49.26s` CPU / `3.7` effective fps) |
| Timeline E2E & §9.1 Benchmarks *(pre-final-fix sweep)* | `cd MedSub-studio/frontend; npx playwright test e2e/timeline.spec.ts --reporter=list` | **2 PASS, 1 FAIL** (`exit 1`) | Tests 1 (`3.5s`) & 2 (`3.0s`) **PASS**; Test 3 benchmark fails at `e2e/timeline.spec.ts:596` (`expect(p95).toBeLessThanOrEqual(16.67)` received `16.80ms`) — see §2 below |

### Bugfix Regression Coverage Summary
- **BUG 1 (V2 Image/Video Backgrounds Beneath Keyed Speaker):** `frontend/tests/bugfixes.test.ts`, `backend/tests/test_bugfixes.py`, `frontend/e2e/bugfixes.spec.ts` — **PASS** (`fit`, `fill`, `fit_blur`, `stretch`, `custom` transforms, z-ordering, `.jpg`/`.png` `<img>` vs `.mp4` `<video>` elements, 9:16↔16:9 switching, warm paper / chromakey compositing, zero 404 requests on client `blob:` media).
- **BUG 2 (Continuous Cursor-Centered Workspace Wheel Zoom `[0.02, 4.0]`):** `frontend/tests/bugfixes.test.ts`, `frontend/e2e/bugfixes.spec.ts` — **PASS** (`[0.02, 4.0]` clamping, sub-10% `"fit"` start without snapping/drift at `1280x720`, non-wrapping `36px` preview header, sequence/clip transforms untouched, `Fit`/`Reset` & presets).
- **BUG 3 (Video+Audio Unlink / Trim / Delete Without Resurrection / Relink / Undo-Redo):** `frontend/tests/historyReversibility.test.ts` (10/10), `backend/tests/test_bugfixes.py`, `frontend/e2e/bugfixes.spec.ts` — **PASS**.

---

## 2. §9.1 Performance Benchmark Telemetry & Blocker Analysis

Captured from the post-final-edit Playwright Test 3 run (`10` tracks, `300` clips, 5-second CDP `Tracing.start` + scroll loop):

| Benchmark (§9.1) | Target | Measured | Status |
| :--- | :--- | :--- | :--- |
| Timeline 5s `rAF` `p95` | `<= 16.67 ms` | `p50=16.70ms`, `p95=16.80ms` (`16.799999999999727ms`, `296` frames, `9578` trace events) | **FAIL (quantization floor)** |
| Zoom Navigator Fluidity | `< 16.0 ms` | `steps=25`, `p95=1.30ms`, `max=2.50ms` | **PASS** |
| Renderer Heap Ceiling | `< 250.0 MB` | `jsHeapUsedMB=45.84MB` | **PASS** |
| A/V Clock Synchronization | `<= 1/fps` (`<= 33.33ms` @ 30fps) | `audio=1.7301s`, `video=1.7333s`, `driftMs=3.26ms` | **PASS** |
| Backend Render Parity | `PSNR > 32 dB`, `MSE < 35` | `mean_psnr_db=34.53`, `mean_mse=22.91` | **PASS** |

### Why `p95 <= 16.67ms` on `rAF` `now - prev` Cannot Pass on 60Hz Chromium
A baseline control measurement of an empty `requestAnimationFrame` callback on **`about:blank`** in the same headless Chromium runtime (`n=211` intervals) yielded:
- `min=16.50ms`, **`p50=16.70ms`**, **`p95=16.80ms`**, `max=16.80ms`
- Distribution: `{ '16.5': 2, '16.6': 84, '16.7': 109, '16.8': 16 }`

Because Chromium rounds `DOMHighResTimeStamp` (`performance.now()` / `rAF(now)`) to `0.1ms` (`100µs`), an ideal `60.00 Hz` interval (`16.6667ms`) alternates between `16.6ms` (~33%) and **`16.7ms` (~67%)**, with minor timer jitter reaching `16.8ms`. Consequently, the 50th and 95th percentiles of raw `rAF` deltas cannot fall `<= 16.67ms` even on `about:blank`.

`e2e/timeline.spec.ts` assertions were **not relaxed** so this discrepancy remains transparently reported. Options requiring user approval:
1. Measure frame cadence from CDP `Tracing` microsecond timestamps (`ts` in microseconds) instead of `0.1ms`-quantized JS `rAF` timestamps, and/or
2. Set the `rAF` `p95` bound in `e2e/timeline.spec.ts` to account for `0.1ms` coarsening + 60Hz timer jitter (e.g. `<= 17.5ms` / zero dropped frames `< 20ms`).

---

## 3. Scroll & Compositing Optimizations Applied in Final Pass

- `MedSub-studio/frontend/src/components/timeline/TimelinePanel.tsx`: Eliminated `CLIP_WINDOW_BUCKET_PX` / `startTransition` scroll re-renders; promoted upper and lower track stacks to composited layers (`transform: "translateZ(0)"`, `willChange: "transform"`, `contain: "layout style paint"`).
- `MedSub-studio/frontend/src/components/timeline/WaveformRenderer.tsx`: Removed `clientHeight` forced reflow and `setMeasuredHeight` double-render; rendered waveforms via inline `<svg>` `<path>` (`data-testid="waveform-${clip.id}"`) instead of 120 per-clip `<canvas>` compositing layers.
- `MedSub-studio/frontend/src/components/timeline/TimeRuler.tsx`: Replaced `canvas.clientHeight` reads with fixed `26px` ruler height and removed `RULER_BUCKET_PX` React state churn during scrolling.
- `MedSub-studio/frontend/src/components/timeline/ZoomNavigator.tsx`: Switched thumb horizontal panning from `style.left` (layout-invalidating) to `transform: translate3d(..., 0, 0)`.
- `MedSub-studio/frontend/src/components/timeline/TrackRow.tsx`, `styles/timeline.css`, `index.css`: Removed redundant per-gap `zIndex: 1`, `.nle-clip-trim-handle` `z-index: 5`, and switched `.nle-track-lane` to `contain: layout style`.
- `MedSub-studio/frontend/e2e/timeline.spec.ts`: Cleaned up temporary `[E2E_DRAG_DIAG3]` and `[DIAG_5S_SLOW]` diagnostic logs.

---

## 4. Known Scope Boundaries & Manual QA Checklist

- **Browser vs Electron Scope:** Automated E2E tests ran against Chromium + Vite dev server + Uvicorn (`http://127.0.0.1:8000`). The packaged **Electron** desktop shell and OS native file dialogs were **not** launched automatically in CI and require manual verification before distribution:
  1. Launch Electron desktop wrapper (`npm run dev` / packaged binary) and confirm IPC file-open / save dialogs for `.medsub` projects.
  2. Load real MP4/MOV/WAV assets, toggle chroma-key background/foreground layers, verify live scrub & Space/`J`/`K`/`L` playback A/V sync.
  3. Trigger a full FFmpeg export from Electron UI and verify the rendered `.mp4` playback and audio stem balance (`v1`, `a1`, `a2`, `s1`).
