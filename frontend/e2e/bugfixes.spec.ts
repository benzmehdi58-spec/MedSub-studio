import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'
import { expect, test, type Locator, type Page } from '@playwright/test'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const FRONTEND_DIR = path.resolve(__dirname, '..')
const BACKEND_DIR = path.resolve(FRONTEND_DIR, '../backend')
const BACKGROUNDS_DIR = path.join(BACKEND_DIR, 'assets', 'backgrounds')
const PYTHON_EXE =
  process.platform === 'win32'
    ? path.join(BACKEND_DIR, '.venv', 'Scripts', 'python.exe')
    : path.join(BACKEND_DIR, '.venv', 'bin', 'python')

interface GeneratedAssets {
  tmpDir: string
  speakerMp4: string
  vividBgPng: string
  motionBgMp4: string
}

let assets: GeneratedAssets
const uploadedBgFilenames: string[] = []

function generateBugfixAssets(): GeneratedAssets {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'medsub_pw_bugfixes_'))
  const speakerMp4 = path.join(tmpDir, 'speaker_greenscreen.mp4')
  const vividBgPng = path.join(tmpDir, 'custom_vivid_bg.png')
  const motionBgMp4 = path.join(tmpDir, 'custom_motion_bg.mp4')

  const pyScript = `
import subprocess, wave
from pathlib import Path
import cv2
import imageio_ffmpeg
import numpy as np

ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
tmp = Path(r"""${tmpDir}""")

# 1. Vivid orange/magenta PNG custom background (640x360)
png = np.zeros((360, 640, 3), dtype=np.uint8)
png[:, :] = (45, 145, 250)  # orange
cv2.rectangle(png, (0, 0), (320, 180), (225, 70, 215), -1)  # magenta block
cv2.circle(png, (480, 180), 90, (240, 220, 40), -1)
assert cv2.imwrite(str(tmp / "custom_vivid_bg.png"), png)

# 2. Motion MP4 custom background (640x360, 30fps, 2.0s)
motion_cmd = [
    ffmpeg, "-hide_banner", "-loglevel", "error", "-y",
    "-f", "rawvideo", "-vcodec", "rawvideo", "-pix_fmt", "bgr24",
    "-s", "640x360", "-r", "30", "-i", "-",
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
    "-movflags", "+faststart", str(tmp / "custom_motion_bg.mp4")
]
p = subprocess.Popen(motion_cmd, stdin=subprocess.PIPE, stderr=subprocess.PIPE)
for i in range(60):
    frame = np.zeros((360, 640, 3), dtype=np.uint8)
    frame[:, :] = (110, 35, 20)
    x = int((i / 59.0) * 480)
    cv2.rectangle(frame, (x, 90), (x + 160, 270), (245, 220, 40), -1)
    p.stdin.write(frame.tobytes())
p.stdin.close()
err = p.stderr.read()
assert p.wait(timeout=30) == 0, err.decode(errors="ignore")

# 3. Synthetic 3.0s 30fps green-screen speaker MP4 (360x640) with 440Hz WAV audio
wav_path = tmp / "voice_tone.wav"
sr = 16000
n = int(3.0 * sr)
t = np.arange(n, dtype=np.float32) / sr
pcm = np.clip(np.round(0.25 * 32767 * np.sin(2 * np.pi * 440 * t)), -32768, 32767).astype("<i2")
with wave.open(str(wav_path), "wb") as wf:
    wf.setnchannels(1)
    wf.setsampwidth(2)
    wf.setframerate(sr)
    wf.writeframes(pcm.tobytes())

spk_cmd = [
    ffmpeg, "-hide_banner", "-loglevel", "error", "-y",
    "-f", "rawvideo", "-vcodec", "rawvideo", "-pix_fmt", "bgr24",
    "-s", "360x640", "-r", "30", "-i", "-",
    "-i", str(wav_path),
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "128k", "-shortest", "-movflags", "+faststart",
    str(tmp / "speaker_greenscreen.mp4")
]
p2 = subprocess.Popen(spk_cmd, stdin=subprocess.PIPE, stderr=subprocess.PIPE)
for _ in range(90):
    frame = np.empty((640, 360, 3), dtype=np.uint8)
    frame[:, :] = (0, 255, 0)
    cv2.rectangle(frame, (120, 320), (240, 640), (45, 80, 210), -1)
    cv2.circle(frame, (180, 360), 42, (185, 205, 230), -1)
    p2.stdin.write(frame.tobytes())
p2.stdin.close()
err2 = p2.stderr.read()
assert p2.wait(timeout=30) == 0, err2.decode(errors="ignore")
`
  execFileSync(PYTHON_EXE, ['-c', pyScript], { stdio: 'pipe' })
  return { tmpDir, speakerMp4, vividBgPng, motionBgMp4 }
}

async function attachErrorCollectors(page: Page) {
  const consoleErrors: string[] = []
  const pageErrors: string[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })
  page.on('pageerror', (err) => {
    pageErrors.push(String(err))
  })
  page.on('response', (res) => {
    if (res.status() >= 400) {
      console.log(`[HTTP_ERR] ${res.status()} ${res.url()}`)
    }
  })
  return { consoleErrors, pageErrors }
}

async function enterStudioDemo(page: Page) {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'MedSub Studio' })).toBeVisible()
  await expect(page.getByText('Rendering Engine Online')).toBeVisible({ timeout: 15_000 })
  await page.getByRole('button', { name: /Open Demo Project|Load Demo Template/i }).click()
  await expect(page.getByTestId('sequence-tab-bar')).toBeVisible()
  await expect(page.getByTestId('preview-monitor')).toBeVisible()
  await expect(page.getByTestId('timeline-panel')).toBeVisible()
}

async function uploadSpeakerVideo(page: Page, mp4Path: string) {
  await page.locator('input[accept^=".wav,"]').setInputFiles(mp4Path)
  await expect(page.getByTestId('clip-clip_speaker_main')).toBeVisible({ timeout: 10_000 })
  await expect(page.getByTestId('clip-clip_voice_main')).toBeVisible({ timeout: 10_000 })
}

async function dragClipBodyBy(page: Page, locator: Locator, dx: number, dy: number, steps = 12) {
  await locator.scrollIntoViewIfNeeded()
  const box = await locator.boundingBox()
  if (!box) throw new Error('Expected non-null boundingBox for clip drag target')
  // Target the visible left-body region of wide clips (avoiding trim handles & offscreen/inspector overlap)
  const sx = box.x + Math.max(12, Math.min(36, box.width * 0.4))
  const sy = box.y + box.height * 0.5
  await page.mouse.move(sx, sy)
  await page.mouse.down()
  await page.mouse.move(sx + dx, sy + dy, { steps })
  await page.mouse.up()
}

test.describe('Regression Suite: BUG 1, BUG 2, and BUG 3 Real Browser Verification', () => {
  test.beforeAll(() => {
    assets = generateBugfixAssets()
  })

  test.afterAll(() => {
    if (assets?.tmpDir) {
      fs.rmSync(assets.tmpDir, { recursive: true, force: true })
    }
    for (const fname of uploadedBgFilenames) {
      try {
        const mainPath = path.join(BACKGROUNDS_DIR, fname)
        if (fs.existsSync(mainPath)) fs.unlinkSync(mainPath)
        const stem = path.parse(fname).name
        const posterPath = path.join(BACKGROUNDS_DIR, `${stem}_poster.jpg`)
        if (fs.existsSync(posterPath)) fs.unlinkSync(posterPath)
      } catch {
        // Ignore cleanup lock
      }
    }
  })

  test('BUG 1 E2E: Image + Video V2 Backgrounds remain visible beneath keyed speaker across rooms, uploads, transparent mode, fit/fill/transforms, and 9:16<->16:9', async ({ page }) => {
    const { consoleErrors, pageErrors } = await attachErrorCollectors(page)
    await enterStudioDemo(page)
    await uploadSpeakerVideo(page, assets.speakerMp4)

    // 1. Select built-in room background (room_teal_slats) -> enables composite & renders <img> V2 beneath LiveChromaCanvas
    await page.getByRole('button', { name: '3. Background' }).click()
    await page.locator('button.bg-room-card[title*="Teal Studio"]').first().click()

    const chromaCanvas = page.getByTestId('live-chroma-canvas')
    const bgLayer = page.locator('[data-testid^="layer-background-"]').first()
    await expect(chromaCanvas).toBeVisible()
    await expect(bgLayer).toBeVisible()

    const bgImg = bgLayer.locator('img')
    await expect(bgImg).toHaveCount(1)
    await expect(bgLayer.locator('video')).toHaveCount(0)
    await page.waitForFunction(() => {
      const img = document.querySelector('[data-testid^="layer-background-"] img') as HTMLImageElement | null
      return Boolean(img && img.complete && img.naturalWidth > 0)
    })

    const initialZ = await page.evaluate(() => {
      const bg = document.querySelector('[data-testid^="layer-background-"]') as HTMLElement
      const ch = document.querySelector('[data-testid="live-chroma-canvas"]') as HTMLElement
      return {
        bgZ: Number(getComputedStyle(bg).zIndex || '0'),
        chromaZ: Number(getComputedStyle(ch).zIndex || '0'),
      }
    })
    expect(initialZ.chromaZ).toBeGreaterThan(initialZ.bgZ)

    // 2. Upload custom bright .png background -> verify real <img> updates & stays visible even when Subtitle Studio BG = transparent
    await page.getByRole('button', { name: /Upload Image\/Video/i }).click()
    const bgUploadInput = page.locator('.bg-upload-dropzone input[type="file"]')
    const pngUploadPromise = page.waitForResponse(
      (res) => res.url().includes('/api/backgrounds/upload') && res.status() === 200,
    )
    await bgUploadInput.setInputFiles(assets.vividBgPng)
    const pngResp = await pngUploadPromise
    const pngData = await pngResp.json()
    const uploadedPngId: string = pngData?.item?.id ?? ''
    if (uploadedPngId.startsWith('file:')) {
      uploadedBgFilenames.push(uploadedPngId.slice(5))
    }
    expect(pngData?.item?.media_type).toBe('image')

    await expect(bgImg).toHaveCount(1)
    await expect(bgImg).toHaveAttribute('src', /custom_vivid_bg/)
    await page.waitForFunction(() => {
      const img = document.querySelector('[data-testid^="layer-background-"] img') as HTMLImageElement | null
      return Boolean(img && img.complete && img.naturalWidth > 0)
    })

    // Switch Subtitle Studio export BG to "transparent" and verify V2 background + speaker stay visible
    await page.locator('.inspector-export').click()
    await page.getByRole('button', { name: /Transparent \(\.mov\)/i }).click()
    await page.getByRole('button', { name: 'Close dialog' }).click()

    await expect(bgLayer).toBeVisible()
    await expect(bgImg).toBeVisible()
    await expect(chromaCanvas).toBeVisible()

    // 3. Upload custom .mp4 video background -> verify <video> renders actual .mp4 (NOT *_poster.jpg) with readyState >= 1
    await page.getByRole('button', { name: '3. Background' }).click()
    await page.getByRole('button', { name: /Upload Image\/Video/i }).click()
    const mp4UploadPromise = page.waitForResponse(
      (res) => res.url().includes('/api/backgrounds/upload') && res.status() === 200,
    )
    await page.locator('.bg-upload-dropzone input[type="file"]').setInputFiles(assets.motionBgMp4)
    const mp4Resp = await mp4UploadPromise
    const mp4Data = await mp4Resp.json()
    const uploadedMp4Id: string = mp4Data?.item?.id ?? ''
    if (uploadedMp4Id.startsWith('file:')) {
      uploadedBgFilenames.push(uploadedMp4Id.slice(5))
    }
    expect(mp4Data?.item?.media_type).toBe('video')

    const bgVideo = bgLayer.locator('video')
    await expect(bgVideo).toHaveCount(1)
    await expect(bgLayer.locator('img')).toHaveCount(0)
    const videoSrc = (await bgVideo.getAttribute('src')) || ''
    expect(videoSrc).toMatch(/\.mp4(\?|$)/i)
    expect(videoSrc).not.toMatch(/_poster\.jpg/i)
    await page.waitForFunction(() => {
      const v = document.querySelector('[data-testid^="layer-background-"] video') as HTMLVideoElement | null
      return Boolean(v && v.readyState >= 1 && v.videoWidth > 0)
    })

    // 4. Test Fit, Fill, and Background Transform controls while LiveChromaCanvas remains above background
    await page.getByRole('button', { name: '4. Customize BG' }).click()
    await page.getByRole('button', { name: /Fit, Crop & Transform/i }).click()

    await page.getByRole('button', { name: 'Fit (Color Pad)' }).click()
    await expect(bgLayer).toHaveAttribute('data-fit-mode', 'fit')
    await expect(page.locator('[data-testid^="bg-fit-matte-"]').first()).toBeVisible()
    const fitTransform = await bgLayer.evaluate((el) => el.style.transform)

    await page.getByRole('button', { name: 'Fill (Cover)' }).click()
    await expect(bgLayer).toHaveAttribute('data-fit-mode', 'fill')
    const fillTransform = await bgLayer.evaluate((el) => el.style.transform)
    expect(fillTransform).not.toBe(fitTransform)

    await page.getByLabel('Background Scale').fill('136')
    await page.getByLabel('Background Position X').fill('18')
    await page.waitForTimeout(100)
    const transformedStyle = await bgLayer.evaluate((el) => ({
      transform: el.style.transform,
      width: el.style.width,
    }))
    expect(transformedStyle.transform).not.toBe(fillTransform)

    const layerOrder = await page.evaluate(() => {
      const bg = document.querySelector('[data-testid^="layer-background-"]') as HTMLElement
      const ch = document.querySelector('[data-testid="live-chroma-canvas"]') as HTMLElement
      return {
        bgZ: Number(getComputedStyle(bg).zIndex || '0'),
        chromaZ: Number(getComputedStyle(ch).zIndex || '0'),
      }
    })
    expect(layerOrder.chromaZ).toBeGreaterThan(layerOrder.bgZ)

    // 5. Switch sequence aspect ratio 9:16 -> 16:9 -> 9:16 while composited layers stay intact
    const aspectBtn = page.locator('[title*="Switch Sequence Aspect Ratio"]')
    await aspectBtn.click()
    await expect(page.getByTestId('sequence-canvas')).toHaveAttribute('data-aspect-ratio', '16:9')
    await expect(page.getByTestId('sequence-canvas')).toHaveAttribute('data-seq-width', '1920')
    await expect(page.getByTestId('sequence-canvas')).toHaveAttribute('data-seq-height', '1080')
    await expect(bgLayer).toBeVisible()
    await expect(chromaCanvas).toBeVisible()

    // 16:9 -> 1:1 -> 9:16
    await aspectBtn.click()
    await aspectBtn.click()
    await expect(page.getByTestId('sequence-canvas')).toHaveAttribute('data-aspect-ratio', '9:16')
    await expect(page.getByTestId('sequence-canvas')).toHaveAttribute('data-seq-width', '1080')
    await expect(page.getByTestId('sequence-canvas')).toHaveAttribute('data-seq-height', '1920')

    expect(consoleErrors, `Console errors: ${consoleErrors.join(' | ')}`).toEqual([])
    expect(pageErrors, `Page errors: ${pageErrors.join(' | ')}`).toEqual([])
  })

  test('BUG 2 E2E: Continuous cursor-centered workspace wheel zoom preserves layer geometry & clamps [0.02, 4.0]', async ({ page }) => {
    const { consoleErrors, pageErrors } = await attachErrorCollectors(page)
    await enterStudioDemo(page)
    await page.getByRole('button', { name: /\+ BG Clip \(V2\)/i }).click()
    await page.getByRole('button', { name: '3. Background' }).click()
    await page.locator('button.bg-room-card[title*="Teal Studio"]').first().click()

    const stage = page.getByTestId('preview-stage')
    const viewport = page.getByTestId('sequence-viewport')
    const canvas = page.getByTestId('sequence-canvas')
    const zoomSelect = page.getByTestId('preview-zoom-select')
    const bgLayer = page.locator('[data-testid^="layer-background-"]').first()

    await expect(viewport).toHaveAttribute('data-zoom-mode', 'fit')
    await expect(bgLayer).toBeVisible({ timeout: 5000 })
    const seqWidthBefore = await canvas.getAttribute('data-seq-width')
    const seqHeightBefore = await canvas.getAttribute('data-seq-height')
    const bgTransformBefore = await bgLayer.evaluate((el) => ({
      transform: el.style.transform,
      width: el.style.width,
      height: el.style.height,
    }))

    const stageBox = (await stage.boundingBox())!
    const canvasBefore = (await canvas.boundingBox())!
    const initialScale = Number(await viewport.getAttribute('data-zoom-scale'))
    const cursorX = canvasBefore.x + canvasBefore.width * 0.72
    const cursorY = canvasBefore.y + canvasBefore.height * 0.28
    const normXBefore = (cursorX - canvasBefore.x) / canvasBefore.width
    const normYBefore = (cursorY - canvasBefore.y) / canvasBefore.height

    await page.mouse.move(cursorX, cursorY)
    await page.mouse.wheel(0, -240)
    await page.mouse.wheel(0, -220)
    await page.waitForTimeout(80)

    const zoomedScale = Number(await viewport.getAttribute('data-zoom-scale'))
    expect(zoomedScale).toBeGreaterThan(initialScale * 1.5)
    expect(zoomedScale).not.toBe(0.25)
    expect(zoomedScale).not.toBe(0.5)
    expect(zoomedScale).not.toBe(1.0)
    await expect(zoomSelect).toHaveValue('__custom__')
    const selectedOptionText = await zoomSelect.locator('option:checked').textContent()
    expect(selectedOptionText?.trim()).toMatch(/^\d+%$/)

    // Cursor-centered invariant: world point beneath mouse remains pinned under cursor
    const canvasAfterZoomIn = (await canvas.boundingBox())!
    const normXAfterIn = (cursorX - canvasAfterZoomIn.x) / canvasAfterZoomIn.width
    const normYAfterIn = (cursorY - canvasAfterZoomIn.y) / canvasAfterZoomIn.height
    expect(Math.abs(normXAfterIn - normXBefore)).toBeLessThan(0.015)
    expect(Math.abs(normYAfterIn - normYBefore)).toBeLessThan(0.015)

    // Wheel zoom out slightly -> stays smooth continuous & cursor-centered
    await page.mouse.wheel(0, 120)
    await page.waitForTimeout(60)
    const zoomedOutScale = Number(await viewport.getAttribute('data-zoom-scale'))
    expect(zoomedOutScale).toBeLessThan(zoomedScale)
    expect(zoomedOutScale).toBeGreaterThan(0.02)

    const canvasAfterZoomOut = (await canvas.boundingBox())!
    const normXAfterOut = (cursorX - canvasAfterZoomOut.x) / canvasAfterZoomOut.width
    const normYAfterOut = (cursorY - canvasAfterZoomOut.y) / canvasAfterZoomOut.height
    expect(Math.abs(normXAfterOut - normXBefore)).toBeLessThan(0.015)
    expect(Math.abs(normYAfterOut - normYBefore)).toBeLessThan(0.015)

    // Workspace zoom NEVER mutates sequence resolution or layer transform
    expect(await canvas.getAttribute('data-seq-width')).toBe(seqWidthBefore)
    expect(await canvas.getAttribute('data-seq-height')).toBe(seqHeightBefore)
    const bgTransformAfter = await bgLayer.evaluate((el) => ({
      transform: el.style.transform,
      width: el.style.width,
      height: el.style.height,
    }))
    expect(bgTransformAfter).toEqual(bgTransformBefore)

    // Clamping at min (0.02) and max (4.0)
    await page.mouse.move(stageBox.x + stageBox.width * 0.5, stageBox.y + stageBox.height * 0.5)
    for (let i = 0; i < 6; i++) {
      await page.mouse.wheel(0, 800)
    }
    await expect(viewport).toHaveAttribute('data-zoom-scale', '0.0200')

    for (let i = 0; i < 10; i++) {
      await page.mouse.wheel(0, -800)
    }
    await expect(viewport).toHaveAttribute('data-zoom-scale', '4.0000')

    // Reset button + presets work cleanly
    await page.getByTestId('preview-reset-zoom-btn').click()
    await expect(viewport).toHaveAttribute('data-zoom-mode', 'fit')
    const resetTransform = await viewport.evaluate((el) => el.style.transform)
    expect(resetTransform).toMatch(/translate3d\(0px,\s*0px,\s*0(px)?\)/)

    await zoomSelect.selectOption('100')
    await expect(viewport).toHaveAttribute('data-zoom-mode', '100')
    await zoomSelect.selectOption('fit')
    await expect(viewport).toHaveAttribute('data-zoom-mode', 'fit')

    expect(consoleErrors, `Console errors: ${consoleErrors.join(' | ')}`).toEqual([])
    expect(pageErrors, `Page errors: ${pageErrors.join(' | ')}`).toEqual([])
  })

  test('BUG 3 E2E: Real Video+Audio Unlink -> Independent Move/Trim/Delete (no resurrection) -> Relink -> Undo/Redo', async ({ page }) => {
    const { consoleErrors, pageErrors } = await attachErrorCollectors(page)
    await enterStudioDemo(page)
    await uploadSpeakerVideo(page, assets.speakerMp4)

    const speakerClip = page.getByTestId('clip-clip_speaker_main')
    const voiceClip = page.getByTestId('clip-clip_voice_main')

    // 1. Initially linked: clicking V1 speaker selects both V1 and A1
    await speakerClip.click({ position: { x: 24, y: 16 } })
    await expect(speakerClip).toHaveClass(/selected/)
    await expect(voiceClip).toHaveClass(/selected/)
    await expect(page.getByTestId('clip-badge-linked-clip_speaker_main')).toBeVisible()
    await expect(page.getByTestId('clip-badge-linked-clip_voice_main')).toBeVisible()

    // 2. Unlink via Context Menu -> Drag speakerClip -> ONLY speakerClip moves!
    const spkBoxBefore = (await speakerClip.boundingBox())!
    const vceBoxBefore = (await voiceClip.boundingBox())!

    await speakerClip.click({ button: 'right', position: { x: 24, y: 16 } })
    await expect(page.getByTestId('timeline-context-menu')).toBeVisible()
    await expect(page.getByTestId('ctx-clip-link')).toContainText('Unlink')
    await page.getByTestId('ctx-clip-link').click()

    await expect(page.getByTestId('clip-badge-linked-clip_speaker_main')).toHaveCount(0)
    await expect(page.getByTestId('clip-badge-linked-clip_voice_main')).toHaveCount(0)

    await dragClipBodyBy(page, speakerClip, 45, 0, 12)
    const spkMovedStart = Number(await speakerClip.getAttribute('data-start-frame'))
    const vceAfterSpkMoveStart = Number(await voiceClip.getAttribute('data-start-frame'))
    const spkBoxAfterMove = (await speakerClip.boundingBox())!
    const vceBoxAfterSpkMove = (await voiceClip.boundingBox())!

    expect(spkMovedStart).toBeGreaterThan(0)
    expect(vceAfterSpkMoveStart).toBe(0)
    expect(spkBoxAfterMove.x).toBeGreaterThan(spkBoxBefore.x + 20)
    expect(Math.abs(vceBoxAfterSpkMove.x - vceBoxBefore.x)).toBeLessThan(2)

    // 3. Plain-click voiceClip -> ONLY voiceClip selected; drag TRIM_END handle -> ONLY voiceClip trims!
    await voiceClip.click({ position: { x: 24, y: 16 } })
    await expect(voiceClip).toHaveClass(/selected/)
    await expect(speakerClip).not.toHaveClass(/selected/)

    const spkEndBeforeTrim = Number(await speakerClip.getAttribute('data-end-frame'))
    const vceEndBeforeTrim = Number(await voiceClip.getAttribute('data-end-frame'))
    const trimEndHandle = page.getByTestId('clip-trim-end-clip_voice_main')
    await trimEndHandle.scrollIntoViewIfNeeded()
    const thBox = (await trimEndHandle.boundingBox())!
    await page.mouse.move(thBox.x + thBox.width * 0.5, thBox.y + thBox.height * 0.5)
    await page.mouse.down()
    await page.mouse.move(thBox.x + thBox.width * 0.5 - 45, thBox.y + thBox.height * 0.5, { steps: 10 })
    await page.mouse.up()

    const vceEndAfterTrim = Number(await voiceClip.getAttribute('data-end-frame'))
    const spkEndAfterTrim = Number(await speakerClip.getAttribute('data-end-frame'))
    expect(vceEndAfterTrim).toBeLessThan(vceEndBeforeTrim)
    expect(spkEndAfterTrim).toBe(spkEndBeforeTrim)

    // 4. Delete unlinked voiceClip & wait 400ms to confirm App.tsx sync does NOT resurrect it
    await voiceClip.click({ position: { x: 24, y: 16 } })
    await page.keyboard.press('Delete')
    await expect(voiceClip).toHaveCount(0)
    await expect(speakerClip).toHaveCount(1)
    await page.waitForTimeout(400)
    await expect(voiceClip).toHaveCount(0)
    await expect(speakerClip).toHaveCount(1)

    // 5. Undo (Ctrl+Z) restores deleted clip_voice_main; Shift-click both & Relink (Ctrl+L)
    await page.keyboard.press('Control+z')
    await expect(voiceClip).toHaveCount(1)
    await page.waitForTimeout(100)

    await speakerClip.click({ position: { x: 24, y: 16 } })
    await voiceClip.click({ position: { x: 24, y: 16 }, modifiers: ['Shift'] })
    await expect(speakerClip).toHaveClass(/selected/)
    await expect(voiceClip).toHaveClass(/selected/)

    await page.keyboard.press('Control+l')
    await expect(page.getByTestId('clip-badge-linked-clip_speaker_main')).toBeVisible()
    await expect(page.getByTestId('clip-badge-linked-clip_voice_main')).toBeVisible()

    // 6. Drag relinked speakerClip -> BOTH clips move together preserving their offset; Undo/Redo restores cleanly
    const spkStartPreRelinkDrag = Number(await speakerClip.getAttribute('data-start-frame'))
    const vceStartPreRelinkDrag = Number(await voiceClip.getAttribute('data-start-frame'))
    const offsetFrames = spkStartPreRelinkDrag - vceStartPreRelinkDrag

    await dragClipBodyBy(page, speakerClip, 42, 0, 12)
    const spkStartPostRelinkDrag = Number(await speakerClip.getAttribute('data-start-frame'))
    const vceStartPostRelinkDrag = Number(await voiceClip.getAttribute('data-start-frame'))

    expect(spkStartPostRelinkDrag).toBeGreaterThan(spkStartPreRelinkDrag)
    expect(vceStartPostRelinkDrag).toBeGreaterThan(vceStartPreRelinkDrag)
    expect(spkStartPostRelinkDrag - vceStartPostRelinkDrag).toBe(offsetFrames)

    await page.keyboard.press('Control+z')
    await expect(speakerClip).toHaveAttribute('data-start-frame', String(spkStartPreRelinkDrag))
    await expect(voiceClip).toHaveAttribute('data-start-frame', String(vceStartPreRelinkDrag))

    await page.keyboard.press('Control+Shift+z')
    await expect(speakerClip).toHaveAttribute('data-start-frame', String(spkStartPostRelinkDrag))
    await expect(voiceClip).toHaveAttribute('data-start-frame', String(vceStartPostRelinkDrag))

    expect(consoleErrors, `Console errors: ${consoleErrors.join(' | ')}`).toEqual([])
    expect(pageErrors, `Page errors: ${pageErrors.join(' | ')}`).toEqual([])
  })
})
