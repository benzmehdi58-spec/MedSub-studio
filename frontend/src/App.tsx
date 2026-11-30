import { LOGO_URL } from "./logo";
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { DesktopTitleBar } from "./components/DesktopTitleBar";
import { WelcomeScreen } from "./components/WelcomeScreen";
import { NewProjectModal } from "./components/NewProjectModal";
import { BackgroundStudioPanel } from "./components/BackgroundStudioPanel";
import { LiveChromaCanvas } from "./components/LiveChromaCanvas";
import { AppShell } from "./components/layout/AppShell";
import { SequenceTabBar } from "./components/timeline/SequenceTabBar";
import { TimelinePanel } from "./components/timeline/TimelinePanel";
import type { ClipDragMode } from "./components/timeline/ClipItem";
import { TimeRuler } from "./components/timeline/TimeRuler";
import { ZoomNavigator } from "./components/timeline/ZoomNavigator";
import { SnappingOverlay } from "./components/timeline/SnappingOverlay";
import { TimecodeDisplay } from "./components/timeline/TimecodeDisplay";
import { WaveformRenderer } from "./components/timeline/WaveformRenderer";
import { ThumbnailStrip } from "./components/timeline/ThumbnailStrip";
import { PreviewMonitor } from "./components/preview/PreviewMonitor";
import { timelineDragController } from "./services/timelineDragController";
import { editingEngine } from "./services/editingEngine";
import { registerGlobalNleShortcuts } from "./utils/keyboardShortcuts";
import { migrateLegacyProject } from "./utils/legacyMigration";
import {
  useActiveSequenceId,
  useSequenceConfig,
  useSequenceStore,
} from "./store/sequenceStore";
import { useNavigationStore } from "./store/navigationStore";
import { useTimelineStore } from "./store/timelineStore";
import { useHistoryStore } from "./store/historyStore";
import type { Sequence, TimelineClip, TimelineTrack } from "./types/sequence";
import type {
  MedSubProject,
  RecentProjectItem,
  AspectRatio,
  CueItem,
  TargetLanguage,
  EmphasisType,
  MotionGraphicType,
  SfxTriggerType,
  StudioThemeType,
  VisualCuePlan,
  AISettingsConfig,
  BackgroundItem,
  BackgroundClipItem,
  OverlayClipItem,
  MusicClipItem,
  BrollClipInfo,
  SequenceTrack,
  TrackKind,
} from "./types/project";

/** Width (px) of the sticky Premiere-style track header column. */
/** Unified Studio Compositor & FX panel (MedSub Studio). */
const SHOW_AI_DIRECTOR = true;
let TRACK_HEADER_W = 150;
const TRACK_MIN_H = 24;
const TRACK_MAX_H = 360;
const TRACK_KIND_META: Record<
  TrackKind,
  { label: string; icon: string; video: boolean; defaultH: number }
> = {
  speaker: { label: "Video / Subject (V1)", icon: "🎥", video: true, defaultH: 54 },
  background: { label: "Background Track (V2)", icon: "🏠", video: true, defaultH: 48 },
  overlay: { label: "Overlay Track (V3)", icon: "🖼️", video: true, defaultH: 42 },
  motion: { label: "Studio Cards", icon: "✨", video: true, defaultH: 38 },
  subtitle: { label: "Subtitle Track (S1)", icon: "T", video: true, defaultH: 48 },
  broll: { label: "B-Roll", icon: "🎬", video: true, defaultH: 42 },
  voice: { label: "Audio Track (A1)", icon: "🎙", video: false, defaultH: 60 },
  music: { label: "Music Track (A2)", icon: "🎵", video: false, defaultH: 46 },
  sfx: { label: "Sound FX", icon: "🔊", video: false, defaultH: 38 },
};
const makeTrack = (kind: TrackKind, name?: string): SequenceTrack => ({
  id: `trk_${kind}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
  kind,
  name: name || TRACK_KIND_META[kind].label,
  height: TRACK_KIND_META[kind].defaultH,
  locked: false,
  hidden: false,
  muted: false,
  solo: false,
});
/** Default sequence: video tracks listed bottom-up (Background V2 & Speaker V1, Overlays V3, Subtitles S1), then audio top-down (Voice A1, Music A2, SFX). */
const makeDefaultTracks = (): SequenceTrack[] =>
  SHOW_AI_DIRECTOR
    ? [
        { ...makeTrack("background", "Background Track (V2)"), id: "trk_v_background" },
        { ...makeTrack("speaker", "Video / Subject (V1)"), id: "trk_v_speaker" },
        { ...makeTrack("broll", "B-Roll"), id: "trk_v_broll" },
        { ...makeTrack("overlay", "Overlay Track (V3)"), id: "trk_v_overlay" },
        { ...makeTrack("motion", "Studio Cards"), id: "trk_v_motion" },
        { ...makeTrack("subtitle", "Subtitle Track (S1)"), id: "trk_v_subtitle" },
        { ...makeTrack("voice", "Audio Track (A1)"), id: "trk_a_voice" },
        { ...makeTrack("music", "Music Track (A2)"), id: "trk_a_music" },
        { ...makeTrack("sfx", "Sound FX"), id: "trk_a_sfx" },
      ]
    : [
        { ...makeTrack("background", "Background Track (V2)"), id: "trk_v_background" },
        { ...makeTrack("speaker", "Video / Subject (V1)"), id: "trk_v_speaker" },
        { ...makeTrack("subtitle", "Subtitle Track (S1)"), id: "trk_v_subtitle" },
        { ...makeTrack("voice", "Audio Track (A1)"), id: "trk_a_voice" },
      ];

type IconName =
  | "upload"
  | "audio"
  | "wave"
  | "file"
  | "chevron"
  | "play"
  | "pause"
  | "back"
  | "forward"
  | "volume"
  | "check"
  | "download"
  | "spark"
  | "box"
  | "type"
  | "screen"
  | "undo"
  | "redo"
  | "help"
  | "close"
  | "expand"
  | "folder"
  | "plus";
function Icon({
  name,
  size = 18,
  ...props
}: {
  name: IconName;
  size?: number;
  className?: string;
}) {
  const paths: Record<IconName, ReactNode> = {
    upload: (
      <>
        <path d="M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5" />
      </>
    ),
    audio: (
      <>
        <path d="M9 18V5l11-2v13M9 9l11-2" />
        <ellipse cx="6" cy="18" rx="3" ry="3" />
        <ellipse cx="17" cy="16" rx="3" ry="3" />
      </>
    ),
    wave: <path d="M3 10v4m4-7v10m5-14v18m5-15v12m4-9v6" />,
    file: (
      <>
        <path d="M14 3H5v18h14V8zM14 3v6h5M8 13h8M8 17h5" />
      </>
    ),
    chevron: <path d="m8 10 4 4 4-4" />,
    play: <path d="m9 5 11 7-11 7z" fill="currentColor" strokeWidth="0" />,
    pause: (
      <>
        <path d="M8 5v14M16 5v14" strokeWidth="4" />
      </>
    ),
    back: (
      <>
        <path d="M5 5v14m14-14L8 12l11 7z" />
      </>
    ),
    forward: (
      <>
        <path d="M19 5v14M5 5l11 7-11 7z" />
      </>
    ),
    volume: (
      <>
        <path d="m11 4-6 5H2v6h3l6 5zM15 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14" />
      </>
    ),
    check: <path d="m5 12 4 4L19 6" />,
    download: <path d="M12 3v12m-5-5 5 5 5-5M4 17v4h16v-4" />,
    spark: (
      <>
        <path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5zM20 2v4m-2-2h4" />
      </>
    ),
    box: (
      <>
        <rect x="4" y="5" width="16" height="14" rx="3" />
        <path d="M1 2h4M1 2v4m18-4h4v4M1 18v4h4m14 0h4v-4" />
      </>
    ),
    type: (
      <>
        <path d="m3 19 6-15 6 15M5 14h8M15 10h7m-3-3v12" />
      </>
    ),
    screen: (
      <>
        <rect x="3" y="4" width="18" height="14" rx="2" />
        <path d="M8 22h8m-4-4v4" />
      </>
    ),
    undo: (
      <>
        <path d="m8 4-5 5 5 5M3 9h11a6 6 0 0 1 0 12" />
      </>
    ),
    redo: (
      <>
        <path d="m16 4 5 5-5 5m5-5H10a6 6 0 0 0 0 12" />
      </>
    ),
    help: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M9.5 8a2.6 2.6 0 0 1 5 .8c0 2-2.5 2-2.5 4M12 17h.01" />
      </>
    ),
    close: <path d="m6 6 12 12M6 18 18 6" />,
    expand: <path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5" />,
    folder: <path d="M3 6h7l2 3h9v12H3z" />,
    plus: <path d="M12 5v14M5 12h14" />,
  };
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      {paths[name]}
    </svg>
  );
}

type Cue = CueItem;
const initialCues: Cue[] = [
  { start: 0, end: 1.2, text: "عندك فكرة تغيّر كل شيء" },
  { start: 1.2, end: 3.2, text: "بس مش عارف من وين تبدأ" },
  { start: 3.2, end: 5.8, text: "كاش ستارتاب ولا أبليكاسيون" },
  { start: 5.8, end: 8.4, text: "الموضوع أبسط مما تتخيّل" },
  { start: 8.4, end: 11.2, text: "ابدأ بالمشكلة مش بالحل" },
  { start: 11.2, end: 14.3, text: "واسأل الناس شو بيحتاجوا" },
  { start: 14.3, end: 18.5, text: "قدّم قيمة حقيقية للناس" },
  { start: 18.5, end: 23, text: "وبعدين خلّي شغلك يحكي" },
  { start: 23, end: 28, text: "كل رحلة بتبدأ بخطوة" },
];
type Style = {
  box: string;
  radius: number;
  padX: number;
  padY: number;
  size: number;
  text: string;
  active: string;
  stroke: string;
  width: number;
  bg: string;
  y: number;
};
const defaults: Style = {
  box: "#FFEB00",
  radius: 12,
  padX: 18,
  padY: 8,
  size: 76,
  text: "#FFFFFF",
  active: "#FFFFFF",
  stroke: "#000000",
  width: 7,
  bg: "#00FF00",
  y: 52,
};
const defaultAISettings: AISettingsConfig = {
  targetLanguage: "darija_mixed",
  wordsPerLine: 4,
  maxLines: 1,
  enableKineticText: false,
  enableEmojis: false,
  enableMotionGraphics: false,
  enableSfx: false,
  enableBroll: false,
  sfxVolumeDb: -12,
  enableSmartCut: false,
  enableSpeakerVideo: true,
  enableChromaKey: false,
  enableAutoZoom: true,
  studioTheme: "room_teal_slats",
  gsPreviewMode: "composite",
  gsSplitPos: 50,
  chromaBlend: 0.05,
  chromaSpill: 0.85,
  chromaChoke: 18,
  chromaBlur: 0.6,
  chromaDenoise: 1.5,
  foregroundCacheId: null,
  bgBlur: 8,
  bgDepthBlur: 0,
  bgDim: -8,
  bgBrightness: 0,
  bgContrast: 0,
  bgSaturation: 0,
  bgWarmth: 0,
  bgTint: 0,
  bgHighlights: 0,
  bgShadows: 0,
  bgVignette: 15,
  bgColorGrading: "none",
  bgCinematicLighting: 0,
  bgFilmGrain: 0,
  bgScale: 1.0,
  bgPanX: 0,
  bgPanY: 0,
  bgRotation: 0,
  bgFitMode: "fill",
  bgFitColor: "#0A0C12",
  bgCropTop: 0,
  bgCropBottom: 0,
  bgCropLeft: 0,
  bgCropRight: 0,
  seqWidth: 1080,
  seqHeight: 1920,
  seqAspect: "9:16",
  enableSpeakerShadow: true,
  sceneMatchEnabled: false,
  sceneMatchPreset: "natural_cinematic",
  sceneMatchIntensity: "balanced",
  fgBrightness: 0,
  fgContrast: 0,
  fgExposure: 0,
  fgSaturation: 0,
  fgVibrance: 0,
  fgTemperature: 0,
  fgTint: 0,
  fgHighlights: 0,
  fgShadows: 0,
  fgSkinPreserve: 80,
  fgHighlightColor: "#FFFFFF",
  fgShadowColor: "#000000",
  fgSplitTone: 0,
  fgScale: 1.0,
  fgPosX: 0,
  fgPosY: 0,
  fgRotation: 0,
  fgLightWrap: 0,
  fgRimLight: 0,
  fgDepthContrast: 0,
  fgShadowOpacity: 35,
  fgShadowBlur: 18,
  fgShadowAngle: 115,
  fgShadowDistance: 12,
  fgAmbientHex: "#247A84",
  fgAmbientIntensity: 18,
  fgLightSpill: 0,
  fgAtmosphere: 0,
  enableAudioMastering: true,
};

export interface MotionSuggestionItem {
  type: MotionGraphicType;
  label: string;
  badgeIcon: string;
  icon: string;
  text: string;
  subtext: string;
  graphic_text: string;
  graphic_subtext: string;
  reason: string;
  sfx: SfxTriggerType;
  recommended?: boolean;
}

const getCaptionMotionSuggestions = (cueText: string, cueIdx = 0): MotionSuggestionItem[] => {
  const clean = (cueText || "").replace(/\s+/g, " ").trim();
  const words = clean.split(" ").filter(Boolean);
  const latinMatch = clean.match(/[A-Za-z][A-Za-z0-9+._-]*(?:\s+[A-Za-z][A-Za-z0-9+._-]*)?/);
  const numMatch = clean.match(/\d+(?:[.,]\d+)?(?:\s*[%xX$€kK]|(?:\s*مليون|\s*ألف))?/);
  const keyPhrase = latinMatch?.[0] || numMatch?.[0] || words.slice(0, 2).join(" ") || "فكرة قوية";

  const hasNegative = /مشكل|خطأ|صعيب|ثقيلة|ما تفتحش|تضيع|يروحو|خسارة|زيرو|بدون|مش عارف/.test(clean);
  const hasSolution = /حل|ساهل|أحسن|طريق|نجاح|برمج|طور|بني|أسرع|قوي|نتيجة/.test(clean);
  const hasStep = /أول|ثاني|ثالث|خطوة|مرحلة|1|2|3|تبدأ|تبدا/.test(clean);
  const hasClient = /كليون|زبون|كوموند|مبيعات|رسالة|طلب|بيزنس|شركة|ستارتاب/.test(clean);
  const hasCta = /بايو|لينك|رابط|أبوني|تابع|اشترك|bio|link|follow/i.test(clean);

  const rawItems = [
    {
      type: "spotlight" as MotionGraphicType,
      label: "Tech / Concept Spotlight",
      badgeIcon: "🎯",
      text: `${keyPhrase}`,
      subtext: "CONCEPT FOCUS",
      sfx: "pop" as SfxTriggerType,
      recommended: Boolean(latinMatch) || (!hasNegative && !hasCta),
    },
    {
      type: "stat_badge" as MotionGraphicType,
      label: "Metric / Stat Callout",
      badgeIcon: "📈",
      text: numMatch ? `${numMatch[0]} Impact` : `10x ${keyPhrase}`,
      subtext: "PROVEN METRIC",
      sfx: "cash" as SfxTriggerType,
      recommended: Boolean(numMatch),
    },
    {
      type: "mistake_stamp" as MotionGraphicType,
      label: "Mistake Warning",
      badgeIcon: "⚠️",
      text: `خطأ: ${words.slice(0, 3).join(" ") || keyPhrase}`,
      subtext: "STOP DOING THIS",
      sfx: "error" as SfxTriggerType,
      recommended: hasNegative,
    },
    {
      type: "solution_stamp" as MotionGraphicType,
      label: "Verified Solution",
      badgeIcon: "✓",
      text: `الحل: ${keyPhrase}`,
      subtext: "VERIFIED FIX",
      sfx: "pop" as SfxTriggerType,
      recommended: hasSolution,
    },
    {
      type: "step_badge" as MotionGraphicType,
      label: "Step / Checklist",
      badgeIcon: "01",
      text: `الخطوة 0${(cueIdx % 5) + 1}: ${keyPhrase}`,
      subtext: "FRAMEWORK STEP",
      sfx: "click" as SfxTriggerType,
      recommended: hasStep,
    },
    {
      type: "notification_toast" as MotionGraphicType,
      label: "Client / Order Toast",
      badgeIcon: "🔔",
      text: `${keyPhrase} — New Update`,
      subtext: "STUDIO ALERT",
      sfx: "cash" as SfxTriggerType,
      recommended: hasClient,
    },
    {
      type: "neon_tape" as MotionGraphicType,
      label: "Brutalist Hook Tape",
      badgeIcon: "⚡",
      text: `${words.slice(0, 3).join(" ") || keyPhrase}`,
      subtext: "HIGH-RETENTION HOOK",
      sfx: "whoosh" as SfxTriggerType,
      recommended: cueIdx === 0,
    },
    {
      type: "cta_bio" as MotionGraphicType,
      label: "Link in Bio CTA",
      badgeIcon: "↓",
      text: "اللينك راه في البايو",
      subtext: "ACTION STEP",
      sfx: "click" as SfxTriggerType,
      recommended: hasCta,
    },
    {
      type: "cta_follow" as MotionGraphicType,
      label: "Follow / Subscribe CTA",
      badgeIcon: "+",
      text: "دير أبوني للمزيد",
      subtext: "FOLLOW FOR MORE",
      sfx: "pop" as SfxTriggerType,
      recommended: hasCta,
    },
  ];

  const items: MotionSuggestionItem[] = rawItems.map((it) => ({
    ...it,
    icon: it.badgeIcon,
    graphic_text: it.text,
    graphic_subtext: it.subtext,
    reason: it.subtext,
  }));

  return items.sort((a, b) => Number(Boolean(b.recommended)) - Number(Boolean(a.recommended)));
};

let sharedAudioCtx: AudioContext | null = null;
const playSfxPreview = (sfx: SfxTriggerType, volumeDb = -12) => {
  if (!sfx || sfx === "none" || typeof window === "undefined") return;
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    if (!sharedAudioCtx) sharedAudioCtx = new Ctx();
    const ctx = sharedAudioCtx;
    if (ctx.state === "suspended") void ctx.resume();
    const now = ctx.currentTime;
    const gain = ctx.createGain();
    const linVol = Math.min(0.6, Math.max(0.05, Math.pow(10, volumeDb / 20)));
    gain.gain.setValueAtTime(linVol, now);
    gain.connect(ctx.destination);

    const osc = ctx.createOscillator();
    osc.connect(gain);

    if (sfx === "pop") {
      osc.type = "sine";
      osc.frequency.setValueAtTime(320, now);
      osc.frequency.exponentialRampToValueAtTime(780, now + 0.08);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
      osc.start(now);
      osc.stop(now + 0.12);
    } else if (sfx === "whoosh") {
      osc.type = "triangle";
      osc.frequency.setValueAtTime(420, now);
      osc.frequency.exponentialRampToValueAtTime(110, now + 0.22);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
      osc.start(now);
      osc.stop(now + 0.25);
    } else if (sfx === "cash") {
      osc.type = "sine";
      osc.frequency.setValueAtTime(987.77, now); // B5
      osc.frequency.setValueAtTime(1318.51, now + 0.07); // E6
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
      osc.start(now);
      osc.stop(now + 0.29);
    } else if (sfx === "error") {
      osc.type = "sawtooth";
      osc.frequency.setValueAtTime(175, now);
      osc.frequency.setValueAtTime(140, now + 0.09);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
      osc.start(now);
      osc.stop(now + 0.25);
    } else {
      // click
      osc.type = "square";
      osc.frequency.setValueAtTime(1100, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.04);
      osc.start(now);
      osc.stop(now + 0.045);
    }
  } catch {}
};

const formatClientCueLines = (tokens: string[], wordsPerLine: number, maxLines: number): string => {
  const clean = tokens.filter(Boolean);
  if (!clean.length) return "";
  const wpl = Math.max(1, wordsPerLine);
  const ml = Math.max(1, maxLines);
  if (ml <= 1 || clean.length <= wpl) return clean.join(" ");
  const lines: string[] = [];
  for (let i = 0; i < clean.length; i += wpl) {
    lines.push(clean.slice(i, i + wpl).join(" "));
  }
  if (lines.length > ml) {
    return [...lines.slice(0, ml - 1), lines.slice(ml - 1).join(" ")].join("\n");
  }
  return lines.join("\n");
};
const stamp = (s: number) =>
  `${String(Math.floor(s / 60)).padStart(2, "0")}:${(s % 60).toFixed(2).padStart(5, "0")}`;
const textDirection = (text: string) => {
  const firstLetter = text.match(/\p{L}/u)?.[0] || "ع";
  return /[\u0590-\u08ff\ufb1d-\ufefc]/.test(firstLetter) ? "rtl" : "ltr";
};
const fontWeight = (font: string) => (font === "Almarai" ? 800 : 700);
const API_BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/$/, "") || "";
const BACKEND_FONT_MAP: Record<string, string> = {
  Cairo: "Cairo-Bold",
  Tajawal: "Tajawal-Bold",
  Almarai: "Almarai-ExtraBold",
  Changa: "Changa-Bold",
  "Thmanyah-Bold": "Thmanyah-Bold",
  "DINNextLTArabic-Bold": "DINNextLTArabic-Bold",
  "LyonArabic-Bold": "LyonArabic-Bold",
};
const formatSrtTimestamp = (seconds: number) => {
  const clamped = Math.max(0, seconds);
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = Math.floor(clamped % 60);
  const ms = Math.round((clamped - Math.floor(clamped)) * 1000);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(ms).padStart(3, "0")}`;
};
const cuesToSrt = (list: Cue[]) =>
  list
    .map((cue, idx) => `${idx + 1}\n${formatSrtTimestamp(cue.start)} --> ${formatSrtTimestamp(cue.end)}\n${cue.text.trim()}\n`)
    .join("\n");
const createSilentWavFile = (durationSec: number, sampleRate = 22050): File => {
  const numSamples = Math.max(1, Math.ceil(durationSec * sampleRate));
  const buffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buffer);
  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + numSamples * 2, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, numSamples * 2, true);
  return new File([buffer], "silent_track.wav", { type: "audio/wav" });
};
const getWordTimings = (cue: Cue): { start: number; end: number; text: string }[] => {
  const list = cue.text.trim().split(/\s+/).filter(Boolean);
  if (!list.length) return [];
  const cStart = cue.start;
  const cEnd = Math.max(cStart + 0.18, cue.end);
  const totalDur = Math.max(0.18, cEnd - cStart);

  if (list.length === 1) {
    return [{ start: cStart, end: cEnd, text: list[0] }];
  }

  // Compute spoken syllable/character weights
  const weights = list.map((w) => {
    const stripped = w.replace(/[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g, "");
    const alnum = Array.from(stripped).filter((ch) => /[\p{L}\p{N}]/u.test(ch)).length;
    return Math.max(2.0, Math.pow(Math.max(1, alnum), 0.85));
  });
  const totalWeight = weights.reduce((a, b) => a + b, 0) || list.length;
  const propDurs = weights.map((w) => totalDur * (w / totalWeight));

  // If cue.words exists and matches token count, blend acoustic timing with smooth syllable pacing
  if (cue.words && cue.words.length === list.length) {
    const rawDurs = cue.words.map((w) => Math.max(0.03, w.end - w.start));
    const rawSum = rawDurs.reduce((a, b) => a + b, 0) || totalDur;
    const normRawDurs = rawDurs.map((d) => totalDur * (d / rawSum));

    const avgDur = totalDur / list.length;
    const minHold = Math.min(0.18, avgDur * 0.72);
    const isSkewed = normRawDurs.some(
      (d, idx) =>
        d < minHold ||
        (propDurs[idx] > 0 && (d / propDurs[idx] > 1.85 || d / propDurs[idx] < 0.52)),
    );
    const alpha = isSkewed ? 0.25 : 0.5;
    const blended = normRawDurs.map((r, idx) =>
      Math.max(minHold, alpha * r + (1 - alpha) * propDurs[idx]),
    );
    const blendedSum = blended.reduce((a, b) => a + b, 0) || totalDur;

    let cursor = cStart;
    return list.map((word, idx) => {
      const span = totalDur * (blended[idx] / blendedSum);
      const end = idx === list.length - 1 ? cEnd : cursor + span;
      const item = { start: cursor, end, text: word };
      cursor = end;
      return item;
    });
  }

  let cursor = cStart;
  return list.map((word, i) => {
    const span = propDurs[i];
    const end = i === list.length - 1 ? cEnd : cursor + span;
    const item = { start: cursor, end, text: word };
    cursor = end;
    return item;
  });
};

const getProportionalActiveWord = (cue: Cue | undefined, currentTime: number): number => {
  if (!cue) return 0;
  const timings = getWordTimings(cue);
  if (timings.length <= 1) return 0;
  for (let i = 0; i < timings.length; i++) {
    if (currentTime < timings[i].end || i === timings.length - 1) {
      return i;
    }
  }
  return timings.length - 1;
};
const rechunkCuesByLayout = (
  existingCues: Cue[],
  wordsPerLine: number,
  maxLines: number,
): Cue[] => {
  if (!existingCues.length) return [];
  const wpl = Math.max(1, wordsPerLine);
  const ml = Math.max(1, maxLines);
  const maxWordsPerCue = Math.max(1, wpl * ml);

  type TimedToken = {
    word: string;
    start: number;
    end: number;
    sourceCue: Cue;
  };

  const flatTokens: TimedToken[] = [];
  for (const cue of existingCues) {
    const wTimings = getWordTimings(cue);
    for (const wt of wTimings) {
      if (wt.text.trim()) {
        flatTokens.push({
          word: wt.text.trim(),
          start: Number(wt.start.toFixed(3)),
          end: Number(wt.end.toFixed(3)),
          sourceCue: cue,
        });
      }
    }
  }

  const chunks: TimedToken[][] = [];
  let current: TimedToken[] = [];
  for (const tok of flatTokens) {
    if (current.length > 0) {
      const pause = tok.start - current[current.length - 1].end;
      const prevWord = current[current.length - 1].word;
      const endsSentence = /[.!?؟،]$/.test(prevWord);
      if (
        current.length >= maxWordsPerCue ||
        pause > 0.45 ||
        (endsSentence && current.length >= Math.min(2, maxWordsPerCue))
      ) {
        chunks.push(current);
        current = [];
      }
    }
    current.push(tok);
  }
  if (current.length > 0) chunks.push(current);

  return chunks.map((chunk) => {
    const first = chunk[0];
    const last = chunk[chunk.length - 1];
    const wordsArr = chunk.map((t, idx) => {
      const nextStart = idx < chunk.length - 1 ? chunk[idx + 1].start : last.end;
      const gap = nextStart - t.end;
      return {
        word: t.word,
        start: Number(t.start.toFixed(3)),
        end: Number((gap > 0 && gap <= 0.25 ? nextStart : Math.max(t.start + 0.05, t.end)).toFixed(3)),
      };
    });
    return {
      start: wordsArr[0].start,
      end: Math.max(wordsArr[0].start + 0.15, wordsArr[wordsArr.length - 1].end),
      text: formatClientCueLines(
        wordsArr.map((w) => w.word),
        wpl,
        ml,
      ),
      words: wordsArr,
      visual_plan: first.sourceCue.visual_plan
        ? { ...first.sourceCue.visual_plan }
        : undefined,
      broll_clip_path: first.sourceCue.broll_clip_path,
      broll_preview_url: first.sourceCue.broll_preview_url,
    };
  });
};
type Snapshot = {
  style: Style;
  cues: Cue[];
  bgClips?: BackgroundClipItem[];
  overlayClips?: OverlayClipItem[];
  musicClips?: MusicClipItem[];
  aiSettings?: AISettingsConfig;
};
function parseSrt(text: string): Cue[] {
  const seconds = (v: string) => {
    const [h, m, s] = v.replace(",", ".").split(":").map(Number);
    return h * 3600 + m * 60 + s;
  };
  return text
    .replace(/\r/g, "")
    .trim()
    .split(/\n\s*\n/)
    .flatMap((block) => {
      const lines = block.split("\n");
      const index = lines.findIndex((line) => line.includes("-->"));
      if (index < 0) return [];
      const [a, b] = lines[index].split("-->").map((s) => s.trim().split(" ")[0]);
      const start = seconds(a),
        end = seconds(b);
      const content = lines
        .slice(index + 1)
        .join(" ")
        .replace(/<[^>]*>/g, "");
      return Number.isFinite(start) && end > start && content
        ? [{ start, end, text: content }]
        : [];
    })
    .sort((a, b) => a.start - b.start);
}
function Slider({
  label,
  value,
  min,
  max,
  unit = "px",
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  unit?: string;
  onChange: (n: number) => void;
}) {
  return (
    <div className="slider-control">
      <div className="control-label">
        <label>{label}</label>
        <span className="value-box">
          {value}
          <small>{unit}</small>
        </span>
      </div>
      <input
        aria-label={label}
        type="range"
        min={min}
        max={max}
        value={value}
        onChange={(e) => onChange(+e.target.value)}
        style={{ "--fill": `${((value - min) / (max - min)) * 100}%` } as CSSProperties}
      />
    </div>
  );
}
function ColorControl({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (s: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <div className="color-control">
      <label>{label}</label>
      <div className="color-field">
        <input
          aria-label={`${label} picker`}
          type="color"
          value={value}
          onChange={(e) => onChange(e.target.value.toUpperCase())}
        />
        <input
          aria-label={`${label} hex`}
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            if (/^#[0-9a-f]{6}$/i.test(e.target.value)) onChange(e.target.value.toUpperCase());
          }}
          onBlur={() => setDraft(value)}
          maxLength={7}
        />
      </div>
    </div>
  );
}

export default function App() {
  const [cues, setCues] = useState<Cue[]>([]);
  const [style, setStyle] = useState(defaults);
  const [font, setFont] = useState("Cairo");
  const [customFont, setCustomFont] = useState("");
  const [customFontKey, setCustomFontKey] = useState("");
  const [backendOnline, setBackendOnline] = useState(false);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [audioFile, setAudioFile] = useState<File | null>(null);
  const [speakerSourcePath, setSpeakerSourcePath] = useState<string | null>(null);
  const aiMatteControllersRef = useRef<
    Map<string, { abort: AbortController; jobId?: string }>
  >(new Map());
  const [audioUrl, setAudioUrl] = useState("");
  const [audioDuration, setAudioDuration] = useState(0);
  const [voiceClipRange, setVoiceClipRange] = useState<{ start: number; end: number }>({
    start: 0,
    end: 0,
  });
  const [selectedTrackLayer, setSelectedTrackLayer] = useState<string>("trk_v_subtitle");
  // Premiere-style multi-track sequence (add / delete / rename / resize / lock / hide / mute / solo)
  const [tracks, setTracks] = useState<SequenceTrack[]>(makeDefaultTracks);
  const [voiceTrackId, setVoiceTrackId] = useState<string>("trk_a_voice");
  const [trackMenu, setTrackMenu] = useState<{
    x: number;
    y: number;
    trackId: string | null;
  } | null>(null);
  const [renamingTrackId, setRenamingTrackId] = useState<string | null>(null);
  const [dropTargetTrackId, setDropTargetTrackId] = useState<string | null>(null);
  const [openMotionGalleryCue, setOpenMotionGalleryCue] = useState<number | null>(null);
  const [captionScale, setCaptionScale] = useState(1);
  const [srtName, setSrtName] = useState("");
  const [toast, setToast] = useState("");
  const [modal, setModal] = useState<"export" | "help" | null>(null);
  const [rendering, setRendering] = useState(false);
  const [progress, setProgress] = useState(0);
  const [exportStatus, setExportStatus] = useState<"ready" | "complete" | "error">("ready");
  const [zoom, setZoom] = useState(100);
  const [history, setHistory] = useState<Snapshot[]>([]);
  const [future, setFuture] = useState<Snapshot[]>([]);
  const [shuttleRate, setShuttleRate] = useState(1);
  const currentTimeRef = useRef<number>(time);
  const playingRef = useRef<boolean>(playing);
  playingRef.current = playing;
  const durationRef = useRef<number>(10);
  const shuttleRateRef = useRef<number>(shuttleRate);
  shuttleRateRef.current = shuttleRate;
  const lastUiTimeSyncMsRef = useRef<number>(0);
  const [inPoint, setInPoint] = useState<number | null>(null);
  const [outPoint, setOutPoint] = useState<number | null>(null);
  const [loopEnabled, setLoopEnabled] = useState(false);
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [timelineZoom, setTimelineZoom] = useState(1);
  const [selectedCue, setSelectedCue] = useState(0);
  const [selectedCues, setSelectedCues] = useState<number[]>([]);
  const [marqueeBox, setMarqueeBox] = useState<{ leftPct: number; widthPct: number } | null>(null);
  const [draggingCue, setDraggingCue] = useState<number | null>(null);
  const [dragLockDuration, setDragLockDuration] = useState<number | null>(null);
  const [customSeqDuration, setCustomSeqDuration] = useState<number>(15);
  const [draggingCanvasCaption, setDraggingCanvasCaption] = useState(false);
  const [timelineHeight, setTimelineHeight] = useState<number>(340);
  const [headerW, setHeaderW] = useState<number>(150);
  TRACK_HEADER_W = headerW;
  const [secH, setSecH] = useState<Record<string, number>>({});
  const secStyle = (k: string): React.CSSProperties =>
    secH[k] ? { height: secH[k], flex: "none", minHeight: 0, overflowY: "auto" } : {};
  const startSecResize = (e: React.PointerEvent, k: string) => {
    e.preventDefault();
    e.stopPropagation();
    const sec = (e.currentTarget as HTMLElement).previousElementSibling as HTMLElement | null;
    if (!sec) return;
    const y0 = e.clientY;
    const h0 = sec.getBoundingClientRect().height;
    document.body.style.userSelect = "none";
    document.body.style.cursor = "ns-resize";
    const mv = (ev: PointerEvent) =>
      setSecH((m) => ({ ...m, [k]: Math.max(60, Math.min(1400, Math.round(h0 + ev.clientY - y0))) }));
    const up = () => {
      window.removeEventListener("pointermove", mv);
      window.removeEventListener("pointerup", up);
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
    };
    window.addEventListener("pointermove", mv);
    window.addEventListener("pointerup", up);
  };
  const secHandle = (k: string) => (
    <div
      className="section-resizer"
      title="Drag to resize this section · double-click to reset"
      onPointerDown={(e) => startSecResize(e, k)}
      onDoubleClick={() =>
        setSecH((m) => {
          const { [k]: _gone, ...rest } = m;
          return rest;
        })
      }
    >
      <i />
    </div>
  );
  const [leftPanelWidth, setLeftPanelWidth] = useState<number>(300);
  const [rightPanelWidth, setRightPanelWidth] = useState<number>(340);
  // Phase 2 & Phase 3 AI Studio state
  const activeSequenceId = useActiveSequenceId();
  const activeSeqConfig = useSequenceConfig();
  const [aiSettings, setAiSettings] = useState<AISettingsConfig>(defaultAISettings);
  const activeSeqWidth = Math.max(
    16,
    activeSeqConfig?.width || aiSettings.seqWidth || 1080,
  );
  const activeSeqHeight = Math.max(
    16,
    activeSeqConfig?.height || aiSettings.seqHeight || 1920,
  );
  const activeSeqAspectRatio = activeSeqWidth / activeSeqHeight;
  const activeSeqCssAspect = `${activeSeqWidth} / ${activeSeqHeight}`;
  const activeSeqAspectLabel =
    (activeSeqConfig?.aspectRatio && activeSeqConfig.aspectRatio !== "custom"
      ? activeSeqConfig.aspectRatio
      : aiSettings.seqAspect) ||
    (Math.abs(activeSeqAspectRatio - 16 / 9) < 0.04
      ? "16:9"
      : Math.abs(activeSeqAspectRatio - 1) < 0.04
        ? "1:1"
        : Math.abs(activeSeqAspectRatio - 9 / 16) < 0.04
          ? "9:16"
          : `${activeSeqWidth}:${activeSeqHeight}`);
  const activeSeqOrientation =
    activeSeqWidth > activeSeqHeight
      ? "LANDSCAPE"
      : activeSeqWidth === activeSeqHeight
        ? "SQUARE"
        : "PORTRAIT";
  const activeSeqFps = Math.max(1, activeSeqConfig?.fps || aiSettings.fps || 30);
  const activeSeqFpsRef = useRef<number>(activeSeqFps);
  activeSeqFpsRef.current = activeSeqFps;
  const [transcribing, setTranscribing] = useState(false);
  const [translating, setTranslating] = useState(false);
  const [fetchingBroll, setFetchingBroll] = useState(false);
  const [cuttingSilence, setCuttingSilence] = useState(false);
  const [silenceNoiseDb, setSilenceNoiseDb] = useState<number>(-35);
  const [minSilenceSec, setMinSilenceSec] = useState<number>(0.35);
  const [cutDownloadUrl, setCutDownloadUrl] = useState<string>("");
  const [removingGreenScreen, setRemovingGreenScreen] = useState(false);
  const [extractingAlphaOnly, setExtractingAlphaOnly] = useState(false);
  const [transparentDownloadUrl, setTransparentDownloadUrl] = useState<string>("");
  const [chromaKeyColor, setChromaKeyColor] = useState<string>("auto");
  const [chromaSimilarity, setChromaSimilarity] = useState<number>(0.16);
  const [keyedDownloadUrl, setKeyedDownloadUrl] = useState<string>("");
  const [previewPan, setPreviewPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isPanningPreview, setIsPanningPreview] = useState(false);
  const canvasAreaRef = useRef<HTMLDivElement>(null);
  const [brollZipUrl, setBrollZipUrl] = useState("");
  const [backgrounds, setBackgrounds] = useState<BackgroundItem[]>([]);
  const [bgClips, setBgClips] = useState<BackgroundClipItem[]>([]);
  const [overlayClips, setOverlayClips] = useState<OverlayClipItem[]>([]);
  const [musicClips, setMusicClips] = useState<MusicClipItem[]>([]);
  const [selectedBgClipId, setSelectedBgClipId] = useState<string | null>(null);
  const [selectedOverlayClipId, setSelectedOverlayClipId] = useState<string | null>(null);
  const [selectedMusicClipId, setSelectedMusicClipId] = useState<string | null>(null);
  const [voiceVolume, setVoiceVolume] = useState<number>(1.0);
  const [clipboardClip, setClipboardClip] = useState<
    | { kind: "subtitle"; data: Cue }
    | { kind: "background"; data: BackgroundClipItem }
    | { kind: "overlay"; data: OverlayClipItem }
    | { kind: "music"; data: MusicClipItem }
    | null
  >(null);
  const overlayAssetInputRef = useRef<HTMLInputElement>(null);
  const musicAssetInputRef = useRef<HTMLInputElement>(null);
  const musicAudioRef = useRef<HTMLAudioElement>(null);
  const [bypassComposite, setBypassComposite] = useState(false);
  const [workspaceTab, setWorkspaceTab] = useState<
    "edit" | "room_key" | "captions" | "fx_cards" | "export"
  >("edit");
  const [waveformPeaks, setWaveformPeaks] = useState<number[]>([]);
  const [videoThumbnails, setVideoThumbnails] = useState<string[]>([]);
  const [detectedSilences, setDetectedSilences] = useState<
    { start: number; end: number; duration?: number }[]
  >([]);
  const isVideoSource = Boolean(
    audioFile && /\.(mp4|mov|mkv|webm)$/i.test(audioFile.name),
  );
  const speakerVideoRef = useRef<HTMLVideoElement>(null);
  const [lastJobDownloads, setLastJobDownloads] = useState<{
    videoUrl?: string;
    sfxUrl?: string;
    srtUrl?: string;
    brollZipUrl?: string;
  } | null>(null);
  const [aiEngineInfo, setAiEngineInfo] = useState<{
    groq?: boolean;
    gemini?: boolean;
    unsplash?: boolean;
    pixabay?: boolean;
    brollProviders?: string[];
    lastEngineUsed?: string;
  }>({});
  const audioRef = useRef<HTMLAudioElement>(null);
  const audioInput = useRef<HTMLInputElement>(null);
  const srtInput = useRef<HTMLInputElement>(null);
  const fontInput = useRef<HTMLInputElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const captionRef = useRef<HTMLDivElement>(null);
  const wordSpanRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const prevCueIndexRef = useRef<number>(-1);
  const [highlightBoxRect, setHighlightBoxRect] = useState<{
    x: number;
    y: number;
    w: number;
    h: number;
    animate: boolean;
  } | null>(null);
  const tracksRef = useRef<HTMLDivElement>(null);
  const timelineScrollRef = useRef<HTMLDivElement>(null);
  const cueTextRefs = useRef<(HTMLTextAreaElement | null)[]>([]);
  const cancelRender = useRef(false);

  // Project & Desktop View state
  const [currentView, setCurrentView] = useState<"welcome" | "editor">("welcome");
  const [currentProject, setCurrentProject] = useState<MedSubProject | null>(null);
  const [showNewProjectModal, setShowNewProjectModal] = useState(false);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [recentProjects, setRecentProjects] = useState<RecentProjectItem[]>(() => {
    try {
      const stored = localStorage.getItem("medsub_recent_projects");
      return stored ? JSON.parse(stored) : [];
    } catch {
      return [];
    }
  });
  const projectFileInputRef = useRef<HTMLInputElement>(null);

  const saveToRecentProjects = (proj: MedSubProject) => {
    const item: RecentProjectItem = {
      id: proj.id,
      name: proj.name,
      preset: proj.preset,
      updatedAt: new Date().toISOString(),
      cueCount: proj.cues.length,
      previewText: proj.cues[0]?.text || "",
      filePath: proj.filePath,
      data: proj,
    };
    setRecentProjects((prev) => {
      const filtered = prev.filter((p) => p.id !== proj.id);
      const updated = [item, ...filtered].slice(0, 20);
      try {
        localStorage.setItem("medsub_recent_projects", JSON.stringify(updated));
      } catch {}
      return updated;
    });
  };

  const presetDimensions = (preset?: AspectRatio | string) => {
    if (preset === "16:9") return { seqWidth: 1920, seqHeight: 1080, seqAspect: "16:9" };
    if (preset === "1:1") return { seqWidth: 1080, seqHeight: 1080, seqAspect: "1:1" };
    return { seqWidth: 1080, seqHeight: 1920, seqAspect: "9:16" };
  };

  const syncedSeqIdRef = useRef<string>(useSequenceStore.getState().activeSequenceId);
  const syncingFromStoreRef = useRef(false);
  const syncingToStoreRef = useRef(false);
  const lastAudioUrlSyncedRef = useRef<string>("");
  const initializedMediaKeyRef = useRef<string>("");

  const resolveCanonicalTrackId = (
    liveTracks: TimelineTrack[],
    kind: TrackKind,
    requestedId?: string,
  ): string => {
    if (requestedId && liveTracks.some((t) => t.id === requestedId)) {
      return requestedId;
    }
    const byKind = liveTracks.find((t) => t.kind === kind);
    if (byKind) return byKind.id;
    switch (kind) {
      case "speaker":
        return "v1";
      case "background":
        return "v2";
      case "overlay":
        return "v3";
      case "subtitle":
        return "s1";
      case "voice":
        return "a1";
      case "music":
        return "a2";
      default:
        return "v1";
    }
  };

  const projectTimelineClipsToApp = (
    seqTracks: TimelineTrack[],
    seqClips: TimelineClip[],
    seqFps: number,
  ) => {
    const trackKindMap = new Map<string, TrackKind>();
    for (const tr of seqTracks) trackKindMap.set(tr.id, tr.kind);

    const projectedCues: Cue[] = seqClips
      .filter(
        (c) =>
          c.mediaType === "subtitle" || trackKindMap.get(c.trackId) === "subtitle",
      )
      .sort((a, b) => a.startFrame - b.startFrame)
      .map((c) => {
        const nextStart = Number((c.startFrame / seqFps).toFixed(3));
        const nextEnd = Number(Math.max(nextStart + 0.04, c.endFrame / seqFps).toFixed(3));
        const baseCue = (c.cueData || {}) as Partial<Cue>;
        const rawStart =
          typeof baseCue.start === "number" ? baseCue.start : nextStart;
        const rawEnd = typeof baseCue.end === "number" ? baseCue.end : nextEnd;
        const preserveSubframe =
          Math.abs(rawStart - nextStart) < 0.65 / seqFps &&
          Math.abs(rawEnd - nextEnd) < 0.65 / seqFps;
        const finalStart = preserveSubframe ? rawStart : nextStart;
        const finalEnd = preserveSubframe ? rawEnd : nextEnd;
        const delta = finalStart - rawStart;
        const words = Array.isArray(baseCue.words)
          ? baseCue.words.map((w) => {
              if (preserveSubframe) return { ...w };
              const ws = Math.max(
                finalStart,
                Math.min(finalEnd, Number((w.start + delta).toFixed(3))),
              );
              const we = Math.max(
                ws,
                Math.min(finalEnd, Number((w.end + delta).toFixed(3))),
              );
              return { ...w, start: ws, end: we };
            })
          : undefined;
        return {
          ...baseCue,
          text: baseCue.text ?? c.name ?? "",
          start: finalStart,
          end: finalEnd,
          track_id: c.trackId,
          words,
        };
      });

    const projectedBgClips: BackgroundClipItem[] = seqClips
      .filter((c) => trackKindMap.get(c.trackId) === "background")
      .map((c) => ({
        id: c.id,
        track_id: c.trackId,
        theme_id: c.themeId || "",
        label: c.name,
        preview_url: c.assetUrl,
        media_type: c.mediaType === "video" ? "video" : "image",
        start: Number((c.startFrame / seqFps).toFixed(3)),
        end: Number((c.endFrame / seqFps).toFixed(3)),
        fit_mode: c.transform?.fitMode,
        scale: c.transform?.scale,
        pan_x: c.transform?.panX,
        pan_y: c.transform?.panY,
        rotation: c.transform?.rotation,
        opacity: c.transform?.opacity,
        cropTop: c.transform?.cropTop,
        cropBottom: c.transform?.cropBottom,
        cropLeft: c.transform?.cropLeft,
        cropRight: c.transform?.cropRight,
        blur:
          typeof c.visualAdjustments?.blur === "number"
            ? c.visualAdjustments.blur
            : undefined,
        brightness:
          typeof c.visualAdjustments?.brightness === "number"
            ? c.visualAdjustments.brightness
            : undefined,
        contrast:
          typeof c.visualAdjustments?.contrast === "number"
            ? c.visualAdjustments.contrast
            : undefined,
        dim:
          typeof c.visualAdjustments?.dim === "number"
            ? c.visualAdjustments.dim
            : undefined,
      }));

    const projectedOverlayClips: OverlayClipItem[] = seqClips
      .filter((c) => trackKindMap.get(c.trackId) === "overlay")
      .map((c) => ({
        id: c.id,
        track_id: c.trackId,
        asset_key: c.assetKey,
        asset_path: c.assetPath,
        asset_url: c.assetUrl,
        preview_url: c.assetUrl,
        label: c.name,
        start: Number((c.startFrame / seqFps).toFixed(3)),
        end: Number((c.endFrame / seqFps).toFixed(3)),
        x: c.transform?.x ?? 50,
        y: c.transform?.y ?? 50,
        scale: c.transform?.scale ?? 1,
        opacity: c.transform?.opacity ?? 1,
      }));

    const projectedMusicClips: MusicClipItem[] = seqClips
      .filter((c) => trackKindMap.get(c.trackId) === "music")
      .map((c) => ({
        id: c.id,
        track_id: c.trackId,
        asset_key: c.assetKey,
        asset_path: c.assetPath,
        audio_url: c.assetUrl,
        label: c.name,
        start: Number((c.startFrame / seqFps).toFixed(3)),
        end: Number((c.endFrame / seqFps).toFixed(3)),
        in_point: c.sourceIn,
        volume: c.audioGain ?? 1,
        fade_in: Number(((c.fadeInFrames ?? 0) / seqFps).toFixed(3)),
        fade_out: Number(((c.fadeOutFrames ?? 0) / seqFps).toFixed(3)),
        muted: !c.enabled,
      }));

    const projectedTracks: SequenceTrack[] = seqTracks.map((t) => ({
      id: t.id,
      kind: t.kind,
      name: t.name,
      height: t.height,
      locked: t.locked,
      hidden: t.hidden,
      muted: t.muted,
      solo: t.solo,
    }));

    return {
      projectedCues,
      projectedBgClips,
      projectedOverlayClips,
      projectedMusicClips,
      projectedTracks,
    };
  };

  const applySequenceToAppState = (seq: Sequence) => {
    syncingFromStoreRef.current = true;
    const seqState = useSequenceStore.getState();
    const tl = useTimelineStore.getState();
    const nav = useNavigationStore.getState();
    const isHydrated = seqState.hydratedSequenceId === seq.id;
    const liveTracks = isHydrated && tl.tracks.length ? tl.tracks : seq.tracks;
    const liveClips = isHydrated ? tl.clips : seq.clips;
    const seqFps = Math.max(1, seq.config.fps || 30);

    const {
      projectedCues,
      projectedBgClips,
      projectedOverlayClips,
      projectedMusicClips,
      projectedTracks,
    } = projectTimelineClipsToApp(liveTracks, liveClips, seqFps);

    setAiSettings((prev) => ({
      ...prev,
      seqWidth: seq.config.width,
      seqHeight: seq.config.height,
      seqAspect:
        seq.config.aspectRatio === "custom"
          ? `${seq.config.width}:${seq.config.height}`
          : seq.config.aspectRatio,
      fps: seqFps,
    }));
    setTracks(projectedTracks);
    setVoiceTrackId(projectedTracks.find((t) => t.kind === "voice")?.id || "a1");
    setSelectedTrackLayer(
      projectedTracks.find((t) => t.kind === "subtitle")?.id || "s1",
    );
    setCues(projectedCues);
    setBgClips(projectedBgClips);
    setOverlayClips(projectedOverlayClips);
    setMusicClips(projectedMusicClips);

    const nextTime = nav.playheadFrame / seqFps;
    currentTimeRef.current = nextTime;
    setTime(nextTime);
    if (audioRef.current) {
      try {
        audioRef.current.currentTime = nextTime;
      } catch {}
    }
    if (speakerVideoRef.current) {
      try {
        speakerVideoRef.current.currentTime = nextTime;
      } catch {}
    }
    setTimelineZoom(nav.timelineZoom);
    setSnapEnabled(nav.snapEnabled);
    setInPoint(nav.inMarkFrame !== null ? nav.inMarkFrame / seqFps : null);
    setOutPoint(nav.outMarkFrame !== null ? nav.outMarkFrame / seqFps : null);
    syncedSeqIdRef.current = seq.id;
    queueMicrotask(() => {
      syncingFromStoreRef.current = false;
    });
  };

  useEffect(() => {
    if (activeSequenceId === syncedSeqIdRef.current) return;
    const seq = useSequenceStore
      .getState()
      .sequences.find((s) => s.id === activeSequenceId);
    if (seq) {
      applySequenceToAppState(seq);
    }
  }, [activeSequenceId]);

  useEffect(() => {
    if (playingRef.current) return;
    const targetFrame = Math.round(Math.max(0, time) * activeSeqFps);
    const nav = useNavigationStore.getState();
    if (nav.playheadFrame !== targetFrame) {
      nav.setPlayheadFrame(targetFrame);
    }
  }, [time, activeSeqFps]);

  useEffect(() => {
    let prevPlayhead = useNavigationStore.getState().playheadFrame;
    let prevZoom = useNavigationStore.getState().timelineZoom;
    let prevSnap = useNavigationStore.getState().snapEnabled;
    let prevIn = useNavigationStore.getState().inMarkFrame;
    let prevOut = useNavigationStore.getState().outMarkFrame;

    return useNavigationStore.subscribe((nav) => {
      const seqState = useSequenceStore.getState();
      const seq = seqState.sequences.find((s) => s.id === seqState.activeSequenceId);
      const fps = Math.max(1, seq?.config.fps || 30);

      if (nav.playheadFrame !== prevPlayhead) {
        prevPlayhead = nav.playheadFrame;
        const nextTime = nav.playheadFrame / fps;
        const driftFromRef = Math.abs(currentTimeRef.current - nextTime);
        if (playingRef.current && driftFromRef < Math.max(0.05, 1.5 / fps)) {
          return;
        }
        currentTimeRef.current = nextTime;
        setTime((curr) => {
          if (Math.round(curr * fps) === nav.playheadFrame) return curr;
          const activeFrame = nav.playheadFrame;
          const spkClip = tlClipForKind("speaker", activeFrame);
          const vceClip = tlClipForKind("voice", activeFrame);
          if (audioRef.current) {
            try {
              const targetAud = vceClip
                ? Math.max(0, nextTime - (vceClip.startFrame / fps - vceClip.sourceIn))
                : nextTime;
              audioRef.current.currentTime = targetAud;
            } catch {}
          }
          if (speakerVideoRef.current) {
            try {
              const targetVid = spkClip
                ? Math.max(0, nextTime - (spkClip.startFrame / fps - spkClip.sourceIn))
                : nextTime;
              speakerVideoRef.current.currentTime = targetVid;
            } catch {}
          }
          return nextTime;
        });
      }
      if (nav.timelineZoom !== prevZoom) {
        prevZoom = nav.timelineZoom;
        setTimelineZoom(nav.timelineZoom);
      }
      if (nav.snapEnabled !== prevSnap) {
        prevSnap = nav.snapEnabled;
        setSnapEnabled(nav.snapEnabled);
      }
      if (nav.inMarkFrame !== prevIn) {
        prevIn = nav.inMarkFrame;
        setInPoint(nav.inMarkFrame !== null ? nav.inMarkFrame / fps : null);
      }
      if (nav.outMarkFrame !== prevOut) {
        prevOut = nav.outMarkFrame;
        setOutPoint(nav.outMarkFrame !== null ? nav.outMarkFrame / fps : null);
      }
    });
  }, []);

  useEffect(() => {
    return useTimelineStore.subscribe((tlState, prevTlState) => {
      if (syncingToStoreRef.current || syncingFromStoreRef.current) return;
      if (
        tlState.tracks === prevTlState.tracks &&
        tlState.clips === prevTlState.clips
      ) {
        return;
      }
      const seqState = useSequenceStore.getState();
      const seq = seqState.sequences.find(
        (s) => s.id === seqState.activeSequenceId,
      );
      if (seqState.hydratedSequenceId !== seqState.activeSequenceId) return;
      const fps = Math.max(1, seq?.config.fps || 30);

      syncingFromStoreRef.current = true;
      const {
        projectedCues,
        projectedBgClips,
        projectedOverlayClips,
        projectedMusicClips,
        projectedTracks,
      } = projectTimelineClipsToApp(tlState.tracks, tlState.clips, fps);

      if (tlState.tracks !== prevTlState.tracks) {
        setTracks(projectedTracks);
      }
      if (tlState.clips !== prevTlState.clips) {
        setCues(projectedCues);
        setBgClips(projectedBgClips);
        setOverlayClips(projectedOverlayClips);
        setMusicClips(projectedMusicClips);
      }
      queueMicrotask(() => {
        syncingFromStoreRef.current = false;
      });
    });
  }, []);

  useEffect(() => {
    const nav = useNavigationStore.getState();
    if (nav.snapEnabled !== snapEnabled) {
      nav.setSnapEnabled(snapEnabled);
    }
    if (nav.timelineZoom !== timelineZoom) {
      nav.setZoom(timelineZoom);
    }
  }, [snapEnabled, timelineZoom]);

  useEffect(() => {
    if (
      currentView !== "editor" ||
      syncingFromStoreRef.current ||
      syncedSeqIdRef.current !== activeSequenceId
    ) {
      return;
    }

    const tl = useTimelineStore.getState();
    const seqState = useSequenceStore.getState();
    if (seqState.hydratedSequenceId !== activeSequenceId) return;

    const liveTracks = tl.tracks;
    const isNewAudioUrl =
      Boolean(audioUrl) && audioUrl !== lastAudioUrlSyncedRef.current;

    const existingTrackMap = new Map(liveTracks.map((t) => [t.id, t]));
    const nextTracks: TimelineTrack[] =
      tracks.length > 0
        ? tracks.map((t, idx) => {
            const existing = existingTrackMap.get(t.id);
            return {
              id: t.id,
              type:
                t.kind === "subtitle"
                  ? "subtitle"
                  : t.kind === "voice" || t.kind === "music" || t.kind === "sfx"
                    ? "audio"
                    : "video",
              kind: t.kind,
              name: t.name,
              index: idx,
              height: t.height,
              locked: t.locked,
              hidden: t.hidden,
              muted: t.muted,
              solo: t.solo,
              syncLock: existing?.syncLock ?? true,
              targeted:
                existing?.targeted ??
                (t.kind === "speaker" || t.kind === "subtitle" || t.kind === "voice"),
            };
          })
        : liveTracks;

    const effectiveTracks = nextTracks.length > 0 ? nextTracks : liveTracks;
    const trackKindById = new Map(effectiveTracks.map((t) => [t.id, t.kind]));
    const existingById = new Map(tl.clips.map((c) => [c.id, c]));

    const nextClips: TimelineClip[] = [];

    // Preserve extra non-App-projected clips (e.g. nested sequences, graphics)
    for (const c of tl.clips) {
      const k = trackKindById.get(c.trackId);
      const isAppManaged =
        c.mediaType === "subtitle" ||
        k === "subtitle" ||
        k === "background" ||
        k === "overlay" ||
        k === "music" ||
        k === "speaker" ||
        k === "voice";
      if (!isAppManaged) {
        nextClips.push(c);
      }
    }

    // 1. Speaker Video (v1) & Voice Audio (a1)
    const localContentDur = Math.max(...cues.map((c) => c.end), audioDuration, 1);
    const localDuration =
      dragLockDuration ??
      Math.max(
        localContentDur + (audioDuration > 0 ? 1.5 : 5),
        customSeqDuration,
        10,
      );
    const anySoloAudio = effectiveTracks.some((t) => t.type === "audio" && t.solo);
    const voiceTrackObj =
      effectiveTracks.find((t) => t.id === voiceTrackId) ||
      effectiveTracks.find((t) => t.kind === "voice");
    const localVoiceAudible =
      Boolean(voiceTrackObj) &&
      !voiceTrackObj!.muted &&
      (!anySoloAudio || voiceTrackObj!.solo);
    const fallbackDur = Math.max(
      1,
      voiceClipRange.end > voiceClipRange.start
        ? voiceClipRange.end
        : audioDuration || localContentDur,
    );
    const existingSpeakerClips = tl.clips.filter(
      (c) => trackKindById.get(c.trackId) === "speaker",
    );
    const existingVoiceClips = tl.clips.filter(
      (c) => trackKindById.get(c.trackId) === "voice",
    );
    const currentMediaKey = audioUrl ? `${activeSequenceId}::${audioUrl}` : "";
    const needsMediaInit =
      Boolean(audioUrl) &&
      (isNewAudioUrl ||
        (initializedMediaKeyRef.current !== currentMediaKey &&
          existingSpeakerClips.length === 0 &&
          existingVoiceClips.length === 0));

    if (isVideoSource && audioUrl) {
      if (existingSpeakerClips.length > 0 && !isNewAudioUrl) {
        for (const sc of existingSpeakerClips) {
          nextClips.push({
            ...sc,
            assetUrl: audioUrl,
            assetPath: sc.assetPath || speakerSourcePath || undefined,
            enabled:
              aiSettings.enableSpeakerVideo === false ? false : sc.enabled,
            totalDurationSeconds: Math.max(
              sc.totalDurationSeconds || 0,
              audioDuration || fallbackDur,
            ),
          });
        }
      } else if (needsMediaInit) {
        const startSec = Math.max(0, voiceClipRange.start || 0);
        const endSec = Math.max(startSec + 0.1, fallbackDur);
        const startFrame = Math.round(startSec * activeSeqFps);
        const endFrame = Math.max(startFrame + 1, Math.round(endSec * activeSeqFps));
        const speakerServerAssetPath =
          speakerSourcePath ||
          (audioFile as (File & { path?: string }) | null)?.path ||
          (audioUrl && !/^(blob:|data:)/i.test(audioUrl) ? audioFile?.name : undefined);
        nextClips.push({
          id: existingSpeakerClips[0]?.id || "clip_speaker_main",
          trackId: resolveCanonicalTrackId(effectiveTracks, "speaker"),
          name: audioFile?.name || "Speaker Video",
          startFrame,
          endFrame,
          sourceIn: 0,
          sourceOut: endSec - startSec,
          totalDurationSeconds: audioDuration || endSec,
          enabled: aiSettings.enableSpeakerVideo !== false,
          linkGroupId: "link_speaker_voice_0",
          mediaType: "video",
          assetUrl: audioUrl,
          assetPath: speakerServerAssetPath,
        });
      }
    } else {
      for (const sc of existingSpeakerClips) {
        nextClips.push(sc);
      }
    }

    if (audioUrl) {
      if (existingVoiceClips.length > 0 && !isNewAudioUrl) {
        for (const vc of existingVoiceClips) {
          nextClips.push({
            ...vc,
            assetUrl: audioUrl,
            assetPath: vc.assetPath || speakerSourcePath || undefined,
            audioGain: voiceVolume,
            enabled: localVoiceAudible,
            totalDurationSeconds: Math.max(
              vc.totalDurationSeconds || 0,
              audioDuration || fallbackDur,
            ),
          });
        }
      } else if (needsMediaInit) {
        const startSec = Math.max(0, voiceClipRange.start || 0);
        const endSec = Math.max(startSec + 0.1, fallbackDur);
        const startFrame = Math.round(startSec * activeSeqFps);
        const endFrame = Math.max(startFrame + 1, Math.round(endSec * activeSeqFps));
        const voiceServerAssetPath =
          speakerSourcePath ||
          (audioFile as (File & { path?: string }) | null)?.path ||
          (audioUrl && !/^(blob:|data:)/i.test(audioUrl) ? audioFile?.name : undefined);
        nextClips.push({
          id: existingVoiceClips[0]?.id || "clip_voice_main",
          trackId: resolveCanonicalTrackId(effectiveTracks, "voice"),
          name: audioFile?.name ? `${audioFile.name} (Voice)` : "Voice Audio",
          startFrame,
          endFrame,
          sourceIn: 0,
          sourceOut: endSec - startSec,
          totalDurationSeconds: audioDuration || endSec,
          enabled: localVoiceAudible,
          linkGroupId: isVideoSource ? "link_speaker_voice_0" : undefined,
          mediaType: "audio",
          audioGain: voiceVolume,
          fadeInFrames: 0,
          fadeOutFrames: 0,
          assetUrl: audioUrl,
          assetPath: voiceServerAssetPath,
        });
      }
    } else {
      for (const vc of existingVoiceClips) {
        nextClips.push(vc);
      }
    }

    // 2. Background clips
    for (const bg of bgClips) {
      const startFrame = Math.max(0, Math.round(bg.start * activeSeqFps));
      const endFrame = Math.max(startFrame + 1, Math.round(bg.end * activeSeqFps));
      const prev = existingById.get(bg.id);
      const matchedCatalogBg = backgrounds.find((b) => b.id === bg.theme_id);
      const catalogVideoUrl = matchedCatalogBg?.video_url
        ? matchedCatalogBg.video_url.startsWith("http")
          ? matchedCatalogBg.video_url
          : `${API_BASE}${matchedCatalogBg.video_url}`
        : undefined;
      const catalogPreviewUrl = matchedCatalogBg?.preview_url
        ? matchedCatalogBg.preview_url.startsWith("http")
          ? matchedCatalogBg.preview_url
          : `${API_BASE}${matchedCatalogBg.preview_url}`
        : undefined;
      const rawBgUrl =
        bg.preview_url || resolveBackgroundPreviewUrl(bg.theme_id) || prev?.assetUrl;
      const isCatalogVideo =
        matchedCatalogBg?.media_type === "video" || Boolean(catalogVideoUrl);
      const isUrlVideo = Boolean(
        rawBgUrl && /\.(mp4|mov|mkv|webm)(\?|$)/i.test(rawBgUrl),
      );
      const isUrlImage = Boolean(
        rawBgUrl &&
          (/\.(jpg|jpeg|png|webp|gif|bmp)(\?|$)/i.test(rawBgUrl) ||
            rawBgUrl.includes("/api/backgrounds/procedural/")),
      );
      const resolvedBgMediaType: "image" | "video" = isCatalogVideo
        ? "video"
        : isUrlVideo
          ? "video"
          : isUrlImage || matchedCatalogBg?.media_type === "image"
            ? "image"
            : bg.media_type === "video"
              ? "video"
              : "image";
      const resolvedBgUrl =
        resolvedBgMediaType === "video" && catalogVideoUrl
          ? catalogVideoUrl
          : catalogPreviewUrl && !bg.preview_url
            ? catalogPreviewUrl
            : rawBgUrl;
      const fitMode =
        bg.fit_mode === "cover"
          ? "fill"
          : bg.fit_mode === "contain"
            ? "fit"
            : bg.fit_mode || "fill";
      nextClips.push({
        ...(prev || {}),
        id: bg.id,
        trackId: resolveCanonicalTrackId(effectiveTracks, "background", bg.track_id),
        name: bg.label || bg.theme_id || "Background",
        startFrame,
        endFrame,
        sourceIn: prev?.sourceIn ?? 0,
        sourceOut: prev?.sourceOut ?? Math.max(0.04, bg.end - bg.start),
        totalDurationSeconds: prev?.totalDurationSeconds ?? Math.max(0.04, bg.end - bg.start),
        enabled: prev?.enabled ?? true,
        mediaType: resolvedBgMediaType,
        themeId: bg.theme_id,
        assetUrl: resolvedBgUrl,
        transform: {
          ...(prev?.transform || {}),
          x: prev?.transform?.x ?? 50,
          y: prev?.transform?.y ?? 50,
          scale: bg.scale ?? prev?.transform?.scale ?? 1,
          panX: bg.pan_x ?? prev?.transform?.panX ?? 0,
          panY: bg.pan_y ?? prev?.transform?.panY ?? 0,
          rotation: bg.rotation ?? prev?.transform?.rotation ?? 0,
          opacity: bg.opacity ?? prev?.transform?.opacity ?? 1,
          fitMode,
          cropTop: bg.cropTop ?? bg.crop_top ?? prev?.transform?.cropTop ?? 0,
          cropBottom: bg.cropBottom ?? bg.crop_bottom ?? prev?.transform?.cropBottom ?? 0,
          cropLeft: bg.cropLeft ?? bg.crop_left ?? prev?.transform?.cropLeft ?? 0,
          cropRight: bg.cropRight ?? bg.crop_right ?? prev?.transform?.cropRight ?? 0,
        },
        visualAdjustments: {
          ...(prev?.visualAdjustments || {}),
          ...(typeof bg.blur === "number" ? { blur: bg.blur } : {}),
          ...(typeof bg.brightness === "number" ? { brightness: bg.brightness } : {}),
          ...(typeof bg.contrast === "number" ? { contrast: bg.contrast } : {}),
          ...(typeof bg.dim === "number" ? { dim: bg.dim } : {}),
        },
      });
    }

    // 3. Overlay clips
    for (const ov of overlayClips) {
      const startFrame = Math.max(0, Math.round(ov.start * activeSeqFps));
      const endFrame = Math.max(startFrame + 1, Math.round(ov.end * activeSeqFps));
      const prev = existingById.get(ov.id);
      nextClips.push({
        ...(prev || {}),
        id: ov.id,
        trackId: resolveCanonicalTrackId(effectiveTracks, "overlay", ov.track_id),
        name: ov.label || "Overlay",
        startFrame,
        endFrame,
        sourceIn: prev?.sourceIn ?? 0,
        sourceOut: prev?.sourceOut ?? Math.max(0.04, ov.end - ov.start),
        totalDurationSeconds: prev?.totalDurationSeconds ?? Math.max(0.04, ov.end - ov.start),
        enabled: prev?.enabled ?? true,
        mediaType: prev?.mediaType || "image",
        assetKey: ov.asset_key,
        assetPath: ov.asset_path,
        assetUrl: ov.asset_url || ov.preview_url || prev?.assetUrl,
        transform: {
          ...(prev?.transform || {}),
          x: ov.x,
          y: ov.y,
          scale: ov.scale,
          rotation: prev?.transform?.rotation ?? 0,
          opacity: ov.opacity,
          fitMode: prev?.transform?.fitMode ?? "fit",
        },
      });
    }

    // 4. Music clips
    for (const mc of musicClips) {
      const startFrame = Math.max(0, Math.round(mc.start * activeSeqFps));
      const endFrame = Math.max(startFrame + 1, Math.round(mc.end * activeSeqFps));
      const prev = existingById.get(mc.id);
      const sourceIn = mc.in_point ?? prev?.sourceIn ?? 0;
      nextClips.push({
        ...(prev || {}),
        id: mc.id,
        trackId: resolveCanonicalTrackId(effectiveTracks, "music", mc.track_id),
        name: mc.label || "Music",
        startFrame,
        endFrame,
        sourceIn,
        sourceOut: sourceIn + Math.max(0.04, mc.end - mc.start),
        totalDurationSeconds: Math.max(prev?.totalDurationSeconds ?? 0, sourceIn + (mc.end - mc.start)),
        enabled: !mc.muted,
        mediaType: "audio",
        assetKey: mc.asset_key,
        assetPath: mc.asset_path,
        assetUrl: mc.audio_url || mc.url || prev?.assetUrl,
        audioGain: mc.volume,
        fadeInFrames: Math.round((mc.fade_in || 0) * activeSeqFps),
        fadeOutFrames: Math.round((mc.fade_out || 0) * activeSeqFps),
      });
    }

    // 5. Subtitle cues
    const existingSubClips = tl.clips.filter(
      (c) =>
        c.mediaType === "subtitle" || trackKindById.get(c.trackId) === "subtitle",
    );
    cues.forEach((cue, idx) => {
      const startFrame = Math.max(0, Math.round(cue.start * activeSeqFps));
      const endFrame = Math.max(startFrame + 1, Math.round(cue.end * activeSeqFps));
      const prev = existingSubClips[idx];
      const clipId = prev?.id || `clip_sub_${idx}`;
      nextClips.push({
        ...(prev || {}),
        id: clipId,
        trackId: resolveCanonicalTrackId(effectiveTracks, "subtitle", cue.track_id),
        name: cue.text || `Subtitle ${idx + 1}`,
        startFrame,
        endFrame,
        sourceIn: 0,
        sourceOut: Math.max(0.04, cue.end - cue.start),
        totalDurationSeconds: Math.max(0.04, cue.end - cue.start),
        enabled: prev?.enabled ?? true,
        mediaType: "subtitle",
        cueData: {
          ...cue,
          words: cue.words?.map((w) => ({ ...w })),
          visual_plan: cue.visual_plan ? { ...cue.visual_plan } : undefined,
        },
      });
    });

    if (audioUrl) {
      lastAudioUrlSyncedRef.current = audioUrl;
      initializedMediaKeyRef.current = currentMediaKey;
    } else {
      initializedMediaKeyRef.current = "";
    }

    const tracksSignature = JSON.stringify(
      effectiveTracks.map((t) => [t.id, t.kind, t.name, t.height, t.locked, t.hidden, t.muted, t.solo]),
    );
    const liveTracksSignature = JSON.stringify(
      liveTracks.map((t) => [t.id, t.kind, t.name, t.height, t.locked, t.hidden, t.muted, t.solo]),
    );

    const clipSig = (list: TimelineClip[]) =>
      JSON.stringify(
        list.map((c) => [
          c.id,
          c.trackId,
          c.startFrame,
          c.endFrame,
          c.sourceIn,
          c.sourceOut,
          c.enabled,
          c.linkGroupId,
          c.groupId,
          c.name,
          c.mediaType,
          c.assetUrl,
          c.themeId,
          c.audioGain,
          c.fadeInFrames,
          c.fadeOutFrames,
          c.transform?.scale,
          c.transform?.panX,
          c.transform?.panY,
          c.transform?.rotation,
          c.transform?.x,
          c.transform?.y,
          c.transform?.opacity,
          c.transform?.fitMode,
          c.transform?.cropTop,
          c.transform?.cropBottom,
          c.transform?.cropLeft,
          c.transform?.cropRight,
          c.cueData?.text,
          c.cueData?.start,
          c.cueData?.end,
        ]),
      );

    const tracksChanged = tracksSignature !== liveTracksSignature;
    const clipsChanged = clipSig(nextClips) !== clipSig(tl.clips);

    if (tracksChanged || clipsChanged) {
      syncingToStoreRef.current = true;
      if (tracksChanged) tl.setTracks(effectiveTracks);
      if (clipsChanged) tl.setClips(nextClips);
      const maxEndFrame = nextClips.reduce((m, c) => Math.max(m, c.endFrame), 0);
      const targetDurFrames = Math.max(
        maxEndFrame,
        Math.round(localDuration * activeSeqFps),
      );
      const activeSeqObj = seqState.sequences.find((s) => s.id === activeSequenceId);
      if (activeSeqObj && targetDurFrames > activeSeqObj.config.totalDurationFrames) {
        seqState.updateSequenceConfig(activeSequenceId, {
          totalDurationFrames: targetDurFrames,
        });
      }
      queueMicrotask(() => {
        syncingToStoreRef.current = false;
      });
    }
  }, [
    cues,
    bgClips,
    overlayClips,
    musicClips,
    tracks,
    audioUrl,
    audioDuration,
    isVideoSource,
    voiceClipRange.start,
    voiceClipRange.end,
    voiceVolume,
    voiceTrackId,
    currentView,
    activeSequenceId,
    activeSeqFps,
    dragLockDuration,
    customSeqDuration,
    audioFile?.name,
    aiSettings.enableSpeakerVideo,
    backgrounds,
  ]);

  const buildV2ProjectSnapshot = (baseProject: MedSubProject): MedSubProject => {
    const seqStore = useSequenceStore.getState();
    const tlStore = useTimelineStore.getState();
    const draft: MedSubProject = {
      ...baseProject,
      schemaVersion: undefined,
      cues,
      style,
      font,
      customFont,
      customFontKey,
      aiSettings,
      tracks,
      bgClips,
      overlayClips,
      musicClips,
      updatedAt: new Date().toISOString(),
    };
    const migratedPrimary = migrateLegacyProject(draft);
    const activeSeqId = seqStore.activeSequenceId || migratedPrimary.activeSequenceId;
    const primarySeq = migratedPrimary.sequences[0];
    const hasLiveStoreState =
      seqStore.hydratedSequenceId === activeSeqId && tlStore.tracks.length > 0;
    const syncedPrimarySeq = {
      ...primarySeq,
      id: activeSeqId,
      config: {
        ...(seqStore.sequences.find((s) => s.id === activeSeqId)?.config ?? primarySeq.config),
        id: activeSeqId,
      },
      tracks: hasLiveStoreState ? tlStore.tracks : primarySeq.tracks,
      clips: hasLiveStoreState ? tlStore.clips : primarySeq.clips,
    };
    const hasMultiple = seqStore.sequences.length > 1;
    const allSequences = hasMultiple
      ? seqStore.sequences.map((s) => (s.id === activeSeqId ? syncedPrimarySeq : s))
      : [syncedPrimarySeq];
    const viewStates = seqStore.getProjectViewStates();

    return {
      ...draft,
      schemaVersion: 2,
      fps: activeSeqFps,
      activeSequenceId: activeSeqId,
      sequences: allSequences,
      lastViewState: viewStates,
    };
  };

  const loadProjectData = (data: MedSubProject, filePath?: string) => {
    const migratedV2 = migrateLegacyProject(data);
    useSequenceStore
      .getState()
      .loadSequences(migratedV2.sequences, migratedV2.activeSequenceId, migratedV2.lastViewState);
    useHistoryStore.getState().syncActiveSequenceHistory(migratedV2.activeSequenceId);

    const activeSeq =
      migratedV2.sequences.find((s) => s.id === migratedV2.activeSequenceId) ??
      migratedV2.sequences[0];
    const seqFps = activeSeq.config.fps || 30;
    const restoredView = migratedV2.lastViewState?.[activeSeq.id];

    const resolvedCues: Cue[] =
      Array.isArray(data.cues) && data.cues.length > 0
        ? data.cues
        : activeSeq.clips
            .filter((c) => c.mediaType === "subtitle" && c.cueData)
            .map((c) => c.cueData as Cue);

    const resolvedBgClips: BackgroundClipItem[] = Array.isArray(data.bgClips)
      ? data.bgClips
      : activeSeq.clips
          .filter((c) => activeSeq.tracks.find((t) => t.id === c.trackId)?.kind === "background")
          .map((c) => ({
            id: c.id,
            track_id: c.trackId,
            theme_id: c.themeId || "",
            label: c.name,
            preview_url: c.assetUrl,
            asset_url: c.assetUrl,
            asset_path: c.assetPath,
            asset_key: c.assetKey,
            media_type: c.mediaType === "image" ? "image" : "video",
            start: c.startFrame / seqFps,
            end: c.endFrame / seqFps,
            fit_mode: c.transform?.fitMode === "custom" ? "fill" : c.transform?.fitMode,
            scale: c.transform?.scale,
            pan_x: c.transform?.panX,
            pan_y: c.transform?.panY,
            rotation: c.transform?.rotation,
            opacity: c.transform?.opacity,
            cropTop: c.transform?.cropTop,
            cropBottom: c.transform?.cropBottom,
            cropLeft: c.transform?.cropLeft,
            cropRight: c.transform?.cropRight,
          }));

    const resolvedOverlayClips: OverlayClipItem[] = Array.isArray(data.overlayClips)
      ? data.overlayClips
      : activeSeq.clips
          .filter((c) => activeSeq.tracks.find((t) => t.id === c.trackId)?.kind === "overlay")
          .map((c) => ({
            id: c.id,
            track_id: c.trackId,
            asset_key: c.assetKey,
            asset_path: c.assetPath,
            asset_url: c.assetUrl,
            preview_url: c.assetUrl,
            label: c.name,
            start: c.startFrame / seqFps,
            end: c.endFrame / seqFps,
            x: c.transform?.x ?? 50,
            y: c.transform?.y ?? 50,
            scale: c.transform?.scale ?? 1,
            opacity: c.transform?.opacity ?? 1,
          }));

    const resolvedMusicClips: MusicClipItem[] = Array.isArray(data.musicClips)
      ? data.musicClips
      : activeSeq.clips
          .filter((c) => activeSeq.tracks.find((t) => t.id === c.trackId)?.kind === "music")
          .map((c) => ({
            id: c.id,
            track_id: c.trackId,
            asset_key: c.assetKey,
            asset_path: c.assetPath,
            audio_url: c.assetUrl,
            label: c.name,
            start: c.startFrame / seqFps,
            end: c.endFrame / seqFps,
            in_point: c.sourceIn,
            volume: c.audioGain ?? 1,
            fade_in: (c.fadeInFrames ?? 0) / seqFps,
            fade_out: (c.fadeOutFrames ?? 0) / seqFps,
            muted: !c.enabled,
          }));

    const loadedAiSettings: AISettingsConfig = {
      ...defaultAISettings,
      ...(data.aiSettings || {}),
      seqWidth: data.aiSettings?.seqWidth ?? activeSeq.config.width,
      seqHeight: data.aiSettings?.seqHeight ?? activeSeq.config.height,
      seqAspect: data.aiSettings?.seqAspect ?? activeSeq.config.aspectRatio,
      fps: data.aiSettings?.fps ?? seqFps,
    };

    const loadedTracks: SequenceTrack[] =
      activeSeq.tracks.length > 0
        ? activeSeq.tracks.map((t) => ({
            id: t.id,
            kind: t.kind,
            name: t.name,
            height: t.height,
            locked: t.locked,
            hidden: t.hidden,
            muted: t.muted,
            solo: t.solo,
          }))
        : makeDefaultTracks();

    const loaded: MedSubProject = {
      ...data,
      schemaVersion: 2,
      fps: seqFps,
      activeSequenceId: migratedV2.activeSequenceId,
      sequences: migratedV2.sequences,
      lastViewState: migratedV2.lastViewState,
      cues: resolvedCues,
      aiSettings: loadedAiSettings,
      tracks: loadedTracks,
      bgClips: resolvedBgClips,
      overlayClips: resolvedOverlayClips,
      musicClips: resolvedMusicClips,
      filePath: filePath || data.filePath,
      updatedAt: new Date().toISOString(),
    };

    syncingFromStoreRef.current = true;
    syncedSeqIdRef.current = activeSeq.id;
    setCurrentProject(loaded);
    setCues(resolvedCues);
    if (loaded.style) {
      setStyle(loaded.style);
    }
    if (loaded.font) {
      setFont(loaded.font);
    }
    if (loaded.customFont) setCustomFont(loaded.customFont);
    if (loaded.customFontKey) setCustomFontKey(loaded.customFontKey);
    setAiSettings(loadedAiSettings);
    setBgClips(resolvedBgClips);
    setOverlayClips(resolvedOverlayClips);
    setMusicClips(resolvedMusicClips);
    setTracks(loadedTracks);
    setVoiceTrackId(loadedTracks.find((t) => t.kind === "voice")?.id || "a1");
    setSelectedTrackLayer(loadedTracks.find((t) => t.kind === "subtitle")?.id || "s1");
    setTime(restoredView?.playheadFrame ? restoredView.playheadFrame / seqFps : 0);
    setSelectedCue(0);
    setSelectedCues(resolvedCues.length ? [0] : []);
    setCurrentView("editor");
    setHasUnsavedChanges(false);
    saveToRecentProjects(loaded);
    queueMicrotask(() => {
      syncingFromStoreRef.current = false;
    });
    notify(`Opened project "${loaded.name}"`);
  };

  const handleCreateNewProject = (config: {
    name: string;
    preset: AspectRatio;
    audioFile?: File;
    srtFile?: File;
  }) => {
    let initialProjCues: Cue[] = [];

    if (config.srtFile) {
      const reader = new FileReader();
      reader.onload = (e) => {
        const text = e.target?.result as string;
        if (text) {
          const parsed = parseSrt(text);
          if (parsed.length) initialProjCues = parsed;
        }
        finishCreation(initialProjCues);
      };
      reader.readAsText(config.srtFile);
      return;
    }

    finishCreation(initialProjCues);

    function finishCreation(resolvedCues: Cue[]) {
      const dims = presetDimensions(config.preset);
      const newProj: MedSubProject = {
        id: `proj_${Date.now()}`,
        name: config.name,
        preset: config.preset,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        cues: resolvedCues,
        style: defaults,
        font: "Cairo",
        audioFileName: config.audioFile?.name,
        aiSettings: {
          ...defaultAISettings,
          ...dims,
        },
      };

      if (config.audioFile) {
        uploadAudio(config.audioFile);
      } else {
        setAudioFile(null);
        setSpeakerSourcePath(null);
        setAudioUrl("");
        setAudioDuration(0);
        setVoiceClipRange({ start: 0, end: 0 });
      }

      loadProjectData(newProj);
      setShowNewProjectModal(false);
      notify(`Empty sequence "${config.name}" ready!`);
    }
  };

  const handleOpenProject = async () => {
    if (window.electronAPI) {
      const res = await window.electronAPI.showOpenProjectDialog();
      if (res && res.content) {
        loadProjectData(res.content, res.filePath);
      }
    } else {
      projectFileInputRef.current?.click();
    }
  };

  const handleWebProjectFileSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      try {
        const parsed = JSON.parse(ev.target?.result as string);
        loadProjectData(parsed, file.name);
      } catch {
        notify("Invalid project file format");
      }
    };
    reader.readAsText(file);
    e.target.value = "";
  };

  const handleSaveProject = async () => {
    if (!currentProject) return;
    const updated = buildV2ProjectSnapshot(currentProject);

    if (window.electronAPI) {
      let targetPath = updated.filePath;
      if (!targetPath) {
        const chosen = await window.electronAPI.showSaveProjectDialog(updated.name);
        if (!chosen) return;
        targetPath = chosen;
        updated.filePath = chosen;
      }
      const res = await window.electronAPI.saveFile(targetPath, updated);
      if (res.success) {
        setCurrentProject(updated);
        saveToRecentProjects(updated);
        setHasUnsavedChanges(false);
        notify(`Saved "${updated.name}"`);
      } else {
        notify(`Error saving: ${res.error}`);
      }
    } else {
      const blob = new Blob([JSON.stringify(updated, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${updated.name}.medsub`;
      a.click();
      URL.revokeObjectURL(url);
      setCurrentProject(updated);
      saveToRecentProjects(updated);
      setHasUnsavedChanges(false);
      notify(`Saved "${updated.name}"`);
    }
  };

  const handleSaveProjectAs = async () => {
    if (!currentProject) return;
    const updated = buildV2ProjectSnapshot(currentProject);

    if (window.electronAPI) {
      const chosen = await window.electronAPI.showSaveProjectDialog(updated.name);
      if (!chosen) return;
      updated.filePath = chosen;
      const res = await window.electronAPI.saveFile(chosen, updated);
      if (res.success) {
        setCurrentProject(updated);
        saveToRecentProjects(updated);
        setHasUnsavedChanges(false);
        notify(`Saved As "${updated.name}"`);
      }
    } else {
      handleSaveProject();
    }
  };

  const handleDeleteRecent = (id: string) => {
    setRecentProjects((prev) => {
      const updated = prev.filter((p) => p.id !== id);
      try {
        localStorage.setItem("medsub_recent_projects", JSON.stringify(updated));
      } catch {}
      return updated;
    });
  };

  const handleOpenSample = () => {
    const sampleProj: MedSubProject = {
      id: "sample_demo_arabic",
      name: "Arabic_Reel_Template",
      preset: "9:16",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      cues: initialCues,
      style: defaults,
      font: "Cairo",
      aiSettings: defaultAISettings,
    };
    loadProjectData(sampleProj);
  };
  // ------------------------------------------------------------------------
  // Premiere-style track model helpers
  // ------------------------------------------------------------------------
  const isVideoKind = (k: TrackKind) => TRACK_KIND_META[k].video;
  const videoTracks = tracks.filter(
    (t) => isVideoKind(t.kind) && (SHOW_AI_DIRECTOR || t.kind === "subtitle"),
  ); // index 0 = V1 (bottom)
  const audioTracks = tracks.filter(
    (t) => !isVideoKind(t.kind) && (SHOW_AI_DIRECTOR || t.kind === "voice"),
  ); // index 0 = A1 (top)
  const trackById = (id?: string | null) => (id ? tracks.find((t) => t.id === id) : undefined);
  const trackTag = (t: SequenceTrack) =>
    isVideoKind(t.kind)
      ? `V${videoTracks.findIndex((x) => x.id === t.id) + 1}`
      : `A${audioTracks.findIndex((x) => x.id === t.id) + 1}`;
  const resolveTrackId = (kind: TrackKind, assigned?: string): string | null => {
    const list = tracks.filter((t) => t.kind === kind);
    if (assigned && list.some((t) => t.id === assigned)) return assigned;
    return list[0]?.id ?? null;
  };
  const anySoloTrack = audioTracks.some((t) => t.solo);
  const isTrackAudible = (t?: SequenceTrack) =>
    !!t && !t.muted && (!anySoloTrack || t.solo);
  const isTrackVisible = (t?: SequenceTrack) => !!t && !t.hidden;
  const cueSubtitleVisible = (c: Cue) =>
    isTrackVisible(trackById(resolveTrackId("subtitle", c.track_id)));
  const cueMotionVisible = (c: Cue) =>
    isTrackVisible(trackById(resolveTrackId("motion", c.visual_plan?.motion_track_id)));
  const cueBrollVisible = (c: Cue) =>
    isTrackVisible(trackById(resolveTrackId("broll", c.visual_plan?.broll_track_id)));
  const cueSfxAudible = (c: Cue) =>
    isTrackAudible(trackById(resolveTrackId("sfx", c.visual_plan?.sfx_track_id)));
  const voiceAudible = isTrackAudible(trackById(voiceTrackId));
  /** Canvas stacking order follows video track order, exactly like Premiere (higher V = on top). */
  const videoLayerZ = (kind: TrackKind, assigned?: string) => {
    const id = resolveTrackId(kind, assigned);
    const idx = videoTracks.findIndex((t) => t.id === id);
    return 4 + Math.max(0, idx) * 3;
  };
  const cueHasBroll = (c: Cue) =>
    Boolean(c.broll_preview_url) || (aiSettings.enableBroll && Boolean(c.visual_plan?.broll_query));
  const clipCountOnTrack = (t: SequenceTrack) => {
    switch (t.kind) {
      case "subtitle":
        return cues.filter((c) => resolveTrackId("subtitle", c.track_id) === t.id).length;
      case "motion":
        return cues.filter(
          (c) =>
            c.visual_plan?.motion_graphic &&
            c.visual_plan.motion_graphic !== "none" &&
            resolveTrackId("motion", c.visual_plan.motion_track_id) === t.id,
        ).length;
      case "sfx":
        return cues.filter(
          (c) =>
            c.visual_plan?.sfx_trigger &&
            c.visual_plan.sfx_trigger !== "none" &&
            resolveTrackId("sfx", c.visual_plan.sfx_track_id) === t.id,
        ).length;
      case "broll":
        return cues.filter(
          (c) => cueHasBroll(c) && resolveTrackId("broll", c.visual_plan?.broll_track_id) === t.id,
        ).length;
      case "voice":
        return audioFile && voiceTrackId === t.id ? 1 : 0;
      case "speaker":
        return isVideoSource ? 1 : 0;
      case "background":
        return bgClips.filter((b) => resolveTrackId("background", b.track_id) === t.id).length;
      case "overlay":
        return overlayClips.filter((o) => resolveTrackId("overlay", o.track_id) === t.id).length;
      case "music":
        return musicClips.filter((m) => resolveTrackId("music", m.track_id) === t.id).length;
    }
  };
  const updateTrack = (id: string, patch: Partial<SequenceTrack>) => {
    setTracks((ts) => ts.map((t) => (t.id === id ? { ...t, ...patch } : t)));
    setHasUnsavedChanges(true);
  };
  /** Click toggles one track; Shift+Click toggles every track of the same family (Premiere behaviour). */
  const toggleTrackFlag = (
    e: React.MouseEvent,
    id: string,
    flag: "locked" | "hidden" | "muted" | "solo",
  ) => {
    e.stopPropagation();
    const t = trackById(id);
    if (!t) return;
    const next = !t[flag];
    if (e.shiftKey) {
      setTracks((ts) =>
        ts.map((x) => {
          const applies =
            flag === "locked" ? true : flag === "hidden" ? isVideoKind(x.kind) : !isVideoKind(x.kind);
          return applies ? { ...x, [flag]: next } : x;
        }),
      );
    } else {
      updateTrack(id, { [flag]: next } as Partial<SequenceTrack>);
    }
    setHasUnsavedChanges(true);
  };
  const addTrack = (
    kind: TrackKind,
    refId?: string | null,
    position: "above" | "below" = "above",
  ): string => {
    const sameKindCount = tracks.filter((t) => t.kind === kind).length;
    const nt = makeTrack(
      kind,
      sameKindCount > 0 ? `${TRACK_KIND_META[kind].label} ${sameKindCount + 1}` : undefined,
    );
    setTracks((ts) => {
      const isVid = isVideoKind(kind);
      const refIdx = refId ? ts.findIndex((t) => t.id === refId) : -1;
      let idx: number;
      if (refIdx >= 0 && isVideoKind(ts[refIdx].kind) === isVid) {
        // Video tracks are displayed reversed (V1 at the bottom), audio top-down.
        idx = isVid
          ? position === "above"
            ? refIdx + 1
            : refIdx
          : position === "above"
            ? refIdx
            : refIdx + 1;
      } else if (isVid) {
        const lastVideo = ts.reduce((acc, t, i) => (isVideoKind(t.kind) ? i : acc), -1);
        idx = lastVideo + 1;
      } else {
        idx = ts.length;
      }
      const copy = [...ts];
      copy.splice(idx, 0, nt);
      return copy;
    });
    if (kind === "voice" && !tracks.some((t) => t.id === voiceTrackId)) setVoiceTrackId(nt.id);
    setSelectedTrackLayer(nt.id);
    setHasUnsavedChanges(true);
    notify(`Added ${isVideoKind(kind) ? "video" : "audio"} track "${nt.name}"`);
    return nt.id;
  };
  /** Returns an existing track id for the kind, creating a new track if none exists. */
  const ensureTrack = (kind: TrackKind, preferred?: string | null) => {
    const pref = trackById(preferred);
    if (pref && pref.kind === kind) return pref.id;
    return resolveTrackId(kind) ?? addTrack(kind);
  };
  const deleteTrack = (id: string) => {
    const t = trackById(id);
    if (!t) return;
    const count = clipCountOnTrack(t);
    if (
      count > 0 &&
      !window.confirm(
        `Delete track ${trackTag(t)} "${t.name}" and its ${count} clip${count > 1 ? "s" : ""}?`,
      )
    )
      return;
    recordSnapshot();
    if (count > 0) {
      if (t.kind === "voice") {
        removeAudioFromSequence();
      } else if (t.kind === "subtitle") {
        setCues((cs) => cs.filter((c) => resolveTrackId("subtitle", c.track_id) !== id));
      } else {
        setCues((cs) =>
          cs.map((c) => {
            const vp = c.visual_plan;
            if (!vp) return c;
            if (t.kind === "motion" && resolveTrackId("motion", vp.motion_track_id) === id)
              return { ...c, visual_plan: { ...vp, motion_graphic: "none" } };
            if (t.kind === "sfx" && resolveTrackId("sfx", vp.sfx_track_id) === id)
              return { ...c, visual_plan: { ...vp, sfx_trigger: "none" } };
            if (t.kind === "broll" && resolveTrackId("broll", vp.broll_track_id) === id)
              return {
                ...c,
                broll_preview_url: undefined,
                broll_clip_path: undefined,
                visual_plan: { ...vp, broll_query: "" },
              };
            return c;
          }),
        );
      }
    }
    setTracks((ts) => ts.filter((x) => x.id !== id));
    if (voiceTrackId === id) {
      setVoiceTrackId(tracks.find((x) => x.kind === "voice" && x.id !== id)?.id || "");
    }
    setHasUnsavedChanges(true);
    notify(`Deleted track ${trackTag(t)} "${t.name}"`);
  };
  const deleteEmptyTracks = () => {
    const empty = tracks.filter((t) => clipCountOnTrack(t) === 0);
    if (!empty.length) return notify("No empty tracks to delete.");
    const emptyIds = new Set(empty.map((t) => t.id));
    setTracks((ts) => ts.filter((t) => !emptyIds.has(t.id)));
    if (emptyIds.has(voiceTrackId)) setVoiceTrackId("");
    setHasUnsavedChanges(true);
    notify(`Deleted ${empty.length} empty track${empty.length > 1 ? "s" : ""}`);
  };
  const resizeTracks = (filter: (t: SequenceTrack) => boolean, delta: number) => {
    setTracks((ts) =>
      ts.map((t) =>
        filter(t)
          ? { ...t, height: Math.max(TRACK_MIN_H, Math.min(TRACK_MAX_H, t.height + delta)) }
          : t,
      ),
    );
  };
  const startTrackHeightDrag = (e: React.PointerEvent, id: string) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const t = trackById(id);
    if (!t) return;
    const startY = e.clientY;
    const initH = t.height;
    document.body.style.userSelect = "none";
    document.body.style.cursor = "ns-resize";
    const onMove = (ev: PointerEvent) => {
      const h = Math.max(TRACK_MIN_H, Math.min(TRACK_MAX_H, initH + (ev.clientY - startY)));
      setTracks((ts) => ts.map((x) => (x.id === id ? { ...x, height: Math.round(h) } : x)));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
      setHasUnsavedChanges(true);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };
  /** Drag a track header grip onto another track of the same family (video/audio) to reorder. */
  const startTrackReorder = (e: React.PointerEvent, id: string) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const src = trackById(id);
    if (!src) return;
    document.body.style.cursor = "grabbing";
    const onUp = (ev: PointerEvent) => {
      window.removeEventListener("pointerup", onUp);
      document.body.style.cursor = "";
      const row = document
        .elementFromPoint(ev.clientX, ev.clientY)
        ?.closest("[data-row-track-id]") as HTMLElement | null;
      const dropId = row?.dataset.rowTrackId;
      if (!dropId || dropId === id) return;
      setTracks((ts) => {
        const from = ts.findIndex((t) => t.id === id);
        const to = ts.findIndex((t) => t.id === dropId);
        if (from < 0 || to < 0) return ts;
        if (isVideoKind(ts[from].kind) !== isVideoKind(ts[to].kind)) return ts;
        const next = [...ts];
        const [moved] = next.splice(from, 1);
        next.splice(to, 0, moved);
        return next;
      });
      setHasUnsavedChanges(true);
    };
    window.addEventListener("pointerup", onUp);
  };
  /** Finds an unlocked track of `kind` under the pointer (for dragging clips across tracks). */
  const findDropTrack = (clientX: number, clientY: number, kind: TrackKind): string | null => {
    const el = document
      .elementFromPoint(clientX, clientY)
      ?.closest("[data-track-id]") as HTMLElement | null;
    if (!el || el.dataset.trackKind !== kind) return null;
    const t = tracks.find((x) => x.id === el.dataset.trackId);
    return t && !t.locked ? t.id : null;
  };
  const contentDuration = Math.max(...cues.map((c) => c.end), audioDuration, 1);
  const duration =
    dragLockDuration ??
    Math.max(contentDuration + (audioDuration > 0 ? 1.5 : 5), customSeqDuration, 10);
  durationRef.current = duration;
  const cueIndex = cues.findIndex(
    (c) => time >= c.start && time < c.end && cueSubtitleVisible(c),
  );
  const targetCueIndex = cueIndex >= 0 ? cueIndex : Math.min(selectedCue, cues.length - 1);
  const currentCue = cues[cueIndex];
  const words = currentCue?.text.trim().split(/\s+/).filter(Boolean) || [];
  const activeWord = getProportionalActiveWord(currentCue, time);
  const captionLines: { word: string; globalIndex: number }[][] = (() => {
    if (!currentCue || !words.length) return [];
    const wpl = Math.max(1, aiSettings.wordsPerLine || 4);
    const ml = Math.max(1, aiSettings.maxLines || 1);
    if (currentCue.text.includes("\n")) {
      const rawRows = currentCue.text
        .split(/\r?\n/)
        .map((r) => r.trim().split(/\s+/).filter(Boolean))
        .filter((r) => r.length > 0);
      if (rawRows.length > 0) {
        let gIdx = 0;
        return rawRows.map((row) =>
          row.map((word) => ({ word, globalIndex: gIdx++ })),
        );
      }
    }
    if (ml > 1 && words.length > wpl) {
      const rows: { word: string; globalIndex: number }[][] = [];
      for (let i = 0; i < words.length; i += wpl) {
        rows.push(
          words.slice(i, i + wpl).map((word, offset) => ({
            word,
            globalIndex: i + offset,
          })),
        );
      }
      if (rows.length > ml) {
        return [
          ...rows.slice(0, ml - 1),
          rows.slice(ml - 1).flat(),
        ];
      }
      return rows;
    }
    return [words.map((word, idx) => ({ word, globalIndex: idx }))];
  })();
  useEffect(() => {
    if (cueIndex >= 0) setSelectedCue(cueIndex);
  }, [cueIndex]);
  useEffect(() => {
    let active = true;
    fetch(`${API_BASE}/api/health`)
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then(
        (info: {
          ai?: {
            transcription?: string;
            alignment?: string;
            director?: string;
            broll_providers?: string[];
          };
          ai_engines?: {
            groq?: boolean;
            gemini?: boolean;
            unsplash?: boolean;
            pixabay?: boolean;
            broll_providers?: string[];
          };
        }) => {
          if (!active) return;
          setBackendOnline(true);
          if (info.ai_engines) {
            setAiEngineInfo({
              groq: info.ai_engines.groq,
              gemini: info.ai_engines.gemini,
              unsplash: info.ai_engines.unsplash,
              pixabay: info.ai_engines.pixabay,
              brollProviders: info.ai_engines.broll_providers,
            });
          } else if (info.ai) {
            const providers = info.ai.broll_providers || [];
            setAiEngineInfo({
              groq: Boolean(info.ai.transcription?.startsWith("groq:")),
              gemini: Boolean(info.ai.alignment?.startsWith("gemini:")),
              unsplash: providers.includes("unsplash"),
              pixabay: providers.includes("pixabay"),
              brollProviders: providers,
            });
          }
        },
      )
      .catch(() => {});
    fetch(`${API_BASE}/api/fonts`)
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((data: {
        presets?: { key: string; available?: boolean }[];
        custom?: { key: string; display_name: string }[];
      }) => {
        if (!active) return;
        setBackendOnline(true);
        if (data.custom?.length && !customFontKey) {
          setCustomFont(data.custom[0].display_name);
          setCustomFontKey(data.custom[0].key);
        }
        if (typeof FontFace !== "undefined") {
          const cssFamilyByKey: Record<string, string> = {
            "Cairo-Bold": "Cairo",
            "Tajawal-Bold": "Tajawal",
            "Almarai-ExtraBold": "Almarai",
            "Changa-Bold": "Changa",
            "Thmanyah-Bold": "Thmanyah-Bold",
            "DINNextLTArabic-Bold": "DINNextLTArabic-Bold",
            "LyonArabic-Bold": "LyonArabic-Bold",
          };
          for (const preset of data.presets || []) {
            if (!preset.available) continue;
            const cssFamily = cssFamilyByKey[preset.key];
            if (!cssFamily) continue;
            const weight = preset.key === "Almarai-ExtraBold" ? "800" : "700";
            const face = new FontFace(
              cssFamily,
              `url(${API_BASE}/api/fonts/file/${encodeURIComponent(preset.key)})`,
              { weight },
            );
            face
              .load()
              .then((loaded) => {
                if (active) document.fonts.add(loaded);
              })
              .catch(() => {});
          }
        }
      })
      .catch(() => {
        if (active) setBackendOnline(false);
      });
    fetch(`${API_BASE}/api/backgrounds`)
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((data: { backgrounds?: BackgroundItem[] }) => {
        if (!active) return;
        if (Array.isArray(data.backgrounds) && data.backgrounds.length > 0) {
          setBackgrounds(data.backgrounds);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);
  useLayoutEffect(() => {
    const line = captionRef.current;
    const preview = previewRef.current;
    if (!line || !preview) return;
    const fit = () => setCaptionScale(Math.min(1, (preview.clientWidth - 28) / Math.max(1, line.scrollWidth)));
    const observer = new ResizeObserver(fit);
    observer.observe(line);
    observer.observe(preview);
    fit();
    void document.fonts.ready.then(fit);
    return () => observer.disconnect();
  }, [currentCue?.text, style, font]);

  useLayoutEffect(() => {
    const lineEl = captionRef.current;
    const previewEl = previewRef.current;
    const wordEl = wordSpanRefs.current[activeWord];
    if (!lineEl || !previewEl || !wordEl || cueIndex < 0 || !words.length) {
      setHighlightBoxRect(null);
      prevCueIndexRef.current = cueIndex;
      return;
    }
    const updateBox = () => {
      const targetWordEl = wordSpanRefs.current[activeWord];
      if (!targetWordEl || !previewRef.current) return;
      const scalePx = previewRef.current.clientWidth / activeSeqWidth;
      const padXPx = style.padX * scalePx;
      const padYPx = style.padY * scalePx * 0.45;
      const sameCue = prevCueIndexRef.current === cueIndex;
      prevCueIndexRef.current = cueIndex;
      setHighlightBoxRect({
        x: targetWordEl.offsetLeft - padXPx,
        y: targetWordEl.offsetTop - padYPx,
        w: targetWordEl.offsetWidth + padXPx * 2,
        h: targetWordEl.offsetHeight + padYPx * 2,
        animate: sameCue,
      });
    };
    updateBox();
    void document.fonts.ready.then(updateBox);
  }, [
    cueIndex,
    activeWord,
    currentCue?.text,
    words.length,
    style.padX,
    style.padY,
    style.size,
    font,
    captionScale,
    zoom,
  ]);
  const notify = (message: string) => setToast(message);
  const recordSnapshot = () => {
    setHistory((h) => [
      ...h.slice(-49),
      {
        style: { ...style },
        cues: cues.map((c) => ({ ...c })),
        bgClips: bgClips.map((b) => ({ ...b })),
        overlayClips: overlayClips.map((o) => ({ ...o })),
        musicClips: musicClips.map((m) => ({ ...m })),
        aiSettings: { ...aiSettings },
      },
    ]);
    setFuture([]);
  };
  const update = <K extends keyof Style>(key: K, value: Style[K]) => {
    recordSnapshot();
    setStyle((s) => ({ ...s, [key]: value }));
  };
  const tlClipForKind = (
    kind: "speaker" | "voice",
    frame: number,
  ): TimelineClip | undefined => {
    const tl = useTimelineStore.getState();
    const kindByTrack = new Map(tl.tracks.map((t) => [t.id, t.kind]));
    const fallbackTrackId = kind === "speaker" ? "v1" : "a1";
    const clipsOfKind = tl.clips.filter(
      (c) =>
        kindByTrack.get(c.trackId) === kind ||
        (!kindByTrack.has(c.trackId) && c.trackId === fallbackTrackId),
    );
    return clipsOfKind.find((c) => frame >= c.startFrame && frame < c.endFrame);
  };

  const hasAnyClipsOfKind = (kind: "speaker" | "voice"): boolean => {
    const tl = useTimelineStore.getState();
    const kindByTrack = new Map(tl.tracks.map((t) => [t.id, t.kind]));
    const fallbackTrackId = kind === "speaker" ? "v1" : "a1";
    return tl.clips.some(
      (c) =>
        kindByTrack.get(c.trackId) === kind ||
        (!kindByTrack.has(c.trackId) && c.trackId === fallbackTrackId),
    );
  };

  const seek = (value: number) => {
    const next = Math.min(duration, Math.max(0, Number(value.toFixed(4))));
    const fps = activeSeqFpsRef.current;
    const frame = Math.round(next * fps);
    currentTimeRef.current = next;
    useNavigationStore
      .getState()
      .setPlayheadFrame(frame);
    setTime(next);
    const vceClip = tlClipForKind("voice", frame);
    const spkClip = tlClipForKind("speaker", frame);
    if (audioRef.current) {
      try {
        audioRef.current.currentTime = vceClip
          ? Math.max(0, next - (vceClip.startFrame / fps - vceClip.sourceIn))
          : next;
      } catch {}
    }
    if (speakerVideoRef.current) {
      try {
        speakerVideoRef.current.currentTime = spkClip
          ? Math.max(0, next - (spkClip.startFrame / fps - spkClip.sourceIn))
          : next;
      } catch {}
    }
  };
  const seekRef = useRef<(value: number) => void>(seek);
  seekRef.current = seek;
  const snapTime = (
    rawTime: number,
    ignoreIndex = -1,
    bypassSnap = false,
    activeDur = duration,
  ): number => {
    const clamped = Math.max(0, rawTime);
    if (!snapEnabled || bypassSnap) return Number(clamped.toFixed(3));
    const trackWidth = tracksRef.current?.getBoundingClientRect().width || 800;
    // 7 pixels of magnetic snap radius
    const threshold = (7 / trackWidth) * activeDur;
    const candidates = [0, time];
    if (audioDuration > 0) candidates.push(audioDuration);
    if (inPoint !== null) candidates.push(inPoint);
    if (outPoint !== null) candidates.push(outPoint);
    cues.forEach((c, idx) => {
      if (idx !== ignoreIndex) candidates.push(c.start, c.end);
    });
    let best = clamped;
    let bestDist = threshold;
    for (const pt of candidates) {
      const d = Math.abs(clamped - pt);
      if (d < bestDist) {
        bestDist = d;
        best = pt;
      }
    }
    return Number(best.toFixed(3));
  };
  const splitCueAtPlayhead = () => {
    const idx = cueIndex;
    if (idx < 0) return notify("Move playhead inside a subtitle cue to split (Ctrl+K).");
    const cue = cues[idx];
    if (time - cue.start < 0.1 || cue.end - time < 0.1)
      return notify("Playhead is too close to the cue edge to split.");
    const timings = getWordTimings(cue);
    let splitWordIdx = timings.findIndex((w) => time < (w.start + w.end) / 2);
    if (splitWordIdx <= 0) splitWordIdx = 1;
    if (splitWordIdx >= timings.length) splitWordIdx = timings.length - 1;
    const list = cue.text.trim().split(/\s+/).filter(Boolean);
    const firstText = list.slice(0, splitWordIdx).join(" ") || cue.text;
    const secondText = list.slice(splitWordIdx).join(" ") || cue.text;
    const cut = Number(time.toFixed(2));
    recordSnapshot();
    setCues((cs) => [
      ...cs.slice(0, idx),
      { start: cue.start, end: cut, text: firstText },
      { start: cut, end: cue.end, text: secondText },
      ...cs.slice(idx + 1),
    ]);
    setSelectedCue(idx + 1);
    notify(`Split cue #${idx + 1} at ${stamp(cut)}`);
  };
  const insertCueAtPlayhead = () => {
    const start = Number(time.toFixed(2));
    const nextCue = cues.find((c) => c.start > start + 0.05);
    const maxEnd = nextCue ? Math.max(start + 0.3, nextCue.start) : start + 1.8;
    const end = Number(Math.min(start + 1.5, maxEnd).toFixed(2));
    recordSnapshot();
    const nextList = [...cues, { start, end, text: "عنوان جديد" }].sort((a, b) => a.start - b.start);
    const newIdx = nextList.findIndex((c) => c.start === start && c.end === end);
    setCues(nextList);
    if (newIdx >= 0) {
      setSelectedCue(newIdx);
      setTimeout(() => cueTextRefs.current[newIdx]?.focus(), 30);
    }
    notify(`Inserted new cue at ${stamp(start)}`);
  };
  const selectAllCues = () => {
    if (!cues.length) return notify("No subtitle cues to select.");
    const all = cues.map((_, i) => i);
    setSelectedCues(all);
    setSelectedCue(0);
    notify(`Selected all ${cues.length} subtitle cues (press Del to remove all)`);
  };
  const clearAllCues = () => {
    if (!cues.length) return notify("Subtitles are already empty.");
    const count = cues.length;
    recordSnapshot();
    setCues([]);
    setSelectedCues([]);
    setSelectedCue(0);
    setHasUnsavedChanges(true);
    notify(`Cleared all ${count} subtitle cues (Ctrl+Z to undo).`);
  };
  const deleteSelectedCue = (ripple: boolean) => {
    if (!cues.length) return notify("No subtitle cues to delete.");
    const targets =
      selectedCues.length > 0
        ? Array.from(new Set(selectedCues)).filter((i) => i >= 0 && i < cues.length)
        : targetCueIndex >= 0 && targetCueIndex < cues.length
          ? [targetCueIndex]
          : [];
    if (!targets.length) return notify("Select one or more subtitle cues to delete.");

    const targetSet = new Set(targets);
    recordSnapshot();

    if (targets.length === 1) {
      const idx = targets[0];
      const target = cues[idx];
      const span = target ? target.end - target.start : 0;
      const nextList = cues
        .filter((_, i) => i !== idx)
        .map((c, i) =>
          ripple && i >= idx
            ? {
                ...c,
                start: Number(Math.max(0, c.start - span).toFixed(2)),
                end: Number(Math.max(0.1, c.end - span).toFixed(2)),
              }
            : c,
        );
      setCues(nextList);
      const nextSel = nextList.length ? Math.max(0, Math.min(idx, nextList.length - 1)) : 0;
      setSelectedCue(nextSel);
      setSelectedCues(nextList.length ? [nextSel] : []);
      setHasUnsavedChanges(true);
      notify(
        nextList.length === 0
          ? "Deleted last cue — timeline is now empty (press N or + Cue to add)"
          : ripple
            ? `Ripple deleted cue #${idx + 1}`
            : `Deleted cue #${idx + 1}`,
      );
      return;
    }

    // Multi-cue deletion (or all cues deleted)
    const remaining = cues.filter((_, i) => !targetSet.has(i));
    setCues(remaining);
    const nextSel = remaining.length ? 0 : 0;
    setSelectedCue(nextSel);
    setSelectedCues(remaining.length ? [0] : []);
    setHasUnsavedChanges(true);
    notify(
      remaining.length === 0
        ? `Removed all ${targets.length} subtitle cues (Ctrl+Z to undo)`
        : `Deleted ${targets.length} selected subtitle cues`,
    );
  };
  const extendCueToPlayhead = () => {
    const idx = targetCueIndex;
    const cue = cues[idx];
    if (!cue) return;
    recordSnapshot();
    setCues((cs) =>
      cs.map((c, i) => {
        if (i !== idx) return c;
        if (time < c.start) return { ...c, start: Number(time.toFixed(2)) };
        if (time > c.end) return { ...c, end: Number(time.toFixed(2)) };
        const distStart = Math.abs(time - c.start);
        const distEnd = Math.abs(c.end - time);
        return distStart < distEnd
          ? { ...c, start: Number(Math.min(c.end - 0.15, time).toFixed(2)) }
          : { ...c, end: Number(Math.max(c.start + 0.15, time).toFixed(2)) };
      }),
    );
    notify(`Extended cue #${idx + 1} to playhead`);
  };
  const mergeWithNextCue = () => {
    const idx = targetCueIndex;
    if (idx < 0 || idx >= cues.length - 1) return notify("Select a cue that has a following cue to merge.");
    recordSnapshot();
    setCues((cs) => [
      ...cs.slice(0, idx),
      {
        start: cs[idx].start,
        end: cs[idx + 1].end,
        text: `${cs[idx].text.trim()} ${cs[idx + 1].text.trim()}`.trim(),
      },
      ...cs.slice(idx + 2),
    ]);
    notify(`Merged cue #${idx + 1} & #${idx + 2}`);
  };
  const nudgeSelectedCue = (delta: number, trimOut = false) => {
    const activeTargets =
      selectedCues.length > 0 ? new Set(selectedCues) : new Set([targetCueIndex]);
    if (!cues.some((_, i) => activeTargets.has(i))) return;
    recordSnapshot();
    setCues((cs) =>
      cs.map((c, i) => {
        if (!activeTargets.has(i)) return c;
        if (trimOut) {
          return { ...c, end: Number(Math.max(c.start + 0.15, c.end + delta).toFixed(2)) };
        }
        const len = c.end - c.start;
        const nextStart = Math.max(0, c.start + delta);
        return {
          ...c,
          start: Number(nextStart.toFixed(2)),
          end: Number((nextStart + len).toFixed(2)),
        };
      }),
    );
  };
  const jumpEditPoint = (dir: -1 | 1) => {
    const eps = 0.015;
    const points = Array.from(new Set([0, ...cues.flatMap((c) => [c.start, c.end]), duration])).sort(
      (a, b) => a - b,
    );
    if (dir > 0) {
      const next = points.find((p) => p > time + eps) ?? duration;
      seek(next);
    } else {
      const prev = [...points].reverse().find((p) => p < time - eps) ?? 0;
      seek(prev);
    }
  };
  const stepWord = (dir: -1 | 1) => {
    const cue = currentCue || cues[targetCueIndex];
    if (!cue) return;
    const timings = getWordTimings(cue);
    if (!timings.length) return;
    const currentIdx = getProportionalActiveWord(cue, time);
    const nextIdx = Math.max(0, Math.min(timings.length - 1, currentIdx + dir));
    seek(timings[nextIdx].start + 0.005);
  };
  const exportSrtFile = () => {
    const blob = new Blob([cuesToSrt(cues)], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = srtName || "medsub-captions.srt";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    notify("Exported edited .srt subtitle file.");
  };
  useEffect(() => {
    if (toast) {
      const id = setTimeout(() => setToast(""), 4000);
      return () => clearTimeout(id);
    }
  }, [toast]);
  useEffect(() => {
    if (!audioFile) {
      setWaveformPeaks([]);
      setVideoThumbnails([]);
      setDetectedSilences([]);
      return;
    }
    const url = URL.createObjectURL(audioFile);
    setAudioUrl(url);

    // 1. Decode real 160-bar acoustic peak waveform via Web Audio API + client-side silence detector
    let cancelled = false;
    const decodeAudioPeaks = async () => {
      try {
        const arrayBuf = await audioFile.arrayBuffer();
        if (cancelled) return;
        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        const ctx = new AudioCtx();
        const audioBuf = await ctx.decodeAudioData(arrayBuf.slice(0));
        void ctx.close();
        if (cancelled) return;
        const raw = audioBuf.getChannelData(0);
        const bars = 160;
        const blockSize = Math.max(1, Math.floor(raw.length / bars));
        const peaks: number[] = [];
        for (let i = 0; i < bars; i++) {
          let sum = 0;
          const start = i * blockSize;
          const step = Math.max(1, Math.floor(blockSize / 64));
          let count = 0;
          for (let j = 0; j < blockSize && start + j < raw.length; j += step) {
            sum += Math.abs(raw[start + j]);
            count++;
          }
          peaks.push(count > 0 ? sum / count : 0);
        }
        const maxPeak = Math.max(...peaks, 0.01);
        const normalized = peaks.map((p) => Math.min(1, p / maxPeak));
        setWaveformPeaks(normalized);

        // Also highlight candidate silence zones visually on Track A1 waveform
        const dur = audioBuf.duration;
        const silences: { start: number; end: number; duration: number }[] = [];
        let silStart: number | null = null;
        for (let i = 0; i < normalized.length; i++) {
          const t = (i / normalized.length) * dur;
          if (normalized[i] < 0.065) {
            if (silStart === null) silStart = t;
          } else if (silStart !== null) {
            if (t - silStart >= minSilenceSec) {
              silences.push({ start: Number(silStart.toFixed(2)), end: Number(t.toFixed(2)), duration: Number((t - silStart).toFixed(2)) });
            }
            silStart = null;
          }
        }
        if (silStart !== null && dur - silStart >= minSilenceSec) {
          silences.push({ start: Number(silStart.toFixed(2)), end: Number(dur.toFixed(2)), duration: Number((dur - silStart).toFixed(2)) });
        }
        setDetectedSilences(silences);
      } catch {
        // Fallback if browser cannot decode container audio directly
      }
    };
    void decodeAudioPeaks();

    // 2. If video file, sample 8 thumbnail frames for the Premiere V1 Filmstrip track
    if (/\.(mp4|mov|mkv|webm)$/i.test(audioFile.name)) {
      const vid = document.createElement("video");
      vid.src = url;
      vid.muted = true;
      vid.playsInline = true;
      vid.preload = "auto";
      const thumbs: string[] = [];
      vid.onloadedmetadata = async () => {
        const d = vid.duration || 10;
        const vw = vid.videoWidth || 1080;
        const vh = vid.videoHeight || 1920;
        // Detect aspect ratio and default sequence resolution to 9:16 (1080×1920)
        // while recording source dimensions and matching standard canvas presets
        const ratio = vw / Math.max(1, vh);
        let seqW = 1080;
        let seqH = 1920;
        let seqA = "9:16";
        if (ratio > 1.35) {
          seqW = 1920;
          seqH = 1080;
          seqA = "16:9";
        } else if (Math.abs(ratio - 1.0) < 0.12) {
          seqW = 1080;
          seqH = 1080;
          seqA = "1:1";
        }
        setAiSettings((prev) => ({
          ...prev,
          seqWidth: prev.seqWidth || seqW,
          seqHeight: prev.seqHeight || seqH,
          seqAspect: prev.seqAspect || seqA,
        }));
        const c = document.createElement("canvas");
        c.width = 72;
        c.height = 128;
        const cx = c.getContext("2d");
        const count = 8;
        for (let i = 0; i < count; i++) {
          if (cancelled) return;
          const targetT = Math.min(d - 0.05, Math.max(0.05, ((i + 0.5) / count) * d));
          await new Promise<void>((resolve) => {
            const onSeeked = () => {
              vid.removeEventListener("seeked", onSeeked);
              if (cx) {
                cx.drawImage(vid, 0, 0, c.width, c.height);
                thumbs.push(c.toDataURL("image/jpeg", 0.65));
              }
              resolve();
            };
            vid.addEventListener("seeked", onSeeked);
            vid.currentTime = targetT;
          });
        }
        if (!cancelled) setVideoThumbnails(thumbs);
      };
    } else {
      setVideoThumbnails([]);
    }

    return () => {
      cancelled = true;
      URL.revokeObjectURL(url);
    };
  }, [audioFile, minSilenceSec]);
  const getSpeakerClipOffsetSec = (frame: number, fps: number): number => {
    const spk = tlClipForKind("speaker", frame);
    return spk ? spk.startFrame / fps - spk.sourceIn : 0;
  };
  const getVoiceClipOffsetSec = (frame: number, fps: number): number => {
    const vce = tlClipForKind("voice", frame);
    return vce ? vce.startFrame / fps - vce.sourceIn : 0;
  };

  const pausePlaybackNow = () => {
    const audioEl = audioRef.current;
    const videoEl = speakerVideoRef.current;
    const musicEl = musicAudioRef.current;
    audioEl?.pause();
    videoEl?.pause();
    musicEl?.pause();

    const fps = activeSeqFpsRef.current;
    const approxFrame = Math.round(currentTimeRef.current * fps);
    let exactSec = currentTimeRef.current;
    if (
      audioUrl &&
      audioEl &&
      audioEl.readyState >= 1 &&
      Number.isFinite(audioEl.currentTime) &&
      (Boolean(tlClipForKind("voice", approxFrame)) || !hasAnyClipsOfKind("voice"))
    ) {
      exactSec = audioEl.currentTime + getVoiceClipOffsetSec(approxFrame, fps);
    } else if (
      videoEl &&
      videoEl.readyState >= 2 &&
      Number.isFinite(videoEl.currentTime) &&
      Boolean(tlClipForKind("speaker", approxFrame))
    ) {
      exactSec = videoEl.currentTime + getSpeakerClipOffsetSec(approxFrame, fps);
    }

    const maxDur = durationRef.current > 0 ? durationRef.current : exactSec;
    exactSec = Math.min(maxDur, Math.max(0, Number(exactSec.toFixed(4))));
    const exactFrame = Math.round(exactSec * fps);

    if (audioEl && audioUrl) {
      const targetAudSec = Math.max(
        0,
        exactSec - getVoiceClipOffsetSec(exactFrame, fps),
      );
      try {
        if (Math.abs(audioEl.currentTime - targetAudSec) > 0.005) {
          audioEl.currentTime = targetAudSec;
        }
      } catch {}
    }
    if (videoEl) {
      const targetVidSec = Math.max(
        0,
        exactSec - getSpeakerClipOffsetSec(exactFrame, fps),
      );
      try {
        if (Math.abs(videoEl.currentTime - targetVidSec) > 0.005) {
          videoEl.currentTime = targetVidSec;
        }
      } catch {}
    }

    currentTimeRef.current = exactSec;
    playingRef.current = false;
    shuttleRateRef.current = 1;
    useNavigationStore.getState().setPlayheadFrame(exactFrame);
    setPlaying(false);
    setShuttleRate(1);
    setTime(exactSec);
  };
  const pausePlaybackRef = useRef<() => void>(pausePlaybackNow);
  pausePlaybackRef.current = pausePlaybackNow;

  useEffect(() => {
    if (!playing) {
      audioRef.current?.pause();
      speakerVideoRef.current?.pause();
      musicAudioRef.current?.pause();
      return;
    }
    const fps = activeSeqFpsRef.current;
    const initSec = currentTimeRef.current;
    const initFrame = Math.round(initSec * fps);
    const mediaInitialized =
      Boolean(audioUrl) &&
      initializedMediaKeyRef.current === `${activeSequenceId}::${audioUrl}`;
    const initVoiceClip = tlClipForKind("voice", initFrame);
    const initSpeakerClip = tlClipForKind("speaker", initFrame);
    const voiceActiveAtInit = Boolean(initVoiceClip) || !mediaInitialized;
    const speakerActiveAtInit = Boolean(initSpeakerClip) || !mediaInitialized;

    if (audioRef.current) {
      if (shuttleRate > 0 && voiceActiveAtInit) {
        if (audioUrl && audioRef.current.readyState >= 1) {
          const targetAudSec = Math.max(
            0,
            initSec - getVoiceClipOffsetSec(initFrame, fps),
          );
          try {
            if (Math.abs(audioRef.current.currentTime - targetAudSec) > 0.02) {
              audioRef.current.currentTime = targetAudSec;
            }
          } catch {}
        }
        audioRef.current.playbackRate = Math.min(4, Math.max(0.25, shuttleRate));
        audioRef.current.play().catch(() => notify("Media could not play. Check the uploaded file."));
      } else {
        audioRef.current.pause();
      }
    }
    if (speakerVideoRef.current) {
      if (shuttleRate > 0 && speakerActiveAtInit) {
        if (speakerVideoRef.current.readyState >= 1) {
          const targetVidSec = Math.max(
            0,
            initSec - getSpeakerClipOffsetSec(initFrame, fps),
          );
          try {
            if (Math.abs(speakerVideoRef.current.currentTime - targetVidSec) > 0.02) {
              speakerVideoRef.current.currentTime = targetVidSec;
            }
          } catch {}
        }
        speakerVideoRef.current.playbackRate = Math.min(4, Math.max(0.25, shuttleRate));
        speakerVideoRef.current.play().catch(() => {});
      } else {
        speakerVideoRef.current.pause();
      }
    }
    let previous = performance.now();
    let rafId = 0;
    const tick = (now: number) => {
      const delta = ((now - previous) / 1000) * shuttleRate;
      previous = now;

      const audioEl = audioRef.current;
      const videoEl = speakerVideoRef.current;
      const activeFps = activeSeqFpsRef.current;
      const approxFrame = Math.round(currentTimeRef.current * activeFps);
      const curVoiceClip = tlClipForKind("voice", approxFrame);
      const curSpeakerClip = tlClipForKind("speaker", approxFrame);
      const isInitNow =
        Boolean(audioUrl) &&
        initializedMediaKeyRef.current === `${activeSequenceId}::${audioUrl}`;
      const voiceAllowed = Boolean(curVoiceClip) || !isInitNow;
      const speakerAllowed = Boolean(curSpeakerClip) || !isInitNow;

      const useAudioClock = Boolean(
        voiceAllowed &&
          audioUrl &&
          audioEl &&
          !audioEl.paused &&
          audioEl.readyState >= 1 &&
          shuttleRate > 0 &&
          Number.isFinite(audioEl.currentTime) &&
          (audioEl.duration > 0 || audioEl.currentTime > 0),
      );
      const useVideoClock = Boolean(
        !useAudioClock &&
          speakerAllowed &&
          videoEl &&
          !videoEl.paused &&
          videoEl.readyState >= 2 &&
          shuttleRate > 0 &&
          Number.isFinite(videoEl.currentTime) &&
          Number.isFinite(videoEl.duration) &&
          videoEl.duration > 0,
      );

      let next: number;
      if (useAudioClock) {
        next = audioEl!.currentTime + getVoiceClipOffsetSec(approxFrame, activeFps);
      } else if (useVideoClock) {
        const offsetSec = getSpeakerClipOffsetSec(approxFrame, activeFps);
        next = videoEl!.currentTime + offsetSec;
      } else {
        next = currentTimeRef.current + delta;
      }

      const resolvedNextFrame = Math.round(next * activeFps);
      const nextVoiceClip = tlClipForKind("voice", resolvedNextFrame);
      const nextSpeakerClip = tlClipForKind("speaker", resolvedNextFrame);
      const nextVoiceAllowed = Boolean(nextVoiceClip) || !isInitNow;
      const nextSpeakerAllowed = Boolean(nextSpeakerClip) || !isInitNow;

      if (audioEl && audioUrl) {
        if (!nextVoiceAllowed) {
          if (!audioEl.paused) audioEl.pause();
        } else if (shuttleRate > 0 && audioEl.paused) {
          const targetAudSec = Math.max(
            0,
            next - getVoiceClipOffsetSec(resolvedNextFrame, activeFps),
          );
          try {
            if (Math.abs(audioEl.currentTime - targetAudSec) > 0.04) {
              audioEl.currentTime = targetAudSec;
            }
          } catch {}
          audioEl.playbackRate = Math.min(4, Math.max(0.25, shuttleRate));
          audioEl.play().catch(() => {});
        }
      }

      if (videoEl) {
        if (!nextSpeakerAllowed) {
          if (!videoEl.paused) videoEl.pause();
        } else if (videoEl.readyState >= 2) {
          const offsetSec = getSpeakerClipOffsetSec(resolvedNextFrame, activeFps);
          const targetVidSec = Math.max(0, next - offsetSec);
          if (useAudioClock && Math.abs(videoEl.currentTime - targetVidSec) > 0.04) {
            try {
              videoEl.currentTime = targetVidSec;
            } catch {}
          }
          if (shuttleRate > 0 && videoEl.paused) {
            try {
              if (Math.abs(videoEl.currentTime - targetVidSec) > 0.04) {
                videoEl.currentTime = targetVidSec;
              }
            } catch {}
            videoEl.playbackRate = Math.min(4, Math.max(0.25, shuttleRate));
            videoEl.play().catch(() => {});
          }
        }
      }

      const loopStart =
        inPoint !== null && outPoint !== null && outPoint > inPoint
          ? inPoint
          : loopEnabled && cues[targetCueIndex]
            ? cues[targetCueIndex].start
            : 0;
      const loopEnd =
        inPoint !== null && outPoint !== null && outPoint > inPoint
          ? outPoint
          : loopEnabled && cues[targetCueIndex]
            ? cues[targetCueIndex].end
            : duration;

      if (loopEnabled && shuttleRate > 0 && next >= loopEnd) {
        seekRef.current(loopStart);
        lastUiTimeSyncMsRef.current = now;
        rafId = window.requestAnimationFrame(tick);
        return;
      }
      if (next >= duration) {
        if (loopEnabled) {
          seekRef.current(loopStart);
          lastUiTimeSyncMsRef.current = now;
          rafId = window.requestAnimationFrame(tick);
          return;
        }
        currentTimeRef.current = duration;
        playingRef.current = false;
        audioRef.current?.pause();
        speakerVideoRef.current?.pause();
        useNavigationStore
          .getState()
          .setPlayheadFrame(Math.round(duration * activeFps));
        setPlaying(false);
        setShuttleRate(1);
        setTime(duration);
        return;
      }
      if (next <= 0 && shuttleRate < 0) {
        currentTimeRef.current = 0;
        playingRef.current = false;
        audioRef.current?.pause();
        speakerVideoRef.current?.pause();
        useNavigationStore.getState().setPlayheadFrame(0);
        setPlaying(false);
        setShuttleRate(1);
        setTime(0);
        return;
      }

      const clampedNext = Math.max(0, next);
      currentTimeRef.current = clampedNext;
      const nextFrame = Math.round(clampedNext * activeFps);
      const nav = useNavigationStore.getState();
      if (nav.playheadFrame !== nextFrame) {
        nav.setPlayheadFrame(nextFrame);
      }
      if (now - lastUiTimeSyncMsRef.current >= 120) {
        lastUiTimeSyncMsRef.current = now;
        setTime(clampedNext);
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [playing, shuttleRate, duration, audioUrl, loopEnabled, inPoint, outPoint, targetCueIndex]);
  useEffect(() => {
    const scroller = timelineScrollRef.current;
    if (!scroller || timelineZoom <= 1) return;
    const playheadX = (time / duration) * scroller.scrollWidth;
    const viewLeft = scroller.scrollLeft;
    const viewRight = viewLeft + scroller.clientWidth;
    if (playheadX < viewLeft + 40 || playheadX > viewRight - 40) {
      scroller.scrollLeft = Math.max(0, playheadX - scroller.clientWidth * 0.35);
    }
  }, [time, duration, timelineZoom]);
  const nleShortcutActionsRef = useRef<{
    onTogglePlay: () => void;
    onShuttle: (direction: -1 | 0 | 1) => void;
    onToggleSnap: (enabled: boolean) => void;
    onSetInMark: (frame: number) => void;
    onSetOutMark: (frame: number) => void;
    onDelete: () => void;
    onRippleDelete: () => void;
    onFitZoom: (zoom: number) => void;
    onUndo: () => void;
    onRedo: () => void;
  } | null>(null);

  nleShortcutActionsRef.current = {
    onTogglePlay: () => {
      if (playingRef.current) {
        pausePlaybackNow();
        return;
      }
      setShuttleRate(1);
      if (currentTimeRef.current >= duration) seek(0);
      playingRef.current = true;
      setPlaying(true);
    },
    onShuttle: (direction) => {
      if (direction === 0) {
        pausePlaybackNow();
        return;
      }
      if (direction > 0) {
        if (!playingRef.current || shuttleRateRef.current < 0) {
          setShuttleRate(1);
          if (currentTimeRef.current >= duration) seek(0);
          playingRef.current = true;
          setPlaying(true);
        } else {
          const speeds = [1, 1.5, 2, 4];
          const nextIdx = Math.min(speeds.length - 1, speeds.indexOf(shuttleRateRef.current) + 1);
          setShuttleRate(speeds[nextIdx] ?? 2);
        }
        return;
      }
      if (!playingRef.current || shuttleRateRef.current > 0) {
        setShuttleRate(-1);
        playingRef.current = true;
        setPlaying(true);
      } else {
        const speeds = [-1, -2, -4];
        const nextIdx = Math.min(speeds.length - 1, speeds.indexOf(shuttleRate) + 1);
        setShuttleRate(speeds[nextIdx] ?? -2);
      }
    },
    onToggleSnap: (enabled) => {
      setSnapEnabled(enabled);
      notify(enabled ? "Timeline snapping ON (N)" : "Timeline snapping OFF");
    },
    onSetInMark: (frame) => {
      const pt = Number((frame / activeSeqFps).toFixed(2));
      setInPoint(pt);
      if (outPoint !== null && outPoint <= pt) setOutPoint(null);
      notify(`Marked In point at ${stamp(pt)}`);
    },
    onSetOutMark: (frame) => {
      const pt = Number((frame / activeSeqFps).toFixed(2));
      setOutPoint(pt);
      if (inPoint !== null && inPoint >= pt) setInPoint(null);
      notify(`Marked Out point at ${stamp(pt)}`);
    },
    onDelete: () => {
      if (useTimelineStore.getState().selectedClipIds.length > 0) {
        editingEngine.deleteSelectedOrIds(undefined, false);
      } else {
        deleteSelectedCue(false);
      }
    },
    onRippleDelete: () => {
      if (useTimelineStore.getState().selectedClipIds.length > 0) {
        editingEngine.rippleDeleteClips();
      } else {
        deleteSelectedCue(true);
      }
    },
    onFitZoom: (zoomVal) => {
      setTimelineZoom(zoomVal);
      notify("Timeline zoom fit to sequence (\\)");
    },
    onUndo: () => {
      const h = useHistoryStore.getState();
      if (h.canUndo) {
        h.undo();
      } else {
        undo();
      }
    },
    onRedo: () => {
      const h = useHistoryStore.getState();
      if (h.canRedo) {
        h.redo();
      } else {
        redo();
      }
    },
  };

  const renderClipBody = useCallback((clip: TimelineClip) => {
    if (clip.mediaType === "audio") {
      return <WaveformRenderer clip={clip} apiBase={API_BASE} />;
    }
    if (
      clip.mediaType === "video" ||
      clip.mediaType === "image" ||
      clip.mediaType === "nested_sequence"
    ) {
      return <ThumbnailStrip clip={clip} apiBase={API_BASE} />;
    }
    return null;
  }, []);

  const handleTimelineSeekFrame = useCallback((frame: number) => {
    seekRef.current(frame / activeSeqFpsRef.current);
  }, []);

  const handleDragStartClip = useCallback(
    (e: React.PointerEvent, clip: TimelineClip, mode: ClipDragMode) => {
      const selectedIds = useTimelineStore.getState().selectedClipIds;
      const isEdgeMode = mode !== "CLIP_MOVE";
      const draggedClipIds = isEdgeMode
        ? [clip.id]
        : selectedIds.includes(clip.id) && selectedIds.length > 0
          ? [clip.id, ...selectedIds.filter((id) => id !== clip.id)]
          : [clip.id];
      timelineDragController.attachPointerListeners(
        {
          type: mode,
          draggedClipIds,
          initialTrackId: clip.trackId,
          initialFrame: clip.startFrame,
        },
        e,
      );
    },
    [],
  );

  const handleOpenSubtitleStyle = useCallback(() => {
    setWorkspaceTab("captions");
  }, []);

  const handleTogglePlayMonitor = useCallback(() => {
    nleShortcutActionsRef.current?.onTogglePlay();
  }, []);

  const handleStepFrameMonitor = useCallback((delta: number) => {
    pausePlaybackRef.current();
    seekRef.current(currentTimeRef.current + delta / activeSeqFpsRef.current);
  }, []);

  useEffect(() => {
    if (currentView !== "editor" || modal) return;
    return registerGlobalNleShortcuts({
      onTogglePlay: () => nleShortcutActionsRef.current?.onTogglePlay(),
      onShuttle: (dir) => nleShortcutActionsRef.current?.onShuttle(dir),
      onToggleSnap: (enabled) => nleShortcutActionsRef.current?.onToggleSnap(enabled),
      onSetInMark: (frame) => nleShortcutActionsRef.current?.onSetInMark(frame),
      onSetOutMark: (frame) => nleShortcutActionsRef.current?.onSetOutMark(frame),
      onDelete: () => nleShortcutActionsRef.current?.onDelete(),
      onRippleDelete: () => nleShortcutActionsRef.current?.onRippleDelete(),
      onFitZoom: (zoomVal) => nleShortcutActionsRef.current?.onFitZoom(zoomVal),
      onUndo: () => nleShortcutActionsRef.current?.onUndo(),
      onRedo: () => nleShortcutActionsRef.current?.onRedo(),
    });
  }, [currentView, modal]);

  useEffect(() => {
    const keydown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const inField = target.matches("input, textarea, select, [contenteditable]");
      if (e.key === "Escape") {
        if (inField) {
          target.blur();
          return;
        }
        if (modal && !rendering) {
          setModal(null);
          return;
        }
      }
      const mod = e.ctrlKey || e.metaKey;
      // App-level Ctrl/Cmd shortcuts (project/file/cue ops) that do not collide with NLE shortcuts
      if (!inField && mod) {
        const k = e.key.toLowerCase();
        if (k === "a") {
          e.preventDefault();
          selectAllCues();
          return;
        }
        if (k === "s") {
          e.preventDefault();
          if (e.shiftKey) handleSaveProjectAs();
          else handleSaveProject();
          return;
        }
        if (k === "o") {
          e.preventDefault();
          handleOpenProject();
          return;
        }
        if (k === "n") {
          e.preventDefault();
          setShowNewProjectModal(true);
          return;
        }
        if (k === "k") {
          e.preventDefault();
          splitCueAtPlayhead();
          return;
        }
        if (k === "j") {
          e.preventDefault();
          mergeWithNextCue();
          return;
        }
        if (k === "x" && e.shiftKey) {
          e.preventDefault();
          setInPoint(null);
          setOutPoint(null);
          notify("Cleared In & Out points");
          return;
        }
        if (k === "i") {
          e.preventDefault();
          srtInput.current?.click();
          return;
        }
        if (k === "s" && e.shiftKey) {
          e.preventDefault();
          exportSrtFile();
          return;
        }
        if (k === "m" && !e.shiftKey) {
          e.preventDefault();
          if (!rendering) setModal("export");
          return;
        }
        if (e.key === "/") {
          e.preventDefault();
          setModal((m) => (m === "help" ? null : "help"));
          return;
        }
      }
      if (inField || modal) return;

      // Alt + Arrow: Nudge cue timing (or Ctrl+Alt+Arrow to trim Out point)
      if (e.altKey && (e.code === "ArrowLeft" || e.code === "ArrowRight")) {
        e.preventDefault();
        const dir = e.code === "ArrowRight" ? 1 : -1;
        const step = e.shiftKey ? 0.25 : 0.05;
        nudgeSelectedCue(dir * step, mod);
        return;
      }

      if (e.code === "Home") {
        e.preventDefault();
        seek(0);
        return;
      }
      if (e.code === "End") {
        e.preventDefault();
        seek(duration);
        return;
      }

      // Frame & Edit-Point Navigation
      if (e.code === "ArrowLeft") {
        e.preventDefault();
        setPlaying(false);
        seek(time - (e.shiftKey ? 5 : 1) / activeSeqFps);
        return;
      }
      if (e.code === "ArrowRight") {
        e.preventDefault();
        setPlaying(false);
        seek(time + (e.shiftKey ? 5 : 1) / activeSeqFps);
        return;
      }
      if (e.code === "ArrowUp") {
        e.preventDefault();
        jumpEditPoint(-1);
        return;
      }
      if (e.code === "ArrowDown") {
        e.preventDefault();
        jumpEditPoint(1);
        return;
      }
      if (e.key === "[" || e.key === ";") {
        e.preventDefault();
        stepWord(-1);
        return;
      }
      if (e.key === "]" || e.key === "'") {
        e.preventDefault();
        stepWord(1);
        return;
      }
      if (e.key === "e" || e.key === "E") {
        e.preventDefault();
        extendCueToPlayhead();
        return;
      }
      if (e.key === "s" || e.key === "S") {
        e.preventDefault();
        setSnapEnabled((v) => {
          notify(!v ? "Timeline snapping ON (S)" : "Timeline snapping OFF");
          return !v;
        });
        return;
      }
      if (mod && (e.key === "=" || e.key === "+")) {
        e.preventDefault();
        resizeTracks((t) => isVideoKind(t.kind), 12);
        notify("Expanded video tracks height (Ctrl+=)");
        return;
      }
      if (mod && (e.key === "-" || e.key === "_")) {
        e.preventDefault();
        resizeTracks((t) => isVideoKind(t.kind), -12);
        notify("Collapsed video tracks height (Ctrl+-)");
        return;
      }
      if (e.altKey && (e.key === "=" || e.key === "+")) {
        e.preventDefault();
        resizeTracks((t) => !isVideoKind(t.kind), 12);
        notify("Expanded audio tracks height (Alt+=)");
        return;
      }
      if (e.altKey && (e.key === "-" || e.key === "_")) {
        e.preventDefault();
        resizeTracks((t) => !isVideoKind(t.kind), -12);
        notify("Collapsed audio tracks height (Alt+-)");
        return;
      }
      // Horizontal Timeline Zoom
      if ((e.key === "=" || e.key === "+") && !e.shiftKey) {
        e.preventDefault();
        setTimelineZoom((z) => Math.min(8, Number((z * 1.4).toFixed(2))));
        return;
      }
      if ((e.key === "-" || e.key === "_") && !e.shiftKey) {
        e.preventDefault();
        setTimelineZoom((z) => Math.max(1, Number((z / 1.4).toFixed(2))));
        return;
      }

      // Monitor, Transcript & Help
      if (e.key === "`" || e.key === "~") {
        e.preventDefault();
        if (document.fullscreenElement) void document.exitFullscreen();
        else void (canvasAreaRef.current || previewRef.current)?.requestFullscreen().catch(() => {});
        return;
      }
      if (e.key === "t" || e.key === "T" || e.code === "Enter") {
        e.preventDefault();
        const el = cueTextRefs.current[targetCueIndex];
        if (el) {
          el.focus();
          el.select();
        }
        return;
      }
      if (e.key === "?") {
        e.preventDefault();
        setModal("help");
      }
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  });
  const syncAiDimensionsToActiveSequence = (nextAi: AISettingsConfig) => {
    const seqStore = useSequenceStore.getState();
    const activeId = seqStore.activeSequenceId;
    const width = Math.max(16, Math.round(nextAi.seqWidth || 1080));
    const height = Math.max(16, Math.round(nextAi.seqHeight || 1920));
    const fps = Math.max(1, Math.round(nextAi.fps || 30));
    const aspectRatio =
      nextAi.seqAspect === "16:9" ||
      nextAi.seqAspect === "1:1" ||
      nextAi.seqAspect === "9:16"
        ? nextAi.seqAspect
        : "custom";
    seqStore.updateSequenceConfig(activeId, {
      width,
      height,
      aspectRatio,
      fps,
    });
  };
  const updateAISetting = <K extends keyof AISettingsConfig>(
    key: K,
    value: AISettingsConfig[K],
  ) => {
    setAiSettings((prev) => {
      const next = { ...prev, [key]: value };
      if (
        key === "seqWidth" ||
        key === "seqHeight" ||
        key === "seqAspect" ||
        key === "fps"
      ) {
        queueMicrotask(() => syncAiDimensionsToActiveSequence(next));
      }
      return next;
    });
    setHasUnsavedChanges(true);
  };
  const batchUpdateAISettings = (updates: Partial<AISettingsConfig>) => {
    setAiSettings((prev) => {
      const next = { ...prev, ...updates };
      if (
        "seqWidth" in updates ||
        "seqHeight" in updates ||
        "seqAspect" in updates ||
        "fps" in updates
      ) {
        queueMicrotask(() => syncAiDimensionsToActiveSequence(next));
      }
      return next;
    });
    setHasUnsavedChanges(true);
  };
  const updateCaptionLayout = (nextWordsPerLine: number, nextMaxLines: number) => {
    const wpl = Math.max(1, Math.min(6, nextWordsPerLine));
    const ml = Math.max(1, Math.min(2, nextMaxLines));
    setAiSettings((prev) => ({
      ...prev,
      wordsPerLine: wpl,
      maxLines: ml,
    }));
    if (cues.length > 0) {
      recordSnapshot();
      const rechunked = rechunkCuesByLayout(cues, wpl, ml);
      setCues(rechunked);
      setSelectedCue((prev) => Math.max(0, Math.min(prev, Math.max(0, rechunked.length - 1))));
      setSelectedCues([0]);
      notify(
        `Layout updated: ${wpl} word${wpl > 1 ? "s" : ""}/line × ${ml} line${ml > 1 ? "s" : ""} (${rechunked.length} cues)`,
      );
    }
    setHasUnsavedChanges(true);
  };
  /** Box color scope: "selected" edits only chosen captions, "all" edits every caption. */
  const [boxScope, setBoxScope] = useState<"selected" | "all">("selected");
  const boxTargets = (): number[] =>
    selectedCues.length
      ? selectedCues
      : [selectedCue >= 0 && selectedCue < cues.length ? selectedCue : Math.max(0, cueIndex)];
  const applyBoxColor = (hex: string | null) => {
    recordSnapshot();
    if (boxScope === "all") {
      if (hex) update("box", hex);
      setCues((prev) =>
        prev.map((c) => {
          if (!c.visual_plan?.highlight_color_override) return c;
          const { highlight_color_override: _drop, ...rest } = c.visual_plan;
          return { ...c, visual_plan: rest as VisualCuePlan };
        }),
      );
    } else {
      const targets = new Set(boxTargets());
      setCues((prev) =>
        prev.map((c, idx) => {
          if (!targets.has(idx)) return c;
          const plan: VisualCuePlan = c.visual_plan || {
            cue_index: idx,
            emphasis_type: "normal",
            emoji_or_icon: "",
            broll_query: "",
            motion_graphic: "none",
            graphic_text: "",
            sfx_trigger: "none",
          };
          const next = { ...plan };
          if (hex) next.highlight_color_override = hex;
          else delete next.highlight_color_override;
          return { ...c, visual_plan: next };
        }),
      );
    }
    setHasUnsavedChanges(true);
  };
  const boxShownColor = (): string => {
    if (boxScope === "all") return style.box;
    return cues[boxTargets()[0]]?.visual_plan?.highlight_color_override || style.box;
  };
  const updateCueVisualPlan = (    cueIdx: number,
    patch: Partial<VisualCuePlan>,
  ) => {
    recordSnapshot();
    setCues((prev) =>
      prev.map((c, idx) => {
        if (idx !== cueIdx) return c;
        const currentPlan: VisualCuePlan = c.visual_plan || {
          cue_index: idx,
          emphasis_type: "normal",
          emoji_or_icon: "🔥",
          broll_query: "",
          motion_graphic: "none",
          graphic_text: "",
          sfx_trigger: "none",
        };
        return {
          ...c,
          visual_plan: { ...currentPlan, ...patch },
        };
      }),
    );
    setHasUnsavedChanges(true);
  };
  const autoTranscribeAudio = async (
    customFile?: File,
    customLang?: TargetLanguage,
  ) => {
    const targetFile = customFile || audioFile;
    const lang = customLang || aiSettings.targetLanguage;
    const wpl = aiSettings.wordsPerLine || 4;
    const ml = aiSettings.maxLines || 1;
    if (!targetFile) {
      notify("Upload an audio file (.wav/.mp3/.m4a) first, or click Upload Audio.");
      audioInput.current?.click();
      return;
    }
    setTranscribing(true);
    notify(`✨ AI Transcribing & Directing (${wpl} words/line × ${ml} line${ml > 1 ? "s" : ""})...`);
    try {
      const form = new FormData();
      form.append("audio_file", targetFile);
      form.append("target_language", lang);
      form.append("words_per_line", String(wpl));
      form.append("max_lines", String(ml));
      form.append("generate_visual_plan", "true");
      const resp = await fetch(`${API_BASE}/api/transcribe-and-direct`, {
        method: "POST",
        body: form,
      });
      if (!resp.ok) {
        const errData = await resp.json().catch(() => ({}));
        throw new Error(errData.detail || `Transcription failed (${resp.status})`);
      }
      const data = (await resp.json()) as {
        cues: Cue[];
        srt_text?: string;
        target_language: TargetLanguage;
        engine_used?: string;
      };
      if (data.cues && data.cues.length > 0) {
        recordSnapshot();
        setCues(data.cues);
        setSrtName(`${targetFile.name.replace(/\.[^.]+$/, "")}_${lang}.srt`);
        setSelectedCue(0);
        seek(data.cues[0].start);
        setAiEngineInfo((prev) => ({ ...prev, lastEngineUsed: data.engine_used }));
        setHasUnsavedChanges(true);
        notify(
          `✨ Generated ${data.cues.length} cues + AI visual plan (${data.engine_used || "hybrid"})!`,
        );
      } else {
        notify("No spoken words detected in audio.");
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : "AI Transcription failed.");
    } finally {
      setTranscribing(false);
    }
  };
  const translateAllCues = async (customLang?: TargetLanguage) => {
    const lang = customLang || aiSettings.targetLanguage;
    const wpl = aiSettings.wordsPerLine || 4;
    const ml = aiSettings.maxLines || 1;
    if (!cues.length) return notify("No cues to translate.");
    setTranslating(true);
    notify(`🌐 Translating ${cues.length} cues to ${lang}...`);
    try {
      const resp = await fetch(`${API_BASE}/api/translate-cues`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cues,
          target_language: lang,
          words_per_line: wpl,
          max_lines: ml,
          direct_visuals: true,
        }),
      });
      if (!resp.ok) {
        const errData = await resp.json().catch(() => ({}));
        throw new Error(errData.detail || `Translation failed (${resp.status})`);
      }
      const data = (await resp.json()) as {
        cues: Cue[];
        target_language: TargetLanguage;
      };
      if (data.cues && data.cues.length > 0) {
        recordSnapshot();
        setCues(data.cues);
        setHasUnsavedChanges(true);
        notify(`🌐 Translated ${data.cues.length} cues while preserving exact timings!`);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : "Cue translation failed.");
    } finally {
      setTranslating(false);
    }
  };
  const fetchBrollPack = async () => {
    if (!cues.length) return notify("No subtitle cues available for B-Roll.");
    setFetchingBroll(true);
    notify("🎬 Fetching 9:16 portrait B-Roll from Unsplash / Pixabay / Stock engines...");
    try {
      const resp = await fetch(`${API_BASE}/api/fetch-broll`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cues }),
      });
      if (!resp.ok) {
        const errData = await resp.json().catch(() => ({}));
        throw new Error(errData.detail || `B-Roll fetch failed (${resp.status})`);
      }
      const data = (await resp.json()) as {
        clips: BrollClipInfo[];
        zip_download_url?: string;
        cues: Cue[];
      };
      if (data.cues && data.cues.length > 0) {
        recordSnapshot();
        setCues(data.cues);
      }
      if (data.zip_download_url) {
        setBrollZipUrl(`${API_BASE}${data.zip_download_url}`);
      }
      setAiSettings((prev) => ({ ...prev, enableBroll: true }));
      const providers = Array.from(
        new Set((data.clips || []).map((c) => c.provider).filter(Boolean)),
      ).join(", ");
      notify(
        `🎬 Ready! ${data.clips?.length || 0} portrait B-Roll clips fetched (${providers || "Multi-Stock"}).`,
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to fetch B-Roll pack.");
    } finally {
      setFetchingBroll(false);
    }
  };
  const uploadAudio = (file?: File) => {
    if (!file) return;
    if (!/\.(wav|mp3|m4a|ogg|aac|flac|mp4|mov|mkv|webm)$/i.test(file.name))
      return notify("Please choose a Video (.MP4, .MOV, .MKV, .WEBM) or Audio (.WAV, .MP3, .M4A, .OGG) file.");
    const isVid = /\.(mp4|mov|mkv|webm)$/i.test(file.name);
    let resolvedNativePath: string | null = null;
    try {
      resolvedNativePath =
        window.electronAPI?.getPathForFile?.(file) ||
        (file as File & { path?: string }).path ||
        null;
    } catch {
      resolvedNativePath = (file as File & { path?: string }).path || null;
    }
    setPlaying(false);
    setAudioDuration(0);
    setSpeakerSourcePath(resolvedNativePath || null);
    setAudioFile(file);
    setCutDownloadUrl("");
    setKeyedDownloadUrl("");
    setTransparentDownloadUrl("");
    setVoiceClipRange({ start: 0, end: 15 });
    if (isVid) {
      setAiSettings((prev) => ({
        ...prev,
        enableSpeakerVideo: true,
        foregroundCacheId: null,
      }));
      notify("🎥 Speaker Video loaded (1080×1920 9:16)! Ready for Step 2: Green Screen Removal.");
    } else {
      notify("🎙️ Audio loaded onto Track A1! Ready for manual editing, Cut Silences, or transcription.");
    }
  };
  const cutSilenceMedia = async () => {
    if (!audioFile) {
      notify("Upload a Speaker Video (.mp4/.mov) or Audio file first to cut silences.");
      audioInput.current?.click();
      return;
    }
    setCuttingSilence(true);
    notify(`✂️ Cutting silences below ${silenceNoiseDb} dB (> ${minSilenceSec}s)...`);
    try {
      const form = new FormData();
      form.append("media_file", audioFile);
      form.append("cues", JSON.stringify(cues));
      form.append("noise_db", String(silenceNoiseDb));
      form.append("min_silence_duration", String(minSilenceSec));
      form.append("padding_ms", "75");
      const resp = await fetch(`${API_BASE}/api/cut-silence`, {
        method: "POST",
        body: form,
      });
      if (!resp.ok) {
        const errData = await resp.json().catch(() => ({}));
        throw new Error(errData.detail || `Smart Cut failed (${resp.status})`);
      }
      const data = (await resp.json()) as {
        segments_count: number;
        original_duration: number;
        cut_duration: number;
        saved_seconds: number;
        download_url?: string;
        cues: Cue[];
      };
      if (data.cues && data.cues.length > 0) {
        recordSnapshot();
        setCues(data.cues);
      }
      if (data.download_url) {
        const dlUrl = `${API_BASE}${data.download_url}`;
        setCutDownloadUrl(dlUrl);
        const mediaResp = await fetch(dlUrl);
        if (mediaResp.ok) {
          const blob = await mediaResp.blob();
          const ext = data.download_url.split(".").pop() || "mp4";
          const cutFile = new File(
            [blob],
            `${audioFile.name.replace(/\.[^.]+$/, "")}_smartcut.${ext}`,
            { type: blob.type || audioFile.type },
          );
          setAudioFile(cutFile);
        }
      }
      seek(0);
      notify(
        `✂️ Cut complete! Removed ${data.saved_seconds.toFixed(1)}s of silence (${data.original_duration.toFixed(1)}s → ${data.cut_duration.toFixed(1)}s).`,
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : "Smart Silence Cut failed.");
    } finally {
      setCuttingSilence(false);
    }
  };
  const cancelAllAiMatteJobs = useCallback(() => {
    aiMatteControllersRef.current.forEach((entry) => {
      entry.abort.abort();
      if (entry.jobId) {
        void fetch(`${API_BASE}/api/jobs/${entry.jobId}/cancel`, {
          method: "POST",
        }).catch(() => {});
      }
    });
    aiMatteControllersRef.current.clear();
  }, []);

  useEffect(() => cancelAllAiMatteJobs, [cancelAllAiMatteJobs]);

  const cancelAiMatteForClip = async (targetClipId?: string) => {
    const tl = useTimelineStore.getState();
    const speakerTrackIds = new Set(
      tl.tracks.filter((t) => t.kind === "speaker").map((t) => t.id),
    );
    const clip =
      (targetClipId ? tl.clips.find((c) => c.id === targetClipId) : undefined) ||
      tl.clips.find(
        (c) =>
          speakerTrackIds.has(c.trackId) &&
          c.mediaType === "video" &&
          (c.matteStatus === "processing" || c.matteStatus === "queued"),
      );
    if (!clip) return;

    const active = aiMatteControllersRef.current.get(clip.id);
    if (active) {
      active.abort.abort();
      aiMatteControllersRef.current.delete(clip.id);
    }
    const jobId = active?.jobId || clip.matteJobId;
    if (jobId) {
      await fetch(`${API_BASE}/api/jobs/${jobId}/cancel`, {
        method: "POST",
      }).catch(() => {});
    }

    editingEngine.setClipKeyingProperties(
      [clip.id],
      {
        matteStatus: clip.matteCacheKey ? "ready" : "idle",
        matteProgress: clip.matteCacheKey ? 1 : 0,
        matteJobId: undefined,
      },
      { skipHistory: true },
    );
    notify("AI background matte generation cancelled.");
  };

  const requestAiMatteForClip = async (
    targetClipId?: string,
    options?: { quality?: "fast" | "balanced" | "high"; force?: boolean },
  ) => {
    const tl = useTimelineStore.getState();
    const speakerTrackIds = new Set(
      tl.tracks.filter((t) => t.kind === "speaker").map((t) => t.id),
    );
    const speakerClips = tl.clips.filter(
      (c) => speakerTrackIds.has(c.trackId) && c.mediaType === "video",
    );
    const targetClip =
      (targetClipId
        ? speakerClips.find((c) => c.id === targetClipId)
        : undefined) ||
      speakerClips.find((c) => tl.selectedClipIds.includes(c.id)) ||
      speakerClips[0];

    if (!targetClip) {
      notify("Upload or select a Speaker Video clip first to remove background with AI.");
      audioInput.current?.click();
      return;
    }

    const track = tl.tracks.find((t) => t.id === targetClip.trackId);
    if (track?.locked) {
      notify("Speaker track is locked.");
      return;
    }

    const force = Boolean(options?.force);
    const rawQuality = options?.quality || aiSettings.gsQualityMode || "balanced";
    const quality: "fast" | "balanced" | "high" =
      rawQuality === "fast" || rawQuality === "balanced" || rawQuality === "high"
        ? rawQuality
        : "balanced";

    if (
      !force &&
      !options?.quality &&
      targetClip.matteCacheKey &&
      targetClip.matteUrl
    ) {
      editingEngine.setClipKeyingProperties(
        [targetClip.id],
        { keyMode: "ai", matteStatus: "ready", matteProgress: 1 },
        { description: "Remove background (AI)" },
      );
      setBypassComposite(false);
      setAiSettings((prev) => ({
        ...prev,
        enableSpeakerVideo: true,
        gsPreviewMode:
          prev.gsPreviewMode === "original" ||
          (!bgClips.length && (!prev.studioTheme || prev.studioTheme === "none"))
            ? "extracted_alpha"
            : prev.gsPreviewMode || "composite",
      }));
      notify("🧠 Switched clip to cached AI Matte (RVM).");
      return;
    }

    const existingController = aiMatteControllersRef.current.get(targetClip.id);
    if (existingController) {
      existingController.abort.abort();
      aiMatteControllersRef.current.delete(targetClip.id);
    }

    const abortController = new AbortController();
    aiMatteControllersRef.current.set(targetClip.id, { abort: abortController });

    editingEngine.setClipKeyingProperties(
      [targetClip.id],
      {
        matteStatus: "queued",
        matteProgress: 0,
        matteError: undefined,
      },
      { skipHistory: true },
    );

    try {
      const candidatePath =
        targetClip.assetPath || speakerSourcePath || "";
      const hasDiskPath =
        Boolean(candidatePath) &&
        (/^[a-zA-Z]:[\\/]/.test(candidatePath) ||
          candidatePath.startsWith("/") ||
          candidatePath.startsWith("\\\\"));

      let startResp: Response;
      if (hasDiskPath) {
        startResp = await fetch(`${API_BASE}/api/matte`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            media_path: candidatePath,
            quality,
            force,
          }),
          signal: abortController.signal,
        });
      } else if (audioFile && /\.(mp4|mov|mkv|webm)$/i.test(audioFile.name)) {
        const form = new FormData();
        form.append("media_file", audioFile);
        form.append("quality", quality);
        form.append("force", String(force));
        startResp = await fetch(`${API_BASE}/api/matte`, {
          method: "POST",
          body: form,
          signal: abortController.signal,
        });
      } else {
        throw new Error(
          "No readable video file or disk path available for AI Matte generation.",
        );
      }

      if (!startResp.ok) {
        const errData = await startResp.json().catch(() => ({}));
        throw new Error(
          errData.detail || `AI Matte request failed (${startResp.status})`,
        );
      }

      type MatteJobPayload = {
        job_id: string;
        state: string;
        progress?: number;
        message?: string;
        cache_key?: string;
        matte_url?: string;
        cached?: boolean;
        error?: string;
        meta?: {
          cache_key?: string;
          matte_url?: string;
          matte_path?: string;
        };
      };

      let jobData = (await startResp.json()) as MatteJobPayload;
      const entry = aiMatteControllersRef.current.get(targetClip.id);
      if (entry) entry.jobId = jobData.job_id;

      if (jobData.state !== "completed" && jobData.state !== "failed") {
        editingEngine.setClipKeyingProperties(
          [targetClip.id],
          {
            matteStatus: "processing",
            matteJobId: jobData.job_id,
            matteProgress: jobData.progress ?? 0.01,
          },
          { skipHistory: true },
        );
      }

      while (
        jobData.state !== "completed" &&
        jobData.state !== "failed" &&
        !abortController.signal.aborted
      ) {
        await new Promise<void>((resolve, reject) => {
          const timer = window.setTimeout(resolve, 150);
          abortController.signal.addEventListener(
            "abort",
            () => {
              window.clearTimeout(timer);
              reject(new DOMException("Aborted", "AbortError"));
            },
            { once: true },
          );
        });
        const pollResp = await fetch(
          `${API_BASE}/api/jobs/${jobData.job_id}`,
          { signal: abortController.signal },
        );
        if (!pollResp.ok) {
          throw new Error(`Failed to poll AI Matte job (${pollResp.status})`);
        }
        jobData = (await pollResp.json()) as MatteJobPayload;
        if (jobData.state !== "completed" && jobData.state !== "failed") {
          editingEngine.setClipKeyingProperties(
            [targetClip.id],
            {
              matteStatus: "processing",
              matteProgress: jobData.progress ?? 0,
            },
            { skipHistory: true },
          );
        }
      }

      if (abortController.signal.aborted) return;

      if (jobData.state === "failed") {
        throw new Error(jobData.error || jobData.message || "AI Matte failed.");
      }

      const resolvedKey =
        jobData.cache_key || jobData.meta?.cache_key || undefined;
      const resolvedUrl =
        jobData.matte_url ||
        jobData.meta?.matte_url ||
        (resolvedKey ? `/api/media/matte/${resolvedKey}.mp4` : undefined);

      editingEngine.setClipKeyingProperties(
        [targetClip.id],
        {
          keyMode: "ai",
          matteCacheKey: resolvedKey,
          matteUrl: resolvedUrl,
          matteStatus: "ready",
          matteProgress: 1,
          matteJobId: undefined,
          matteError: undefined,
        },
        { description: "Remove background (AI)" },
      );

      setBypassComposite(false);
      setAiSettings((prev) => ({
        ...prev,
        enableSpeakerVideo: true,
        gsPreviewMode:
          prev.gsPreviewMode === "original" ||
          (!bgClips.length && (!prev.studioTheme || prev.studioTheme === "none"))
            ? "extracted_alpha"
            : prev.gsPreviewMode || "composite",
      }));
      notify(
        jobData.cached
          ? "🧠 AI Matte ready (loaded from cache)!"
          : "🧠 Background removed with offline AI Matte (RVM)!",
      );
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        return;
      }
      const message =
        err instanceof Error ? err.message : "AI Matte extraction failed.";
      editingEngine.setClipKeyingProperties(
        [targetClip.id],
        {
          matteStatus: "error",
          matteJobId: undefined,
          matteError: message,
        },
        { skipHistory: true },
      );
      notify(message);
    } finally {
      const current = aiMatteControllersRef.current.get(targetClip.id);
      if (current?.abort === abortController) {
        aiMatteControllersRef.current.delete(targetClip.id);
      }
    }
  };

  const extractGreenScreenOnlyNow = async () => {
    if (!audioFile || !/\.(mp4|mov|mkv|webm)$/i.test(audioFile.name)) {
      notify("Upload a Speaker Video (.mp4, .mov, .mkv, .webm) first to extract green screen.");
      audioInput.current?.click();
      return;
    }
    setExtractingAlphaOnly(true);
    notify("💎 Step 2: Extracting clean transparent foreground subject (RGBA .MOV Alpha)...");
    try {
      const form = new FormData();
      form.append("media_file", audioFile);
      form.append("key_color", chromaKeyColor);
      form.append("similarity", String(chromaSimilarity));
      form.append("blend", String(aiSettings.chromaBlend ?? 0.05));
      form.append("despill_mix", String(aiSettings.chromaSpill ?? 0.85));
      form.append("edge_choke", String(aiSettings.chromaChoke ?? 18));
      form.append("edge_blur", String(aiSettings.chromaBlur ?? 0.6));
      form.append("denoise", String(aiSettings.chromaDenoise ?? 1.5));
      form.append("quality_mode", String(aiSettings.gsQualityMode || "high"));
      const tlState = useTimelineStore.getState();
      const speakerTrackIds = new Set(
        tlState.tracks.filter((t) => t.kind === "speaker").map((t) => t.id),
      );
      const activeSpk =
        tlState.clips.find(
          (c) =>
            speakerTrackIds.has(c.trackId) &&
            c.mediaType === "video" &&
            tlState.selectedClipIds.includes(c.id),
        ) ||
        tlState.clips.find(
          (c) => speakerTrackIds.has(c.trackId) && c.mediaType === "video",
        );
      if (activeSpk?.keyMode === "ai" && (activeSpk.matteCacheKey || activeSpk.matteUrl)) {
        form.append("key_mode", "ai");
        if (activeSpk.matteCacheKey) {
          form.append("matte_cache_key", activeSpk.matteCacheKey);
        }
        if (activeSpk.aiEdgeRefine !== undefined) {
          form.append("ai_edge_refine", String(activeSpk.aiEdgeRefine));
        }
        if (activeSpk.aiFeather !== undefined) {
          form.append("ai_feather", String(activeSpk.aiFeather));
        }
      }
      const resp = await fetch(`${API_BASE}/api/extract-greenscreen`, {
        method: "POST",
        body: form,
      });
      if (!resp.ok) {
        const errData = await resp.json().catch(() => ({}));
        throw new Error(errData.detail || `Transparent extraction failed (${resp.status})`);
      }
      const data = (await resp.json()) as {
        foreground_id?: string;
        download_url?: string;
        key_color_used?: string;
      };
      setBypassComposite(false);
      setAiSettings((prev) => ({
        ...prev,
        enableSpeakerVideo: true,
        enableChromaKey: true,
        gsPreviewMode: "extracted_alpha",
        foregroundCacheId: data.foreground_id || null,
      }));
      if (data.download_url) {
        setTransparentDownloadUrl(data.download_url);
      }
      notify(
        `💎 Green Screen removed! Subject extracted with transparent alpha (Key ${data.key_color_used || "#00FF00"}) & cached for reuse.`,
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : "Transparent green-screen extraction failed.");
    } finally {
      setExtractingAlphaOnly(false);
    }
  };
  const removeGreenScreenNow = async () => {
    if (!audioFile || !/\.(mp4|mov|mkv|webm)$/i.test(audioFile.name)) {
      notify("Upload a Speaker Video (.mp4, .mov, .mkv, .webm) first to render scene composite.");
      audioInput.current?.click();
      return;
    }
    setRemovingGreenScreen(true);
    const theme =
      aiSettings.studioTheme && aiSettings.studioTheme !== "none"
        ? aiSettings.studioTheme
        : "room_teal_slats";
    notify(
      aiSettings.foregroundCacheId
        ? `🎬 Compositing cached transparent subject over ${theme.replace("_", " ")} (without re-keying)...`
        : `🟩 Keying green screen & compositing over ${theme.replace("_", " ")}...`,
    );
    try {
      const form = new FormData();
      form.append("media_file", audioFile);
      if (aiSettings.foregroundCacheId) {
        form.append("foreground_id", aiSettings.foregroundCacheId);
      }
      form.append("studio_theme", theme);
      form.append("key_color", chromaKeyColor);
      form.append("similarity", String(chromaSimilarity));
      form.append("blend", String(aiSettings.chromaBlend ?? 0.05));
      form.append("despill_mix", String(aiSettings.chromaSpill ?? 0.85));
      form.append("edge_choke", String(aiSettings.chromaChoke ?? 18));
      form.append("edge_blur", String(aiSettings.chromaBlur ?? 0.6));
      form.append("denoise", String(aiSettings.chromaDenoise ?? 1.5));
      form.append("quality_mode", String(aiSettings.gsQualityMode || "high"));
      form.append("bg_blur", String(aiSettings.bgBlur ?? 8));
      form.append("bg_depth_blur", String(aiSettings.bgDepthBlur ?? 0));
      form.append("bg_dim", String(aiSettings.bgDim ?? -8));
      form.append("bg_brightness", String(aiSettings.bgBrightness ?? 0));
      form.append("bg_contrast", String(aiSettings.bgContrast ?? 0));
      form.append("bg_saturation", String(aiSettings.bgSaturation ?? 0));
      form.append("bg_warmth", String(aiSettings.bgWarmth ?? 0));
      form.append("bg_tint", String(aiSettings.bgTint ?? 0));
      form.append("bg_highlights", String(aiSettings.bgHighlights ?? 0));
      form.append("bg_shadows", String(aiSettings.bgShadows ?? 0));
      form.append("bg_scale", String(aiSettings.bgScale ?? 1.0));
      form.append("bg_pan_x", String(aiSettings.bgPanX ?? 0));
      form.append("bg_pan_y", String(aiSettings.bgPanY ?? 0));
      form.append("bg_rotation", String(aiSettings.bgRotation ?? 0));
      form.append("bg_fit_mode", String(aiSettings.bgFitMode ?? "fill"));
      form.append("bg_vignette", String(aiSettings.bgVignette ?? 15));
      form.append("bg_color_grading", String(aiSettings.bgColorGrading ?? "none"));
      form.append("bg_cinematic_lighting", String(aiSettings.bgCinematicLighting ?? 0));
      form.append("bg_film_grain", String(aiSettings.bgFilmGrain ?? 0));
      form.append("enable_speaker_shadow", String(aiSettings.enableSpeakerShadow ?? true));
      form.append("fg_brightness", String(aiSettings.fgBrightness ?? 0));
      form.append("fg_contrast", String(aiSettings.fgContrast ?? 0));
      form.append("fg_exposure", String(aiSettings.fgExposure ?? 0));
      form.append("fg_saturation", String(aiSettings.fgSaturation ?? 0));
      form.append("fg_temperature", String(aiSettings.fgTemperature ?? 0));
      form.append("fg_tint", String(aiSettings.fgTint ?? 0));
      form.append("fg_highlights", String(aiSettings.fgHighlights ?? 0));
      form.append("fg_shadows", String(aiSettings.fgShadows ?? 0));
      form.append("fg_depth_contrast", String(aiSettings.fgDepthContrast ?? 0));
      form.append("fg_shadow_opacity", String(aiSettings.fgShadowOpacity ?? 35));
      form.append("fg_shadow_blur", String(aiSettings.fgShadowBlur ?? 18));
      form.append("bg_fit_color", String(aiSettings.bgFitColor || "#0A0C12"));
      form.append("bg_crop_top", String(aiSettings.bgCropTop ?? 0));
      form.append("bg_crop_bottom", String(aiSettings.bgCropBottom ?? 0));
      form.append("bg_crop_left", String(aiSettings.bgCropLeft ?? 0));
      form.append("bg_crop_right", String(aiSettings.bgCropRight ?? 0));
      form.append("fg_vibrance", String(aiSettings.fgVibrance ?? 0));
      form.append("fg_skin_preserve", String(aiSettings.fgSkinPreserve ?? 80));
      form.append("fg_highlight_color", String(aiSettings.fgHighlightColor || "#FFFFFF"));
      form.append("fg_shadow_color", String(aiSettings.fgShadowColor || "#000000"));
      form.append("fg_split_tone", String(aiSettings.fgSplitTone ?? 0));
      form.append("fg_scale", String(aiSettings.fgScale ?? 1.0));
      form.append("fg_pos_x", String(aiSettings.fgPosX ?? 0));
      form.append("fg_pos_y", String(aiSettings.fgPosY ?? 0));
      form.append("fg_rotation", String(aiSettings.fgRotation ?? 0));
      form.append("fg_shadow_angle", String(aiSettings.fgShadowAngle ?? 115));
      form.append("fg_shadow_distance", String(aiSettings.fgShadowDistance ?? 12));
      form.append("fg_ambient_hex", String(aiSettings.fgAmbientHex || "#247A84"));
      form.append("fg_ambient_intensity", String(aiSettings.fgAmbientIntensity ?? 18));
      form.append("fg_light_spill", String(aiSettings.fgLightSpill ?? 0));
      form.append("fg_atmosphere", String(aiSettings.fgAtmosphere ?? 0));
      form.append("width", String(aiSettings.seqWidth || 1080));
      form.append("height", String(aiSettings.seqHeight || 1920));
      const resp = await fetch(`${API_BASE}/api/remove-greenscreen`, {
        method: "POST",
        body: form,
      });
      if (!resp.ok) {
        const errData = await resp.json().catch(() => ({}));
        throw new Error(errData.detail || `Scene compositing failed (${resp.status})`);
      }
      const data = (await resp.json()) as {
        download_url?: string;
        key_color_used?: string;
        studio_theme?: string;
        reused_cached_foreground?: boolean;
      };
      if (data.download_url) {
        setKeyedDownloadUrl(data.download_url);
      }
      // Keep original audioFile non-destructive so user can swap backgrounds at any time without re-uploading!
      setBypassComposite(false);
      setAiSettings((prev) => ({
        ...prev,
        enableSpeakerVideo: true,
        enableChromaKey: true,
        gsPreviewMode: "composite",
      }));
      notify(
        `🎬 Scene Composite rendered (${data.reused_cached_foreground ? "reused cached transparent foreground" : `Key ${data.key_color_used || "#00FF00"}`})! Click Download to save .MP4.`,
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : "Scene compositing failed.");
    } finally {
      setRemovingGreenScreen(false);
    }
  };
  const removeAudioFromSequence = () => {
    cancelAllAiMatteJobs();
    setPlaying(false);
    setAudioFile(null);
    setSpeakerSourcePath(null);
    setAudioUrl("");
    setAudioDuration(0);
    setVoiceClipRange({ start: 0, end: 0 });
    if (audioInput.current) audioInput.current.value = "";
    notify("Removed Voice / Audio track from sequence.");
  };
  const addMotionAtPlayhead = () => {
    const idx = cueIndex >= 0 ? cueIndex : targetCueIndex;
    const motionTrackId = ensureTrack("motion", selectedTrackLayer);
    const mTag = trackById(motionTrackId) ? trackTag(trackById(motionTrackId)!) : "new track";
    if (cues[idx]) {
      const suggestions = getCaptionMotionSuggestions(cues[idx].text, idx);
      const best = suggestions[0];
      updateCueVisualPlan(idx, {
        motion_graphic: best.type,
        graphic_text: best.text,
        motion_start: cues[idx].start,
        motion_end: cues[idx].end,
        motion_track_id: motionTrackId,
      });
      setAiSettings((prev) => ({ ...prev, enableMotionGraphics: true }));
      setSelectedCue(idx);
      setSelectedTrackLayer(motionTrackId);
      setOpenMotionGalleryCue(idx);
      notify(`Added Motion "${best.text}" on Track ${mTag}`);
      return;
    }
    // If no cues exist yet, create a cue + motion at playhead
    const start = Number(time.toFixed(2));
    const end = Number((start + 2.0).toFixed(2));
    recordSnapshot();
    const newCue: Cue = {
      start,
      end,
      text: "عنوان جديد",
      visual_plan: {
        emphasis_type: "pop",
        emoji_or_icon: "🚀",
        broll_query: "",
        motion_graphic: "spotlight",
        graphic_text: "MVP 🚀",
        motion_start: start,
        motion_end: end,
        motion_track_id: motionTrackId,
        sfx_trigger: "none",
      },
    };
    setCues([newCue]);
    setAiSettings((prev) => ({ ...prev, enableMotionGraphics: true }));
    setSelectedCue(0);
    setSelectedTrackLayer(motionTrackId);
    setOpenMotionGalleryCue(0);
    notify(`Added Motion clip on Track ${mTag}`);
  };
  const addSfxAtPlayhead = (defaultSfx: SfxTriggerType = "whoosh") => {
    const idx = cueIndex >= 0 ? cueIndex : targetCueIndex;
    const sfxTrackId = ensureTrack("sfx", selectedTrackLayer);
    const sTag = trackById(sfxTrackId) ? trackTag(trackById(sfxTrackId)!) : "new track";
    if (cues[idx]) {
      const sStart = Number(cues[idx].start.toFixed(2));
      const sEnd = Number(Math.min(cues[idx].end, sStart + 0.65).toFixed(2));
      updateCueVisualPlan(idx, {
        sfx_trigger: defaultSfx,
        sfx_start: sStart,
        sfx_end: Math.max(sStart + 0.25, sEnd),
        sfx_track_id: sfxTrackId,
      });
      setAiSettings((prev) => ({ ...prev, enableSfx: true }));
      setSelectedCue(idx);
      setSelectedTrackLayer(sfxTrackId);
      playSfxPreview(defaultSfx, aiSettings.sfxVolumeDb);
      notify(`Added SFX "${defaultSfx.toUpperCase()}" on Track ${sTag}`);
      return;
    }
    const start = Number(time.toFixed(2));
    const end = Number((start + 1.5).toFixed(2));
    recordSnapshot();
    const newCue: Cue = {
      start,
      end,
      text: "عنوان جديد",
      visual_plan: {
        emphasis_type: "pop",
        emoji_or_icon: "🔊",
        broll_query: "",
        motion_graphic: "none",
        graphic_text: "",
        sfx_trigger: defaultSfx,
        sfx_start: start,
        sfx_end: Number((start + 0.65).toFixed(2)),
      },
    };
    setCues([newCue]);
    setAiSettings((prev) => ({ ...prev, enableSfx: true }));
    setSelectedCue(0);
    setSelectedTrackLayer(sfxTrackId);
    playSfxPreview(defaultSfx, aiSettings.sfxVolumeDb);
    notify(`Added SFX "${defaultSfx.toUpperCase()}" on Track ${sTag}`);
  };

  // ------------------------------------------------------------------------
  // Background Track (V2), Overlay Track (V3) & Music Track (A2) Timeline Integration
  // ------------------------------------------------------------------------
  const resolveBackgroundPreviewUrl = (themeId: string): string => {
    const matched = backgrounds.find((b) => b.id === themeId);
    if (matched) {
      const raw = matched.video_url || matched.preview_url;
      return raw.startsWith("http") ? raw : `${API_BASE}${raw}`;
    }
    if (themeId.startsWith("file:")) return `${API_BASE}/api/backgrounds/file/${themeId.slice(5)}`;
    if (themeId.startsWith("room_")) return `${API_BASE}/api/backgrounds/file/${themeId}.jpg`;
    return `${API_BASE}/api/backgrounds/procedural/${themeId}.png`;
  };
  const resolveBackgroundLabel = (themeId: string): string => {
    const matched = backgrounds.find((b) => b.id === themeId);
    if (matched && matched.label) return matched.label;
    return themeId.replace("room_", "").replace("file:", "").replace(/_/g, " ");
  };

  // Auto-synchronize selected/generated background into Background Track (V2)
  useEffect(() => {
    const activeTheme = aiSettings.studioTheme || "room_teal_slats";
    if (activeTheme === "none") return;
    const bgTrackId = resolveTrackId("background") || "trk_v_background";
    const vStart = voiceClipRange.start || 0;
    const vEnd =
      voiceClipRange.end > voiceClipRange.start
        ? voiceClipRange.end
        : Math.max(audioDuration, contentDuration, 10);
    const label = resolveBackgroundLabel(activeTheme);
    const previewUrl = resolveBackgroundPreviewUrl(activeTheme);

    setBgClips((prev) => {
      if (prev.length === 0) {
        return [
          {
            id: `bg_clip_${Date.now().toString(36)}`,
            theme_id: activeTheme,
            label,
            preview_url: previewUrl,
            start: vStart,
            end: Number(vEnd.toFixed(2)),
            track_id: bgTrackId,
            fit_mode: aiSettings.bgFitMode || "fill",
            scale: aiSettings.bgScale ?? 1.0,
            pan_x: aiSettings.bgPanX ?? 0,
            pan_y: aiSettings.bgPanY ?? 0,
            rotation: aiSettings.bgRotation ?? 0,
            blur: aiSettings.bgBlur ?? 8,
            brightness: aiSettings.bgBrightness ?? 0,
            contrast: aiSettings.bgContrast ?? 0,
          },
        ];
      }
      // Replace target clip (selected clip or primary clip) without losing its timeline position!
      const targetIdx = selectedBgClipId
        ? Math.max(0, prev.findIndex((c) => c.id === selectedBgClipId))
        : 0;
      return prev.map((clip, idx) => {
        if (idx !== targetIdx) return clip;
        const shouldExtendEnd =
          prev.length === 1 && Math.abs(clip.end - vEnd) > 0.5 && clip.start === 0;
        return {
          ...clip,
          theme_id: activeTheme,
          label,
          preview_url: previewUrl,
          end: shouldExtendEnd ? Number(vEnd.toFixed(2)) : clip.end,
          fit_mode: aiSettings.bgFitMode || clip.fit_mode || "fill",
          scale: aiSettings.bgScale ?? clip.scale ?? 1.0,
          pan_x: aiSettings.bgPanX ?? clip.pan_x ?? 0,
          pan_y: aiSettings.bgPanY ?? clip.pan_y ?? 0,
          rotation: aiSettings.bgRotation ?? clip.rotation ?? 0,
          blur: aiSettings.bgBlur ?? clip.blur ?? 8,
          brightness: aiSettings.bgBrightness ?? clip.brightness ?? 0,
          contrast: aiSettings.bgContrast ?? clip.contrast ?? 0,
        };
      });
    });
  }, [
    aiSettings.studioTheme,
    aiSettings.bgFitMode,
    aiSettings.bgScale,
    aiSettings.bgPanX,
    aiSettings.bgPanY,
    aiSettings.bgRotation,
    aiSettings.bgBlur,
    aiSettings.bgBrightness,
    aiSettings.bgContrast,
    voiceClipRange.start,
    voiceClipRange.end,
    audioDuration,
    backgrounds,
  ]);

  const addBackgroundClipAtPlayhead = () => {
    const activeTheme =
      aiSettings.studioTheme && aiSettings.studioTheme !== "none"
        ? aiSettings.studioTheme
        : "room_teal_slats";
    const bgTrackId = ensureTrack("background", selectedTrackLayer);
    const start = Number(time.toFixed(2));
    const end = Number(Math.max(start + 4.0, Math.min(duration, start + 6.0)).toFixed(2));
    const newClip: BackgroundClipItem = {
      id: `bg_clip_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      theme_id: activeTheme,
      label: resolveBackgroundLabel(activeTheme),
      preview_url: resolveBackgroundPreviewUrl(activeTheme),
      start,
      end,
      track_id: bgTrackId,
      fit_mode: aiSettings.bgFitMode || "fill",
      scale: aiSettings.bgScale ?? 1.0,
      pan_x: aiSettings.bgPanX ?? 0,
      pan_y: aiSettings.bgPanY ?? 0,
      rotation: aiSettings.bgRotation ?? 0,
      blur: aiSettings.bgBlur ?? 8,
      brightness: aiSettings.bgBrightness ?? 0,
      contrast: aiSettings.bgContrast ?? 0,
    };
    recordSnapshot();
    setBgClips((prev) => [...prev, newClip]);
    setSelectedBgClipId(newClip.id);
    setSelectedTrackLayer(bgTrackId);
    setHasUnsavedChanges(true);
    notify(`🏠 Added Background clip "${newClip.label}" on Track V2 (${stamp(start)} → ${stamp(end)})`);
  };

  const splitBackgroundClipAtPlayhead = (clipId?: string) => {
    const target =
      (clipId ? bgClips.find((c) => c.id === clipId) : null) ||
      bgClips.find((c) => time > c.start + 0.15 && time < c.end - 0.15);
    if (!target) {
      notify("Move playhead inside a Background clip on V2 to split.");
      return;
    }
    const cut = Number(time.toFixed(2));
    recordSnapshot();
    const secondHalf: BackgroundClipItem = {
      ...target,
      id: `bg_clip_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      start: cut,
    };
    setBgClips((prev) =>
      prev.flatMap((c) => (c.id === target.id ? [{ ...c, end: cut }, secondHalf] : [c])),
    );
    setSelectedBgClipId(secondHalf.id);
    setHasUnsavedChanges(true);
    notify(`✂️ Split Background clip at ${stamp(cut)}`);
  };

  const uploadOverlayAsset = async (file?: File) => {
    if (!file) return;
    const ovTrackId = ensureTrack("overlay", selectedTrackLayer);
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("kind", "overlay");
      const resp = await fetch(`${API_BASE}/api/timeline-assets/upload`, {
        method: "POST",
        body: form,
      });
      let assetUrl = URL.createObjectURL(file);
      let assetPath = file.name;
      if (resp.ok) {
        const data = (await resp.json()) as { preview_url: string; filename: string };
        assetUrl = `${API_BASE}${data.preview_url}`;
        assetPath = data.filename;
      }
      const start = Number(time.toFixed(2));
      const end = Number(Math.min(duration, Math.max(start + 3.5, duration * 0.5)).toFixed(2));
      const newOv: OverlayClipItem = {
        id: `ov_${Date.now().toString(36)}`,
        label: file.name.replace(/\.[^.]+$/, ""),
        asset_url: assetUrl,
        asset_path: assetPath,
        start,
        end,
        x: 82,
        y: 16,
        scale: 0.35,
        opacity: 1.0,
        track_id: ovTrackId,
      };
      recordSnapshot();
      setOverlayClips((prev) => [...prev, newOv]);
      setSelectedOverlayClipId(newOv.id);
      setSelectedTrackLayer(ovTrackId);
      setHasUnsavedChanges(true);
      notify(`🖼️ Added Overlay "${newOv.label}" to Overlay Track (V3)`);
    } catch {
      notify("Failed to upload overlay graphic.");
    }
  };

  const uploadMusicAsset = async (file?: File) => {
    if (!file) return;
    const musTrackId = ensureTrack("music", selectedTrackLayer);
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("kind", "music");
      const resp = await fetch(`${API_BASE}/api/timeline-assets/upload`, {
        method: "POST",
        body: form,
      });
      let assetUrl = URL.createObjectURL(file);
      let assetPath = file.name;
      if (resp.ok) {
        const data = (await resp.json()) as { preview_url: string; filename: string };
        assetUrl = `${API_BASE}${data.preview_url}`;
        assetPath = data.filename;
      }
      const start = 0;
      const end = Number(Math.max(audioDuration, contentDuration, 15).toFixed(2));
      const newMus: MusicClipItem = {
        id: `mus_${Date.now().toString(36)}`,
        label: file.name.replace(/\.[^.]+$/, ""),
        audio_url: assetUrl,
        asset_path: assetPath,
        start,
        end,
        in_point: 0,
        volume: 0.35,
        fade_in: 0.8,
        fade_out: 1.2,
        muted: false,
        track_id: musTrackId,
      };
      recordSnapshot();
      setMusicClips((prev) => [...prev, newMus]);
      setSelectedMusicClipId(newMus.id);
      setSelectedTrackLayer(musTrackId);
      setHasUnsavedChanges(true);
      notify(`🎵 Added Music "${newMus.label}" to Music Track (A2)`);
    } catch {
      notify("Failed to upload background music.");
    }
  };

  const startBgClipDrag = (
    e: React.PointerEvent,
    clipId: string,
    mode: "move" | "trim-start" | "trim-end",
  ) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const trackEl = tracksRef.current;
    const targetClip = bgClips.find((c) => c.id === clipId);
    if (!trackEl || !targetClip) return;
    const originTrackId = resolveTrackId("background", targetClip.track_id);
    if (trackById(originTrackId)?.locked) return notify("Background Track is locked 🔒");
    recordSnapshot();
    setSelectedBgClipId(clipId);
    if (originTrackId) setSelectedTrackLayer(originTrackId);

    const rect = trackEl.getBoundingClientRect();
    const startX = e.clientX;
    const lockedDur = duration;
    const initStart = targetClip.start;
    const initEnd = targetClip.end;
    const clipLen = Math.max(0.25, initEnd - initStart);
    document.body.style.userSelect = "none";
    document.body.style.cursor = mode === "move" ? "grabbing" : "ew-resize";

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dt = (dx / Math.max(1, rect.width - TRACK_HEADER_W)) * lockedDur;
      setBgClips((prev) =>
        prev.map((c) => {
          if (c.id !== clipId) return c;
          if (mode === "move") {
            const s = Math.max(0, Number(snapTime(initStart + dt, -1, ev.altKey, lockedDur).toFixed(2)));
            return { ...c, start: s, end: Number((s + clipLen).toFixed(2)) };
          }
          if (mode === "trim-start") {
            const s = Math.max(0, Math.min(initEnd - 0.25, Number(snapTime(initStart + dt, -1, ev.altKey, lockedDur).toFixed(2))));
            return { ...c, start: s };
          }
          const eEnd = Math.max(initStart + 0.25, Number(snapTime(initEnd + dt, -1, ev.altKey, lockedDur).toFixed(2)));
          return { ...c, end: eEnd };
        }),
      );
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
      setHasUnsavedChanges(true);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const startOverlayClipDrag = (
    e: React.PointerEvent,
    clipId: string,
    mode: "move" | "trim-start" | "trim-end",
  ) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const trackEl = tracksRef.current;
    const targetClip = overlayClips.find((c) => c.id === clipId);
    if (!trackEl || !targetClip) return;
    const originTrackId = resolveTrackId("overlay", targetClip.track_id);
    if (trackById(originTrackId)?.locked) return notify("Overlay Track is locked 🔒");
    recordSnapshot();
    setSelectedOverlayClipId(clipId);
    if (originTrackId) setSelectedTrackLayer(originTrackId);

    const rect = trackEl.getBoundingClientRect();
    const startX = e.clientX;
    const lockedDur = duration;
    const initStart = targetClip.start;
    const initEnd = targetClip.end;
    const clipLen = Math.max(0.25, initEnd - initStart);
    document.body.style.userSelect = "none";
    document.body.style.cursor = mode === "move" ? "grabbing" : "ew-resize";

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dt = (dx / Math.max(1, rect.width - TRACK_HEADER_W)) * lockedDur;
      setOverlayClips((prev) =>
        prev.map((c) => {
          if (c.id !== clipId) return c;
          if (mode === "move") {
            const s = Math.max(0, Number(snapTime(initStart + dt, -1, ev.altKey, lockedDur).toFixed(2)));
            return { ...c, start: s, end: Number((s + clipLen).toFixed(2)) };
          }
          if (mode === "trim-start") {
            const s = Math.max(0, Math.min(initEnd - 0.25, Number(snapTime(initStart + dt, -1, ev.altKey, lockedDur).toFixed(2))));
            return { ...c, start: s };
          }
          const eEnd = Math.max(initStart + 0.25, Number(snapTime(initEnd + dt, -1, ev.altKey, lockedDur).toFixed(2)));
          return { ...c, end: eEnd };
        }),
      );
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
      setHasUnsavedChanges(true);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const startMusicClipDrag = (
    e: React.PointerEvent,
    clipId: string,
    mode: "move" | "trim-start" | "trim-end",
  ) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const trackEl = tracksRef.current;
    const targetClip = musicClips.find((c) => c.id === clipId);
    if (!trackEl || !targetClip) return;
    const originTrackId = resolveTrackId("music", targetClip.track_id);
    if (trackById(originTrackId)?.locked) return notify("Music Track is locked 🔒");
    recordSnapshot();
    setSelectedMusicClipId(clipId);
    if (originTrackId) setSelectedTrackLayer(originTrackId);

    const rect = trackEl.getBoundingClientRect();
    const startX = e.clientX;
    const lockedDur = duration;
    const initStart = targetClip.start;
    const initEnd = targetClip.end;
    const clipLen = Math.max(0.5, initEnd - initStart);
    document.body.style.userSelect = "none";
    document.body.style.cursor = mode === "move" ? "grabbing" : "ew-resize";

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dt = (dx / Math.max(1, rect.width - TRACK_HEADER_W)) * lockedDur;
      setMusicClips((prev) =>
        prev.map((c) => {
          if (c.id !== clipId) return c;
          if (mode === "move") {
            const s = Math.max(0, Number(snapTime(initStart + dt, -1, ev.altKey, lockedDur).toFixed(2)));
            return { ...c, start: s, end: Number((s + clipLen).toFixed(2)) };
          }
          if (mode === "trim-start") {
            const s = Math.max(0, Math.min(initEnd - 0.5, Number(snapTime(initStart + dt, -1, ev.altKey, lockedDur).toFixed(2))));
            return { ...c, start: s };
          }
          const eEnd = Math.max(initStart + 0.5, Number(snapTime(initEnd + dt, -1, ev.altKey, lockedDur).toFixed(2)));
          return { ...c, end: eEnd };
        }),
      );
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
      setHasUnsavedChanges(true);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };
  const startSubTrackClipDrag = (
    e: React.PointerEvent,
    index: number,
    kind: "motion" | "sfx",
    mode: "move" | "trim-start" | "trim-end",
  ) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const trackEl = tracksRef.current;
    if (!trackEl || !cues[index]) return;
    const cue = cues[index];
    const vp = cue.visual_plan || {
      emphasis_type: "normal" as EmphasisType,
      emoji_or_icon: "",
      broll_query: "",
      motion_graphic: "none" as MotionGraphicType,
      graphic_text: "",
      sfx_trigger: "none" as SfxTriggerType,
    };
    const originTrackId = resolveTrackId(
      kind,
      kind === "motion" ? vp.motion_track_id : vp.sfx_track_id,
    );
    if (trackById(originTrackId)?.locked) return notify("Track is locked 🔒");
    recordSnapshot();
    setSelectedCue(index);
    setSelectedCues([index]);
    if (originTrackId) setSelectedTrackLayer(originTrackId);
    if (kind === "motion") setOpenMotionGalleryCue(index);

    const rect = trackEl.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    const lockedDur = duration;
    const initStart =
      kind === "motion"
        ? (vp.motion_start ?? cue.start)
        : (vp.sfx_start ?? cue.start);
    const initEnd =
      kind === "motion"
        ? (vp.motion_end ?? cue.end)
        : (vp.sfx_end ?? Math.max(initStart + 0.35, Math.min(cue.end, initStart + 0.65)));
    const clipLen = Math.max(0.2, initEnd - initStart);
    let dropTrack: string | null = null;

    document.body.style.userSelect = "none";
    document.body.style.cursor = mode === "move" ? "grabbing" : "ew-resize";

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dt = (dx / Math.max(1, rect.width - TRACK_HEADER_W)) * lockedDur;
      let nextS = initStart;
      let nextE = initEnd;
      if (mode === "move") {
        nextS = Math.max(0, Number((initStart + dt).toFixed(2)));
        nextE = Number((nextS + clipLen).toFixed(2));
        if (Math.abs(ev.clientY - startY) > 6) {
          const target = findDropTrack(ev.clientX, ev.clientY, kind);
          dropTrack = target && target !== originTrackId ? target : null;
          setDropTargetTrackId(dropTrack);
        }
      } else if (mode === "trim-start") {
        nextS = Math.max(0, Math.min(initEnd - 0.18, Number((initStart + dt).toFixed(2))));
      } else {
        nextE = Math.max(initStart + 0.18, Number((initEnd + dt).toFixed(2)));
      }
      setCues((prev) =>
        prev.map((c, idx) => {
          if (idx !== index) return c;
          const curVp = c.visual_plan || vp;
          return {
            ...c,
            visual_plan:
              kind === "motion"
                ? { ...curVp, motion_start: nextS, motion_end: nextE }
                : { ...curVp, sfx_start: nextS, sfx_end: nextE },
          };
        }),
      );
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
      setDropTargetTrackId(null);
      if (dropTrack) {
        const target = dropTrack;
        setCues((prev) =>
          prev.map((c, idx) => {
            if (idx !== index || !c.visual_plan) return c;
            return {
              ...c,
              visual_plan:
                kind === "motion"
                  ? { ...c.visual_plan, motion_track_id: target }
                  : { ...c.visual_plan, sfx_track_id: target },
            };
          }),
        );
        setSelectedTrackLayer(target);
        const tt = trackById(target);
        if (tt) notify(`Moved clip to Track ${trackTag(tt)} · ${tt.name}`);
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };
  const startVoiceClipDrag = (
    e: React.PointerEvent,
    mode: "move" | "trim-start" | "trim-end",
  ) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const trackEl = tracksRef.current;
    if (!trackEl) return;
    if (trackById(voiceTrackId)?.locked) return notify("Track is locked 🔒");
    setSelectedTrackLayer(voiceTrackId);
    const rect = trackEl.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    const lockedDur = duration;
    const initStart = voiceClipRange.start;
    const initEnd = voiceClipRange.end > voiceClipRange.start ? voiceClipRange.end : Math.max(audioDuration, 5);
    const clipLen = Math.max(0.5, initEnd - initStart);
    let dropTrack: string | null = null;
    document.body.style.userSelect = "none";
    document.body.style.cursor = mode === "move" ? "grabbing" : "ew-resize";

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dt = (dx / Math.max(1, rect.width - TRACK_HEADER_W)) * lockedDur;
      if (mode === "move") {
        const s = Math.max(0, Number((initStart + dt).toFixed(2)));
        setVoiceClipRange({ start: s, end: Number((s + clipLen).toFixed(2)) });
        if (Math.abs(ev.clientY - startY) > 6) {
          const target = findDropTrack(ev.clientX, ev.clientY, "voice");
          dropTrack = target && target !== voiceTrackId ? target : null;
          setDropTargetTrackId(dropTrack);
        }
      } else if (mode === "trim-start") {
        const s = Math.max(0, Math.min(initEnd - 0.5, Number((initStart + dt).toFixed(2))));
        setVoiceClipRange({ start: s, end: initEnd });
      } else {
        const eEnd = Math.max(initStart + 0.5, Number((initEnd + dt).toFixed(2)));
        setVoiceClipRange({ start: initStart, end: eEnd });
      }
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
      setDropTargetTrackId(null);
      if (dropTrack) {
        setVoiceTrackId(dropTrack);
        setSelectedTrackLayer(dropTrack);
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };
  const startMotionCanvasDrag = (
    e: React.PointerEvent,
    cueIdx: number,
    mode: "move" | "resize",
  ) => {
    if (e.button !== 0 || cueIdx < 0 || !cues[cueIdx]) return;
    e.stopPropagation();
    e.preventDefault();
    const previewEl = previewRef.current;
    if (!previewEl) return;
    recordSnapshot();
    const rect = previewEl.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    const vp = cues[cueIdx].visual_plan;
    const initX = vp?.motion_x ?? 50;
    const initY = vp?.motion_y ?? 14;
    const initScale = vp?.motion_scale ?? 1;
    document.body.style.userSelect = "none";

    const onMove = (ev: PointerEvent) => {
      if (mode === "move") {
        const dxPct = ((ev.clientX - startX) / Math.max(1, rect.width)) * 100;
        const dyPct = ((ev.clientY - startY) / Math.max(1, rect.height)) * 100;
        updateCueVisualPlan(cueIdx, {
          motion_x: Math.round(Math.max(12, Math.min(88, initX + dxPct))),
          motion_y: Math.round(Math.max(8, Math.min(86, initY + dyPct))),
        });
      } else {
        const delta = (ev.clientX - startX + (ev.clientY - startY)) * 0.005;
        const nextScale = Number(Math.max(0.6, Math.min(1.8, initScale + delta)).toFixed(2));
        updateCueVisualPlan(cueIdx, { motion_scale: nextScale });
      }
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      document.body.style.userSelect = "";
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };
  const uploadSrt = async (file?: File) => {
    if (!file) return;
    const parsed = parseSrt(await file.text());
    if (!parsed.length)
      return notify("No valid subtitle cues found. Please upload a valid .srt file.");
    setCues(parsed);
    setSrtName(file.name);
    setTime(parsed[0].start);
    if (audioRef.current) audioRef.current.currentTime = parsed[0].start;
    notify(`${parsed.length} subtitle cues imported.`);
  };
  const uploadFont = async (file?: File) => {
    if (!file) return;
    if (!/\.(ttf|otf)$/i.test(file.name)) return notify("Please choose a .ttf or .otf font.");
    try {
      const face = new FontFace("CustomArabic", await file.arrayBuffer());
      document.fonts.add(await face.load());
      setCustomFont(file.name.replace(/\.[^.]+$/, ""));
      setCustomFontKey(file.name);
      setFont("CustomArabic");
      const form = new FormData();
      form.append("font_file", file);
      fetch(`${API_BASE}/api/upload-font`, { method: "POST", body: form })
        .then((r) => (r.ok ? r.json() : null))
        .then((info: { key?: string } | null) => {
          if (info?.key) {
            setCustomFontKey(info.key);
            setBackendOnline(true);
          }
        })
        .catch(() => {});
      notify("Custom font loaded.");
    } catch {
      notify("This font could not be loaded. Try another font file.");
    }
  };
  const undo = () => {
    if (!history.length) return;
    const prev = history[history.length - 1];
    setFuture((f) => [
      ...f,
      {
        style: { ...style },
        cues: cues.map((c) => ({ ...c })),
        bgClips: bgClips.map((b) => ({ ...b })),
        overlayClips: overlayClips.map((o) => ({ ...o })),
        musicClips: musicClips.map((m) => ({ ...m })),
        aiSettings: { ...aiSettings },
      },
    ]);
    setStyle(prev.style);
    setCues(prev.cues);
    if (prev.bgClips) setBgClips(prev.bgClips);
    if (prev.overlayClips) setOverlayClips(prev.overlayClips);
    if (prev.musicClips) setMusicClips(prev.musicClips);
    if (prev.aiSettings) setAiSettings(prev.aiSettings);
    setHistory((h) => h.slice(0, -1));
  };
  const redo = () => {
    if (!future.length) return;
    const next = future[future.length - 1];
    setHistory((h) => [
      ...h,
      {
        style: { ...style },
        cues: cues.map((c) => ({ ...c })),
        bgClips: bgClips.map((b) => ({ ...b })),
        overlayClips: overlayClips.map((o) => ({ ...o })),
        musicClips: musicClips.map((m) => ({ ...m })),
        aiSettings: { ...aiSettings },
      },
    ]);
    setStyle(next.style);
    setCues(next.cues);
    if (next.bgClips) setBgClips(next.bgClips);
    if (next.overlayClips) setOverlayClips(next.overlayClips);
    if (next.musicClips) setMusicClips(next.musicClips);
    if (next.aiSettings) setAiSettings(next.aiSettings);
    setFuture((f) => f.slice(0, -1));
  };
  const startCuePointerDrag = (
    e: React.PointerEvent,
    index: number,
    initialMode: "move" | "trim-start" | "trim-end",
    trackKind: "subtitle" | "broll" = "subtitle",
  ) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const trackEl = tracksRef.current;
    if (!trackEl) return;
    const originTrackId =
      trackKind === "subtitle"
        ? resolveTrackId("subtitle", cues[index]?.track_id)
        : resolveTrackId("broll", cues[index]?.visual_plan?.broll_track_id);
    if (trackById(originTrackId)?.locked) return notify("Track is locked 🔒");
    if (originTrackId) setSelectedTrackLayer(originTrackId);
    const subTrackOf = (c?: Cue) => resolveTrackId("subtitle", c?.track_id);
    const originSubTrack = subTrackOf(cues[index]);

    // Handle Ctrl/Cmd toggle or Shift range multi-selection
    if (e.ctrlKey || e.metaKey) {
      setSelectedCue(index);
      setSelectedCues((prev) =>
        prev.includes(index) ? prev.filter((i) => i !== index) : [...prev, index],
      );
      return;
    }
    if (e.shiftKey) {
      const a = Math.min(selectedCue, index);
      const b = Math.max(selectedCue, index);
      const range = Array.from({ length: b - a + 1 }, (_, k) => a + k);
      setSelectedCue(index);
      setSelectedCues(range);
      return;
    }

    let mode = initialMode;
    if (mode === "move") {
      const blockEl = e.currentTarget as HTMLElement;
      const blockRect = blockEl.getBoundingClientRect();
      if (blockRect.width >= 28) {
        const offsetX = e.clientX - blockRect.left;
        if (offsetX <= 12) mode = "trim-start";
        else if (blockRect.width - offsetX <= 12) mode = "trim-end";
      }
    }

    const activeMulti =
      mode === "move" && selectedCues.includes(index) && selectedCues.length > 1
        ? [...selectedCues]
        : [index];
    setSelectedCue(index);
    setSelectedCues(activeMulti);

    const lockedDur = duration;
    setDragLockDuration(lockedDur);
    setDraggingCue(index);
    recordSnapshot();
    const rect = trackEl.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    const initialCuesSnapshot = cues.map((c) => ({ ...c }));
    const initialCue = { ...cues[index] };
    const cueLen = Math.max(0.15, initialCue.end - initialCue.start);
    let moved = false;
    let maxReachedEnd = lockedDur;
    let dropTrack: string | null = null;

    document.body.style.userSelect = "none";
    document.body.style.cursor = mode === "move" ? "grabbing" : "ew-resize";

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      if (Math.abs(dx) > 2) moved = true;
      const dt = (dx / Math.max(1, rect.width - TRACK_HEADER_W)) * lockedDur;
      const bypassSnap = ev.altKey;
      if (mode === "move" && Math.abs(ev.clientY - startY) > 6) {
        moved = true;
        const target = findDropTrack(ev.clientX, ev.clientY, trackKind);
        dropTrack = target && target !== originTrackId ? target : null;
        setDropTargetTrackId(dropTrack);
      }

      setCues(() => {
        const nextCues = initialCuesSnapshot.map((c) => ({ ...c }));
        const target = nextCues[index];
        if (!target) return nextCues;

        if (mode === "move") {
          if (activeMulti.length > 1) {
            // Move all selected cues together in lockstep
            const minStart = Math.min(...activeMulti.map((idx) => initialCuesSnapshot[idx]?.start ?? 0));
            const clampedDt = Math.max(-minStart, dt);
            for (const idx of activeMulti) {
              const orig = initialCuesSnapshot[idx];
              if (!orig || !nextCues[idx]) continue;
              const len = Math.max(0.15, orig.end - orig.start);
              const s = Number((orig.start + clampedDt).toFixed(2));
              const eEnd = Number((s + len).toFixed(2));
              nextCues[idx].start = s;
              nextCues[idx].end = eEnd;
              if (eEnd + 3 > maxReachedEnd) maxReachedEnd = eEnd + 3;
            }
            return nextCues;
          }

          let nextStart = Math.max(0, initialCue.start + dt);
          const snappedStart = snapTime(nextStart, index, bypassSnap, lockedDur);
          const snappedEnd = snapTime(nextStart + cueLen, index, bypassSnap, lockedDur);
          if (Math.abs(snappedStart - nextStart) <= Math.abs(snappedEnd - (nextStart + cueLen))) {
            nextStart = snappedStart;
          } else {
            nextStart = Math.max(0, snappedEnd - cueLen);
          }
          const finalStart = Number(nextStart.toFixed(2));
          const finalEnd = Number((nextStart + cueLen).toFixed(2));
          target.start = finalStart;
          target.end = finalEnd;
          if (finalEnd + 3 > maxReachedEnd) maxReachedEnd = finalEnd + 3;
          return nextCues;
        }

        if (mode === "trim-start") {
          const rawStart = Math.max(0, Math.min(initialCue.end - 0.15, initialCue.start + dt));
          const nextStart = Math.min(
            initialCue.end - 0.15,
            snapTime(rawStart, index, bypassSnap, lockedDur),
          );
          target.start = Number(nextStart.toFixed(2));
          // If trimming start leftwards overlaps previous cue on the SAME track, gently trim it
          if (
            index > 0 &&
            subTrackOf(nextCues[index - 1]) === originSubTrack &&
            nextCues[index - 1].end > target.start
          ) {
            nextCues[index - 1].end = Math.max(
              nextCues[index - 1].start + 0.15,
              target.start,
            );
          }
          return nextCues;
        }

        // mode === "trim-end"
        const rawEnd = Math.max(initialCue.start + 0.15, initialCue.end + dt);
        const nextEnd = Math.max(
          initialCue.start + 0.15,
          snapTime(rawEnd, index, bypassSnap, lockedDur),
        );
        target.end = Number(nextEnd.toFixed(2));
        if (target.end + 3 > maxReachedEnd) maxReachedEnd = target.end + 3;

        // If extending end rightwards pushes into the next cue, push subsequent cues cleanly
        if (index < nextCues.length - 1 && nextCues[index + 1].start < target.end) {
          let pushEdge = target.end;
          for (let j = index + 1; j < nextCues.length; j++) {
            if (subTrackOf(nextCues[j]) !== originSubTrack) continue;
            const cLen = Math.max(0.15, nextCues[j].end - nextCues[j].start);
            if (nextCues[j].start < pushEdge) {
              nextCues[j].start = Number(pushEdge.toFixed(2));
              nextCues[j].end = Number((pushEdge + cLen).toFixed(2));
              pushEdge = nextCues[j].end;
            } else {
              break;
            }
          }
        }
        return nextCues;
      });
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
      setDraggingCue(null);
      setDragLockDuration(null);
      setDropTargetTrackId(null);
      if (dropTrack) {
        const target = dropTrack;
        const movers = new Set(activeMulti);
        setCues((prev) =>
          prev.map((c, i) => {
            if (!movers.has(i)) return c;
            if (trackKind === "subtitle") return { ...c, track_id: target };
            return c.visual_plan
              ? { ...c, visual_plan: { ...c.visual_plan, broll_track_id: target } }
              : c;
          }),
        );
        setSelectedTrackLayer(target);
        const tt = trackById(target);
        if (tt)
          notify(
            `Moved ${movers.size} clip${movers.size > 1 ? "s" : ""} to Track ${trackTag(tt)} · ${tt.name}`,
          );
      }
      if (maxReachedEnd > customSeqDuration) {
        setCustomSeqDuration(Math.ceil(maxReachedEnd));
      }
      if (!moved) {
        if (activeMulti.length > 1) {
          setSelectedCues([index]);
        }
        seek(initialCue.start + 0.02);
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };
  const startWordTrackMarqueeDrag = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const trackEl = tracksRef.current;
    if (!trackEl) return;
    const rect = trackEl.getBoundingClientRect();
    const laneLeft = rect.left + 112;
    const laneWidth = Math.max(1, rect.width - 112);
    const startX = e.clientX;
    const startRatio = Math.max(0, Math.min(1, (startX - laneLeft) / laneWidth));
    let dragged = false;
    document.body.style.userSelect = "none";
    document.body.style.cursor = "crosshair";

    const onMove = (ev: PointerEvent) => {
      if (Math.abs(ev.clientX - startX) > 3) dragged = true;
      if (!dragged) return;
      const curRatio = Math.max(0, Math.min(1, (ev.clientX - laneLeft) / laneWidth));
      const minR = Math.min(startRatio, curRatio);
      const maxR = Math.max(startRatio, curRatio);
      setMarqueeBox({
        leftPct: minR * 100,
        widthPct: Math.max(0.2, (maxR - minR) * 100),
      });
      const minTime = minR * duration;
      const maxTime = maxR * duration;
      const hits: number[] = [];
      cues.forEach((c, idx) => {
        if (c.end >= minTime && c.start <= maxTime) {
          hits.push(idx);
        }
      });
      setSelectedCues(hits);
      if (hits.length > 0) {
        setSelectedCue(hits[0]);
      }
    };

    const onUp = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
      setMarqueeBox(null);
      if (!dragged) {
        const clickRatio = Math.max(
          0,
          Math.min(1, (ev.clientX - laneLeft) / laneWidth),
        );
        seek(clickRatio * duration);
        setSelectedCues([]);
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };
  const startCaptionCanvasDrag = (
    e: React.PointerEvent,
    mode: "move" | "resize",
    direction: "nw" | "ne" | "sw" | "se" = "se",
  ) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const previewEl = previewRef.current;
    if (!previewEl) return;
    recordSnapshot();
    setDraggingCanvasCaption(true);
    const rect = previewEl.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    const initialY = style.y;
    const initialSize = style.size;
    document.body.style.userSelect = "none";

    const onMove = (ev: PointerEvent) => {
      if (mode === "move") {
        const dy = ev.clientY - startY;
        const deltaPct = (dy / Math.max(1, rect.height)) * 100;
        const nextY = Math.round(Math.max(10, Math.min(90, initialY + deltaPct)));
        setStyle((s) => ({ ...s, y: nextY }));
      } else {
        const signX = direction === "nw" || direction === "sw" ? -1 : 1;
        const signY = direction === "nw" || direction === "ne" ? -1 : 1;
        const dx = (ev.clientX - startX) * signX;
        const dy = (ev.clientY - startY) * signY;
        const delta = (dx + dy * 0.6) * 0.45;
        const nextSize = Math.round(Math.max(40, Math.min(140, initialSize + delta)));
        setStyle((s) => ({ ...s, size: nextSize }));
      }
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      document.body.style.userSelect = "";
      setDraggingCanvasCaption(false);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };
  const startPanelResize = (
    e: React.PointerEvent,
    panel: "left" | "right" | "timeline",
  ) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const initLeft = leftPanelWidth;
    const initRight = rightPanelWidth;
    const initTimeline = timelineHeight;
    document.body.style.userSelect = "none";
    document.body.style.cursor = panel === "timeline" ? "ns-resize" : "col-resize";

    const onMove = (ev: PointerEvent) => {
      if (panel === "left") {
        setLeftPanelWidth(Math.max(180, Math.min(720, initLeft + (ev.clientX - startX))));
      } else if (panel === "right") {
        setRightPanelWidth(Math.max(200, Math.min(760, initRight - (ev.clientX - startX))));
      } else {
        const maxH = Math.max(500, Math.floor(window.innerHeight * 0.78));
        setTimelineHeight(Math.max(180, Math.min(maxH, initTimeline - (ev.clientY - startY))));
      }
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };
  const startScrubDrag = (e: React.PointerEvent) => {
    const trackEl = tracksRef.current;
    if (!trackEl) return;
    const updateFromClientX = (clientX: number) => {
      const rect = trackEl.getBoundingClientRect();
      const laneLeft = rect.left + 112;
      const laneWidth = Math.max(1, rect.width - 112);
      const ratio = Math.max(0, Math.min(1, (clientX - laneLeft) / laneWidth));
      seek(ratio * duration);
    };
    updateFromClientX(e.clientX);
    const onMove = (ev: PointerEvent) => updateFromClientX(ev.clientX);
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };
  const renderVideo = async (options?: {
    enableClientExportFallback?: boolean;
    sequenceId?: string;
    preserveSceneBackground?: boolean;
  }) => {
    const useStudioScene = Boolean(options?.preserveSceneBackground) || style.bg === "studio";
    const isTransparent = !useStudioScene && style.bg === "transparent";
    setPlaying(false);
    setRendering(true);
    setModal(null);
    setExportStatus("ready");
    setProgress(0);
    cancelRender.current = false;

    // 1. Prefer the FastAPI 60fps OpenCV + FFmpeg backend rendering pipeline
    try {
      const healthResp = await fetch(`${API_BASE}/api/health`);
      if (healthResp.ok) {
        setBackendOnline(true);
        const resolvedFont =
          font === "CustomArabic" && customFontKey
            ? customFontKey
            : BACKEND_FONT_MAP[font] || "Cairo-Bold";
        const serializedTimeline = useSequenceStore
          .getState()
          .serializeActiveSequenceToTimelineSpec(cues);
        const effectiveTimeline = useStudioScene
          ? serializedTimeline
          : {
              ...serializedTimeline,
              background_clips: [],
              track_visibility: {
                ...(serializedTimeline.track_visibility || {}),
                v2: true,
              },
            };
        const renderConfig = {
          box_color_hex: style.box,
          text_color_hex: style.text,
          active_text_color_hex: style.active,
          stroke_color_hex: style.stroke,
          green_screen_hex: isTransparent || useStudioScene ? "#00FF00" : style.bg,
          transparent_bg: isTransparent,
          shadow_enabled: false,
          font_choice: resolvedFont,
          font_size: style.size,
          stroke_width: style.width,
          box_radius: style.radius,
          box_padding_x: style.padX,
          box_padding_y: style.padY,
          y_position: Math.round((activeSeqHeight * style.y) / 100),
          fps:
            isVideoSource && (aiSettings.enableSpeakerVideo ?? true) && !isTransparent
              ? Math.min(30, activeSeqFps)
              : activeSeqFps === 60
                ? 60
                : 60,
          width: activeSeqWidth,
          height: activeSeqHeight,
          words_per_line: aiSettings.wordsPerLine || 4,
          max_lines: aiSettings.maxLines || 1,
          target_language: aiSettings.targetLanguage,
          enable_kinetic_text: aiSettings.enableKineticText,
          enable_emojis: false,
          enable_motion_graphics: aiSettings.enableMotionGraphics,
          enable_sfx: aiSettings.enableSfx,
          enable_broll: aiSettings.enableBroll,
          sfx_volume_db: aiSettings.sfxVolumeDb,
          enable_smart_cut: Boolean(aiSettings.enableSmartCut),
          enable_speaker_video: Boolean(aiSettings.enableSpeakerVideo ?? true),
          enable_chroma_key: Boolean(aiSettings.enableChromaKey),
          enable_auto_zoom: Boolean(aiSettings.enableAutoZoom ?? true),
          studio_theme: useStudioScene ? (aiSettings.studioTheme || "room_teal_slats") : "none",
          bg_blur: Number(aiSettings.bgBlur ?? 8),
          bg_depth_blur: Number(aiSettings.bgDepthBlur ?? 0),
          bg_dim: Number(aiSettings.bgDim ?? -8),
          bg_brightness: Number(aiSettings.bgBrightness ?? 0),
          bg_contrast: Number(aiSettings.bgContrast ?? 0),
          bg_saturation: Number(aiSettings.bgSaturation ?? 0),
          bg_warmth: Number(aiSettings.bgWarmth ?? 0),
          bg_tint: Number(aiSettings.bgTint ?? 0),
          bg_highlights: Number(aiSettings.bgHighlights ?? 0),
          bg_shadows: Number(aiSettings.bgShadows ?? 0),
          bg_scale: Number(aiSettings.bgScale ?? 1.0),
          bg_pan_x: Number(aiSettings.bgPanX ?? 0),
          bg_pan_y: Number(aiSettings.bgPanY ?? 0),
          bg_rotation: Number(aiSettings.bgRotation ?? 0),
          bg_fit_mode: aiSettings.bgFitMode || "fill",
          bg_fit_color: aiSettings.bgFitColor || "#0A0C12",
          bg_crop_top: Number(aiSettings.bgCropTop ?? 0),
          bg_crop_bottom: Number(aiSettings.bgCropBottom ?? 0),
          bg_crop_left: Number(aiSettings.bgCropLeft ?? 0),
          bg_crop_right: Number(aiSettings.bgCropRight ?? 0),
          bg_vignette: Number(aiSettings.bgVignette ?? 15),
          bg_color_grading: aiSettings.bgColorGrading || "none",
          bg_cinematic_lighting: Number(aiSettings.bgCinematicLighting ?? 0),
          bg_film_grain: Number(aiSettings.bgFilmGrain ?? 0),
          chroma_key_color: chromaKeyColor?.startsWith("0x")
            ? `#${chromaKeyColor.slice(2)}`
            : chromaKeyColor || "#00FF00",
          chroma_similarity: Number(chromaSimilarity ?? 0.28),
          chroma_blend: Number(aiSettings.chromaBlend ?? 0.08),
          chroma_spill: Number(aiSettings.chromaSpill ?? 0.65),
          chroma_choke: Number(aiSettings.chromaChoke ?? 18),
          chroma_blur: Number(aiSettings.chromaBlur ?? 1.2),
          chroma_denoise: Number(aiSettings.chromaDenoise ?? 0.35),
          foreground_cache_id: aiSettings.foregroundCacheId || "",
          fg_brightness: Number(aiSettings.fgBrightness ?? 0),
          fg_contrast: Number(aiSettings.fgContrast ?? 0),
          fg_exposure: Number(aiSettings.fgExposure ?? 0),
          fg_saturation: Number(aiSettings.fgSaturation ?? 0),
          fg_vibrance: Number(aiSettings.fgVibrance ?? 0),
          fg_temperature: Number(aiSettings.fgTemperature ?? 0),
          fg_tint: Number(aiSettings.fgTint ?? 0),
          fg_highlights: Number(aiSettings.fgHighlights ?? 0),
          fg_shadows: Number(aiSettings.fgShadows ?? 0),
          fg_skin_preserve: Number(aiSettings.fgSkinPreserve ?? 80),
          fg_highlight_color: aiSettings.fgHighlightColor || "#FFFFFF",
          fg_shadow_color: aiSettings.fgShadowColor || "#000000",
          fg_split_tone: Number(aiSettings.fgSplitTone ?? 0),
          fg_scale: Number(aiSettings.fgScale ?? 1.0),
          fg_pos_x: Number(aiSettings.fgPosX ?? 0),
          fg_pos_y: Number(aiSettings.fgPosY ?? 0),
          fg_rotation: Number(aiSettings.fgRotation ?? 0),
          fg_light_wrap: Number(aiSettings.fgLightWrap ?? 0),
          fg_rim_light: Number(aiSettings.fgRimLight ?? 0),
          fg_depth_contrast: Number(aiSettings.fgDepthContrast ?? 0),
          fg_shadow_opacity: Number(aiSettings.fgShadowOpacity ?? 35),
          fg_shadow_blur: Number(aiSettings.fgShadowBlur ?? 18),
          fg_shadow_angle: Number(aiSettings.fgShadowAngle ?? 115),
          fg_shadow_distance: Number(aiSettings.fgShadowDistance ?? 12),
          fg_ambient_hex: aiSettings.fgAmbientHex || "#247A84",
          fg_ambient_intensity: Number(aiSettings.fgAmbientIntensity ?? 18),
          fg_light_spill: Number(aiSettings.fgLightSpill ?? 0),
          fg_atmosphere: Number(aiSettings.fgAtmosphere ?? 0),
          enable_speaker_shadow: Boolean(aiSettings.enableSpeakerShadow ?? true),
          enable_audio_mastering: Boolean(aiSettings.enableAudioMastering ?? true),
          timeline: (() => {
            const tlExport = useTimelineStore.getState();
            const tlKindMap = new Map(tlExport.tracks.map((t) => [t.id, t.kind]));
            const liveSpeakers = tlExport.clips.filter(
              (c) => tlKindMap.get(c.trackId) === "speaker",
            );
            const liveVoices = tlExport.clips.filter(
              (c) => tlKindMap.get(c.trackId) === "voice",
            );
            const speakerInitialized =
              initializedMediaKeyRef.current === `${activeSequenceId}::${audioUrl}`;
            return {
              speaker_clips: !isVideoSource
                ? []
                : speakerInitialized || liveSpeakers.length > 0
                  ? liveSpeakers.map((sc) => ({
                      id: sc.id,
                      track_id: sc.trackId,
                      startFrame: sc.startFrame,
                      endFrame: sc.endFrame,
                      sourceIn: sc.sourceIn,
                      sourceOut: sc.sourceOut,
                      enabled: sc.enabled,
                      volume: voiceVolume,
                      muted: !voiceAudible,
                      key_mode: sc.keyMode || "chroma",
                      matte_cache_key: sc.matteCacheKey,
                      matte_path: sc.matteUrl,
                      ai_edge_refine: sc.aiEdgeRefine ?? 0,
                      ai_feather: sc.aiFeather ?? 0,
                    }))
                  : [
                      {
                        id: "spk_1",
                        start: voiceClipRange.start || 0,
                        end:
                          voiceClipRange.end > voiceClipRange.start
                            ? voiceClipRange.end
                            : duration,
                        in_point: 0,
                        volume: voiceVolume,
                        muted: !voiceAudible,
                      },
                    ],
              background_clips: useStudioScene
                ? bgClips.map((b) => {
                    const matchedBg = backgrounds.find((item) => item.id === b.theme_id);
                    const resolvedBgPath =
                      (matchedBg?.video_url && matchedBg.video_url) ||
                      b.preview_url ||
                      matchedBg?.preview_url ||
                      "";
                    const resolvedType =
                      matchedBg?.media_type === "video" ||
                      Boolean(matchedBg?.video_url) ||
                      /\.(mp4|mov|mkv|webm)(\?|$)/i.test(resolvedBgPath)
                        ? "video"
                        : b.media_type || "image";
                    return {
                      id: b.id,
                      track_id: b.track_id || "v2",
                      theme_id: b.theme_id,
                      media_type: resolvedType,
                      media_path: resolvedBgPath || undefined,
                      start: b.start,
                      end: b.end,
                      fit_mode: b.fit_mode || aiSettings.bgFitMode || "fill",
                      fit_color: aiSettings.bgFitColor || "#0A0C12",
                      scale: b.scale ?? aiSettings.bgScale ?? 1.0,
                      pan_x: b.pan_x ?? aiSettings.bgPanX ?? 0,
                      pan_y: b.pan_y ?? aiSettings.bgPanY ?? 0,
                      rotation: b.rotation ?? aiSettings.bgRotation ?? 0,
                      blur: b.blur ?? aiSettings.bgBlur ?? 8,
                      dim: b.dim ?? aiSettings.bgDim ?? -8,
                      brightness: b.brightness ?? aiSettings.bgBrightness ?? 0,
                      contrast: b.contrast ?? aiSettings.bgContrast ?? 0,
                      crop_top: b.cropTop ?? b.crop_top ?? aiSettings.bgCropTop ?? 0,
                      crop_bottom:
                        b.cropBottom ?? b.crop_bottom ?? aiSettings.bgCropBottom ?? 0,
                      crop_left: b.cropLeft ?? b.crop_left ?? aiSettings.bgCropLeft ?? 0,
                      crop_right:
                        b.cropRight ?? b.crop_right ?? aiSettings.bgCropRight ?? 0,
                    };
                  })
                : [],
              audio_clips: [
                ...liveVoices.map((vc) => ({
                  id: vc.id,
                  track_id: vc.trackId,
                  startFrame: vc.startFrame,
                  endFrame: vc.endFrame,
                  sourceIn: vc.sourceIn,
                  sourceOut: vc.sourceOut,
                  enabled: vc.enabled,
                  gain: vc.audioGain ?? voiceVolume,
                  muted: !voiceAudible || !vc.enabled,
                })),
                ...musicClips.map((m) => ({
                  id: m.id,
                  track_id: m.track_id || "a2",
                  label: m.label,
                  media_path: m.asset_path || m.audio_url || "",
                  start: m.start,
                  end: m.end,
                  in_point: m.in_point ?? 0,
                  volume: m.volume,
                  fade_in: m.fade_in,
                  fade_out: m.fade_out,
                  muted: m.muted,
                })),
              ],
              overlay_clips: overlayClips.map((o) => ({
                id: o.id,
                label: o.label,
                asset_path: o.asset_path || "",
                start: o.start,
                end: o.end,
                x: o.x,
                y: o.y,
                scale: o.scale,
                opacity: o.opacity,
              })),
              music_clips: musicClips.map((m) => ({
                id: m.id,
                label: m.label,
                asset_path: m.asset_path || "",
                start: m.start,
                end: m.end,
                in_point: m.in_point ?? 0,
                volume: m.volume,
                fade_in: m.fade_in,
                fade_out: m.fade_out,
                muted: m.muted,
              })),
              voice_volume: voiceVolume,
              voice_muted: !voiceAudible,
            };
          })(),
          timeline_spec: effectiveTimeline,
        };
        const audioPayload = audioFile || createSilentWavFile(contentDuration);
        const form = new FormData();
        form.append("audio_file", audioPayload);
        if (cues.length > 0) {
          const srtBlob = new File([cuesToSrt(cues)], srtName || "captions.srt", {
            type: "text/plain",
          });
          form.append("srt_file", srtBlob);
        }
        form.append("cues", JSON.stringify(cues));
        form.append("config", JSON.stringify(renderConfig));

        const startResp = await fetch(`${API_BASE}/api/render`, { method: "POST", body: form });
        if (!startResp.ok) {
          const errData = await startResp.json().catch(() => ({}));
          const detail = typeof errData?.detail === "string" ? errData.detail : "";
          throw new Error(
            detail
              ? `Render start failed (${startResp.status}): ${detail}`
              : `Render start failed (${startResp.status})`,
          );
        }
        const initialJob = (await startResp.json()) as {
          job_id: string;
          state: string;
          progress: number;
          download_url?: string;
          sfx_download_url?: string;
          srt_download_url?: string;
          broll_zip_url?: string;
          output_filename?: string;
          error?: string;
        };
        let job = initialJob;
        while (job.state !== "completed" && job.state !== "failed") {
          if (cancelRender.current) {
            setRendering(false);
            notify("Render cancelled.");
            return;
          }
          await new Promise((r) => setTimeout(r, 250));
          const pollResp = await fetch(`${API_BASE}/api/jobs/${job.job_id}`);
          if (!pollResp.ok) throw new Error("Failed to poll render status");
          job = await pollResp.json();
          setProgress(Math.min(99, Math.round((job.progress || 0) * 100)));
        }
        if (job.state === "failed" || !job.download_url) {
          throw new Error(job.error || "Backend render failed");
        }
        setProgress(100);
        setLastJobDownloads({
          videoUrl: `${API_BASE}${job.download_url}`,
          sfxUrl: job.sfx_download_url ? `${API_BASE}${job.sfx_download_url}` : undefined,
          srtUrl: job.srt_download_url ? `${API_BASE}${job.srt_download_url}` : undefined,
          brollZipUrl: job.broll_zip_url ? `${API_BASE}${job.broll_zip_url}` : brollZipUrl || undefined,
        });
        const link = document.createElement("a");
        link.href = `${API_BASE}${job.download_url}`;
        link.download =
          job.output_filename ||
          (isTransparent ? "medsub-transparent.mov" : "medsub-captions.mp4");
        document.body.appendChild(link);
        link.click();
        link.remove();
        setExportStatus("complete");
        notify(
          isTransparent
            ? "Your 60fps transparent Alpha MOV + AI FX has been rendered & exported."
            : "Your 60fps video + AI FX has been rendered & exported.",
        );
        setRendering(false);
        return;
      }
    } catch (err) {
      if (backendOnline || options?.enableClientExportFallback === false) {
        setExportStatus("error");
        setRendering(false);
        notify(err instanceof Error ? err.message : "Backend export failed.");
        return;
      }
    }

    // 2. Fallback to in-browser MediaRecorder if backend is not running
    if (isTransparent) {
      setRendering(false);
      return notify("Start the FastAPI backend to export transparent Alpha (.mov) video.");
    }
    if (!window.MediaRecorder) {
      setRendering(false);
      return notify("Video export is not supported in this browser.");
    }
    const mime = [
      "video/mp4;codecs=avc1.42E01E",
      "video/mp4",
      "video/webm;codecs=vp9",
      "video/webm",
    ].find((t) => MediaRecorder.isTypeSupported(t));
    if (!mime) {
      setRendering(false);
      return notify("No supported video encoder found in this browser.");
    }
    let stream: MediaStream | undefined;
    let context: AudioContext | undefined;
    let exportAudio: HTMLAudioElement | undefined;
    let captionLayout: HTMLDivElement | undefined;
    try {
      await document.fonts.ready;
      // Browser text layout preserves the visual order of Arabic and Latin runs.
      captionLayout = document.createElement("div");
      captionLayout.dir = "auto";
      Object.assign(captionLayout.style, {
        position: "fixed",
        left: "-20000px",
        top: "0",
        width: "max-content",
        whiteSpace: "nowrap",
        font: `${fontWeight(font)} ${style.size}px "${font}", sans-serif`,
        lineHeight: "1.5",
        visibility: "hidden",
      });
      document.body.append(captionLayout);
      let layoutKey = "";
      let positions: {
        text: string;
        x: number;
        boxX: number;
        boxY: number;
        boxWidth: number;
        boxHeight: number;
      }[] = [];
      let lineWidth = 0;
      let baselineY = 0;
      const canvas = document.createElement("canvas");
      canvas.width = activeSeqWidth;
      canvas.height = activeSeqHeight;
      const ctx = canvas.getContext("2d")!;
      stream = canvas.captureStream(60);
      if (audioUrl) {
        exportAudio = new Audio(audioUrl);
        context = new AudioContext();
        const destination = context.createMediaStreamDestination();
        context.createMediaElementSource(exportAudio).connect(destination);
        destination.stream.getAudioTracks().forEach((track) => stream!.addTrack(track));
        await context.resume();
      }
      const recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 8_000_000 });
      const chunks: Blob[] = [];
      recorder.ondataavailable = (e) => {
        if (e.data.size) chunks.push(e.data);
      };
      const stopped = new Promise<void>((resolve) => {
        recorder.onstop = () => resolve();
      });
      const draw = (t: number) => {
        ctx.fillStyle = style.bg;
        ctx.fillRect(0, 0, activeSeqWidth, activeSeqHeight);
        const cue = cues.find((c) => t >= c.start && t < c.end);
        if (!cue) return;
        const list = cue.text.split(/\s+/),
          active = Math.min(
            list.length - 1,
            Math.floor(((t - cue.start) / (cue.end - cue.start)) * list.length),
          );
        ctx.font = `${fontWeight(font)} ${style.size}px "${font}", sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "alphabetic";
        const key = `${cue.start}:${cue.text}:${active}`;
        if (key !== layoutKey) {
          layoutKey = key;
          captionLayout!.replaceChildren();
          const spans = list.map((word, i) => {
            if (i) captionLayout!.append(document.createTextNode(" "));
            const span = document.createElement("span");
            span.textContent = word;
            if (i === active) span.style.padding = `${style.padY}px ${style.padX}px`;
            captionLayout!.append(span);
            return span;
          });
          const baseline = document.createElement("span");
          Object.assign(baseline.style, { display: "inline-block", width: "0", height: "0" });
          captionLayout!.append(baseline);
          const line = captionLayout!.getBoundingClientRect();
          lineWidth = line.width;
          baselineY = baseline.getBoundingClientRect().top - line.top - line.height / 2;
          positions = spans.map((span, i) => {
            const box = span.getBoundingClientRect();
            const range = document.createRange();
            range.selectNodeContents(span);
            const text = range.getBoundingClientRect();
            return {
              text: list[i],
              x: text.left - line.left + text.width / 2 - lineWidth / 2,
              boxX: box.left - line.left - lineWidth / 2,
              boxY: box.top - line.top - line.height / 2,
              boxWidth: box.width,
              boxHeight: box.height,
            };
          });
        }
        const scale = Math.min(1, (activeSeqWidth - 80) / lineWidth);
        ctx.save();
        ctx.translate(activeSeqWidth / 2, (activeSeqHeight * style.y) / 100);
        ctx.scale(scale, scale);
        positions.forEach((word, i) => {
          if (i === active) {
            ctx.fillStyle = cue.visual_plan?.highlight_color_override || style.box;
            ctx.beginPath();
            ctx.roundRect(word.boxX, word.boxY, word.boxWidth, word.boxHeight, style.radius);
            ctx.fill();
          }
          ctx.strokeStyle = style.stroke;
          ctx.direction = textDirection(word.text);
          ctx.lineWidth = style.width;
          ctx.lineJoin = "round";
          if (style.width) ctx.strokeText(word.text, word.x, baselineY);
          ctx.fillStyle = i === active ? style.active : style.text;
          ctx.fillText(word.text, word.x, baselineY);
        });
        ctx.restore();
      };
      draw(0);
      recorder.start();
      await exportAudio?.play();
      const start = performance.now();
      await new Promise<void>((resolve) => {
        const frame = () => {
          const elapsed = (performance.now() - start) / 1000;
          draw(Math.min(elapsed, contentDuration));
          setProgress(Math.min(100, (elapsed / contentDuration) * 100));
          if (elapsed >= contentDuration || cancelRender.current) resolve();
          else requestAnimationFrame(frame);
        };
        frame();
      });
      recorder.stop();
      exportAudio?.pause();
      await stopped;
      if (!cancelRender.current) {
        const url = URL.createObjectURL(new Blob(chunks, { type: mime }));
        const link = document.createElement("a");
        link.href = url;
        link.download = `medsub-captions.${mime.includes("mp4") ? "mp4" : "webm"}`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
        setModal(null);
        setExportStatus("complete");
        notify("Your caption video has been exported.");
      }
    } catch {
      setExportStatus("error");
      notify("Export failed. Try a different browser or a shorter audio track.");
    } finally {
      captionLayout?.remove();
      stream?.getTracks().forEach((t) => t.stop());
      exportAudio?.pause();
      await context?.close();
      setRendering(false);
    }
  };

  return (
    <div className="app-shell">
      <DesktopTitleBar
        currentProject={currentProject}
        hasUnsavedChanges={hasUnsavedChanges}
        onNewProject={() => setShowNewProjectModal(true)}
        onOpenProject={handleOpenProject}
        onSaveProject={handleSaveProject}
        onSaveProjectAs={handleSaveProjectAs}
        onCloseProject={() => setCurrentView("welcome")}
        onUndo={undo}
        onRedo={redo}
        onSelectAll={selectAllCues}
        onSplitCue={splitCueAtPlayhead}
        onSetInPoint={() => {
          setInPoint(time);
          notify(`In Point set at ${stamp(time)} (I)`);
        }}
        onSetOutPoint={() => {
          setOutPoint(time);
          notify(`Out Point set at ${stamp(time)} (O)`);
        }}
        onClearInOut={() => {
          setInPoint(null);
          setOutPoint(null);
          notify("Cleared In & Out points (X)");
        }}
        onToggleSnapping={() => {
          setSnapEnabled(!snapEnabled);
          notify(!snapEnabled ? "Snapping enabled (S)" : "Snapping disabled (S)");
        }}
        onExportVideo={() => setModal("export")}
        onExportSrt={exportSrtFile}
        onShowShortcuts={() => setModal("help")}
      />

      <input
        ref={projectFileInputRef}
        type="file"
        accept=".medsub,.json"
        style={{ display: "none" }}
        onChange={handleWebProjectFileSelected}
      />

      <NewProjectModal
        isOpen={showNewProjectModal}
        onClose={() => setShowNewProjectModal(false)}
        onCreate={handleCreateNewProject}
      />

      {currentView === "welcome" ? (
        <WelcomeScreen
          recentProjects={recentProjects}
          backendOnline={backendOnline}
          onNewProject={() => setShowNewProjectModal(true)}
          onOpenProject={handleOpenProject}
          onSelectRecent={(item) => loadProjectData(item.data, item.filePath)}
          onDeleteRecent={handleDeleteRecent}
          onOpenSample={handleOpenSample}
        />
      ) : (
        <AppShell
          workspaceStyle={
            {
              "--left-panel-w": `${leftPanelWidth}px`,
              "--right-panel-w": `${rightPanelWidth}px`,
            } as React.CSSProperties
          }
          sequenceTabsSlot={
            <SequenceTabBar
              onSequenceChange={(seqId) => {
                const seq = useSequenceStore
                  .getState()
                  .sequences.find((s) => s.id === seqId);
                if (seq) {
                  applySequenceToAppState(seq);
                }
              }}
            />
          }
          topBarSlot={
            <header className="topbar">
            <a
              href="#"
              className="brand"
              aria-label="MedSub Studio home"
              onClick={(e) => {
                e.preventDefault();
                setCurrentView("welcome");
              }}
            >
              <img className="brand-icon" src={LOGO_URL} alt="" width="42" height="42" />
              <span className="brand-wordmark">
                <span>
                  Med<span className="brand-accent">Sub</span>
                </span>
                <span className="brand-studio">STUDIO</span>
              </span>
            </a>
            <div className="project-breadcrumb">
              <span className="breadcrumb-line" />
              <button
                style={{
                  background: "transparent",
                  border: "none",
                  color: "#9ca3af",
                  cursor: "pointer",
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  padding: 0,
                  fontSize: 12,
                }}
                title="Return to Welcome Screen"
                onClick={() => setCurrentView("welcome")}
              >
                <Icon name="folder" size={15} />
                <span>Home</span>
              </button>
              <span className="slash">/</span>
              <strong>{currentProject?.name || "Untitled project"}</strong>
              <span className="saved-dot" />
              <span className="saved-text">
                {hasUnsavedChanges ? "Unsaved changes" : "All changes saved"}
              </span>
            </div>
        <div className="top-actions">
          <div className="workspace-switcher-tabs" role="tablist" aria-label="Studio Workspaces">
            {[
              { id: "edit" as const, label: "🎬 1. Edit & Cut", sec: ".input-section" },
              { id: "room_key" as const, label: "🏠 2. Room BG & Key", sec: ".ai-director-section" },
              { id: "captions" as const, label: "✍️ 3. Captions", sec: ".transcript-section" },
              { id: "fx_cards" as const, label: "✨ 4. Camera & Cards", sec: ".inspector-motion-studio" },
              { id: "export" as const, label: "🚀 5. Export", sec: ".render-footer" },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={workspaceTab === tab.id}
                className={`ws-tab-pill ${workspaceTab === tab.id ? "active" : ""}`}
                onClick={() => {
                  setWorkspaceTab(tab.id);
                  if (tab.id === "export") {
                    setModal("export");
                    return;
                  }
                  const el = document.querySelector(tab.sec);
                  el?.scrollIntoView({ behavior: "smooth", block: "nearest" });
                }}
              >
                {tab.label}
              </button>
            ))}
          </div>
          <span className="top-divider" />
          <button
            className="icon-button help-button"
            aria-label="Help and shortcuts"
            onClick={() => setModal("help")}
          >
            <Icon name="help" />
          </button>
          <div className="avatar" title="Local workspace">
            AK
          </div>
        </div>
      </header>
          }
          leftPanelSlot={
        <aside className="assets-panel">
          <div
            className="panel-resizer-v right-edge"
            title="Drag to resize left panel"
            onPointerDown={(e) => startPanelResize(e, "left")}
          />
          <div className="panel-heading">
            <h2>Project assets</h2>
            <span className="small-tag">AI + NLE</span>
          </div>
          <section className="input-section" style={secStyle("s1")}>
            <label className="eyebrow">1. UPLOAD SOURCE VIDEO OR AUDIO</label>
            <button
              className={`upload-card ${audioFile ? "loaded" : ""}`}
              onClick={() => audioInput.current?.click()}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                uploadAudio(e.dataTransfer.files[0]);
              }}
            >
              <span className="file-icon purple">
                <Icon name={isVideoSource ? "screen" : "wave"} size={21} />
              </span>
              <span className="upload-copy">
                <strong>
                  {audioFile?.name || "Upload Speaker Video or Audio"}
                </strong>
                <small>
                  {audioFile
                    ? `${(audioFile.size / 1024 / 1024).toFixed(1)} MB · ${isVideoSource ? "Speaker Video" : "Audio"} · Click to replace`
                    : "Drop .mp4, .mov, .wav, .mp3, or .m4a"}
                </small>
              </span>
              <span className={`upload-status ${audioFile ? "ready" : ""}`}>
                {audioFile ? <Icon name="check" size={12} /> : "VIDEO / AUDIO"}
              </span>
            </button>

            <div className="ai-transcribe-card" style={{ marginBottom: "8px" }}>
              <label className="eyebrow" style={{ display: "block", marginBottom: "6px" }}>
                2. MANUAL VIDEO TOOLS (NO TRANSCRIPTION NEEDED)
              </label>

              {/* Manual Auto-Cut Silences */}
              <div className="ai-layout-row" style={{ marginBottom: "6px" }}>
                <div className="ai-layout-col">
                  <label className="ai-lang-label">Silence Threshold</label>
                  <select
                    aria-label="Silence noise threshold in dB"
                    className="ai-lang-select"
                    value={silenceNoiseDb}
                    onChange={(e) => setSilenceNoiseDb(Number(e.target.value))}
                  >
                    <option value={-45}>-45 dB (Soft room)</option>
                    <option value={-38}>-38 dB (Balanced)</option>
                    <option value={-35}>-35 dB (Default Studio)</option>
                    <option value={-30}>-30 dB (Aggressive)</option>
                    <option value={-25}>-25 dB (Tight cuts)</option>
                  </select>
                </div>
                <div className="ai-layout-col">
                  <label className="ai-lang-label">Min Pause</label>
                  <select
                    aria-label="Minimum pause duration in seconds"
                    className="ai-lang-select"
                    value={minSilenceSec}
                    onChange={(e) => setMinSilenceSec(Number(e.target.value))}
                  >
                    <option value={0.25}>0.25s (Fast pace)</option>
                    <option value={0.35}>0.35s (Default)</option>
                    <option value={0.5}>0.50s (Natural)</option>
                    <option value={0.8}>0.80s (Long pauses)</option>
                  </select>
                </div>
              </div>
              <div className="ai-action-row" style={{ marginBottom: "8px" }}>
                <button
                  type="button"
                  className="ai-primary-btn"
                  disabled={cuttingSilence || !audioFile}
                  onClick={() => void cutSilenceMedia()}
                  title="Immediately remove silent pauses from your video/audio without needing transcription"
                >
                  {cuttingSilence ? "✂️ Cutting Silences..." : "✂️ Cut Silences Now"}
                </button>
                {cutDownloadUrl && (
                  <a
                    href={cutDownloadUrl}
                    download
                    className="ai-secondary-btn"
                    style={{ textDecoration: "none", display: "inline-flex", alignItems: "center", justifyContent: "center" }}
                    title="Download the jump-cut video/audio"
                  >
                    ⬇ Save Cut
                  </a>
                )}
              </div>

              {/* Quick Shortcut to Green Screen & Background Studio (Consolidated in Inspector) */}
              <div className="ai-action-row" style={{ marginBottom: "6px" }}>
                <button
                  type="button"
                  className="ai-secondary-btn"
                  style={{ width: "100%" }}
                  onClick={() => {
                    setWorkspaceTab("room_key");
                    document
                      .querySelector(".bg-studio-panel")
                      ?.scrollIntoView({ behavior: "smooth", block: "nearest" });
                  }}
                  title="Jump to the unified Green Screen, Background & AI Scene Match Studio in the right inspector"
                >
                  🟩 Open Green Screen &amp; Scene Studio →
                </button>
              </div>

              {/* Timeline Multitrack Asset Uploaders (V2 Background, V3 Overlay, A2 Music) */}
              <div className="ai-action-row" style={{ marginBottom: "6px" }}>
                <button
                  type="button"
                  className="ai-secondary-btn"
                  onClick={() => overlayAssetInputRef.current?.click()}
                  title="Add an image, graphic, or logo clip to Overlay Track (V3)"
                >
                  🖼️ + Overlay (V3)
                </button>
                <button
                  type="button"
                  className="ai-secondary-btn"
                  onClick={() => musicAssetInputRef.current?.click()}
                  title="Add background music (.mp3 / .wav) to Music Track (A2)"
                >
                  🎵 + Music (A2)
                </button>
                <button
                  type="button"
                  className="ai-secondary-btn"
                  onClick={addBackgroundClipAtPlayhead}
                  title="Add another Background clip segment on Background Track (V2)"
                >
                  🏠 + BG Clip (V2)
                </button>
              </div>
              <input
                ref={overlayAssetInputRef}
                type="file"
                accept=".png,.jpg,.jpeg,.webp,.svg"
                hidden
                onChange={(e) => {
                  void uploadOverlayAsset(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
              <input
                ref={musicAssetInputRef}
                type="file"
                accept=".mp3,.wav,.m4a,.ogg,.aac"
                hidden
                onChange={(e) => {
                  void uploadMusicAsset(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />

              {/* Manual Timeline Quick-Add Buttons */}
              <div className="ai-action-row">
                <button
                  type="button"
                  className="ai-secondary-btn"
                  onClick={insertCueAtPlayhead}
                  title="Add a manual subtitle cue at playhead"
                >
                  + Manual Subtitle
                </button>
                <button
                  type="button"
                  className="ai-secondary-btn"
                  onClick={addMotionAtPlayhead}
                  title="Add a Studio Card at playhead"
                >
                  + Studio Card
                </button>
                <button
                  type="button"
                  className="ai-secondary-btn"
                  onClick={() => addSfxAtPlayhead("whoosh")}
                  title="Add a Sound Effect at playhead"
                >
                  + SFX
                </button>
              </div>
            </div>

            <div className="ai-transcribe-card">
              <label className="eyebrow" style={{ display: "block", marginBottom: "6px" }}>
                3. OPTIONAL: AI AUTO-TRANSCRIBER
              </label>
              <div className="ai-lang-row">
                <label className="ai-lang-label">Target Language</label>
                <select
                  aria-label="Target subtitle language"
                  className="ai-lang-select"
                  value={aiSettings.targetLanguage}
                  onChange={(e) =>
                    updateAISetting("targetLanguage", e.target.value as TargetLanguage)
                  }
                >
                  <option value="darija_mixed">🇩🇿 Darija + Tech (Mixed)</option>
                  <option value="ar_fusha">🇸🇦 Arabic (Fusha)</option>
                  <option value="fr">🇫🇷 Français</option>
                  <option value="en">🇬🇧 English</option>
                </select>
              </div>
              <div className="ai-layout-row">
                <div className="ai-layout-col">
                  <label className="ai-lang-label">Words / Line</label>
                  <select
                    aria-label="Words per line"
                    className="ai-lang-select"
                    value={aiSettings.wordsPerLine ?? 4}
                    onChange={(e) =>
                      updateCaptionLayout(Number(e.target.value), aiSettings.maxLines ?? 1)
                    }
                  >
                    {[1, 2, 3, 4, 5, 6].map((n) => (
                      <option key={n} value={n}>
                        {n} {n === 1 ? "Word" : "Words"} / Line
                      </option>
                    ))}
                  </select>
                </div>
                <div className="ai-layout-col">
                  <label className="ai-lang-label">Max Lines</label>
                  <select
                    aria-label="Lines per caption"
                    className="ai-lang-select"
                    value={aiSettings.maxLines ?? 1}
                    onChange={(e) =>
                      updateCaptionLayout(aiSettings.wordsPerLine ?? 4, Number(e.target.value))
                    }
                  >
                    <option value={1}>1 Line (Punchy)</option>
                    <option value={2}>2 Lines (Stacked)</option>
                  </select>
                </div>
              </div>
              <div className="ai-action-row">
                <button
                  type="button"
                  className="ai-primary-btn"
                  disabled={transcribing}
                  onClick={() => void autoTranscribeAudio()}
                  title="Auto-transcribe audio/video with Groq Whisper + Gemini Darija alignment & AI Director"
                >
                  <Icon name="spark" size={14} />
                  {transcribing ? "Transcribing..." : "Auto-Transcribe"}
                </button>
                <button
                  type="button"
                  className="ai-secondary-btn"
                  disabled={translating || !cues.length}
                  onClick={() => void translateAllCues()}
                  title="Translate existing cues to selected language while keeping exact word timestamps"
                >
                  {translating ? "..." : "🌐 Translate"}
                </button>
              </div>
            </div>

            <button
              className="upload-card"
              onClick={() => srtInput.current?.click()}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                void uploadSrt(e.dataTransfer.files[0]);
              }}
            >
              <span className="file-icon yellow">
                <Icon name="file" size={21} />
              </span>
              <span className="upload-copy">
                <strong>{srtName || "Optional: Upload .SRT"}</strong>
                <small>
                  {srtName
                    ? `${cues.length} cues · Click to replace`
                    : "Or use AI Auto-Transcribe above"}
                </small>
              </span>
              <span className="upload-status">{srtName ? `${cues.length} cues` : ".SRT"}</span>
            </button>
            <div className="file-note">
              <Icon name="check" size={12} />
              Unified Engine: Darija + 10Hz Auto-Zoom + Chroma Key + Studio Cards.
            </div>
            <input
              ref={audioInput}
              type="file"
              accept=".wav,.mp3,.m4a,.ogg,.aac,.flac,.mp4,.mov,.mkv,.webm"
              hidden
              onChange={(e) => uploadAudio(e.target.files?.[0])}
            />
            <input
              ref={srtInput}
              type="file"
              accept=".srt"
              hidden
              onChange={(e) => void uploadSrt(e.target.files?.[0])}
            />
          </section>
          {secHandle("s1")}
          <section className="font-section" style={secStyle("s2")}>
            <div className="section-title">
              <h3>Font manager</h3>
              <span className="arabic-tag">عربي</span>
            </div>
            <div className="font-select">
              <span className="font-symbol">Aa</span>
              <select
                aria-label="Arabic font"
                value={font}
                onChange={(e) => setFont(e.target.value)}
              >
                <option value="Cairo">Cairo Bold</option>
                <option value="Tajawal">Tajawal Bold</option>
                <option value="Almarai">Almarai ExtraBold</option>
                <option value="Changa">Changa Bold</option>
                <option value="Thmanyah-Bold">Thmanyah Bold (Studio)</option>
                <option value="DINNextLTArabic-Bold">DIN Next Arabic Bold</option>
                <option value="LyonArabic-Bold">Lyon Arabic Bold</option>
                {customFont && <option value="CustomArabic">{customFont}</option>}
              </select>
              <Icon name="chevron" size={16} />
            </div>
            <button
              className="custom-font"
              onClick={() => fontInput.current?.click()}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                void uploadFont(e.dataTransfer.files[0]);
              }}
            >
              <Icon name="plus" size={15} />
              Upload custom font<span>.TTF / .OTF</span>
            </button>
            <input
              ref={fontInput}
              type="file"
              accept=".ttf,.otf"
              hidden
              onChange={(e) => void uploadFont(e.target.files?.[0])}
            />
          </section>
          {secHandle("s2")}
          <section className="transcript-section" style={secStyle("s3")}>
            <div className="section-title">
              <h3>
                Live transcript <span className="live-dot" />
              </h3>
              <div className="transcript-header-actions">
                <span className="small-tag">
                  {selectedCues.length > 1
                    ? `${selectedCues.length}/${cues.length} selected`
                    : `${cues.length} cues`}
                </span>
                {cues.length > 0 && (
                  <>
                    <button
                      type="button"
                      className="transcript-mini-btn"
                      onClick={selectAllCues}
                      title="Select all subtitles (Ctrl+A)"
                    >
                      All
                    </button>
                    <button
                      type="button"
                      className="transcript-mini-btn danger"
                      onClick={clearAllCues}
                      title="Remove all subtitles"
                    >
                      Clear
                    </button>
                  </>
                )}
              </div>
            </div>
            <p className="section-hint">
              Click a cue to jump · Hold left-click on timeline to box-select.
            </p>
            <div className="cue-list">
              {cues.length === 0 && (
                <div className="empty-cues-box">
                  <p>No subtitles in timeline.</p>
                  <button
                    type="button"
                    className="ai-secondary-btn"
                    onClick={insertCueAtPlayhead}
                  >
                    + Add Subtitle Cue
                  </button>
                </div>
              )}
              {cues.map((cue, i) => {
                const isSelected =
                  cueIndex === i || selectedCue === i || selectedCues.includes(i);
                const vp = cue.visual_plan;
                return (
                  <div
                    key={i}
                    className={`cue-card ${isSelected ? "selected" : ""}`}
                    onClick={(e) => {
                      if (e.ctrlKey || e.metaKey) {
                        setSelectedCue(i);
                        setSelectedCues((prev) =>
                          prev.includes(i) ? prev.filter((x) => x !== i) : [...prev, i],
                        );
                        return;
                      }
                      if (e.shiftKey) {
                        const a = Math.min(selectedCue, i);
                        const b = Math.max(selectedCue, i);
                        setSelectedCue(i);
                        setSelectedCues(Array.from({ length: b - a + 1 }, (_, k) => a + k));
                        return;
                      }
                      setSelectedCue(i);
                      setSelectedCues([i]);
                      seek(cue.start + 0.05);
                    }}
                  >
                    <div className="cue-meta">
                      <span className="cue-number">{String(i + 1).padStart(2, "0")}</span>
                      <span>
                        {stamp(cue.start)} <span className="time-arrow">→</span> {stamp(cue.end)}
                      </span>
                      {SHOW_AI_DIRECTOR && vp && (
                        <span className="cue-ai-badges">
                          {vp.emphasis_type && vp.emphasis_type !== "normal" && (
                            <span className={`cue-mini-badge emp-${vp.emphasis_type}`}>
                              {vp.emphasis_type === "shake_red" ? "SHAKE" : vp.emphasis_type.toUpperCase()}
                            </span>
                          )}
                          {vp.motion_graphic && vp.motion_graphic !== "none" && (
                            <span className="cue-mini-badge mg">
                              ✨ {vp.motion_graphic.replace("_", " ").toUpperCase()}
                            </span>
                          )}
                          {vp.sfx_trigger && vp.sfx_trigger !== "none" && (
                            <span
                              className="cue-mini-badge sfx"
                              title="Click to preview SFX"
                              onClick={(e) => {
                                e.stopPropagation();
                                playSfxPreview(vp.sfx_trigger, aiSettings.sfxVolumeDb);
                              }}
                            >
                              🔊 {vp.sfx_trigger}
                            </span>
                          )}
                          {cue.broll_preview_url && (
                            <span className="cue-mini-badge broll" title="9:16 B-Roll Ready">
                              🎬 B-Roll
                            </span>
                          )}
                        </span>
                      )}
                      {cueIndex === i && (
                        <span className="cue-playing">
                          <i />
                          <i />
                          <i />
                        </span>
                      )}
                    </div>
                    <textarea
                      ref={(el) => {
                        cueTextRefs.current[i] = el;
                      }}
                      aria-label={`Subtitle cue ${i + 1}`}
                      dir="auto"
                      rows={cue.text.includes("\n") ? 2 : 1}
                      value={cue.text}
                      onClick={(e) => e.stopPropagation()}
                      onFocus={() => {
                        setSelectedCue(i);
                        recordSnapshot();
                        if (cueIndex !== i) seek(cue.start + 0.05);
                      }}
                      onChange={(e) => {
                        const nextText = e.target.value;
                        setCues((cs) =>
                          cs.map((c, j) => {
                            if (i !== j) return c;
                            const nextTokens = nextText.trim().split(/\s+/).filter(Boolean);
                            if (!c.words?.length) return { ...c, text: nextText };
                            if (nextTokens.length === c.words.length) {
                              return {
                                ...c,
                                text: nextText,
                                words: c.words.map((w, idx) => ({ ...w, word: nextTokens[idx] })),
                              };
                            }
                            const { words: _staleWords, ...rest } = c;
                            const syncedWords = nextTokens.length
                              ? getWordTimings({ ...rest, text: nextText }).map((t) => ({
                                  word: t.text,
                                  start: t.start,
                                  end: t.end,
                                }))
                              : undefined;
                            return syncedWords
                              ? { ...rest, text: nextText, words: syncedWords }
                              : { ...rest, text: nextText };
                          }),
                        );
                      }}
                    />
                    {SHOW_AI_DIRECTOR && selectedCue === i && (
                      <div
                        className="cue-director-inline"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="cue-director-row">
                          <select
                            className="cue-select-mini"
                            title="Kinetic Emphasis Style"
                            value={vp?.emphasis_type ?? "normal"}
                            onChange={(e) =>
                              updateCueVisualPlan(i, {
                                emphasis_type: e.target.value as EmphasisType,
                              })
                            }
                          >
                            <option value="normal">Normal</option>
                            <option value="pop">⚡ Pop</option>
                            <option value="shake_red">🚨 Red Shake</option>
                            <option value="bounce">🏀 Bounce</option>
                          </select>
                          <select
                            className="cue-select-mini"
                            title="Motion Graphic Card"
                            value={vp?.motion_graphic ?? "none"}
                            onChange={(e) => {
                              const nextType = e.target.value as MotionGraphicType;
                              if (nextType !== "none") {
                                updateAISetting("enableMotionGraphics", true);
                                const sug = getCaptionMotionSuggestions(cue.text, i).find(
                                  (s) => s.type === nextType,
                                );
                                updateCueVisualPlan(i, {
                                  motion_graphic: nextType,
                                  graphic_text:
                                    vp?.graphic_text || sug?.graphic_text || cue.text.slice(0, 26),
                                  graphic_subtext: vp?.graphic_subtext ?? sug?.graphic_subtext ?? "",
                                  motion_start: vp?.motion_start ?? cue.start,
                                  motion_end: vp?.motion_end ?? cue.end,
                                });
                              } else {
                                updateCueVisualPlan(i, { motion_graphic: "none" });
                              }
                            }}
                          >
                            <option value="none">No Motion Card</option>
                            <option value="spotlight">🎯 Word Spotlight</option>
                            <option value="stat_badge">📊 Stat / Metric</option>
                            <option value="mistake_stamp">❌ Mistake Stamp</option>
                            <option value="solution_stamp">✅ Solution Stamp</option>
                            <option value="step_badge">🔢 Step / Rule</option>
                            <option value="notification_toast">🔔 Viral Alert</option>
                            <option value="neon_tape">⚡ Neon Tape</option>
                            <option value="cta_bio">🔗 CTA Bio</option>
                            <option value="cta_follow">🚀 CTA Follow</option>
                          </select>
                          <select
                            className="cue-select-mini"
                            title="SFX Audio Trigger"
                            value={vp?.sfx_trigger ?? "none"}
                            onChange={(e) => {
                              const nextSfx = e.target.value as SfxTriggerType;
                              updateCueVisualPlan(i, {
                                sfx_trigger: nextSfx,
                                sfx_start: vp?.sfx_start ?? cue.start,
                                sfx_end:
                                  vp?.sfx_end ??
                                  Number(
                                    Math.min(
                                      duration,
                                      Math.max(cue.start + 0.35, Math.min(cue.end, cue.start + 0.65)),
                                    ).toFixed(2),
                                  ),
                              });
                              if (nextSfx !== "none") {
                                updateAISetting("enableSfx", true);
                                playSfxPreview(nextSfx, aiSettings.sfxVolumeDb);
                              }
                            }}
                          >
                            <option value="none">🔇 No SFX</option>
                            <option value="whoosh">💨 Whoosh</option>
                            <option value="pop">🫧 Pop</option>
                            <option value="cash">💰 Cash</option>
                            <option value="error">❌ Error</option>
                            <option value="click">🖱️ Click</option>
                          </select>
                        </div>
                        <div className="cue-motion-gallery-bar">
                          <button
                            type="button"
                            className={`cue-motion-suggest-btn ${openMotionGalleryCue === i ? "active" : ""}`}
                            onClick={() =>
                              setOpenMotionGalleryCue((prev) => (prev === i ? null : i))
                            }
                          >
                            ✨ {openMotionGalleryCue === i ? "Hide Motion Ideas" : "Motion FX Ideas for this Caption"}
                          </button>
                          {vp?.motion_graphic && vp.motion_graphic !== "none" && (
                            <button
                              type="button"
                              className="cue-motion-remove-btn"
                              onClick={() => updateCueVisualPlan(i, { motion_graphic: "none" })}
                            >
                              × Remove Motion
                            </button>
                          )}
                        </div>
                        {openMotionGalleryCue === i && (
                          <div className="motion-suggestions-grid">
                            {getCaptionMotionSuggestions(cue.text, i).map((sug) => {
                              const isActiveType = vp?.motion_graphic === sug.type;
                              return (
                                <button
                                  key={sug.type}
                                  type="button"
                                  className={`motion-suggestion-card ${isActiveType ? "selected" : ""} ${sug.recommended ? "recommended" : ""}`}
                                  onClick={() => {
                                    recordSnapshot();
                                    updateAISetting("enableMotionGraphics", true);
                                    updateCueVisualPlan(i, {
                                      motion_graphic: sug.type,
                                      graphic_text: sug.graphic_text,
                                      graphic_subtext: sug.graphic_subtext,
                                      motion_start: vp?.motion_start ?? cue.start,
                                      motion_end: vp?.motion_end ?? cue.end,
                                    });
                                    notify(`Applied ${sug.label} to Cue #${i + 1}`);
                                  }}
                                >
                                  <div className="ms-card-top">
                                    <span className="ms-icon">{sug.icon}</span>
                                    <span className="ms-title">{sug.label}</span>
                                    {sug.recommended && <span className="ms-rec-pill">Best Match</span>}
                                  </div>
                                  <div className="ms-preview-text" dir="auto">
                                    {sug.graphic_text}
                                  </div>
                                  <div className="ms-reason">{sug.reason}</div>
                                </button>
                              );
                            })}
                          </div>
                        )}
                        {vp?.motion_graphic && vp.motion_graphic !== "none" && (
                          <div className="cue-motion-inputs">
                            <input
                              type="text"
                              className="cue-text-mini"
                              placeholder="Motion headline (e.g. 90% Stat Alert 🔥)"
                              value={vp.graphic_text || ""}
                              onChange={(e) =>
                                updateCueVisualPlan(i, { graphic_text: e.target.value })
                              }
                            />
                            <input
                              type="text"
                              className="cue-text-mini"
                              placeholder="Subtext / badge label (e.g. KEY TAKEAWAY)"
                              value={vp.graphic_subtext || ""}
                              onChange={(e) =>
                                updateCueVisualPlan(i, { graphic_subtext: e.target.value })
                              }
                            />
                          </div>
                        )}
                        <input
                          type="text"
                          className="cue-text-mini"
                          placeholder="B-Roll search query (e.g. developer coding laptop)"
                          value={vp?.broll_query ?? ""}
                          onChange={(e) =>
                            updateCueVisualPlan(i, { broll_query: e.target.value })
                          }
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
          {secHandle("s3")}
          <div className="sidebar-bottom">
            <span className="ai-badge">
              <Icon name="spark" size={13} />
            </span>
            <span>Big words. Bigger impact.</span>
            <span className="version">v2.0 AI</span>
          </div>
        </aside>
          }
          previewSlot={
            <>
              <div className="editor-toolbar">
                <div>
                  <h1>
                    Caption studio <span className="project-type">UNIFIED COMPOSITOR</span>
                  </h1>
                  <p>Darija Whisper + 10Hz Auto-Zoom + Chroma Key + Studio Cards & Peak SFX.</p>
                </div>
                <div className="editor-export-info">
                  {isVideoSource && (
                    <button
                      type="button"
                      className={`aspect-button ${!bypassComposite && aiSettings.enableChromaKey ? "active-composite-pill" : ""}`}
                      title="Toggle between Studio Room Composite and Original Unkeyed Video"
                      onClick={() => setBypassComposite((v) => !v)}
                    >
                      {bypassComposite
                        ? "🟩 Original"
                        : aiSettings.enableChromaKey
                          ? "🏠 Composite"
                          : "🎥 Speaker"}
                    </button>
                  )}
                  {isVideoSource && (
                    <button
                      type="button"
                      className={`aspect-button ${aiSettings.enableChromaKey ? "active-composite-pill" : ""}`}
                      title="Toggle Live Green-Screen Chroma Key"
                      onClick={() => {
                        const next = !aiSettings.enableChromaKey;
                        updateAISetting("enableChromaKey", next);
                        setBypassComposite(false);
                        notify(next ? "🟩 Live Chroma Key ON" : "Live Chroma Key OFF");
                      }}
                    >
                      {aiSettings.enableChromaKey ? "🟩 Key: ON" : "🟩 Key: OFF"}
                    </button>
                  )}
                  <button
                    type="button"
                    className="aspect-button"
                    title="Switch Sequence Aspect Ratio (9:16 → 16:9 → 1:1)"
                    onClick={() => {
                      const nextPreset: AspectRatio =
                        activeSeqAspectLabel === "9:16"
                          ? "16:9"
                          : activeSeqAspectLabel === "16:9"
                            ? "1:1"
                            : "9:16";
                      const dims = presetDimensions(nextPreset);
                      batchUpdateAISettings(dims);
                      notify(`Sequence format: ${dims.seqAspect} (${dims.seqWidth} × ${dims.seqHeight} pixels)`);
                    }}
                  >
                    <Icon name="screen" size={13} />
                    {activeSeqAspectLabel}
                  </button>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label="Undo change"
                    title="Undo (Ctrl+Z)"
                    onClick={() => nleShortcutActionsRef.current?.onUndo()}
                  >
                    <Icon name="undo" size={15} />
                  </button>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label="Redo change"
                    title="Redo (Ctrl+Shift+Z)"
                    onClick={() => nleShortcutActionsRef.current?.onRedo()}
                  >
                    <Icon name="redo" size={15} />
                  </button>
                  <span className="resolution">
                    <span />
                    {activeSeqWidth} × {activeSeqHeight} <b>·</b> {activeSeqFps} FPS
                  </span>
                  <span
                    className={`export-status ${rendering ? "is-rendering" : exportStatus}`}
                    role="status"
                  >
                    <i />
                    {rendering
                      ? `Rendering · ${Math.floor(progress)}%`
                      : exportStatus === "complete"
                        ? "Export complete"
                        : exportStatus === "error"
                          ? "Export failed · Try again"
                          : "Ready to export"}
                  </span>
                </div>
              </div>
              <div
                ref={canvasAreaRef}
                className="preview-stage-host"
                style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}
              >
                <PreviewMonitor
                  videoRef={speakerVideoRef}
                  isPlaying={playing}
                  onTogglePlay={handleTogglePlayMonitor}
                  onStepFrame={handleStepFrameMonitor}
                  chromaSettings={{
                    enabled: Boolean(aiSettings.enableChromaKey),
                    previewMode: aiSettings.gsPreviewMode,
                    qualityMode: aiSettings.gsQualityMode,
                    splitPos: aiSettings.gsSplitPos,
                    keyColorHex: chromaKeyColor,
                    similarity: chromaSimilarity,
                    blend: aiSettings.chromaBlend,
                    spillSuppression: aiSettings.chromaSpill,
                    edgeChoke: aiSettings.chromaChoke,
                    edgeBlur: aiSettings.chromaBlur,
                    denoise: aiSettings.chromaDenoise,
                    enableShadow: aiSettings.enableSpeakerShadow,
                    fgBrightness: aiSettings.fgBrightness,
                    fgContrast: aiSettings.fgContrast,
                    fgExposure: aiSettings.fgExposure,
                    fgSaturation: aiSettings.fgSaturation,
                    fgVibrance: aiSettings.fgVibrance,
                    fgTemperature: aiSettings.fgTemperature,
                    fgTint: aiSettings.fgTint,
                    fgHighlights: aiSettings.fgHighlights,
                    fgShadows: aiSettings.fgShadows,
                    fgSkinPreserve: aiSettings.fgSkinPreserve,
                    fgHighlightColor: aiSettings.fgHighlightColor,
                    fgShadowColor: aiSettings.fgShadowColor,
                    fgSplitTone: aiSettings.fgSplitTone,
                    fgLightWrap: aiSettings.fgLightWrap,
                    fgRimLight: aiSettings.fgRimLight,
                    fgDepthContrast: aiSettings.fgDepthContrast,
                    fgShadowOpacity: aiSettings.fgShadowOpacity,
                    fgShadowBlur: aiSettings.fgShadowBlur,
                    fgShadowAngle: aiSettings.fgShadowAngle,
                    fgShadowDistance: aiSettings.fgShadowDistance,
                    fgScale: aiSettings.fgScale,
                    fgPosX: aiSettings.fgPosX,
                    fgPosY: aiSettings.fgPosY,
                    fgRotation: aiSettings.fgRotation,
                    fgAmbientHex: aiSettings.fgAmbientHex,
                    fgAmbientIntensity: aiSettings.fgAmbientIntensity,
                    fgLightSpill: aiSettings.fgLightSpill,
                    fgAtmosphere: aiSettings.fgAtmosphere,
                  }}
                  styleSettings={style}
                  subtitleFont={font}
                  aiSettings={aiSettings}
                  backgrounds={backgrounds}
                  apiBase={API_BASE}
                  bypassComposite={bypassComposite}
                  onRequestBackendRender={({ enableClientExportFallback, sequenceId }) =>
                    void renderVideo({
                      enableClientExportFallback,
                      sequenceId,
                      preserveSceneBackground: true,
                    })
                  }
                />
              </div>
            </>
          }
          timelineSlot={
            <TimelinePanel
              defaultHeight={280}
              rulerSlot={
                <TimeRuler
                  onScrubFrame={handleTimelineSeekFrame}
                />
              }
              zoomNavigatorSlot={<ZoomNavigator />}
              snappingOverlaySlot={<SnappingOverlay />}
              timecodeSlot={
                <TimecodeDisplay
                  onJumpToFrame={handleTimelineSeekFrame}
                />
              }
              renderClipBody={renderClipBody}
              onDragStartClip={handleDragStartClip}
              onSeekFrame={handleTimelineSeekFrame}
              onOpenSubtitleStyle={handleOpenSubtitleStyle}
              onRequestAiMatte={(clipId, opts) =>
                void requestAiMatteForClip(clipId, opts)
              }
              onCancelAiMatte={(clipId) => void cancelAiMatteForClip(clipId)}
            />
          }
          inspectorSlot={
        <aside className="inspector-panel">
          <div
            className="panel-resizer-v left-edge"
            title="Drag to resize right panel"
            onPointerDown={(e) => startPanelResize(e, "right")}
          />
          <div className="panel-heading">
            <h2>Studio inspector</h2>
            <button
              className="reset-button"
              onClick={() => {
                recordSnapshot();
                setStyle(defaults);
                setAiSettings(defaultAISettings);
              }}
            >
              Reset
            </button>
          </div>
          <div className="inspector-content">
            <section className="inspector-section ai-director-section" style={secStyle("s4")}>
              <div className="inspector-title">
                <span className="section-icon purple">
                  <Icon name="spark" size={16} />
                </span>
                <h3>Studio Compositor & FX</h3>
                <span className="ai-phase-tag">UNIFIED</span>
              </div>

              <div className="ai-engines-status">
                <span
                  className={`engine-pill ${aiEngineInfo.groq ? "active" : ""}`}
                  title="Groq Whisper-Large-v3 Word Timestamps"
                >
                  <i /> Groq Whisper
                </span>
                <span
                  className={`engine-pill ${aiEngineInfo.gemini ? "active" : ""}`}
                  title="Gemini 2.5 Flash Darija & Director"
                >
                  <i /> Gemini AI
                </span>
                <span
                  className="engine-pill active"
                  title="10Hz CPU Face-Tracked Camera Rig & Chroma Key"
                >
                  <i /> 10Hz Rig
                </span>
                <span
                  className="engine-pill active"
                  title="48kHz RMS Peak-Aligned SFX & -14 LUFS Master"
                >
                  <i /> -14 LUFS
                </span>
              </div>

              <div className="ai-toggles-list">
                <label className="ai-toggle-row">
                  <span>
                    <strong>🎥 Speaker Video Compositor</strong>
                    <small>Composite uploaded video behind captions</small>
                  </span>
                  <input
                    type="checkbox"
                    checked={aiSettings.enableSpeakerVideo ?? true}
                    onChange={(e) => updateAISetting("enableSpeakerVideo", e.target.checked)}
                  />
                </label>

                <label className="ai-toggle-row">
                  <span>
                    <strong>🎯 10Hz Face-Tracked Auto-Zoom</strong>
                    <small>Dynamic 1.0x→1.14x punch-in & counter-pan</small>
                  </span>
                  <input
                    type="checkbox"
                    checked={aiSettings.enableAutoZoom ?? true}
                    onChange={(e) => updateAISetting("enableAutoZoom", e.target.checked)}
                  />
                </label>

                <label className="ai-toggle-row">
                  <span>
                    <strong>🟩 6-Stage Chroma Key &amp; Studio Room Composite</strong>
                    <small>Live preview on canvas + 6-stage FFmpeg despill &amp; bokeh</small>
                  </span>
                  <input
                    type="checkbox"
                    checked={aiSettings.enableChromaKey ?? false}
                    onChange={(e) => {
                      updateAISetting("enableChromaKey", e.target.checked);
                      setBypassComposite(false);
                    }}
                  />
                </label>

                <BackgroundStudioPanel
                  apiBase={API_BASE}
                  aiSettings={aiSettings}
                  backgrounds={backgrounds}
                  onRefreshBackgrounds={(items) => setBackgrounds(items)}
                  onUpdateSetting={updateAISetting}
                  onBatchUpdateSettings={batchUpdateAISettings}
                  chromaKeyColor={chromaKeyColor}
                  onChangeChromaKeyColor={setChromaKeyColor}
                  chromaSimilarity={chromaSimilarity}
                  onChangeChromaSimilarity={setChromaSimilarity}
                  removingGreenScreen={removingGreenScreen}
                  extractingAlphaOnly={extractingAlphaOnly}
                  isVideoSource={isVideoSource}
                  videoFile={audioFile}
                  onImportVideoClick={() => audioInput.current?.click()}
                  onExtractGreenScreenOnly={() => void extractGreenScreenOnlyNow()}
                  onRemoveGreenScreenNow={() => void removeGreenScreenNow()}
                  onRequestAiMatte={(clipId, opts) =>
                    void requestAiMatteForClip(clipId, opts)
                  }
                  onCancelAiMatte={(clipId) => void cancelAiMatteForClip(clipId)}
                  onStartFullExport={() => setModal("export")}
                  keyedDownloadUrl={keyedDownloadUrl || null}
                  transparentDownloadUrl={transparentDownloadUrl || null}
                  notify={notify}
                />

                {/* Timeline Clip Properties Inspector (Selected Background V2 / Overlay V3 / Music A2 Clip) */}
                {(selectedBgClipId || selectedOverlayClipId || selectedMusicClipId) && (
                  <div className="gs-card" style={{ marginTop: "6px" }}>
                    <div className="gs-card-header">
                      <span className="gs-card-title">7. Timeline Clip Properties</span>
                      <span className="gs-badge">SELECTED CLIP</span>
                    </div>
                    {selectedBgClipId &&
                      (() => {
                        const clip = bgClips.find((c) => c.id === selectedBgClipId);
                        if (!clip) return null;
                        return (
                          <div className="gs-slider-grid">
                            <div className="gs-slider-item">
                              <div className="gs-slider-top">
                                <span>BG Clip Start / End</span>
                                <strong>
                                  {stamp(clip.start)} → {stamp(clip.end)}
                                </strong>
                              </div>
                            </div>
                            <div className="gs-slider-item">
                              <div className="gs-slider-top">
                                <span>Clip Blur</span>
                                <strong>{clip.blur ?? 8}px</strong>
                              </div>
                              <input
                                type="range"
                                min={0}
                                max={40}
                                value={clip.blur ?? 8}
                                onChange={(e) => {
                                  const val = Number(e.target.value);
                                  setBgClips((prev) =>
                                    prev.map((x) =>
                                      x.id === clip.id ? { ...x, blur: val } : x,
                                    ),
                                  );
                                  updateAISetting("bgBlur", val);
                                }}
                              />
                            </div>
                          </div>
                        );
                      })()}
                    {selectedOverlayClipId &&
                      (() => {
                        const ov = overlayClips.find((c) => c.id === selectedOverlayClipId);
                        if (!ov) return null;
                        return (
                          <div className="gs-slider-grid">
                            <div className="gs-slider-item">
                              <div className="gs-slider-top">
                                <span>Overlay Scale</span>
                                <strong>{Math.round(ov.scale * 100)}%</strong>
                              </div>
                              <input
                                type="range"
                                min={10}
                                max={150}
                                value={Math.round(ov.scale * 100)}
                                onChange={(e) => {
                                  const s = Number(e.target.value) / 100;
                                  setOverlayClips((prev) =>
                                    prev.map((x) => (x.id === ov.id ? { ...x, scale: s } : x)),
                                  );
                                }}
                              />
                            </div>
                            <div className="gs-slider-item">
                              <div className="gs-slider-top">
                                <span>Overlay Opacity</span>
                                <strong>{Math.round(ov.opacity * 100)}%</strong>
                              </div>
                              <input
                                type="range"
                                min={10}
                                max={100}
                                value={Math.round(ov.opacity * 100)}
                                onChange={(e) => {
                                  const op = Number(e.target.value) / 100;
                                  setOverlayClips((prev) =>
                                    prev.map((x) => (x.id === ov.id ? { ...x, opacity: op } : x)),
                                  );
                                }}
                              />
                            </div>
                          </div>
                        );
                      })()}
                    {selectedMusicClipId &&
                      (() => {
                        const mus = musicClips.find((c) => c.id === selectedMusicClipId);
                        if (!mus) return null;
                        return (
                          <div className="gs-slider-grid">
                            <div className="gs-slider-item">
                              <div className="gs-slider-top">
                                <span>Music Volume</span>
                                <strong>{Math.round(mus.volume * 100)}%</strong>
                              </div>
                              <input
                                type="range"
                                min={0}
                                max={100}
                                value={Math.round(mus.volume * 100)}
                                onChange={(e) => {
                                  const v = Number(e.target.value) / 100;
                                  setMusicClips((prev) =>
                                    prev.map((x) => (x.id === mus.id ? { ...x, volume: v } : x)),
                                  );
                                }}
                              />
                            </div>
                            <div className="gs-slider-item">
                              <div className="gs-slider-top">
                                <span>Audio Fade-In / Fade-Out</span>
                                <strong>
                                  {mus.fade_in}s / {mus.fade_out}s
                                </strong>
                              </div>
                              <div className="gs-two-col">
                                <input
                                  type="range"
                                  min={0}
                                  max={5}
                                  step={0.2}
                                  value={mus.fade_in}
                                  onChange={(e) => {
                                    const fi = Number(e.target.value);
                                    setMusicClips((prev) =>
                                      prev.map((x) =>
                                        x.id === mus.id ? { ...x, fade_in: fi } : x,
                                      ),
                                    );
                                  }}
                                />
                                <input
                                  type="range"
                                  min={0}
                                  max={5}
                                  step={0.2}
                                  value={mus.fade_out}
                                  onChange={(e) => {
                                    const fo = Number(e.target.value);
                                    setMusicClips((prev) =>
                                      prev.map((x) =>
                                        x.id === mus.id ? { ...x, fade_out: fo } : x,
                                      ),
                                    );
                                  }}
                                />
                              </div>
                            </div>
                          </div>
                        );
                      })()}
                  </div>
                )}

                <label className="ai-toggle-row">
                  <span>
                    <strong>✂️ Auto-Cut Silences on Final Render</strong>
                    <small>Also strip dead air (-35dB) during Export</small>
                  </span>
                  <input
                    type="checkbox"
                    checked={aiSettings.enableSmartCut ?? false}
                    onChange={(e) => updateAISetting("enableSmartCut", e.target.checked)}
                  />
                </label>

                <label className="ai-toggle-row">
                  <span>
                    <strong>⚡ Analytical Kinetic Word FX</strong>
                    <small>60fps ease_out_back Pop, Shake &amp; Bounce</small>
                  </span>
                  <input
                    type="checkbox"
                    checked={aiSettings.enableKineticText}
                    onChange={(e) => updateAISetting("enableKineticText", e.target.checked)}
                  />
                </label>

                <label className="ai-toggle-row">
                  <span>
                    <strong>📊 Studio Callout Cards (SVG + RTL)</strong>
                    <small>Frosted Glass &amp; Brutalist cards on Track V3</small>
                  </span>
                  <input
                    type="checkbox"
                    checked={aiSettings.enableMotionGraphics}
                    onChange={(e) => updateAISetting("enableMotionGraphics", e.target.checked)}
                  />
                </label>

                {(() => {
                  const targetIdx =
                    selectedCue >= 0 && selectedCue < cues.length
                      ? selectedCue
                      : cueIndex >= 0
                        ? cueIndex
                        : 0;
                  const targetCue = cues[targetIdx];
                  if (!targetCue) return null;
                  const vp = targetCue.visual_plan;
                  const suggestions = getCaptionMotionSuggestions(targetCue.text, targetIdx);
                  return (
                    <div className="inspector-motion-studio">
                      <div className="ims-header">
                        <span>
                          ✨ Studio Card for Cue #{targetIdx + 1}:{" "}
                          <b dir="auto">{targetCue.text.slice(0, 22)}</b>
                        </span>
                        {vp?.motion_graphic && vp.motion_graphic !== "none" && (
                          <button
                            type="button"
                            className="ims-clear-btn"
                            onClick={() =>
                              updateCueVisualPlan(targetIdx, { motion_graphic: "none" })
                            }
                          >
                            Remove
                          </button>
                        )}
                      </div>
                      <div className="motion-suggestions-grid compact">
                        {suggestions.map((sug) => {
                          const isSelected = vp?.motion_graphic === sug.type;
                          return (
                            <button
                              key={sug.type}
                              type="button"
                              className={`motion-suggestion-card ${isSelected ? "selected" : ""} ${sug.recommended ? "recommended" : ""}`}
                              onClick={() => {
                                recordSnapshot();
                                updateAISetting("enableMotionGraphics", true);
                                updateCueVisualPlan(targetIdx, {
                                  motion_graphic: sug.type,
                                  graphic_text: sug.graphic_text,
                                  graphic_subtext: sug.graphic_subtext,
                                  motion_start: vp?.motion_start ?? targetCue.start,
                                  motion_end: vp?.motion_end ?? targetCue.end,
                                });
                                seek(targetCue.start + 0.05);
                                notify(`Added ${sug.label} Studio Card to Track V3`);
                              }}
                            >
                              <div className="ms-card-top">
                                <span className="ms-icon">{sug.icon}</span>
                                <span className="ms-title">{sug.label}</span>
                                {sug.recommended && <span className="ms-rec-pill">Suggested</span>}
                              </div>
                              <div className="ms-preview-text" dir="auto">
                                {sug.graphic_text}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })()}

                <label className="ai-toggle-row">
                  <span>
                    <strong>🔊 48kHz Peak-Aligned SFX Mixer</strong>
                    <small>RMS transient-locked SFX on Track A2</small>
                  </span>
                  <input
                    type="checkbox"
                    checked={aiSettings.enableSfx}
                    onChange={(e) => updateAISetting("enableSfx", e.target.checked)}
                  />
                </label>

                <label className="ai-toggle-row">
                  <span>
                    <strong>🎚️ Broadcast Mastering (-14 LUFS)</strong>
                    <small>70Hz highpass + 3:1 compressor + EBU R128</small>
                  </span>
                  <input
                    type="checkbox"
                    checked={aiSettings.enableAudioMastering ?? true}
                    onChange={(e) => updateAISetting("enableAudioMastering", e.target.checked)}
                  />
                </label>
              </div>
            </section>
            {SHOW_AI_DIRECTOR && secHandle("s4")}

            <section className="inspector-section" style={secStyle("s5")}>
              <div className="inspector-title">
                <span className="section-icon yellow">
                  <Icon name="box" size={16} />
                </span>
                <h3>Highlight box</h3>
                <Icon name="chevron" size={15} />
              </div>
              <div className="box-scope-row">
                <button
                  type="button"
                  className={`box-scope-btn ${boxScope === "selected" ? "active" : ""}`}
                  title="Change the box color only for the selected caption(s)"
                  onClick={() => setBoxScope("selected")}
                >
                  Selected ({boxTargets().length})
                </button>
                <button
                  type="button"
                  className={`box-scope-btn ${boxScope === "all" ? "active" : ""}`}
                  title="Change the box color for every caption"
                  onClick={() => setBoxScope("all")}
                >
                  All captions
                </button>
                <button
                  type="button"
                  className="box-scope-btn"
                  title="Select every caption"
                  onClick={() => {
                    setSelectedCues(cues.map((_, i) => i));
                    setBoxScope("selected");
                  }}
                >
                  Select all
                </button>
              </div>
              <ColorControl
                label="Box color"
                value={boxShownColor()}
                onChange={(v) => applyBoxColor(v)}
              />
              <div className="color-swatches">
                {["#FFEB00", "#A3E635", "#22D3EE", "#A78BFA", "#FB7185", "#FFFFFF"].map((c) => (
                  <button
                    key={c}
                    aria-label={`Highlight ${c}`}
                    className={boxShownColor().toLowerCase() === c.toLowerCase() ? "selected-swatch" : ""}
                    style={{ backgroundColor: c }}
                    onClick={() => applyBoxColor(c)}
                  >
                    {boxShownColor().toLowerCase() === c.toLowerCase() && <Icon name="check" size={12} />}
                  </button>
                ))}
              </div>
              {boxScope === "selected" && (
                <button
                  type="button"
                  className="box-scope-btn box-reset-btn"
                  title="Remove the custom color from the selected caption(s)"
                  onClick={() => applyBoxColor(null)}
                >
                  Reset to default color
                </button>
              )}              <Slider
                label="Corner radius"
                value={style.radius}
                min={0}
                max={50}
                onChange={(v) => update("radius", v)}
              />
              <div className="padding-grid">
                <Slider
                  label="Horizontal padding"
                  value={style.padX}
                  min={5}
                  max={50}
                  onChange={(v) => update("padX", v)}
                />
                <Slider
                  label="Vertical padding"
                  value={style.padY}
                  min={5}
                  max={50}
                  onChange={(v) => update("padY", v)}
                />
              </div>
            </section>
            {secHandle("s5")}
            <section className="inspector-section" style={secStyle("s6")}>
              <div className="inspector-title">
                <span className="section-icon purple">
                  <Icon name="type" size={17} />
                </span>
                <h3>Typography & layout</h3>
                <Icon name="chevron" size={15} />
              </div>
              <div className="caption-layout-box">
                <div className="caption-layout-group">
                  <div className="caption-layout-header">
                    <span>Words per line</span>
                    <strong>{aiSettings.wordsPerLine ?? 4} words</strong>
                  </div>
                  <div className="caption-pill-grid">
                    {[1, 2, 3, 4, 5, 6].map((n) => (
                      <button
                        key={n}
                        type="button"
                        className={`caption-layout-pill ${(aiSettings.wordsPerLine ?? 4) === n ? "active" : ""}`}
                        onClick={() => updateCaptionLayout(n, aiSettings.maxLines ?? 1)}
                      >
                        {n}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="caption-layout-group">
                  <div className="caption-layout-header">
                    <span>Lines per caption</span>
                    <strong>{(aiSettings.maxLines ?? 1) === 2 ? "2 Lines (Stacked)" : "1 Line (Punchy)"}</strong>
                  </div>
                  <div className="caption-pill-grid two-cols">
                    <button
                      type="button"
                      className={`caption-layout-pill ${(aiSettings.maxLines ?? 1) === 1 ? "active" : ""}`}
                      onClick={() => updateCaptionLayout(aiSettings.wordsPerLine ?? 4, 1)}
                    >
                      1 Line
                    </button>
                    <button
                      type="button"
                      className={`caption-layout-pill ${(aiSettings.maxLines ?? 1) === 2 ? "active" : ""}`}
                      onClick={() => updateCaptionLayout(aiSettings.wordsPerLine ?? 4, 2)}
                    >
                      2 Lines
                    </button>
                  </div>
                </div>
              </div>
              <Slider
                label="Font size"
                value={style.size}
                min={40}
                max={140}
                onChange={(v) => update("size", v)}
              />
              <ColorControl
                label="Text color"
                value={style.text}
                onChange={(v) => update("text", v)}
              />
              <ColorControl
                label="Active word color"
                value={style.active}
                onChange={(v) => update("active", v)}
              />
              <ColorControl
                label="Stroke color"
                value={style.stroke}
                onChange={(v) => update("stroke", v)}
              />
              <Slider
                label="Stroke width"
                value={style.width}
                min={0}
                max={15}
                onChange={(v) => update("width", v)}
              />
              <Slider
                label="Vertical position"
                value={style.y}
                min={10}
                max={90}
                unit="%"
                onChange={(v) => update("y", v)}
              />
            </section>
            {secHandle("s6")}
          </div>
          <div className="render-footer">
            {rendering && (
              <div className="footer-render-state" aria-live="polite">
                <span>Rendering your captions & AI FX</span>
                <strong>{Math.floor(progress)}%</strong>
              </div>
            )}
            {rendering && (
              <div
                className="render-progress"
                role="progressbar"
                aria-label="Video render progress"
                aria-valuenow={Math.floor(progress)}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <span style={{ width: `${progress}%` }} />
              </div>
            )}
            {lastJobDownloads && !rendering && (
              <div className="render-downloads-bar">
                {lastJobDownloads.videoUrl && (
                  <a href={lastJobDownloads.videoUrl} download className="dl-pill">
                    🎬 Video
                  </a>
                )}
                {lastJobDownloads.sfxUrl && (
                  <a href={lastJobDownloads.sfxUrl} download="sfx_track.wav" className="dl-pill">
                    🔊 SFX (.wav)
                  </a>
                )}
                {lastJobDownloads.srtUrl && (
                  <a href={lastJobDownloads.srtUrl} download="captions.srt" className="dl-pill">
                    📝 .SRT
                  </a>
                )}
                {lastJobDownloads.brollZipUrl && (
                  <a href={lastJobDownloads.brollZipUrl} download="broll.zip" className="dl-pill">
                    📦 B-Roll (.zip)
                  </a>
                )}
              </div>
            )}
            <button
              className={`export-button inspector-export ${rendering ? "render-cancel" : ""}`}
              onClick={() => {
                if (rendering) cancelRender.current = true;
                else setModal("export");
              }}
            >
              <Icon name={rendering ? "close" : "download"} size={16} />
              {rendering
                ? "Cancel render"
                : style.bg === "transparent"
                  ? "Render Transparent Video (.mov)"
                  : isVideoSource && (aiSettings.enableSpeakerVideo ?? true)
                    ? "Render Unified Studio Video (.mp4)"
                    : "Render Green Screen Video (.mp4)"}
            </button>
            <p>
              {style.bg === "transparent"
                ? `${activeSeqWidth} × ${activeSeqHeight} · ${activeSeqFps} FPS · Transparent Alpha (.mov)`
                : isVideoSource && (aiSettings.enableSpeakerVideo ?? true)
                  ? `${activeSeqWidth} × ${activeSeqHeight} · Auto-Zoom + Cards + Captions (.mp4)`
                  : `${activeSeqWidth} × ${activeSeqHeight} · ${activeSeqFps} FPS · Chroma Key (.mp4)`}
            </p>
          </div>
        </aside>
          }
          statusBarSlot={
      <footer className="statusbar">
        <span>
          <span className="status-indicator" />
          All systems ready<span className="status-separator">|</span>Local processing
        </span>
        <span>
          Made for the words that matter.<span className="footer-arabic">كلماتك، أقوى.</span>
        </span>
        <button onClick={() => setModal("help")}>
          Keyboard shortcuts<kbd>?</kbd>
        </button>
      </footer>
          }
          modalsSlot={
            <>
      {audioUrl && (
        <audio
          ref={audioRef}
          src={audioUrl}
          muted={muted || !voiceAudible}
          onLoadedMetadata={() => {
            if (audioRef.current) {
              const dur = Number.isFinite(audioRef.current.duration)
                ? audioRef.current.duration
                : 0;
              setAudioDuration(dur);
              if (dur > 0) {
                setVoiceClipRange({ start: 0, end: Number(dur.toFixed(2)) });
              }
              audioRef.current.currentTime = time;
            }
          }}
        />
      )}
      {toast && (
        <div className="toast" role="status">
          <Icon name="check" size={16} />
          {toast}
          <button aria-label="Dismiss notification" onClick={() => setToast("")}>
            <Icon name="close" size={14} />
          </button>
        </div>
      )}
      {modal && (
        <div
          className="modal-backdrop"
          onClick={() => {
            if (!rendering) setModal(null);
          }}
        >
          <div
            className={`modal ${modal === "help" ? "shortcuts-modal" : ""}`}
            role="dialog"
            aria-modal="true"
            aria-label={modal === "help" ? "Premiere Pro Keyboard Shortcuts" : "Export video"}
            onClick={(e) => e.stopPropagation()}
          >
            <button
              className="modal-close icon-button"
              aria-label="Close dialog"
              onClick={() => {
                if (rendering) cancelRender.current = true;
                else setModal(null);
              }}
            >
              <Icon name="close" />
            </button>
            {modal === "help" ? (
              <>
                <h2>Premiere Pro Keyboard Shortcuts</h2>
                <p>
                  Full NLE sequence control for splitting, trimming, J-K-L shuttling, and word-level timing.
                </p>
                <div className="shortcuts-grid">
                  <div className="shortcut-group">
                    <h4>J-K-L & Transport</h4>
                    <div className="shortcut-row">
                      <span>Play / Pause</span>
                      <span className="shortcut-keys"><kbd>Space</kbd></span>
                    </div>
                    <div className="shortcut-row">
                      <span>Stop / Pause</span>
                      <span className="shortcut-keys"><kbd>K</kbd></span>
                    </div>
                    <div className="shortcut-row">
                      <span>Shuttle forward (1x → 1.5x → 2x → 4x)</span>
                      <span className="shortcut-keys"><kbd>L</kbd></span>
                    </div>
                    <div className="shortcut-row">
                      <span>Shuttle reverse (-1x → -2x → -4x)</span>
                      <span className="shortcut-keys"><kbd>J</kbd></span>
                    </div>
                    <div className="shortcut-row">
                      <span>Slow-motion forward (0.5x)</span>
                      <span className="shortcut-keys"><kbd>Shift</kbd><kbd>L</kbd></span>
                    </div>
                    <div className="shortcut-row">
                      <span>Play around playhead (-2s)</span>
                      <span className="shortcut-keys"><kbd>Shift</kbd><kbd>K</kbd></span>
                    </div>
                    <div className="shortcut-row">
                      <span>Start / End of sequence</span>
                      <span className="shortcut-keys"><kbd>Home</kbd><kbd>End</kbd></span>
                    </div>
                  </div>
                  <div className="shortcut-group">
                    <h4>Frame & Edit Navigation</h4>
                    <div className="shortcut-row">
                      <span>Step 1 frame (1/60s)</span>
                      <span className="shortcut-keys"><kbd>←</kbd><kbd>→</kbd></span>
                    </div>
                    <div className="shortcut-row">
                      <span>Step 5 frames</span>
                      <span className="shortcut-keys"><kbd>Shift</kbd><kbd>← / →</kbd></span>
                    </div>
                    <div className="shortcut-row">
                      <span>Previous / Next cue edit point</span>
                      <span className="shortcut-keys"><kbd>↑</kbd><kbd>↓</kbd></span>
                    </div>
                    <div className="shortcut-row">
                      <span>Previous / Next word in cue</span>
                      <span className="shortcut-keys"><kbd>[</kbd><kbd>]</kbd></span>
                    </div>
                    <div className="shortcut-row">
                      <span>Edit active cue text</span>
                      <span className="shortcut-keys"><kbd>T</kbd> / <kbd>Enter</kbd></span>
                    </div>
                    <div className="shortcut-row">
                      <span>Exit text field to timeline</span>
                      <span className="shortcut-keys"><kbd>Esc</kbd></span>
                    </div>
                  </div>
                  <div className="shortcut-group">
                    <h4>Cue Splitting, Trimming & Nudge</h4>
                    <div className="shortcut-row">
                      <span>Razor / Split cue at playhead</span>
                      <span className="shortcut-keys"><kbd>Ctrl</kbd><kbd>K</kbd> / <kbd>C</kbd></span>
                    </div>
                    <div className="shortcut-row">
                      <span>Insert new cue at playhead</span>
                      <span className="shortcut-keys"><kbd>N</kbd></span>
                    </div>
                    <div className="shortcut-row">
                      <span>Delete cue (Lift)</span>
                      <span className="shortcut-keys"><kbd>Del</kbd></span>
                    </div>
                    <div className="shortcut-row">
                      <span>Ripple Delete cue (close gap)</span>
                      <span className="shortcut-keys"><kbd>Shift</kbd><kbd>Del</kbd></span>
                    </div>
                    <div className="shortcut-row">
                      <span>Extend cue edge to playhead</span>
                      <span className="shortcut-keys"><kbd>E</kbd></span>
                    </div>
                    <div className="shortcut-row">
                      <span>Merge cue with next cue</span>
                      <span className="shortcut-keys"><kbd>Ctrl</kbd><kbd>J</kbd></span>
                    </div>
                    <div className="shortcut-row">
                      <span>Nudge cue ±0.05s (±0.25s w/ Shift)</span>
                      <span className="shortcut-keys"><kbd>Alt</kbd><kbd>← / →</kbd></span>
                    </div>
                    <div className="shortcut-row">
                      <span>Trim cue Out point ±0.05s</span>
                      <span className="shortcut-keys"><kbd>Ctrl</kbd><kbd>Alt</kbd><kbd>← / →</kbd></span>
                    </div>
                  </div>
                  <div className="shortcut-group">
                    <h4>In/Out, Zoom & Project</h4>
                    <div className="shortcut-row">
                      <span>Mark In / Out point</span>
                      <span className="shortcut-keys"><kbd>I</kbd><kbd>O</kbd></span>
                    </div>
                    <div className="shortcut-row">
                      <span>Clear In & Out points</span>
                      <span className="shortcut-keys"><kbd>Ctrl</kbd><kbd>Shift</kbd><kbd>X</kbd></span>
                    </div>
                    <div className="shortcut-row">
                      <span>Toggle Loop playback</span>
                      <span className="shortcut-keys"><kbd>Ctrl</kbd><kbd>L</kbd></span>
                    </div>
                    <div className="shortcut-row">
                      <span>Toggle Magnetic Snapping</span>
                      <span className="shortcut-keys"><kbd>S</kbd></span>
                    </div>
                    <div className="shortcut-row">
                      <span>Timeline Zoom In / Out / Fit</span>
                      <span className="shortcut-keys"><kbd>=</kbd><kbd>-</kbd><kbd>\</kbd></span>
                    </div>
                    <div className="shortcut-row">
                      <span>Undo / Redo (style + timeline)</span>
                      <span className="shortcut-keys"><kbd>Ctrl+Z</kbd><kbd>Ctrl+Shift+Z</kbd></span>
                    </div>
                    <div className="shortcut-row">
                      <span>Export edited .SRT / Export MP4</span>
                      <span className="shortcut-keys"><kbd>Ctrl+Shift+S</kbd><kbd>Ctrl+M</kbd></span>
                    </div>
                    <div className="shortcut-row">
                      <span>Fullscreen Monitor / Mute</span>
                      <span className="shortcut-keys"><kbd>~</kbd><kbd>M</kbd></span>
                    </div>
                  </div>
                </div>
              </>
            ) : (
              <>
                <span className="modal-icon">
                  <Icon name="download" size={25} />
                </span>
                <h2>Ready for the spotlight?</h2>
                <p>
                  Choose between a solid Chroma Key <strong>.mp4</strong> or a true transparent Alpha{" "}
                  <strong>.mov</strong> ready for Adobe Premiere Pro.
                </p>
                <div className="background-options" style={{ marginTop: "16px", marginBottom: "4px" }}>
                  {[
                    { color: "#00FF00", name: "Green (.mp4)" },
                    { color: "#0000FF", name: "Blue (.mp4)" },
                    { color: "transparent", name: "Transparent (.mov)" },
                    { color: "studio", name: "Studio Scene (.mp4)" },
                  ].map(({ color, name }) => (
                    <button
                      key={color}
                      className={style.bg === color ? "selected-bg" : ""}
                      onClick={() => update("bg", color)}
                    >
                      <span
                        className={color === "transparent" ? "checkerboard" : ""}
                        style={{
                          backgroundColor: color === "studio" ? "#1e293b" : color,
                          backgroundImage:
                            color === "studio"
                              ? "linear-gradient(135deg, #0f766e 0%, #1e293b 100%)"
                              : undefined,
                        }}
                      />
                      {name}
                      {style.bg === color && (
                        <span className="bg-check">
                          <Icon name="check" size={10} />
                        </span>
                      )}
                    </button>
                  ))}
                </div>
                <div className="export-summary">
                  <span>
                    Format
                    <strong>
                      {style.bg === "transparent" ? "MOV · RGBA Alpha" : "MP4 · H.264"}
                    </strong>
                  </span>
                  <span>
                    Resolution<strong>{activeSeqWidth} × {activeSeqHeight} · {activeSeqFps}fps</strong>
                  </span>
                  <span>
                    Duration<strong>{stamp(duration)}</strong>
                  </span>
                </div>
                <p className="export-note">
                  {style.bg === "transparent"
                    ? "Exports a lossless RGBA QuickTime (.mov) matching your preview with smooth anti-aliased highlights and overlays — drop directly onto Track V2 in Premiere Pro without Ultra Key."
                    : style.bg === "studio"
                      ? "Exports a broadcast BT.709 H.264 (.mp4) with your active Studio background, speaker compositing, overlays, and captions."
                      : "Exports a broadcast BT.709 H.264 (.mp4) with a solid chroma-key background (library background excluded)."}
                </p>
                <button
                  className="export-button modal-export"
                  onClick={() => void renderVideo()}
                >
                  <Icon name="download" size={17} />
                  {style.bg === "transparent"
                    ? "Render & download Transparent (.mov)"
                    : style.bg === "studio"
                      ? "Render & download Studio Scene (.mp4)"
                      : "Render & download Chroma Key (.mp4)"}
                </button>
              </>
            )}
          </div>
        </div>
      )}
            </>
          }
        />
      )}
    </div>
  );
}


