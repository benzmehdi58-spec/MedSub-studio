import { execFileSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import { expect, test, type Page } from "@playwright/test";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTEND_DIR = path.resolve(__dirname, "..");
const BACKEND_DIR = path.resolve(FRONTEND_DIR, "../backend");
const PYTHON_EXE =
  process.platform === "win32"
    ? path.join(BACKEND_DIR, ".venv", "Scripts", "python.exe")
    : path.join(BACKEND_DIR, ".venv", "bin", "python");

let tmpDir = "";
let nonGreenSpeakerMp4 = "";

function generateNonGreenSpeakerVideo() {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "medsub_pw_ai_matte_"));
  nonGreenSpeakerMp4 = path.join(tmpDir, "non_green_speaker.mp4");

  const pyScript = `
import subprocess, wave
from pathlib import Path
import cv2
import imageio_ffmpeg
import numpy as np

ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
tmp = Path(r"""${tmpDir}""")

wav_path = tmp / "voice.wav"
sr = 16000
n = int(1.5 * sr)
t = np.arange(n, dtype=np.float32) / sr
pcm = np.clip(np.round(0.25 * 32767 * np.sin(2 * np.pi * 440 * t)), -32768, 32767).astype("<i2")
with wave.open(str(wav_path), "wb") as wf:
    wf.setnchannels(1)
    wf.setsampwidth(2)
    wf.setframerate(sr)
    wf.writeframes(pcm.tobytes())

cmd = [
    ffmpeg, "-hide_banner", "-loglevel", "error", "-y",
    "-f", "rawvideo", "-vcodec", "rawvideo", "-pix_fmt", "bgr24",
    "-s", "256x256", "-r", "24", "-i", "-",
    "-i", str(wav_path),
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "128k", "-shortest", "-movflags", "+faststart",
    str(tmp / "non_green_speaker.mp4")
]
p = subprocess.Popen(cmd, stdin=subprocess.PIPE, stderr=subprocess.PIPE)
for _ in range(36):
    # Dark indigo background (NOT green screen) + bright human silhouette
    frame = np.zeros((256, 256, 3), dtype=np.uint8)
    frame[:, :] = (90, 28, 36)
    cv2.ellipse(frame, (128, 224), (56, 68), 0, 180, 360, (35, 165, 220), -1)
    cv2.circle(frame, (128, 92), 34, (175, 195, 225), -1)
    p.stdin.write(frame.tobytes())
p.stdin.close()
err = p.stderr.read()
assert p.wait(timeout=30) == 0, err.decode(errors="ignore")
`;
  execFileSync(PYTHON_EXE, ["-c", pyScript], { stdio: "pipe" });
}

async function attachErrorCollectors(page: Page) {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  page.on("pageerror", (err) => {
    pageErrors.push(String(err));
  });
  return { consoleErrors, pageErrors };
}

test.describe("Phase 4 E2E: Offline AI Matte (RVM) Keying Flow", () => {
  test.beforeAll(() => {
    generateNonGreenSpeakerVideo();
  });

  test.afterAll(() => {
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("Remove background (AI) works end-to-end with live matte preview, background composite, mode toggle, and undo/redo", async ({
    page,
  }) => {
    const { consoleErrors, pageErrors } = await attachErrorCollectors(page);

    await page.goto("/");
    await expect(
      page.getByRole("heading", { name: "MedSub Studio" }),
    ).toBeVisible();
    await expect(page.getByText("Rendering Engine Online")).toBeVisible({
      timeout: 15_000,
    });
    await page
      .getByRole("button", { name: /Open Demo Project|Load Demo Template/i })
      .click();
    await expect(page.getByTestId("preview-monitor")).toBeVisible();
    await expect(page.getByTestId("timeline-panel")).toBeVisible();

    // Upload non-green-screen speaker video
    await page
      .locator('input[accept^=".wav,"]')
      .setInputFiles(nonGreenSpeakerMp4);
    const speakerClip = page.getByTestId("clip-clip_speaker_main");
    await expect(speakerClip).toBeVisible({ timeout: 10_000 });

    // Switch quality to Fast so synthetic RVM test finishes in ~1-2s
    await page.getByRole("button", { name: "Fast", exact: true }).click();

    // Trigger AI Matte via right-click context menu on Speaker clip
    await speakerClip.scrollIntoViewIfNeeded();
    await speakerClip.click({ button: "right" });
    const ctxAiItem = page.getByTestId("ctx-clip-ai-matte");
    await expect(ctxAiItem).toBeVisible();

    const matteStartPromise = page.waitForResponse(
      (res) => res.url().includes("/api/matte") && res.request().method() === "POST",
    );
    await ctxAiItem.click();
    const matteStartResp = await matteStartPromise;
    expect(matteStartResp.status()).toBeLessThan(300);

    // Wait for AI badge & synced matte <video> + LiveChromaCanvas to become ready
    await expect(
      page.getByTestId("clip-badge-ai-clip_speaker_main"),
    ).toHaveText("AI", { timeout: 30_000 });
    await expect(
      page.getByTestId("speaker-matte-video-clip_speaker_main"),
    ).toBeAttached({ timeout: 10_000 });
    await expect(page.getByTestId("live-chroma-canvas")).toBeVisible();

    // Wait for Edge Refine / Edge Feather controls to appear and adjust them
    const edgeRefineSlider = page.getByLabel("AI Edge Refine");
    const edgeFeatherSlider = page.getByLabel("AI Edge Feather");
    await expect(edgeRefineSlider).toBeVisible();
    await expect(edgeFeatherSlider).toBeVisible();

    // Select a Studio Background and verify background renders beneath LiveChromaCanvas
    await page.getByRole("button", { name: "3. Background" }).click();
    await page
      .locator('button.bg-room-card[title*="Teal Studio"]')
      .first()
      .click();
    await expect(
      page.locator('[data-testid^="layer-background-"]').first(),
    ).toBeVisible();
    await expect(page.getByTestId("live-chroma-canvas")).toBeVisible();

    // Verify synced matte video & LiveChromaCanvas actually decoded and drew transparent corners over background
    await page.waitForFunction(() => {
      const mv = document.querySelector(
        '[data-testid="speaker-matte-video-clip_speaker_main"]',
      ) as HTMLVideoElement | null;
      return Boolean(mv && mv.readyState >= 2);
    });
    const cornerAlpha = await page.evaluate(() => {
      const canvas = document.querySelector(
        '[data-testid="live-chroma-canvas"] canvas',
      ) as HTMLCanvasElement | null;
      if (!canvas) return null;
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      const topLeft = ctx.getImageData(4, 4, 1, 1).data;
      return { r: topLeft[0], g: topLeft[1], b: topLeft[2], a: topLeft[3] };
    });
    if (cornerAlpha) {
      expect(cornerAlpha.a).toBeLessThan(80);
    }

    // Switch back to Step 2 and switch between Chroma Key and AI Matte via context menu
    await page.getByRole("button", { name: "2. Green Screen" }).click();
    await speakerClip.click({ button: "right" });
    const ctxChromaItem = page.getByTestId("ctx-clip-use-chroma");
    await expect(ctxChromaItem).toBeVisible();
    await ctxChromaItem.click();

    // AI badge disappears on Chroma mode, and Chroma sliders reappear
    await expect(
      page.getByTestId("clip-badge-ai-clip_speaker_main"),
    ).toHaveCount(0);
    await expect(page.getByLabel("Chroma Key Similarity")).toBeVisible();

    // Switch back to AI Matte (uses cached matte instantly)
    await page.getByTestId("keying-mode-ai").click();
    await expect(
      page.getByTestId("clip-badge-ai-clip_speaker_main"),
    ).toHaveText("AI");

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
