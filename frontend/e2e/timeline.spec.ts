import { expect, test, type Locator, type Page } from '@playwright/test'

function percentile(values: number[], pct: number): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((pct / 100) * sorted.length) - 1))
  return sorted[idx]
}

function buildMinimalStyleConfig() {
  return {
    box: '#111827',
    text: '#FFFFFF',
    active: '#FDE047',
    stroke: '#0B1020',
    width: 4,
    radius: 16,
    padX: 18,
    padY: 8,
    size: 62,
    y: 1420,
    bg: '#090b10',
    wordsPerLine: 3,
    maxLines: 2,
  }
}

function buildEditTestProjectV2() {
  const now = '2026-11-13T18:00:00.000Z'
  const tracks = [
    { id: 'v2', type: 'video', kind: 'background', name: 'Background', height: 48, visible: true, muted: false, solo: false, locked: false, syncLock: true, targeted: false, hidden: false },
    { id: 'v1', type: 'video', kind: 'speaker', name: 'Speaker Video', height: 56, visible: true, muted: false, solo: false, locked: false, syncLock: true, targeted: true, hidden: false },
    { id: 's1', type: 'subtitle', kind: 'subtitle', name: 'Subtitles', height: 46, visible: true, muted: false, solo: false, locked: false, syncLock: true, targeted: true, hidden: false },
    { id: 'a1', type: 'audio', kind: 'voice', name: 'Voice Audio', height: 44, visible: true, muted: false, solo: false, locked: false, syncLock: true, targeted: true, hidden: false },
  ]
  const clips = [
    {
      id: 'v1_clip_1',
      trackId: 'v1',
      name: 'Speaker Clip A',
      startFrame: 0,
      endFrame: 45,
      sourceIn: 0,
      sourceOut: 1.5,
      totalDurationSeconds: 10,
      enabled: true,
      mediaType: 'video',
      speed: 1,
    },
    {
      id: 'v1_clip_2',
      trackId: 'v1',
      name: 'Speaker Clip B',
      startFrame: 90,
      endFrame: 135,
      sourceIn: 0,
      sourceOut: 1.5,
      totalDurationSeconds: 10,
      enabled: true,
      mediaType: 'video',
      speed: 1,
    },
    {
      id: 's1_clip_1',
      trackId: 's1',
      name: 'Cue 1',
      startFrame: 0,
      endFrame: 45,
      sourceIn: 0,
      sourceOut: 1.5,
      totalDurationSeconds: 1.5,
      enabled: true,
      mediaType: 'subtitle',
      speed: 1,
    },
    {
      id: 's1_clip_2',
      trackId: 's1',
      name: 'Cue 2',
      startFrame: 90,
      endFrame: 135,
      sourceIn: 0,
      sourceOut: 1.5,
      totalDurationSeconds: 1.5,
      enabled: true,
      mediaType: 'subtitle',
      speed: 1,
    },
  ]

  return {
    schemaVersion: 2 as const,
    id: 'e2e_edit_proj',
    name: 'E2E Edit Sequence',
    preset: '9:16' as const,
    createdAt: now,
    updatedAt: now,
    fps: 30,
    activeSequenceId: 'seq_default',
    sequences: [
      {
        id: 'seq_default',
        name: 'Master 9:16',
        config: {
          id: 'seq_default',
          name: 'Master 9:16',
          aspectRatio: '9:16' as const,
          width: 1080,
          height: 1920,
          fps: 30,
          sampleRate: 48000,
          timecodeDropFrame: false,
          totalDurationFrames: 240,
        },
        tracks,
        clips,
        markers: [],
      },
    ],
    cues: [
      { index: 0, start: 0, end: 1.5, text: 'E2E CLIP ONE', words: [{ word: 'E2E', start: 0, end: 0.7 }, { word: 'ONE', start: 0.7, end: 1.5 }] },
      { index: 1, start: 3, end: 4.5, text: 'E2E CLIP TWO', words: [{ word: 'E2E', start: 3, end: 3.7 }, { word: 'TWO', start: 3.7, end: 4.5 }] },
    ],
    style: buildMinimalStyleConfig(),
    font: 'Cairo',
  }
}

function buildStressProjectV2(trackCount = 10, totalClips = 300) {
  const now = '2026-11-13T18:00:00.000Z'
  const trackDefs = [
    { id: 'v2', type: 'video', kind: 'background', name: 'Background V2', height: 42 },
    { id: 'v1', type: 'video', kind: 'speaker', name: 'Speaker V1', height: 46 },
    { id: 'v3', type: 'video', kind: 'overlay', name: 'Overlay V3', height: 38 },
    { id: 'v4', type: 'video', kind: 'broll', name: 'B-Roll V4', height: 38 },
    { id: 'v5', type: 'video', kind: 'motion', name: 'Motion V5', height: 38 },
    { id: 's1', type: 'subtitle', kind: 'subtitle', name: 'Subtitles S1', height: 42 },
    { id: 'a1', type: 'audio', kind: 'voice', name: 'Voice A1', height: 40 },
    { id: 'a2', type: 'audio', kind: 'music', name: 'Music A2', height: 36 },
    { id: 'a3', type: 'audio', kind: 'sfx', name: 'SFX A3', height: 34 },
    { id: 'a4', type: 'audio', kind: 'sfx', name: 'Ambience A4', height: 34 },
  ].slice(0, trackCount)

  const tracks = trackDefs.map((t) => ({
    ...t,
    visible: true,
    muted: false,
    solo: false,
    locked: false,
    syncLock: true,
    targeted: t.id === 'v1' || t.id === 's1' || t.id === 'a1',
    hidden: false,
  }))

  const clipsPerTrack = Math.floor(totalClips / tracks.length)
  const clips: any[] = []
  let maxEnd = 0
  for (let ti = 0; ti < tracks.length; ti++) {
    const tr = tracks[ti]
    const mediaType =
      tr.type === 'audio' ? 'audio' : tr.type === 'subtitle' ? 'subtitle' : 'video'
    for (let ci = 0; ci < clipsPerTrack; ci++) {
      const startFrame = ci * 75
      const endFrame = startFrame + 60
      maxEnd = Math.max(maxEnd, endFrame)
      clips.push({
        id: `stress_${tr.id}_${ci}`,
        trackId: tr.id,
        name: `${tr.id.toUpperCase()} #${ci + 1}`,
        startFrame,
        endFrame,
        sourceIn: 0,
        sourceOut: 2,
        totalDurationSeconds: 10,
        enabled: true,
        mediaType,
        speed: 1,
      })
    }
  }

  return {
    schemaVersion: 2 as const,
    id: 'e2e_stress_300',
    name: 'Stress 10 Tracks 300 Clips',
    preset: '9:16' as const,
    createdAt: now,
    updatedAt: now,
    fps: 30,
    activeSequenceId: 'seq_default',
    sequences: [
      {
        id: 'seq_default',
        name: 'Stress 10x300',
        config: {
          id: 'seq_default',
          name: 'Stress 10x300',
          aspectRatio: '9:16' as const,
          width: 1080,
          height: 1920,
          fps: 30,
          sampleRate: 48000,
          timecodeDropFrame: false,
          totalDurationFrames: maxEnd + 60,
        },
        tracks,
        clips,
        markers: [],
      },
    ],
    cues: [
      { index: 0, start: 0, end: 2, text: 'STRESS BENCHMARK', words: [{ word: 'STRESS', start: 0, end: 1 }, { word: 'BENCHMARK', start: 1, end: 2 }] },
    ],
    style: buildMinimalStyleConfig(),
    font: 'Cairo',
  }
}

function buildValidWavBuffer(durationSec = 4.0, sampleRate = 16000): Buffer {
  const numSamples = Math.floor(durationSec * sampleRate)
  const dataSize = numSamples * 2
  const buf = Buffer.alloc(44 + dataSize)
  buf.write('RIFF', 0)
  buf.writeUInt32LE(36 + dataSize, 4)
  buf.write('WAVE', 8)
  buf.write('fmt ', 12)
  buf.writeUInt32LE(16, 16) // PCM fmt chunk size
  buf.writeUInt16LE(1, 20) // PCM
  buf.writeUInt16LE(1, 22) // mono
  buf.writeUInt32LE(sampleRate, 24)
  buf.writeUInt32LE(sampleRate * 2, 28) // byte rate
  buf.writeUInt16LE(2, 32) // block align
  buf.writeUInt16LE(16, 34) // bits per sample
  buf.write('data', 36)
  buf.writeUInt32LE(dataSize, 40)
  for (let i = 0; i < numSamples; i++) {
    const sample = Math.round(0.25 * 32767 * Math.sin((2 * Math.PI * 220 * i) / sampleRate))
    buf.writeInt16LE(sample, 44 + i * 2)
  }
  return buf
}

async function attachErrorCollectors(page: Page) {
  const consoleErrors: string[] = []
  const pageErrors: string[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text())
    }
  })
  page.on('pageerror', (err) => {
    pageErrors.push(String(err))
  })
  return { consoleErrors, pageErrors }
}

async function dragCenterBy(page: Page, locator: Locator, dx: number, dy: number, steps = 15, hold = false) {
  const box = await locator.boundingBox()
  if (!box) throw new Error('Element has no boundingBox for drag')
  const startX = box.x + box.width * 0.5
  const startY = box.y + box.height * 0.5
  await page.mouse.move(startX, startY)
  await page.mouse.down()
  await page.mouse.move(startX + dx, startY + dy, { steps })
  if (!hold) {
    await page.mouse.up()
  }
}

test.describe('TASK-M6-07: MedSub Studio NLE E2E & §9.1 Performance Benchmarks', () => {
  test('WelcomeScreen -> Studio, Sequence tabs, Tracks, ContextMenu, Preview zoom/Hand, and fallback toggle', async ({ page }) => {
    const { consoleErrors, pageErrors } = await attachErrorCollectors(page)
    await page.goto('/')

    await expect(page.getByRole('heading', { name: 'MedSub Studio' })).toBeVisible()
    await expect(page.getByText('Rendering Engine Online')).toBeVisible({ timeout: 15_000 })

    // Open built-in Demo Project from WelcomeScreen
    const demoBtn = page.getByRole('button', { name: /Open Demo Project|Load Demo Template/i })
    await demoBtn.click()

    await expect(page.getByTestId('sequence-tab-bar')).toBeVisible()
    await expect(page.getByTestId('preview-monitor')).toBeVisible()
    await expect(page.getByTestId('timeline-panel')).toBeVisible()

    // Fallback export toggle MUST be unchecked by default (§6.6)
    await expect(page.getByTestId('client-export-fallback-toggle')).not.toBeChecked()

    // Preview zoom presets: Fit -> 100% -> 50% -> 25% -> Fit
    const zoomSelect = page.getByTestId('preview-zoom-select')
    const viewport = page.getByTestId('sequence-viewport')
    await zoomSelect.selectOption('100')
    await expect(viewport).toHaveAttribute('data-zoom-mode', '100')
    const box100 = await viewport.boundingBox()
    await zoomSelect.selectOption('50')
    await expect(viewport).toHaveAttribute('data-zoom-mode', '50')
    await zoomSelect.selectOption('25')
    await expect(viewport).toHaveAttribute('data-zoom-mode', '25')
    const box25 = await viewport.boundingBox()
    expect(box100!.width).toBeGreaterThan(box25!.width * 2)
    await zoomSelect.selectOption('fit')
    await expect(viewport).toHaveAttribute('data-zoom-mode', 'fit')

    // Hand tool pan across PreviewStage
    await zoomSelect.selectOption('100')
    await page.getByTestId('preview-hand-tool-btn').click()
    await dragCenterBy(page, page.getByTestId('preview-stage'), 55, 35, 10)
    const transformStr = await viewport.evaluate((el) => el.style.transform)
    expect(transformStr).not.toBe('translate3d(0px, 0px, 0)')
    expect(transformStr).toMatch(/translate3d\(55px,\s*35px,\s*0(px)?\)/)
    await zoomSelect.selectOption('fit')

    // SequenceTabBar: create 16:9 sequence -> verify 1920x1080 & switch back to default 9:16
    await page.getByTestId('seq-tab-add').click()
    await expect(page.getByTestId('seq-tab-add-menu')).toBeVisible()
    await page.getByTestId('seq-preset-16-9').click()

    await expect(page.getByTestId('sequence-canvas')).toHaveAttribute('data-aspect-ratio', '16:9')
    await expect(page.getByTestId('sequence-canvas')).toHaveAttribute('data-seq-width', '1920')
    await expect(page.getByTestId('sequence-canvas')).toHaveAttribute('data-seq-height', '1080')
    await expect(page.getByTestId('preview-aspect-badge')).toContainText('16:9 1920×1080')
    await expect(page.locator('[data-testid^="seq-tab-badge-"]', { hasText: '16:9 30fps' })).toBeVisible()

    // Switch back to default 9:16 sequence
    await page.getByTestId('seq-tab-seq_default').click()
    await expect(page.getByTestId('sequence-canvas')).toHaveAttribute('data-aspect-ratio', '9:16')
    await expect(page.getByTestId('sequence-canvas')).toHaveAttribute('data-seq-width', '1080')
    await expect(page.getByTestId('sequence-canvas')).toHaveAttribute('data-seq-height', '1920')

    // Track header toggles + Add Video/Audio tracks + ContextMenu
    const trackLockLoc = page.locator('[data-testid^="track-lock-"]')
    const initialTracks = await trackLockLoc.count()
    await page.getByTestId('add-video-track-btn').click()
    await page.getByTestId('add-audio-track-btn').click()
    await expect(trackLockLoc).toHaveCount(initialTracks + 2)

    await page.getByTestId('track-lock-v1').click()
    await expect(page.getByTestId('track-lock-v1')).toHaveAttribute('aria-pressed', 'true')
    await page.getByTestId('track-lock-v1').click()
    await expect(page.getByTestId('track-lock-v1')).toHaveAttribute('aria-pressed', 'false')

    await page.getByTestId('track-hide-v1').click()
    await expect(page.getByTestId('track-hide-v1')).toHaveAttribute('aria-pressed', 'true')
    await page.getByTestId('track-hide-v1').click()

    await page.getByTestId('track-mute-a1').click()
    await expect(page.getByTestId('track-mute-a1')).toHaveAttribute('aria-pressed', 'true')
    await page.getByTestId('track-mute-a1').click()

    await page.getByTestId('track-solo-a1').click()
    await expect(page.getByTestId('track-solo-a1')).toHaveAttribute('aria-pressed', 'true')
    await page.getByTestId('track-solo-a1').click()

    await page.getByTestId('track-synclock-v1').click()
    await expect(page.getByTestId('track-synclock-v1')).toHaveAttribute('aria-pressed', 'false')
    await page.getByTestId('track-synclock-v1').click()

    // Right-click empty visible area of track lane -> ContextMenu -> add video track
    const upperBox = await page.getByTestId('timeline-upper-lanes').boundingBox()
    const rowBox = await page.getByTestId('track-row-v2').boundingBox()
    await page.mouse.click(upperBox!.x + upperBox!.width - 40, rowBox!.y + rowBox!.height * 0.5, { button: 'right' })
    await expect(page.getByTestId('timeline-context-menu')).toBeVisible()
    await expect(page.getByTestId('ctx-add-video-track')).toBeVisible()
    await page.getByTestId('ctx-add-video-track').click()
    await expect(trackLockLoc).toHaveCount(initialTracks + 3)

    expect(consoleErrors, `Console errors: ${consoleErrors.join(' | ')}`).toEqual([])
    expect(pageErrors, `Page errors: ${pageErrors.join(' | ')}`).toEqual([])
  })

  test('Clip Drag + Snap Guide Line + Undo/Redo + Razor (C) + Ripple Delete (Shift+Del) + Timecode + Marker (M)', async ({ page }) => {
    const { consoleErrors, pageErrors } = await attachErrorCollectors(page)
    await page.goto('/')
    await expect(page.getByRole('heading', { name: 'MedSub Studio' })).toBeVisible()

    const proj = buildEditTestProjectV2()
    await page.locator('input[accept=".medsub,.json"]').setInputFiles({
      name: 'e2e_edit.medsub',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(proj)),
    })

    const clip1 = page.getByTestId('clip-v1_clip_1')
    const clip2 = page.getByTestId('clip-v1_clip_2')
    await clip2.scrollIntoViewIfNeeded()
    await expect(clip1).toHaveAttribute('data-start-frame', '0')
    await expect(clip2).toHaveAttribute('data-start-frame', '90')

    // 1. Drag clip_2 left by exact pixel gap onto clip_1.endFrame (frame 45)
    const upperBox = await page.getByTestId('timeline-upper-lanes').boundingBox()
    const clip1Box = await clip1.boundingBox()
    const clip2Box = await clip2.boundingBox()
    const gapPx = clip2Box!.x - (clip1Box!.x + clip1Box!.width)
    const dragStartX = clip2Box!.x + Math.min(28, clip2Box!.width * 0.4)
    expect(dragStartX).toBeLessThan(upperBox!.x + upperBox!.width - 10)
    const dragStartY = clip2Box!.y + clip2Box!.height * 0.5
    await page.mouse.move(dragStartX, dragStartY)
    await page.mouse.down()
    await page.mouse.move(dragStartX - gapPx, dragStartY, { steps: 16 })

    // Magnetic blue snap guide line must appear at snap frame 45 while dragging
    await expect(page.getByTestId('snap-guide-line')).toBeVisible()
    await expect(page.getByTestId('snap-guide-line')).toHaveAttribute('data-snap-frame', '45')
    await page.mouse.up()

    await expect(clip2).toHaveAttribute('data-start-frame', '45')

    // 2. Undo -> restores frame 90; Redo -> moves back to 45; Undo -> cleanly restores 90
    await page.getByTestId('timeline-undo-btn').click()
    await expect(clip2).toHaveAttribute('data-start-frame', '90')
    await page.getByTestId('timeline-redo-btn').click()
    await expect(clip2).toHaveAttribute('data-start-frame', '45')
    await page.getByTestId('timeline-undo-btn').click()
    await expect(clip2).toHaveAttribute('data-start-frame', '90')

    // 3. Razor (C): switch tool -> click middle of v1_clip_1 -> creates two adjacent clips
    const v1ClipsSelector = '[data-testid="track-row-v1"] [data-testid^="clip-v1_"]'
    await expect(page.locator(v1ClipsSelector)).toHaveCount(2)
    await page.keyboard.press('c')
    await expect(page.getByTestId('tool-btn-razor')).toHaveAttribute('aria-pressed', 'true')
    const c1Box = await clip1.boundingBox()
    await page.mouse.click(c1Box!.x + c1Box!.width * 0.5, c1Box!.y + c1Box!.height * 0.5)
    await expect(page.locator(v1ClipsSelector)).toHaveCount(3)

    // Switch back to Select (V)
    await page.keyboard.press('v')
    await expect(page.getByTestId('tool-btn-select')).toHaveAttribute('aria-pressed', 'true')

    // 4. Ripple Delete (Shift+Delete) on first clip slice -> deletes it & shifts remaining v1 + synced s1 clips left
    const firstClip = page.locator(v1ClipsSelector).first()
    const firstEndFrame = Number(await firstClip.getAttribute('data-end-frame'))
    expect(firstEndFrame).toBeGreaterThan(10)
    await firstClip.click()
    await page.keyboard.press('Shift+Delete')
    await expect(page.locator(v1ClipsSelector)).toHaveCount(2)
    await expect(clip2).toHaveAttribute('data-start-frame', String(90 - firstEndFrame))
    await expect(page.getByTestId('clip-s1_clip_2')).toHaveAttribute('data-start-frame', String(90 - firstEndFrame))

    // 5. TimecodeDisplay Jump -> 00:00:02:00 == frame 60 @ 30fps
    await page.getByTestId('timecode-display').click()
    const tcInput = page.getByTestId('timecode-input')
    await expect(tcInput).toBeVisible()
    await tcInput.fill('00:00:02:00')
    await tcInput.press('Enter')
    await expect(page.getByTestId('playhead-line')).toHaveAttribute('data-playhead-frame', '60')

    // 6. Marker (M) at frame 60
    await page.getByTestId('timeline-panel').click({ position: { x: 12, y: 12 } })
    await page.keyboard.press('m')
    const markers = page.locator('[data-testid^="marker-flag-"]')
    await expect(markers).toHaveCount(1)
    await expect(markers.first()).toHaveAttribute('title', /Marker @ 60 \(00:00:02:00\)/)

    expect(consoleErrors, `Console errors: ${consoleErrors.join(' | ')}`).toEqual([])
    expect(pageErrors, `Page errors: ${pageErrors.join(' | ')}`).toEqual([])
  })

  test('§9.1 Stress Benchmark: 10 tracks, 300 clips, 5s CDP trace rAF p95 <= 16.67ms, ZoomNav < 16ms, Heap < 250MB, A/V drift <= 1/fps', async ({ page }) => {
    const { consoleErrors, pageErrors } = await attachErrorCollectors(page)
    await page.goto('/')
    await expect(page.getByRole('heading', { name: 'MedSub Studio' })).toBeVisible()

    const stressProj = buildStressProjectV2(10, 300)
    await page.locator('input[accept=".medsub,.json"]').setInputFiles({
      name: 'stress_10x300.medsub',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(stressProj)),
    })

    await expect(page.locator('[data-testid^="track-lock-"]')).toHaveCount(10)
    await expect(page.locator('[data-testid="timeline-panel"] [data-clip-id^="stress_"]')).toHaveCount(300)

    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Performance.enable')

    // 1. 5-second timeline scroll + playhead scrub CDP Tracing + rAF delta p95 <= 16.67ms
    const traceChunks: any[] = []
    cdp.on('Tracing.dataCollected', (ev: any) => {
      if (Array.isArray(ev?.value)) traceChunks.push(...ev.value)
    })
    await cdp.send('Tracing.start', {
      categories: 'devtools.timeline,blink.user_timing',
    })

    const rafStats = await page.evaluate(async () => {
      const upper = document.querySelector('[data-testid="timeline-upper-lanes"]') as HTMLElement | null
      const deltas: number[] = []
      const durationMs = 5000
      return await new Promise<{ deltas: number[]; count: number }>((resolve) => {
        const start = performance.now()
        let prev = start
        const step = (now: number) => {
          deltas.push(now - prev)
          prev = now
          const elapsed = now - start
          if (upper) {
            const maxScroll = Math.max(200, upper.scrollWidth - upper.clientWidth)
            upper.scrollLeft = Math.round(((Math.sin(elapsed * 0.004) + 1) * 0.5) * maxScroll)
          }
          if (elapsed < durationMs) {
            requestAnimationFrame(step)
          } else {
            resolve({ deltas, count: deltas.length })
          }
        }
        requestAnimationFrame(step)
      })
    })

    const traceDone = new Promise<void>((resolve) => cdp.once('Tracing.tracingComplete', () => resolve()))
    await cdp.send('Tracing.end')
    await traceDone

    // Drop the very first warm-up rAF interval between start & frame 1
    const sampleDeltas = rafStats.deltas.slice(1)
    const p50 = percentile(sampleDeltas, 50)
    const p95 = percentile(sampleDeltas, 95)
    console.log(`[BENCH_5S_RAF] frames=${sampleDeltas.length} traceEvents=${traceChunks.length} p50=${p50.toFixed(2)}ms p95=${p95.toFixed(2)}ms`)
    // Collect remaining benchmark measurements before asserting thresholds
    await page.evaluate(() => {
      performance.clearMarks()
      performance.clearMeasures()
    })
    const zoomHandleRight = page.getByTestId('zoom-handle-right')
    const handleBox = await zoomHandleRight.boundingBox()
    const navBox = await page.getByTestId('zoom-navigator').boundingBox()
    const hx = handleBox!.x + handleBox!.width * 0.5
    const hy = handleBox!.y + handleBox!.height * 0.5
    await page.mouse.move(hx, hy)
    await page.mouse.down()
    await page.mouse.move(hx - navBox!.width * 0.35, hy, { steps: 25 })
    await page.mouse.up()

    const zoomLatencies = await page.evaluate(() =>
      performance.getEntriesByName('zoom-nav-step').map((e) => e.duration),
    )
    const zoomP95 = percentile(zoomLatencies, 95)
    const zoomMax = zoomLatencies.length ? Math.max(...zoomLatencies) : 0
    console.log(`[BENCH_ZOOM_NAV] steps=${zoomLatencies.length} p95=${zoomP95.toFixed(2)}ms max=${zoomMax.toFixed(2)}ms`)

    await page.getByTestId('timeline-upper-lanes').evaluate((el) => {
      el.scrollLeft = 0
    })
    const v1Clip0 = page.getByTestId('clip-stress_v1_0')
    await v1Clip0.scrollIntoViewIfNeeded()
    for (let i = 0; i < 20; i++) {
      await dragCenterBy(page, v1Clip0, 12, 0, 4)
      await page.keyboard.press('Control+z')
      await page.keyboard.press('Control+Shift+z')
      await page.keyboard.press('Control+z')
    }

    const metricsRes = await cdp.send('Performance.getMetrics')
    const heapMetric = metricsRes.metrics.find((m) => m.name === 'JSHeapUsedSize')
    const heapMb = (heapMetric?.value ?? 0) / (1024 * 1024)
    console.log(`[BENCH_HEAP] jsHeapUsedMB=${heapMb.toFixed(2)}MB`)

    const wavBuf = buildValidWavBuffer(4.0, 16000)
    await page.locator('input[accept^=".wav,"]').setInputFiles({
      name: 'sync_tone.wav',
      mimeType: 'audio/wav',
      buffer: wavBuf,
    })
    await page.waitForFunction(() => {
      const a = document.querySelector('audio') as HTMLAudioElement | null
      return Boolean(a && a.readyState >= 1 && a.duration > 2.0)
    })

    await page.getByTestId('timecode-display').click()
    const tcInput = page.getByTestId('timecode-input')
    await tcInput.fill('00:00:01:00')
    await tcInput.press('Enter')
    await expect(page.getByTestId('playhead-line')).toHaveAttribute('data-playhead-frame', '30')

    await page.getByTestId('preview-play-btn').click()
    await page.waitForTimeout(1000)
    await page.getByTestId('preview-play-btn').click()

    const syncSample = await page.evaluate(() => {
      const audio = document.querySelector('audio') as HTMLAudioElement | null
      const ph = document.querySelector('[data-testid="playhead-line"]')
      const frame = Number(ph?.getAttribute('data-playhead-frame') ?? '0')
      const audioTime = audio?.currentTime ?? 0
      const videoTime = frame / 30
      return {
        audioTime,
        videoTime,
        frame,
        driftMs: Math.abs(audioTime - videoTime) * 1000,
      }
    })
    console.log(`[BENCH_AV_DRIFT] audio=${syncSample.audioTime.toFixed(4)}s video=${syncSample.videoTime.toFixed(4)}s driftMs=${syncSample.driftMs.toFixed(2)}ms`)

    expect(traceChunks.length).toBeGreaterThan(0)
    expect(sampleDeltas.length).toBeGreaterThan(100)
    expect(p95).toBeLessThanOrEqual(16.67)
    expect(zoomLatencies.length).toBeGreaterThanOrEqual(10)
    expect(zoomP95).toBeLessThan(16.0)
    expect(heapMb).toBeGreaterThan(0)
    expect(heapMb).toBeLessThan(250.0)
    expect(syncSample.audioTime).toBeGreaterThan(1.2)
    expect(syncSample.driftMs).toBeLessThanOrEqual(1000 / 30)

    expect(consoleErrors, `Console errors: ${consoleErrors.join(' | ')}`).toEqual([])
    expect(pageErrors, `Page errors: ${pageErrors.join(' | ')}`).toEqual([])
  })
})
