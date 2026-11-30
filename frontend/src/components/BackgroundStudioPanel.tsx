import React, { useMemo, useRef, useState } from "react";
import editingEngine from "../services/editingEngine";
import { useClips, useSelectedClipIds, useTracks } from "../store/timelineStore";
import type {
  AISettingsConfig,
  BackgroundItem,
  GreenScreenPreviewMode,
  RefinementHistoryItem,
} from "../types/project";

interface BackgroundStudioPanelProps {
  apiBase: string;
  aiSettings: AISettingsConfig;
  backgrounds: BackgroundItem[];
  onRefreshBackgrounds: (items: BackgroundItem[]) => void;
  onUpdateSetting: <K extends keyof AISettingsConfig>(key: K, value: AISettingsConfig[K]) => void;
  onBatchUpdateSettings?: (updates: Partial<AISettingsConfig>) => void;
  chromaKeyColor: string;
  onChangeChromaKeyColor: (color: string) => void;
  chromaSimilarity: number;
  onChangeChromaSimilarity: (val: number) => void;
  removingGreenScreen: boolean;
  extractingAlphaOnly?: boolean;
  isVideoSource: boolean;
  videoFile?: File | null;
  onImportVideoClick?: () => void;
  onExtractGreenScreenOnly?: () => void;
  onRemoveGreenScreenNow: () => void;
  onRequestAiMatte?: (
    clipId?: string,
    options?: { quality?: "fast" | "balanced" | "high"; force?: boolean },
  ) => void;
  onCancelAiMatte?: (clipId?: string) => void;
  onStartFullExport?: () => void;
  onAddBackgroundClipToTimeline?: (theme: string, label: string, previewUrl?: string) => void;
  onFocusTimeline?: () => void;
  transparentDownloadUrl?: string | null;
  keyedDownloadUrl: string | null;
  notify: (msg: string) => void;
}

const SCENE_MATCH_PRESETS = [
  {
    id: "natural_cinematic",
    label: "🎬 Natural Cinematic",
    desc: "Balanced lighting, natural skin tones, soft shadows.",
  },
  {
    id: "warm_luxury",
    label: "☀️ Warm Luxury",
    desc: "Warm golden tones, soft contrast, rich ambient light.",
  },
  {
    id: "moody_studio",
    label: "🌙 Moody Studio",
    desc: "Deeper shadows, controlled highlights, dramatic contrast.",
  },
  {
    id: "soft_natural",
    label: "☁️ Soft Daylight",
    desc: "Clean neutral lighting, soft exposure, natural colors.",
  },
  {
    id: "cool_professional",
    label: "❄️ Cool Professional",
    desc: "Slightly cool tone, crisp contrast, studio clarity.",
  },
  {
    id: "dark_cinematic",
    label: "🎥 Dark Cinematic",
    desc: "Low-key lighting, strong separation, rich shadows.",
  },
  {
    id: "bright_commercial",
    label: "💎 Bright Commercial",
    desc: "High clarity, lifted shadows, vibrant colors.",
  },
  {
    id: "golden_hour",
    label: "🌅 Golden Hour",
    desc: "Warm directional light, soft glow, warm highlights.",
  },
  {
    id: "modern_corporate",
    label: "🏢 Modern Corporate",
    desc: "Neutral white balance, balanced exposure, clean look.",
  },
  {
    id: "dramatic_studio",
    label: "⚡ Dramatic Studio",
    desc: "High contrast, strong rim lighting, deep background integration.",
  },
] as const;

const LIBRARY_CATEGORIES = [
  "All",
  "Modern Interiors",
  "Offices and Workspaces",
  "Living Rooms",
  "Studios",
  "Outdoor Environments",
  "Cinematic Environments",
  "Minimalist Backgrounds",
] as const;

const DEFAULT_BACKGROUNDS: BackgroundItem[] = [
  {
    id: "room_teal_slats",
    label: "Teal Studio & Wood Slats",
    category: "Modern Interiors",
    badge: "Modern Interior",
    preview_url: "/api/backgrounds/file/room_teal_slats.jpg",
  },
  {
    id: "room_scandi_sage",
    label: "Scandinavian Sage & Oak",
    category: "Modern Interiors",
    badge: "Warm Nordic",
    preview_url: "/api/backgrounds/file/room_scandi_sage.jpg",
  },
  {
    id: "room_navy_lounge",
    label: "Navy Lounge & Bookshelf",
    category: "Living Rooms",
    badge: "Luxury Lounge",
    preview_url: "/api/backgrounds/file/room_navy_lounge.jpg",
  },
  {
    id: "room_amber_living",
    label: "Warm Amber Evening Living Room",
    category: "Living Rooms",
    badge: "Cozy Living",
    preview_url: "/api/backgrounds/file/room_amber_living.jpg",
  },
  {
    id: "room_warm_office",
    label: "Warm Walnut Executive Office",
    category: "Offices and Workspaces",
    badge: "Executive Desk",
    preview_url: "/api/backgrounds/file/room_warm_office.jpg",
  },
  {
    id: "room_architect_desk",
    label: "Minimalist Slate Workspace",
    category: "Offices and Workspaces",
    badge: "Creator Office",
    preview_url: "/api/backgrounds/file/room_architect_desk.jpg",
  },
  {
    id: "room_cyber_neon",
    label: "Midnight Podcast & Neon Studio",
    category: "Studios",
    badge: "Podcast Studio",
    preview_url: "/api/backgrounds/file/room_cyber_neon.jpg",
  },
  {
    id: "emerald_glow",
    label: "Emerald Keylight Broadcast Studio",
    category: "Studios",
    badge: "Broadcast Set",
    preview_url: "/api/backgrounds/procedural/emerald_glow.png",
  },
  {
    id: "outdoor_golden_terrace",
    label: "Golden Hour Rooftop Terrace",
    category: "Outdoor Environments",
    badge: "Sunset Bokeh",
    preview_url: "/api/backgrounds/file/outdoor_golden_terrace.jpg",
  },
  {
    id: "outdoor_emerald_garden",
    label: "Lush Courtyard & Natural Light",
    category: "Outdoor Environments",
    badge: "Natural Daylight",
    preview_url: "/api/backgrounds/file/outdoor_emerald_garden.jpg",
  },
  {
    id: "cinematic_teal_amber",
    label: "Anamorphic Teal & Amber Stage",
    category: "Cinematic Environments",
    badge: "Film Stage",
    preview_url: "/api/backgrounds/file/cinematic_teal_amber.jpg",
  },
  {
    id: "crimson_dark",
    label: "Crimson Velvet Spotlight",
    category: "Cinematic Environments",
    badge: "Moody Cinema",
    preview_url: "/api/backgrounds/procedural/crimson_dark.png",
  },
  {
    id: "obsidian_grid",
    label: "Obsidian Matte Studio Backdrop",
    category: "Minimalist Backgrounds",
    badge: "Clean Dark",
    preview_url: "/api/backgrounds/procedural/obsidian_grid.png",
  },
  {
    id: "warm_paper",
    label: "Warm Editorial Paper Backdrop",
    category: "Minimalist Backgrounds",
    badge: "Clean Light",
    preview_url: "/api/backgrounds/procedural/warm_paper.png",
  },
];

export const BackgroundStudioPanel: React.FC<BackgroundStudioPanelProps> = ({
  apiBase,
  aiSettings,
  backgrounds,
  onRefreshBackgrounds,
  onUpdateSetting,
  onBatchUpdateSettings,
  chromaKeyColor,
  onChangeChromaKeyColor,
  chromaSimilarity,
  onChangeChromaSimilarity,
  removingGreenScreen,
  extractingAlphaOnly = false,
  isVideoSource,
  videoFile,
  onImportVideoClick,
  onExtractGreenScreenOnly,
  onRemoveGreenScreenNow,
  onRequestAiMatte,
  onCancelAiMatte,
  onStartFullExport,
  onAddBackgroundClipToTimeline,
  onFocusTimeline,
  transparentDownloadUrl,
  keyedDownloadUrl,
  notify,
}) => {
  const clips = useClips();
  const tracks = useTracks();
  const selectedClipIds = useSelectedClipIds();
  const speakerTrackIds = useMemo(
    () => new Set(tracks.filter((t) => t.kind === "speaker").map((t) => t.id)),
    [tracks],
  );
  const speakerVideoClips = useMemo(
    () =>
      clips.filter(
        (c) => speakerTrackIds.has(c.trackId) && c.mediaType === "video",
      ),
    [clips, speakerTrackIds],
  );
  const activeSpeakerClip = useMemo(
    () =>
      speakerVideoClips.find((c) => selectedClipIds.includes(c.id)) ||
      speakerVideoClips[0] ||
      null,
    [speakerVideoClips, selectedClipIds],
  );
  const activeKeyMode = activeSpeakerClip?.keyMode === "ai" ? "ai" : "chroma";
  const isAiMatteBusy =
    activeSpeakerClip?.matteStatus === "processing" ||
    activeSpeakerClip?.matteStatus === "queued";
  const aiMattePct = Math.round(
    Math.max(0, Math.min(1, activeSpeakerClip?.matteProgress ?? 0)) * 100,
  );
  const aiEdgeRefine = activeSpeakerClip?.aiEdgeRefine ?? 0;
  const aiFeather = activeSpeakerClip?.aiFeather ?? 0;

  // Phase 6: 8-Step Unified Workflow Stepper
  const [workflowStep, setWorkflowStep] = useState<1 | 2 | 3 | 4 | 5 | 6 | 7 | 8>(2);
  const [bgSourceTab, setBgSourceTab] = useState<"library" | "ai_gen" | "upload">("library");
  const [selectedCategory, setSelectedCategory] = useState<string>("All");
  const [bgAdjustTab, setBgAdjustTab] = useState<"visual" | "effects" | "transform">("effects");

  // Phase 3.1B: AI Background Generation State
  const [aiPrompt, setAiPrompt] = useState(
    "Create a modern luxury living room with warm natural lighting, realistic furniture, a cinematic atmosphere, and a professional interior design.",
  );
  const [aiStylePreset, setAiStylePreset] = useState("teal_wood");
  const [generatingRooms, setGeneratingRooms] = useState(false);
  const [uploadingBg, setUploadingBg] = useState(false);
  const bgFileInputRef = useRef<HTMLInputElement | null>(null);

  // Phase 2 & 3 Undo/Redo stacks
  const [gsHistory, setGsHistory] = useState<
    Array<{ color: string; sim: number; blend: number; spill: number; choke: number; denoise: number }>
  >([]);
  const [gsRedoStack, setGsRedoStack] = useState<
    Array<{ color: string; sim: number; blend: number; spill: number; choke: number; denoise: number }>
  >([]);
  const [bgUndoStack, setBgUndoStack] = useState<Array<Partial<AISettingsConfig>>>([]);
  const [bgRedoStack, setBgRedoStack] = useState<Array<Partial<AISettingsConfig>>>([]);

  // Phase 4: AI Scene Matching State
  const [matchingScene, setMatchingScene] = useState(false);
  const [sceneMatchMood, setSceneMatchMood] = useState(aiSettings.sceneMatchPreset || "natural_cinematic");
  const [sceneMatchSummary, setSceneMatchSummary] = useState<string | null>(null);
  const [sceneAnalysisStats, setSceneAnalysisStats] = useState<{
    fg: Record<string, any>;
    bg: Record<string, any>;
  } | null>(null);
  const [showAdvancedSceneMatch, setShowAdvancedSceneMatch] = useState<boolean>(false);
  const [advMatchSection, setAdvMatchSection] = useState<"lighting" | "color" | "subject" | "environment">("lighting");

  // Phase 5: AI Refinement Prompt & History State
  const [refinePrompt, setRefinePrompt] = useState("");
  const [applyingRefine, setApplyingRefine] = useState(false);
  const [refinementHistory, setRefinementHistory] = useState<RefinementHistoryItem[]>([]);
  const [comparingHistoryId, setComparingHistoryId] = useState<string | null>(null);
  const savedCurrentBeforeCompareRef = useRef<Partial<AISettingsConfig> | null>(null);

  const items = backgrounds.length > 0 ? backgrounds : DEFAULT_BACKGROUNDS;
  const filteredItems =
    selectedCategory === "All"
      ? items
      : items.filter(
          (it) =>
            (it.category || "").toLowerCase() === selectedCategory.toLowerCase() ||
            (selectedCategory === "Modern Interiors" && (it.category === "room" || it.category === "custom" || it.category === "ai")),
        );

  const activeBgId = aiSettings.studioTheme || "room_teal_slats";
  const gsPreviewMode: GreenScreenPreviewMode = aiSettings.gsPreviewMode || "composite";
  const gsQualityMode = aiSettings.gsQualityMode || "high";
  const gsSplitPos = aiSettings.gsSplitPos ?? 50;
  const chromaBlend = aiSettings.chromaBlend ?? 0.05;
  const chromaSpill = aiSettings.chromaSpill ?? 0.85;
  const chromaChoke = aiSettings.chromaChoke ?? 18;
  const chromaBlur = aiSettings.chromaBlur ?? 0.6;
  const chromaDenoise = aiSettings.chromaDenoise ?? 1.5;

  // Phase 3.2 Background Settings
  const bgBlur = aiSettings.bgBlur ?? 8;
  const bgDepthBlur = aiSettings.bgDepthBlur ?? 0;
  const bgDim = aiSettings.bgDim ?? -8;
  const bgBrightness = aiSettings.bgBrightness ?? 0;
  const bgContrast = aiSettings.bgContrast ?? 0;
  const bgSaturation = aiSettings.bgSaturation ?? 0;
  const bgWarmth = aiSettings.bgWarmth ?? 0;
  const bgTint = aiSettings.bgTint ?? 0;
  const bgHighlights = aiSettings.bgHighlights ?? 0;
  const bgShadows = aiSettings.bgShadows ?? 0;
  const bgVignette = aiSettings.bgVignette ?? 15;
  const bgColorGrading = aiSettings.bgColorGrading ?? "none";
  const bgCinematicLighting = aiSettings.bgCinematicLighting ?? 0;
  const bgFilmGrain = aiSettings.bgFilmGrain ?? 0;
  const bgScale = aiSettings.bgScale ?? 1.0;
  const bgPanX = aiSettings.bgPanX ?? 0;
  const bgPanY = aiSettings.bgPanY ?? 0;
  const bgRotation = aiSettings.bgRotation ?? 0;
  const bgFitMode = aiSettings.bgFitMode ?? "fill";
  const bgFitColor = aiSettings.bgFitColor ?? "#090D16";
  const bgCropTop = aiSettings.bgCropTop ?? 0;
  const bgCropBottom = aiSettings.bgCropBottom ?? 0;
  const bgCropLeft = aiSettings.bgCropLeft ?? 0;
  const bgCropRight = aiSettings.bgCropRight ?? 0;
  const enableShadow = aiSettings.enableSpeakerShadow ?? true;

  // Sequence Dimensions (Auto-detected from imported video or 1080x1920 9:16 default)
  const seqWidth = aiSettings.seqWidth ?? 1080;
  const seqHeight = aiSettings.seqHeight ?? 1920;
  const seqAspect = aiSettings.seqAspect ?? "9:16";

  // Phase 4 Foreground Scene Matching Settings
  const sceneMatchIntensity = aiSettings.sceneMatchIntensity ?? "balanced";
  const fgBrightness = aiSettings.fgBrightness ?? 0;
  const fgContrast = aiSettings.fgContrast ?? 0;
  const fgExposure = aiSettings.fgExposure ?? 0;
  const fgSaturation = aiSettings.fgSaturation ?? 0;
  const fgVibrance = aiSettings.fgVibrance ?? 0;
  const fgTemperature = aiSettings.fgTemperature ?? 0;
  const fgTint = aiSettings.fgTint ?? 0;
  const fgHighlights = aiSettings.fgHighlights ?? 0;
  const fgShadows = aiSettings.fgShadows ?? 0;
  const fgSkinPreserve = aiSettings.fgSkinPreserve ?? 85;
  const fgHighlightColor = aiSettings.fgHighlightColor ?? "#FFF6E8";
  const fgShadowColor = aiSettings.fgShadowColor ?? "#16222F";
  const fgSplitTone = aiSettings.fgSplitTone ?? 0;
  const fgLightWrap = aiSettings.fgLightWrap ?? 0;
  const fgRimLight = aiSettings.fgRimLight ?? 0;
  const fgDepthContrast = aiSettings.fgDepthContrast ?? 0;
  const fgShadowOpacity = aiSettings.fgShadowOpacity ?? 35;
  const fgShadowBlur = aiSettings.fgShadowBlur ?? 18;
  const fgShadowAngle = aiSettings.fgShadowAngle ?? 135;
  const fgShadowDistance = aiSettings.fgShadowDistance ?? 14;
  const fgScale = aiSettings.fgScale ?? 1.0;
  const fgPosX = aiSettings.fgPosX ?? 0;
  const fgPosY = aiSettings.fgPosY ?? 0;
  const fgRotation = aiSettings.fgRotation ?? 0;
  const fgAmbientIntensity = aiSettings.fgAmbientIntensity ?? 0;
  const fgLightSpill = aiSettings.fgLightSpill ?? 0;
  const fgAtmosphere = aiSettings.fgAtmosphere ?? 0;

  const applySettingsBatch = (updates: Partial<AISettingsConfig>) => {
    if (onBatchUpdateSettings) {
      onBatchUpdateSettings(updates);
    } else {
      (Object.keys(updates) as Array<keyof AISettingsConfig>).forEach((k) => {
        const val = updates[k];
        if (val !== undefined) {
          onUpdateSetting(k, val as never);
        }
      });
    }
  };

  // Record GS state for Undo/Redo
  const pushGsUndo = () => {
    setGsHistory((prev) => [
      ...prev.slice(-15),
      {
        color: chromaKeyColor,
        sim: chromaSimilarity,
        blend: chromaBlend,
        spill: chromaSpill,
        choke: chromaChoke,
        denoise: chromaDenoise,
      },
    ]);
    setGsRedoStack([]);
  };

  const handleUndoGs = () => {
    if (gsHistory.length === 0) return;
    const last = gsHistory[gsHistory.length - 1];
    setGsRedoStack((r) => [
      ...r,
      {
        color: chromaKeyColor,
        sim: chromaSimilarity,
        blend: chromaBlend,
        spill: chromaSpill,
        choke: chromaChoke,
        denoise: chromaDenoise,
      },
    ]);
    setGsHistory((h) => h.slice(0, -1));
    onChangeChromaKeyColor(last.color);
    onChangeChromaSimilarity(last.sim);
    applySettingsBatch({
      chromaBlend: last.blend,
      chromaSpill: last.spill,
      chromaChoke: last.choke,
      chromaDenoise: last.denoise,
    });
  };

  const handleRedoGs = () => {
    if (gsRedoStack.length === 0) return;
    const next = gsRedoStack[gsRedoStack.length - 1];
    setGsHistory((h) => [
      ...h,
      {
        color: chromaKeyColor,
        sim: chromaSimilarity,
        blend: chromaBlend,
        spill: chromaSpill,
        choke: chromaChoke,
        denoise: chromaDenoise,
      },
    ]);
    setGsRedoStack((r) => r.slice(0, -1));
    onChangeChromaKeyColor(next.color);
    onChangeChromaSimilarity(next.sim);
    applySettingsBatch({
      chromaBlend: next.blend,
      chromaSpill: next.spill,
      chromaChoke: next.choke,
      chromaDenoise: next.denoise,
    });
  };

  // Phase 2: Dedicated Green Screen Removal ONLY (over Transparent Checkerboard)
  const handleActivateGreenScreenRemovalOnly = () => {
    pushGsUndo();
    applySettingsBatch({
      enableChromaKey: true,
      gsPreviewMode: "extracted_alpha",
    });
    notify("Green Screen removed! Previewing extracted subject over transparent checkerboard.");
  };

  // Snapshot BG settings for Undo/Redo
  const getBgSnapshot = (): Partial<AISettingsConfig> => ({
    studioTheme: activeBgId,
    bgBlur,
    bgDepthBlur,
    bgDim,
    bgBrightness,
    bgContrast,
    bgSaturation,
    bgWarmth,
    bgTint,
    bgHighlights,
    bgShadows,
    bgVignette,
    bgColorGrading,
    bgCinematicLighting,
    bgFilmGrain,
    bgScale,
    bgPanX,
    bgPanY,
    bgRotation,
    bgFitMode,
    bgFitColor,
    bgCropTop,
    bgCropBottom,
    bgCropLeft,
    bgCropRight,
  });

  const pushBgUndo = () => {
    setBgUndoStack((prev) => [...prev.slice(-15), getBgSnapshot()]);
    setBgRedoStack([]);
  };

  const handleUndoBg = () => {
    if (bgUndoStack.length === 0) return;
    const last = bgUndoStack[bgUndoStack.length - 1];
    setBgRedoStack((r) => [...r, getBgSnapshot()]);
    setBgUndoStack((u) => u.slice(0, -1));
    applySettingsBatch(last);
  };

  const handleRedoBg = () => {
    if (bgRedoStack.length === 0) return;
    const next = bgRedoStack[bgRedoStack.length - 1];
    setBgUndoStack((u) => [...u, getBgSnapshot()]);
    setBgRedoStack((r) => r.slice(0, -1));
    applySettingsBatch(next);
  };

  const handleResetBackgroundAdjustments = () => {
    pushBgUndo();
    applySettingsBatch({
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
      bgFitColor: "#090D16",
      bgCropTop: 0,
      bgCropBottom: 0,
      bgCropLeft: 0,
      bgCropRight: 0,
    });
    notify("Reset all background adjustments to studio defaults.");
  };

  const handleResetForegroundAdjustments = () => {
    applySettingsBatch({
      sceneMatchEnabled: false,
      fgBrightness: 0,
      fgContrast: 0,
      fgExposure: 0,
      fgSaturation: 0,
      fgVibrance: 0,
      fgTemperature: 0,
      fgTint: 0,
      fgHighlights: 0,
      fgShadows: 0,
      fgSkinPreserve: 85,
      fgHighlightColor: "#FFF6E8",
      fgShadowColor: "#16222F",
      fgSplitTone: 0,
      fgLightWrap: 0,
      fgRimLight: 0,
      fgDepthContrast: 0,
      fgShadowOpacity: 35,
      fgShadowBlur: 18,
      fgShadowAngle: 135,
      fgShadowDistance: 14,
      fgScale: 1.0,
      fgPosX: 0,
      fgPosY: 0,
      fgRotation: 0,
      fgAmbientIntensity: 0,
      fgLightSpill: 0,
      fgAtmosphere: 0,
    });
    setSceneMatchSummary(null);
    setSceneAnalysisStats(null);
    notify("Reset foreground subject lighting, placement & color adjustments.");
  };

  const handleSelectRoom = (id: string) => {
    pushBgUndo();
    applySettingsBatch({
      studioTheme: id,
      enableChromaKey: true,
      gsPreviewMode: "composite",
    });
  };

  const handleUploadBackgroundAsset = async (file?: File) => {
    if (!file) return;
    setUploadingBg(true);
    try {
      const form = new FormData();
      form.append("bg_file", file);
      const resp = await fetch(`${apiBase}/api/backgrounds/upload`, {
        method: "POST",
        body: form,
      });
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        throw new Error(err.detail || `Upload failed (${resp.status})`);
      }
      const data = await resp.json();
      if (Array.isArray(data.backgrounds)) {
        onRefreshBackgrounds(data.backgrounds);
      }
      if (data.item?.id) {
        pushBgUndo();
        applySettingsBatch({
          studioTheme: data.item.id,
          enableChromaKey: true,
          gsPreviewMode: "composite",
        });
      }
      setBgSourceTab("library");
      setSelectedCategory("All");
      notify(`Uploaded background "${data.item?.label || file.name}" and synced to V2 Timeline!`);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to upload background asset.");
    } finally {
      setUploadingBg(false);
    }
  };

  const handleGenerateAiRooms = async () => {
    setGeneratingRooms(true);
    try {
      const form = new FormData();
      form.append("prompt", aiPrompt);
      form.append("style_preset", aiStylePreset);
      form.append("count", "4");
      const resp = await fetch(`${apiBase}/api/backgrounds/generate`, {
        method: "POST",
        body: form,
      });
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        throw new Error(err.detail || `Generation failed (${resp.status})`);
      }
      const data = await resp.json();
      if (Array.isArray(data.backgrounds)) {
        onRefreshBackgrounds(data.backgrounds);
      }
      if (Array.isArray(data.generated) && data.generated[0]?.id) {
        pushBgUndo();
        applySettingsBatch({
          studioTheme: data.generated[0].id,
          enableChromaKey: true,
          gsPreviewMode: "composite",
        });
      }
      setBgSourceTab("library");
      setSelectedCategory("All");
      notify("✨ Generated 4 new 9:16 portrait backgrounds & added active room to V2 Timeline!");
    } catch (err) {
      notify(err instanceof Error ? err.message : "AI background generation failed.");
    } finally {
      setGeneratingRooms(false);
    }
  };

  // Phase 4: AI Scene Matching & Cinematic Enhancement
  const handleRunSceneMatch = async (
    moodOverride?: string,
    intensityOverride?: "subtle" | "balanced" | "strong"
  ) => {
    if (matchingScene) return;
    const mood = moodOverride || sceneMatchMood;
    const intensity = intensityOverride || sceneMatchIntensity;
    setMatchingScene(true);
    try {
      const form = new FormData();
      let capturedSnapshot = false;
      const vidEl = document.querySelector("video.canvas-broll-video") as HTMLVideoElement | null;
      if (vidEl && vidEl.readyState >= 2 && vidEl.videoWidth > 0) {
        try {
          const snapCanvas = document.createElement("canvas");
          const scale = Math.min(1, 640 / Math.max(vidEl.videoWidth, vidEl.videoHeight));
          snapCanvas.width = Math.max(64, Math.round(vidEl.videoWidth * scale));
          snapCanvas.height = Math.max(64, Math.round(vidEl.videoHeight * scale));
          const sCtx = snapCanvas.getContext("2d");
          if (sCtx) {
            sCtx.drawImage(vidEl, 0, 0, snapCanvas.width, snapCanvas.height);
            const blob = await new Promise<Blob | null>((resolve) =>
              snapCanvas.toBlob((b) => resolve(b), "image/jpeg", 0.85)
            );
            if (blob && blob.size > 0) {
              form.append("subject_frame", new File([blob], "subject_frame.jpg", { type: "image/jpeg" }));
              capturedSnapshot = true;
            }
          }
        } catch {
          // Ignore canvas taint/snapshot errors and fallback below
        }
      }
      if (aiSettings.foregroundCacheId) {
        form.append("foreground_id", aiSettings.foregroundCacheId);
      } else if (!capturedSnapshot && videoFile && isVideoSource && videoFile.size <= 25 * 1024 * 1024) {
        form.append("media_file", videoFile);
      }
      form.append("studio_theme", activeBgId);
      form.append("bg_blur", String(bgBlur));
      form.append("bg_dim", String(bgDim));
      form.append("bg_warmth", String(bgWarmth));
      form.append("preset_mood", mood);
      form.append("intensity_mode", intensity);

      const resp = await fetch(`${apiBase}/api/scene-match`, {
        method: "POST",
        body: form,
      });
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        throw new Error(err.detail || `Scene matching failed (${resp.status})`);
      }
      const data = await resp.json();
      if (data.matched_settings && typeof data.matched_settings === "object") {
        applySettingsBatch({
          ...data.matched_settings,
          enableChromaKey: true,
          gsPreviewMode: "composite",
        });
      }
      if (data.foreground_stats && data.background_stats) {
        setSceneAnalysisStats({
          fg: data.foreground_stats,
          bg: data.background_stats,
        });
      }
      setSceneMatchSummary(data.analysis_summary || "Harmonized subject lighting, color temperature, and depth.");
      notify(
        `✨ AI Scene Match [${data.preset_label || mood} · ${intensity.toUpperCase()}] applied!`
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : "AI Scene Matching failed.");
    } finally {
      setMatchingScene(false);
    }
  };

  // Phase 5: AI Refinement Prompt & History
  const handleApplyAiRefinement = async (customPrompt?: string) => {
    const textToApply = (customPrompt ?? refinePrompt).trim();
    if (!textToApply) {
      notify("Describe your desired adjustments first.");
      return;
    }
    setApplyingRefine(true);
    try {
      const prevSnapshot: Partial<AISettingsConfig> = { ...aiSettings };
      const form = new FormData();
      form.append("prompt", textToApply);
      form.append("current_settings_json", JSON.stringify(aiSettings));

      const resp = await fetch(`${apiBase}/api/scene-refine`, {
        method: "POST",
        body: form,
      });
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        throw new Error(err.detail || `Refinement failed (${resp.status})`);
      }
      const data = await resp.json();
      const updated = (data.updated_settings || {}) as Partial<AISettingsConfig>;
      applySettingsBatch({
        ...updated,
        enableChromaKey: true,
        gsPreviewMode: "composite",
      });

      const entry: RefinementHistoryItem = {
        id: `ref_${Date.now()}`,
        prompt: textToApply,
        timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
        targetScope: data.target_scope || "composition",
        changesApplied: Array.isArray(data.changes_applied) ? data.changes_applied : [data.summary || "Applied AI adjustment"],
        previousSettings: prevSnapshot,
        appliedSettings: updated,
      };
      setRefinementHistory((prev) => [entry, ...prev]);
      if (!customPrompt) setRefinePrompt("");
      notify(`✨ ${data.summary || "Applied AI scene adjustments!"}`);
    } catch (err) {
      notify(err instanceof Error ? err.message : "AI Refinement failed.");
    } finally {
      setApplyingRefine(false);
    }
  };

  const handleUndoLatestRefinement = () => {
    if (refinementHistory.length === 0) return;
    const latest = refinementHistory[0];
    applySettingsBatch(latest.previousSettings);
    setRefinementHistory((prev) => prev.slice(1));
    setComparingHistoryId(null);
    notify(`Undid refinement: "${latest.prompt}"`);
  };

  const handleToggleCompareHistory = (item: RefinementHistoryItem) => {
    if (comparingHistoryId === item.id) {
      // Restore current
      if (savedCurrentBeforeCompareRef.current) {
        applySettingsBatch(savedCurrentBeforeCompareRef.current);
      }
      setComparingHistoryId(null);
      notify("Returned to current refined scene.");
    } else {
      savedCurrentBeforeCompareRef.current = { ...aiSettings };
      applySettingsBatch(item.previousSettings);
      setComparingHistoryId(item.id);
      notify("Showing state BEFORE this refinement (click Compare again to return).");
    }
  };

  return (
    <div className="bg-studio-panel">
      {/* PHASE 6: 8-STEP UNIFIED WORKFLOW STEPPER */}
      <div className="gs-workflow-stepper" role="tablist" aria-label="8-Step Scene Integration Workflow">
        {[
          { step: 1 as const, label: "1. Import", done: isVideoSource },
          { step: 2 as const, label: "2. Green Screen", done: Boolean(aiSettings.enableChromaKey) },
          { step: 3 as const, label: "3. Background", done: Boolean(activeBgId && activeBgId !== "none") },
          { step: 4 as const, label: "4. Customize BG", done: bgBlur !== 8 || bgDim !== -8 || bgScale !== 1 },
          { step: 5 as const, label: "5. Scene Match", done: Boolean(aiSettings.sceneMatchEnabled) },
          { step: 6 as const, label: "6. AI Refine", done: refinementHistory.length > 0 },
          { step: 7 as const, label: "7. Timeline", done: Boolean(activeBgId && activeBgId !== "none") },
          { step: 8 as const, label: "8. Export", done: Boolean(keyedDownloadUrl) },
        ].map((s) => (
          <button
            key={s.step}
            type="button"
            className={`gs-step-pill ${workflowStep === s.step ? "active" : ""} ${s.done ? "done" : ""}`}
            onClick={() => setWorkflowStep(s.step)}
          >
            <span className="gs-step-label">{s.label}</span>
          </button>
        ))}
      </div>

      {/* GLOBAL PREVIEW MODE BAR (ORIGINAL / TRANSPARENT ALPHA / SPLIT COMPARE / FULL COMPOSITE) */}
      <div className="gs-preview-mode-bar">
        <span className="gs-mode-caption">Preview View:</span>
        <div className="gs-mode-buttons">
          {(
            [
              { id: "original", label: "Original" },
              { id: "extracted_alpha", label: "Transparent Alpha" },
              { id: "split_compare", label: "Before / After" },
              { id: "composite", label: "Full Scene" },
            ] as const
          ).map((m) => (
            <button
              key={m.id}
              type="button"
              className={`gs-mode-btn ${gsPreviewMode === m.id ? "active" : ""}`}
              onClick={() => {
                onUpdateSetting("gsPreviewMode", m.id);
                if (m.id !== "original" && !aiSettings.enableChromaKey) {
                  onUpdateSetting("enableChromaKey", true);
                }
              }}
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>

      {gsPreviewMode === "split_compare" && (
        <div className="bg-mini-slider" style={{ marginBottom: "6px" }}>
          <div className="bg-mini-slider-top">
            <label>Before / After Wipe Position</label>
            <span>{gsSplitPos}%</span>
          </div>
          <input
            aria-label="Before After Wipe Split"
            type="range"
            min={5}
            max={95}
            step={1}
            value={gsSplitPos}
            onChange={(e) => onUpdateSetting("gsSplitPos", Number(e.target.value))}
          />
        </div>
      )}

      {/* =====================================================================
          STEP 1: IMPORT VIDEO & SEQUENCE DIMENSIONS (AUTO-DETECT / 9:16 DEFAULT)
         ===================================================================== */}
      {workflowStep === 1 && (
        <div className="bg-optics-box">
          <div className="bg-optics-header">
            <span>📹 Step 1 — Source Footage &amp; Sequence Format</span>
            <span className="aperture-pill active">
              {seqWidth} × {seqHeight} ({seqAspect})
            </span>
          </div>
          <p className="ai-card-hint">
            Importing a video automatically detects its original resolution and aspect ratio and configures the
            background canvas to match (defaulting to <strong>1080 × 1920 · 9:16 Portrait</strong>).
          </p>
          <div className="gs-import-status">
            <div>
              <strong>Status:</strong>{" "}
              {isVideoSource && videoFile
                ? `Loaded "${videoFile.name}" (${seqWidth}×${seqHeight} · ${seqAspect})`
                : "No green-screen video imported yet"}
            </div>
            {onImportVideoClick && (
              <button type="button" className="ai-secondary-btn" onClick={onImportVideoClick}>
                📂 {isVideoSource ? "Replace Source Video" : "Import Green-Screen Video"}
              </button>
            )}
          </div>
          <div className="bg-key-color-row" style={{ marginTop: "8px" }}>
            <label className="ai-lang-label" style={{ margin: 0 }}>
              Canvas Resolution:
            </label>
            <div className="bg-key-swatches">
              {[
                { label: "1080×1920 (9:16)", w: 1080, h: 1920, ar: "9:16" },
                { label: "720×1280 (9:16)", w: 720, h: 1280, ar: "9:16" },
                { label: "1920×1080 (16:9)", w: 1920, h: 1080, ar: "16:9" },
                { label: "1080×1080 (1:1)", w: 1080, h: 1080, ar: "1:1" },
              ].map((res) => (
                <button
                  key={res.label}
                  type="button"
                  className={`key-swatch-btn ${seqWidth === res.w && seqHeight === res.h ? "active" : ""}`}
                  onClick={() =>
                    applySettingsBatch({ seqWidth: res.w, seqHeight: res.h, seqAspect: res.ar })
                  }
                >
                  {res.label}
                </button>
              ))}
            </div>
          </div>
          <button
            type="button"
            className="ai-primary-btn"
            style={{ width: "100%", marginTop: "8px" }}
            onClick={() => setWorkflowStep(2)}
          >
            Next: Step 2 — Remove Green Screen Only →
          </button>
        </div>
      )}

      {/* =====================================================================
          STEP 2: GREEN SCREEN REMOVAL ONLY (TRANSPARENT ALPHA EXTRACTION)
         ===================================================================== */}
      {workflowStep === 2 && (
        <div className="bg-optics-box">
          <div className="bg-optics-header">
            <span>🟩 Step 2 — Green Screen Removal Only</span>
            <div className="bg-aperture-pills">
              <button
                type="button"
                className="aperture-pill"
                disabled={gsHistory.length === 0}
                onClick={handleUndoGs}
                title="Undo green-screen parameter change"
              >
                ↶ Undo
              </button>
              <button
                type="button"
                className="aperture-pill"
                disabled={gsRedoStack.length === 0}
                onClick={handleRedoGs}
                title="Redo green-screen parameter change"
              >
                ↷ Redo
              </button>
            </div>
          </div>

          <p className="ai-card-hint">
            Removes <strong>only</strong> the background using either classic{" "}
            <strong>Chroma Key</strong> (green/blue screen) or offline{" "}
            <strong>AI Matte (RVM)</strong> without forcing any background yet.
          </p>

          <div
            className="bg-key-color-row"
            data-testid="keying-mode-switcher"
            style={{ marginBottom: "8px" }}
          >
            <label className="ai-lang-label" style={{ margin: 0 }}>
              Keying Mode:
            </label>
            <div className="bg-key-swatches">
              <button
                type="button"
                data-testid="keying-mode-chroma"
                className={`key-swatch-btn ${activeKeyMode === "chroma" ? "active" : ""}`}
                onClick={() => {
                  if (activeSpeakerClip && activeSpeakerClip.keyMode === "ai") {
                    editingEngine.setClipKeyingProperties(
                      [activeSpeakerClip.id],
                      { keyMode: "chroma" },
                      { description: "Switch clip to Chroma Key" },
                    );
                  }
                }}
              >
                🟩 Chroma Key
              </button>
              <button
                type="button"
                data-testid="keying-mode-ai"
                className={`key-swatch-btn ${activeKeyMode === "ai" || isAiMatteBusy ? "active" : ""}`}
                disabled={!isVideoSource && !activeSpeakerClip}
                onClick={() => {
                  if (
                    activeSpeakerClip?.matteCacheKey &&
                    activeSpeakerClip.matteUrl
                  ) {
                    editingEngine.setClipKeyingProperties(
                      [activeSpeakerClip.id],
                      { keyMode: "ai", matteStatus: "ready" },
                      { description: "Switch clip to AI Matte" },
                    );
                  } else if (onRequestAiMatte) {
                    const resolvedQuality =
                      gsQualityMode === "fast" ||
                      gsQualityMode === "balanced" ||
                      gsQualityMode === "high"
                        ? gsQualityMode
                        : "balanced";
                    onRequestAiMatte(activeSpeakerClip?.id, {
                      quality: resolvedQuality,
                    });
                  }
                }}
              >
                🧠 AI Matte (RVM)
              </button>
            </div>
          </div>

          {(isAiMatteBusy ||
            activeKeyMode === "ai" ||
            activeSpeakerClip?.matteStatus === "error") && (
            <div
              data-testid="ai-matte-controls"
              style={{
                marginBottom: "10px",
                padding: "8px 10px",
                borderRadius: "8px",
                border: "1px solid rgba(34, 211, 238, 0.25)",
                background: "rgba(15, 23, 42, 0.45)",
              }}
            >
              <div style={{ display: "flex", gap: "6px", marginBottom: "8px" }}>
                <button
                  type="button"
                  data-testid="btn-remove-bg-ai"
                  className="ai-primary-btn"
                  style={{ flex: 1 }}
                  disabled={isAiMatteBusy || (!isVideoSource && !activeSpeakerClip)}
                  onClick={() => {
                    const resolvedQuality =
                      gsQualityMode === "fast" ||
                      gsQualityMode === "balanced" ||
                      gsQualityMode === "high"
                        ? gsQualityMode
                        : "balanced";
                    onRequestAiMatte?.(activeSpeakerClip?.id, {
                      quality: resolvedQuality,
                      force: Boolean(activeSpeakerClip?.matteCacheKey),
                    });
                  }}
                >
                  {isAiMatteBusy
                    ? `⏳ Generating AI Matte (${aiMattePct}%)...`
                    : activeSpeakerClip?.matteCacheKey
                      ? "↻ Regenerate background matte (AI)"
                      : "✨ Remove background (AI)"}
                </button>
                {isAiMatteBusy && onCancelAiMatte ? (
                  <button
                    type="button"
                    data-testid="btn-cancel-ai-matte"
                    className="ai-secondary-btn"
                    onClick={() => onCancelAiMatte(activeSpeakerClip?.id)}
                  >
                    ✕ Cancel
                  </button>
                ) : (
                  <button
                    type="button"
                    className={`ai-secondary-btn ${gsPreviewMode === "split_compare" ? "active" : ""}`}
                    onClick={() =>
                      onUpdateSetting(
                        "gsPreviewMode",
                        gsPreviewMode === "split_compare"
                          ? "extracted_alpha"
                          : "split_compare",
                      )
                    }
                  >
                    🌓 Before / After
                  </button>
                )}
              </div>

              {isAiMatteBusy ? (
                <div
                  data-testid="studio-ai-matte-progress"
                  style={{
                    height: "6px",
                    borderRadius: "999px",
                    background: "rgba(148, 163, 184, 0.2)",
                    overflow: "hidden",
                    marginBottom: "8px",
                  }}
                >
                  <div
                    style={{
                      width: `${Math.max(4, aiMattePct)}%`,
                      height: "100%",
                      background: "linear-gradient(90deg, #06b6d4, #22c55e)",
                      transition: "width 140ms linear",
                    }}
                  />
                </div>
              ) : null}

              {activeSpeakerClip?.matteStatus === "error" &&
              activeSpeakerClip.matteError ? (
                <div
                  data-testid="ai-matte-error"
                  style={{
                    fontSize: "11px",
                    color: "#fca5a5",
                    marginBottom: "8px",
                  }}
                >
                  {activeSpeakerClip.matteError}
                </div>
              ) : null}

              {activeKeyMode === "ai" ? (
                <>
                  <div
                    style={{
                      display: "flex",
                      gap: "6px",
                      marginBottom: "8px",
                    }}
                  >
                    <button
                      type="button"
                      data-testid="btn-ai-preview-checkerboard"
                      className={`ai-secondary-btn ${gsPreviewMode === "extracted_alpha" ? "active" : ""}`}
                      style={{ flex: 1 }}
                      onClick={() =>
                        onUpdateSetting(
                          "gsPreviewMode",
                          gsPreviewMode === "extracted_alpha"
                            ? "composite"
                            : "extracted_alpha",
                        )
                      }
                    >
                      {gsPreviewMode === "extracted_alpha"
                        ? "🎬 Composite View"
                        : "🏁 Preview on Checkerboard"}
                    </button>
                  </div>
                  <div className="bg-optics-sliders">
                    <div className="bg-mini-slider">
                      <div className="bg-mini-slider-top">
                        <label>Edge Refine (Erode / Dilate)</label>
                        <span>{aiEdgeRefine > 0 ? `+${aiEdgeRefine}` : aiEdgeRefine}</span>
                      </div>
                      <input
                        aria-label="AI Edge Refine"
                        type="range"
                        min={-50}
                        max={50}
                        step={1}
                        value={aiEdgeRefine}
                        onChange={(e) => {
                          if (!activeSpeakerClip) return;
                          editingEngine.setClipKeyingProperties(
                            [activeSpeakerClip.id],
                            { aiEdgeRefine: Number(e.target.value) },
                            { skipHistory: true },
                          );
                        }}
                      />
                    </div>
                    <div className="bg-mini-slider">
                      <div className="bg-mini-slider-top">
                        <label>Edge Feather</label>
                        <span>{aiFeather.toFixed(1)} px</span>
                      </div>
                      <input
                        aria-label="AI Edge Feather"
                        type="range"
                        min={0}
                        max={10}
                        step={0.5}
                        value={aiFeather}
                        onChange={(e) => {
                          if (!activeSpeakerClip) return;
                          editingEngine.setClipKeyingProperties(
                            [activeSpeakerClip.id],
                            { aiFeather: Number(e.target.value) },
                            { skipHistory: true },
                          );
                        }}
                      />
                    </div>
                  </div>
                </>
              ) : null}
            </div>
          )}

          {activeKeyMode === "chroma" && (
            <>
              <div style={{ display: "flex", gap: "6px", marginBottom: "8px" }}>
                <button
                  type="button"
                  className="ai-primary-btn"
                  style={{ flex: 1 }}
                  onClick={handleActivateGreenScreenRemovalOnly}
                >
                  ✨ Remove Green Screen (Preview on Checkerboard)
                </button>
                <button
                  type="button"
                  className={`ai-secondary-btn ${gsPreviewMode === "split_compare" ? "active" : ""}`}
                  onClick={() =>
                    onUpdateSetting("gsPreviewMode", gsPreviewMode === "split_compare" ? "extracted_alpha" : "split_compare")
                  }
                >
                  🌓 Before / After
                </button>
              </div>
              {onRequestAiMatte && !isAiMatteBusy && (
                <div style={{ display: "flex", gap: "6px", marginBottom: "8px" }}>
                  <button
                    type="button"
                    data-testid="btn-remove-bg-ai"
                    className="ai-secondary-btn"
                    style={{ flex: 1 }}
                    disabled={!isVideoSource && !activeSpeakerClip}
                    onClick={() => {
                      const resolvedQuality =
                        gsQualityMode === "fast" ||
                        gsQualityMode === "balanced" ||
                        gsQualityMode === "high"
                          ? gsQualityMode
                          : "balanced";
                      onRequestAiMatte(activeSpeakerClip?.id, {
                        quality: resolvedQuality,
                      });
                    }}
                  >
                    🧠 Remove background (AI Matte — Works without green screen)
                  </button>
                </div>
              )}
            </>
          )}

          <div className="bg-key-color-row" style={{ marginBottom: "8px" }}>
            <label className="ai-lang-label" style={{ margin: 0 }}>
              Quality Mode:
            </label>
            <div className="bg-key-swatches">
              {(
                [
                  { label: "Fast", val: "fast" },
                  { label: "Balanced", val: "balanced" },
                  { label: "High (1080p)", val: "high" },
                ] as const
              ).map((qm) => (
                <button
                  key={qm.val}
                  type="button"
                  className={`key-swatch-btn ${gsQualityMode === qm.val ? "active" : ""}`}
                  onClick={() => onUpdateSetting("gsQualityMode", qm.val)}
                  title={`Set segmentation & preview quality to ${qm.label}`}
                >
                  {qm.label}
                </button>
              ))}
            </div>
          </div>

          {activeKeyMode === "chroma" && (
            <>
              <div className="bg-key-color-row" style={{ marginBottom: "8px" }}>
                <label className="ai-lang-label" style={{ margin: 0 }}>
                  Screen Key Color:
                </label>
            <div className="bg-key-swatches">
              {[
                { label: "Auto", val: "auto" },
                { label: "Green", val: "#00FF00" },
                { label: "Studio", val: "#00B140" },
                { label: "Blue", val: "#0047BB" },
              ].map((sw) => (
                <button
                  key={sw.val}
                  type="button"
                  className={`key-swatch-btn ${chromaKeyColor === sw.val ? "active" : ""}`}
                  onClick={() => {
                    pushGsUndo();
                    onChangeChromaKeyColor(sw.val);
                  }}
                >
                  {sw.label}
                </button>
              ))}
              <input
                aria-label="Custom Key Color"
                type="color"
                className="key-color-picker"
                value={chromaKeyColor === "auto" ? "#00ff00" : chromaKeyColor}
                onChange={(e) => {
                  pushGsUndo();
                  onChangeChromaKeyColor(e.target.value);
                }}
              />
            </div>
          </div>

          <div className="bg-optics-sliders">
            <div className="bg-mini-slider">
              <div className="bg-mini-slider-top">
                <label>Chroma Tolerance (Similarity)</label>
                <span>{Math.round(chromaSimilarity * 100)}%</span>
              </div>
              <input
                aria-label="Chroma Key Similarity"
                type="range"
                min={5}
                max={42}
                step={1}
                value={Math.round(chromaSimilarity * 100)}
                onChange={(e) => onChangeChromaSimilarity(Number((Number(e.target.value) / 100).toFixed(2)))}
              />
            </div>

            <div className="bg-mini-slider">
              <div className="bg-mini-slider-top">
                <label>Background Removal Intensity (Blend)</label>
                <span>{Math.round(chromaBlend * 100)}%</span>
              </div>
              <input
                aria-label="Edge Softness"
                type="range"
                min={1}
                max={20}
                step={1}
                value={Math.round(chromaBlend * 100)}
                onChange={(e) => onUpdateSetting("chromaBlend", Number((Number(e.target.value) / 100).toFixed(2)))}
              />
            </div>

            <div className="bg-mini-slider">
              <div className="bg-mini-slider-top">
                <label>Edge Refinement (Halo Choke)</label>
                <span>{chromaChoke}</span>
              </div>
              <input
                aria-label="Halo Choke"
                type="range"
                min={0}
                max={45}
                step={1}
                value={chromaChoke}
                onChange={(e) => onUpdateSetting("chromaChoke", Number(e.target.value))}
              />
            </div>

            <div className="bg-mini-slider">
              <div className="bg-mini-slider-top">
                <label>Edge Feathering (Hair &amp; Shoulders)</label>
                <span>{chromaBlur.toFixed(1)} px</span>
              </div>
              <input
                aria-label="Edge Feathering"
                type="range"
                min={0.1}
                max={2.5}
                step={0.1}
                value={chromaBlur}
                onChange={(e) => onUpdateSetting("chromaBlur", Number(e.target.value))}
              />
            </div>

            <div className="bg-mini-slider">
              <div className="bg-mini-slider-top">
                <label>Green Spill Suppression</label>
                <span>{Math.round(chromaSpill * 100)}%</span>
              </div>
              <input
                aria-label="Green Spill Suppression"
                type="range"
                min={0}
                max={100}
                step={2}
                value={Math.round(chromaSpill * 100)}
                onChange={(e) => onUpdateSetting("chromaSpill", Number((Number(e.target.value) / 100).toFixed(2)))}
              />
            </div>

            <div className="bg-mini-slider">
              <div className="bg-mini-slider-top">
                <label>Denoising &amp; Temporal Stability</label>
                <span>{chromaDenoise.toFixed(1)}</span>
              </div>
              <input
                aria-label="Subject Denoise"
                type="range"
                min={0}
                max={4}
                step={0.2}
                value={chromaDenoise}
                onChange={(e) => onUpdateSetting("chromaDenoise", Number(e.target.value))}
              />
            </div>
          </div>
            </>
          )}

          <div style={{ display: "flex", gap: "6px", marginTop: "8px", flexWrap: "wrap" }}>
            {onExtractGreenScreenOnly && (
              <button
                type="button"
                className="ai-secondary-btn"
                style={{ flex: 1 }}
                disabled={extractingAlphaOnly || !isVideoSource}
                onClick={onExtractGreenScreenOnly}
              >
                {extractingAlphaOnly
                  ? "⏳ Extracting Transparent Alpha..."
                  : aiSettings.foregroundCacheId
                    ? "✓ Cached Transparent Subject (Re-Extract)"
                    : "💎 Extract & Cache Transparent Subject (.MOV Alpha)"}
              </button>
            )}
            {transparentDownloadUrl && (
              <a
                href={`${apiBase}${transparentDownloadUrl}`}
                download
                className="ai-secondary-btn"
                style={{ textDecoration: "none", display: "inline-flex", alignItems: "center" }}
              >
                ⬇ Download Alpha .MOV
              </a>
            )}
          </div>

          <button
            type="button"
            className="ai-primary-btn"
            style={{ width: "100%", marginTop: "8px" }}
            onClick={() => setWorkflowStep(3)}
          >
            Satisfied with Extraction → Step 3: Choose or Generate Background
          </button>
        </div>
      )}

      {/* =====================================================================
          STEP 3: BACKGROUND SELECTION AND GENERATION (UPLOAD / AI / LIBRARY)
         ===================================================================== */}
      {workflowStep === 3 && (
        <div className="bg-optics-box">
          <div className="bg-studio-tabs" style={{ marginBottom: "8px" }}>
            <button
              type="button"
              className={`bg-tab-btn ${bgSourceTab === "library" ? "active" : ""}`}
              onClick={() => setBgSourceTab("library")}
            >
              🏛️ Library ({items.length})
            </button>
            <button
              type="button"
              className={`bg-tab-btn ${bgSourceTab === "ai_gen" ? "active" : ""}`}
              onClick={() => setBgSourceTab("ai_gen")}
            >
              ✨ AI Generate
            </button>
            <button
              type="button"
              className={`bg-tab-btn ${bgSourceTab === "upload" ? "active" : ""}`}
              onClick={() => setBgSourceTab("upload")}
            >
              📤 Upload Image/Video
            </button>
          </div>

          {/* C. CATEGORIZED BACKGROUND LIBRARY */}
          {bgSourceTab === "library" && (
            <>
              <div className="bg-category-pills">
                {LIBRARY_CATEGORIES.map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    className={`aperture-pill ${selectedCategory === cat ? "active" : ""}`}
                    onClick={() => setSelectedCategory(cat)}
                  >
                    {cat}
                  </button>
                ))}
              </div>

              <div className="bg-room-grid">
                {filteredItems.map((item) => {
                  const isSelected = activeBgId === item.id;
                  const titleText = item.label || item.name || item.id;
                  const imgSrc = item.preview_url.startsWith("http")
                    ? item.preview_url
                    : `${apiBase}${item.preview_url}`;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className={`bg-room-card ${isSelected ? "selected" : ""}`}
                      onClick={() => handleSelectRoom(item.id)}
                      title={`Apply "${titleText}" (${item.category})`}
                    >
                      <div className="bg-room-thumb-wrap">
                        <img
                          src={imgSrc}
                          alt={titleText}
                          className="bg-room-thumb"
                          loading="lazy"
                        />
                        <span className="bg-room-badge">
                          {item.media_type === "video" ? "🎬 VIDEO" : item.badge || item.category}
                        </span>
                        {isSelected && <span className="bg-room-active-check">✓ ACTIVE</span>}
                      </div>
                      <span className="bg-room-label">{titleText}</span>
                    </button>
                  );
                })}
              </div>
            </>
          )}

          {/* B. AI BACKGROUND GENERATION */}
          {bgSourceTab === "ai_gen" && (
            <div className="bg-ai-gen-box">
              <label className="ai-lang-label">Scene Architecture Preset</label>
              <select
                aria-label="Scene Architecture Preset"
                className="ai-lang-select"
                value={aiStylePreset}
                onChange={(e) => {
                  const val = e.target.value;
                  setAiStylePreset(val);
                  if (val === "luxury_living") {
                    setAiPrompt(
                      "Create a modern luxury living room with warm natural lighting, realistic furniture, a cinematic atmosphere, and a professional interior design.",
                    );
                  } else if (val === "teal_wood") {
                    setAiPrompt(
                      "Dark teal creator studio room with vertical wooden slats, warm desk lamp, indoor plants, calm center wall",
                    );
                  } else if (val === "navy_lounge") {
                    setAiPrompt(
                      "Cozy navy blue creator lounge with warm floor lamp, modern bookshelf with blue LED accent light, sofa edge",
                    );
                  } else if (val === "warm_office") {
                    setAiPrompt(
                      "Minimalist luxury warm walnut executive studio office with amber shelf lighting, plants, clean center wall",
                    );
                  }
                }}
              >
                <option value="luxury_living">🛋️ Modern Luxury Living Room (Master Prompt Example)</option>
                <option value="teal_wood">🪵 Teal Studio &amp; Wooden Slats</option>
                <option value="navy_lounge">📚 Navy Lounge &amp; Bookshelf LED</option>
                <option value="warm_office">💼 Warm Walnut Executive Office</option>
              </select>

              <label className="ai-lang-label" style={{ marginTop: "6px" }}>
                AI Background Description (9:16 Portrait Composition)
              </label>
              <textarea
                className="bg-ai-prompt-input"
                rows={3}
                value={aiPrompt}
                onChange={(e) => setAiPrompt(e.target.value)}
                placeholder="Create a modern luxury living room with warm natural lighting, realistic furniture, a cinematic atmosphere, and a professional interior design."
              />
              <div style={{ display: "flex", gap: "6px", marginTop: "6px" }}>
                <button
                  type="button"
                  className="ai-primary-btn"
                  style={{ flex: 1 }}
                  disabled={generatingRooms}
                  onClick={() => void handleGenerateAiRooms()}
                >
                  {generatingRooms ? "✨ Generating 9:16 Backgrounds..." : "✨ Generate / Regenerate Backgrounds"}
                </button>
              </div>
            </div>
          )}

          {/* A. UPLOAD BACKGROUND (IMAGES & VIDEOS) */}
          {bgSourceTab === "upload" && (
            <div
              className="bg-upload-dropzone"
              onClick={() => bgFileInputRef.current?.click()}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                void handleUploadBackgroundAsset(e.dataTransfer.files?.[0]);
              }}
            >
              <input
                ref={bgFileInputRef}
                type="file"
                accept=".jpg,.jpeg,.png,.webp,.mp4,.mov,.webm"
                hidden
                onChange={(e) => void handleUploadBackgroundAsset(e.target.files?.[0])}
              />
              <strong>
                {uploadingBg
                  ? "Uploading Background Asset..."
                  : "📤 Upload Custom Background Image or Video"}
              </strong>
              <small>
                Supports Images (.JPG, .PNG, .WEBP) &amp; Videos (.MP4, .MOV, .WEBM) · Preserves original asset quality
              </small>
            </div>
          )}

          {onAddBackgroundClipToTimeline && (
            <button
              type="button"
              className="ai-secondary-btn"
              style={{ width: "100%", marginTop: "8px" }}
              onClick={() => {
                const activeItem = items.find((i) => i.id === activeBgId);
                onAddBackgroundClipToTimeline(
                  activeBgId,
                  activeItem?.label || activeItem?.name || activeBgId,
                  activeItem?.preview_url
                );
              }}
            >
              ➕ Append Selected Background as New Clip on V2 Timeline
            </button>
          )}

          <button
            type="button"
            className="ai-primary-btn"
            style={{ width: "100%", marginTop: "6px" }}
            onClick={() => setWorkflowStep(4)}
          >
            Next: Step 4 — Customize Background Effects &amp; Transform →
          </button>
        </div>
      )}

      {/* =====================================================================
          STEP 4: BACKGROUND EDITING, EFFECTS & TRANSFORM (INDEPENDENT OF SUBJECT)
         ===================================================================== */}
      {workflowStep === 4 && (
        <div className="bg-optics-box">
          <div className="bg-optics-header">
            <span>🎛️ Step 4 — Independent Background Controls</span>
            <div className="bg-aperture-pills">
              <button
                type="button"
                className="aperture-pill"
                disabled={bgUndoStack.length === 0}
                onClick={handleUndoBg}
                title="Undo background change"
              >
                ↶ Undo
              </button>
              <button
                type="button"
                className="aperture-pill"
                disabled={bgRedoStack.length === 0}
                onClick={handleRedoBg}
                title="Redo background change"
              >
                ↷ Redo
              </button>
              <button
                type="button"
                className="aperture-pill"
                onClick={handleResetBackgroundAdjustments}
                title="Reset all background adjustments"
              >
                ↺ Reset BG
              </button>
            </div>
          </div>

          <div className="bg-studio-tabs" style={{ marginBottom: "8px" }}>
            <button
              type="button"
              className={`bg-tab-btn ${bgAdjustTab === "effects" ? "active" : ""}`}
              onClick={() => setBgAdjustTab("effects")}
            >
              📷 Blur &amp; Effects
            </button>
            <button
              type="button"
              className={`bg-tab-btn ${bgAdjustTab === "visual" ? "active" : ""}`}
              onClick={() => setBgAdjustTab("visual")}
            >
              🎨 Color &amp; Light
            </button>
            <button
              type="button"
              className={`bg-tab-btn ${bgAdjustTab === "transform" ? "active" : ""}`}
              onClick={() => setBgAdjustTab("transform")}
            >
              📐 Fit, Crop &amp; Transform
            </button>
          </div>

          {/* SUB-TAB: BACKGROUND EFFECTS */}
          {bgAdjustTab === "effects" && (
            <>
              <div className="bg-aperture-pills" style={{ marginBottom: "6px" }}>
                {[
                  { label: "Sharp", blur: 0 },
                  { label: "f/2.8", blur: 5 },
                  { label: "f/1.8", blur: 10 },
                  { label: "f/1.4 Bokeh", blur: 18 },
                ].map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    className={`aperture-pill ${Math.abs(bgBlur - p.blur) <= 1 ? "active" : ""}`}
                    onClick={() => {
                      pushBgUndo();
                      onUpdateSetting("bgBlur", p.blur);
                    }}
                  >
                    {p.label}
                  </button>
                ))}
              </div>

              <div className="bg-optics-sliders">
                <div className="bg-mini-slider">
                  <div className="bg-mini-slider-top">
                    <label>Gaussian Blur Intensity</label>
                    <span>{bgBlur} px</span>
                  </div>
                  <input
                    aria-label="Gaussian Blur"
                    type="range"
                    min={0}
                    max={50}
                    step={1}
                    value={bgBlur}
                    onChange={(e) => onUpdateSetting("bgBlur", Number(e.target.value))}
                  />
                </div>

                <div className="bg-mini-slider">
                  <div className="bg-mini-slider-top">
                    <label>Background Depth Blur</label>
                    <span>{bgDepthBlur} px</span>
                  </div>
                  <input
                    aria-label="Background Depth Blur"
                    type="range"
                    min={0}
                    max={50}
                    step={1}
                    value={bgDepthBlur}
                    onChange={(e) => onUpdateSetting("bgDepthBlur", Number(e.target.value))}
                  />
                </div>

                <div className="bg-mini-slider">
                  <div className="bg-mini-slider-top">
                    <label>Vignette</label>
                    <span>{bgVignette}%</span>
                  </div>
                  <input
                    aria-label="Background Vignette"
                    type="range"
                    min={0}
                    max={100}
                    step={2}
                    value={bgVignette}
                    onChange={(e) => onUpdateSetting("bgVignette", Number(e.target.value))}
                  />
                </div>

                <div className="bg-mini-slider">
                  <div className="bg-mini-slider-top">
                    <label>Cinematic Lighting</label>
                    <span>{bgCinematicLighting}%</span>
                  </div>
                  <input
                    aria-label="Cinematic Lighting"
                    type="range"
                    min={0}
                    max={100}
                    step={2}
                    value={bgCinematicLighting}
                    onChange={(e) => onUpdateSetting("bgCinematicLighting", Number(e.target.value))}
                  />
                </div>

                <div className="bg-mini-slider">
                  <div className="bg-mini-slider-top">
                    <label>Subtle Film Grain</label>
                    <span>{bgFilmGrain}%</span>
                  </div>
                  <input
                    aria-label="Subtle Film Grain"
                    type="range"
                    min={0}
                    max={40}
                    step={1}
                    value={bgFilmGrain}
                    onChange={(e) => onUpdateSetting("bgFilmGrain", Number(e.target.value))}
                  />
                </div>

                <div className="bg-mini-slider">
                  <div className="bg-mini-slider-top">
                    <label>Color Grading Preset</label>
                  </div>
                  <select
                    aria-label="Background Color Grading"
                    className="ai-lang-select"
                    value={bgColorGrading}
                    onChange={(e) => onUpdateSetting("bgColorGrading", e.target.value)}
                  >
                    <option value="none">None (Natural)</option>
                    <option value="cinematic_teal_orange">Cinematic Teal &amp; Orange</option>
                    <option value="warm_gold">Warm Golden Luxury</option>
                    <option value="moody_noir">Moody Studio Contrast</option>
                    <option value="clean_studio">Clean Commercial Studio</option>
                  </select>
                </div>
              </div>
            </>
          )}

          {/* SUB-TAB: VISUAL ADJUSTMENTS */}
          {bgAdjustTab === "visual" && (
            <div className="bg-optics-sliders">
              <div className="bg-mini-slider">
                <div className="bg-mini-slider-top">
                  <label>Brightness</label>
                  <span>{bgBrightness > 0 ? `+${bgBrightness}` : bgBrightness}</span>
                </div>
                <input
                  aria-label="Background Brightness"
                  type="range"
                  min={-50}
                  max={50}
                  step={1}
                  value={bgBrightness}
                  onChange={(e) => onUpdateSetting("bgBrightness", Number(e.target.value))}
                />
              </div>

              <div className="bg-mini-slider">
                <div className="bg-mini-slider-top">
                  <label>Contrast</label>
                  <span>{bgContrast > 0 ? `+${bgContrast}` : bgContrast}</span>
                </div>
                <input
                  aria-label="Background Contrast"
                  type="range"
                  min={-50}
                  max={50}
                  step={1}
                  value={bgContrast}
                  onChange={(e) => onUpdateSetting("bgContrast", Number(e.target.value))}
                />
              </div>

              <div className="bg-mini-slider">
                <div className="bg-mini-slider-top">
                  <label>Exposure (Dimming)</label>
                  <span>{bgDim > 0 ? `+${bgDim}%` : `${bgDim}%`}</span>
                </div>
                <input
                  aria-label="Background Exposure"
                  type="range"
                  min={-65}
                  max={35}
                  step={1}
                  value={bgDim}
                  onChange={(e) => onUpdateSetting("bgDim", Number(e.target.value))}
                />
              </div>

              <div className="bg-mini-slider">
                <div className="bg-mini-slider-top">
                  <label>Saturation</label>
                  <span>{bgSaturation > 0 ? `+${bgSaturation}` : bgSaturation}</span>
                </div>
                <input
                  aria-label="Background Saturation"
                  type="range"
                  min={-50}
                  max={50}
                  step={1}
                  value={bgSaturation}
                  onChange={(e) => onUpdateSetting("bgSaturation", Number(e.target.value))}
                />
              </div>

              <div className="bg-mini-slider">
                <div className="bg-mini-slider-top">
                  <label>Temperature (Warmth)</label>
                  <span>{bgWarmth > 0 ? `+${bgWarmth}` : bgWarmth}</span>
                </div>
                <input
                  aria-label="Background Temperature"
                  type="range"
                  min={-45}
                  max={45}
                  step={1}
                  value={bgWarmth}
                  onChange={(e) => onUpdateSetting("bgWarmth", Number(e.target.value))}
                />
              </div>

              <div className="bg-mini-slider">
                <div className="bg-mini-slider-top">
                  <label>Tint (Green / Magenta)</label>
                  <span>{bgTint > 0 ? `+${bgTint}` : bgTint}</span>
                </div>
                <input
                  aria-label="Background Tint"
                  type="range"
                  min={-45}
                  max={45}
                  step={1}
                  value={bgTint}
                  onChange={(e) => onUpdateSetting("bgTint", Number(e.target.value))}
                />
              </div>

              <div className="bg-mini-slider">
                <div className="bg-mini-slider-top">
                  <label>Highlights</label>
                  <span>{bgHighlights > 0 ? `+${bgHighlights}` : bgHighlights}</span>
                </div>
                <input
                  aria-label="Background Highlights"
                  type="range"
                  min={-45}
                  max={45}
                  step={1}
                  value={bgHighlights}
                  onChange={(e) => onUpdateSetting("bgHighlights", Number(e.target.value))}
                />
              </div>

              <div className="bg-mini-slider">
                <div className="bg-mini-slider-top">
                  <label>Shadows</label>
                  <span>{bgShadows > 0 ? `+${bgShadows}` : bgShadows}</span>
                </div>
                <input
                  aria-label="Background Shadows"
                  type="range"
                  min={-45}
                  max={45}
                  step={1}
                  value={bgShadows}
                  onChange={(e) => onUpdateSetting("bgShadows", Number(e.target.value))}
                />
              </div>
            </div>
          )}

          {/* SUB-TAB: FIT MODE, CROP & TRANSFORM CONTROLS */}
          {bgAdjustTab === "transform" && (
            <div className="bg-optics-sliders">
              <div className="bg-mini-slider" style={{ gridColumn: "1 / -1" }}>
                <div className="bg-mini-slider-top">
                  <label>Background Fitting Mode ({seqWidth}×{seqHeight})</label>
                  {bgFitMode === "fit" && (
                    <input
                      aria-label="Fit Pad Color"
                      type="color"
                      className="key-color-picker"
                      value={bgFitColor}
                      onChange={(e) => onUpdateSetting("bgFitColor", e.target.value)}
                      title="Letterbox Fill Color"
                    />
                  )}
                </div>
                <div className="bg-aperture-pills" style={{ marginTop: "4px" }}>
                  {(
                    [
                      { id: "fill", label: "Fill (Cover)" },
                      { id: "fit", label: "Fit (Color Pad)" },
                      { id: "fit_blur", label: "Fit + Blur Pad" },
                      { id: "stretch", label: "Stretch" },
                    ] as const
                  ).map((fm) => (
                    <button
                      key={fm.id}
                      type="button"
                      className={`aperture-pill ${bgFitMode === fm.id ? "active" : ""}`}
                      onClick={() => onUpdateSetting("bgFitMode", fm.id)}
                    >
                      {fm.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="bg-mini-slider">
                <div className="bg-mini-slider-top">
                  <label>Scale / Zoom</label>
                  <span>{Math.round(bgScale * 100)}%</span>
                </div>
                <input
                  aria-label="Background Scale"
                  type="range"
                  min={50}
                  max={220}
                  step={2}
                  value={Math.round(bgScale * 100)}
                  onChange={(e) => onUpdateSetting("bgScale", Number((Number(e.target.value) / 100).toFixed(2)))}
                />
              </div>

              <div className="bg-mini-slider">
                <div className="bg-mini-slider-top">
                  <label>Rotation</label>
                  <span>{bgRotation}°</span>
                </div>
                <input
                  aria-label="Background Rotation"
                  type="range"
                  min={-30}
                  max={30}
                  step={1}
                  value={bgRotation}
                  onChange={(e) => onUpdateSetting("bgRotation", Number(e.target.value))}
                />
              </div>

              <div className="bg-mini-slider">
                <div className="bg-mini-slider-top">
                  <label>Position X</label>
                  <span>{bgPanX}%</span>
                </div>
                <input
                  aria-label="Background Position X"
                  type="range"
                  min={-45}
                  max={45}
                  step={1}
                  value={bgPanX}
                  onChange={(e) => onUpdateSetting("bgPanX", Number(e.target.value))}
                />
              </div>

              <div className="bg-mini-slider">
                <div className="bg-mini-slider-top">
                  <label>Position Y</label>
                  <span>{bgPanY}%</span>
                </div>
                <input
                  aria-label="Background Position Y"
                  type="range"
                  min={-45}
                  max={45}
                  step={1}
                  value={bgPanY}
                  onChange={(e) => onUpdateSetting("bgPanY", Number(e.target.value))}
                />
              </div>

              <div className="bg-mini-slider">
                <div className="bg-mini-slider-top">
                  <label>Crop Top</label>
                  <span>{bgCropTop}%</span>
                </div>
                <input
                  aria-label="Background Crop Top"
                  type="range"
                  min={0}
                  max={40}
                  step={1}
                  value={bgCropTop}
                  onChange={(e) => onUpdateSetting("bgCropTop", Number(e.target.value))}
                />
              </div>

              <div className="bg-mini-slider">
                <div className="bg-mini-slider-top">
                  <label>Crop Bottom</label>
                  <span>{bgCropBottom}%</span>
                </div>
                <input
                  aria-label="Background Crop Bottom"
                  type="range"
                  min={0}
                  max={40}
                  step={1}
                  value={bgCropBottom}
                  onChange={(e) => onUpdateSetting("bgCropBottom", Number(e.target.value))}
                />
              </div>

              <div className="bg-mini-slider">
                <div className="bg-mini-slider-top">
                  <label>Crop Left</label>
                  <span>{bgCropLeft}%</span>
                </div>
                <input
                  aria-label="Background Crop Left"
                  type="range"
                  min={0}
                  max={40}
                  step={1}
                  value={bgCropLeft}
                  onChange={(e) => onUpdateSetting("bgCropLeft", Number(e.target.value))}
                />
              </div>

              <div className="bg-mini-slider">
                <div className="bg-mini-slider-top">
                  <label>Crop Right</label>
                  <span>{bgCropRight}%</span>
                </div>
                <input
                  aria-label="Background Crop Right"
                  type="range"
                  min={0}
                  max={40}
                  step={1}
                  value={bgCropRight}
                  onChange={(e) => onUpdateSetting("bgCropRight", Number(e.target.value))}
                />
              </div>
            </div>
          )}

          <button
            type="button"
            className="ai-primary-btn"
            style={{ width: "100%", marginTop: "8px" }}
            onClick={() => setWorkflowStep(5)}
          >
            Next: Step 5 — AI Scene Matching &amp; Relighting →
          </button>
        </div>
      )}

      {/* =====================================================================
          STEP 5: ADVANCED AI SCENE MATCHING & CINEMATIC ENHANCEMENT (PHASE 4)
         ===================================================================== */}
      {workflowStep === 5 && (
        <div className="bg-optics-box">
          <div className="bg-optics-header">
            <span>🪄 Step 5 — Advanced AI Scene Match</span>
            <button
              type="button"
              className="aperture-pill"
              onClick={handleResetForegroundAdjustments}
              title="Reset all foreground adjustments"
            >
              ↺ Reset Subject
            </button>
          </div>

          <p className="ai-card-hint">
            Analyzes both subject and background lighting, direction, skin tone, and depth to integrate your
            subject naturally with <strong>10 professional presets</strong>, <strong>3 intensity modes</strong>, and
            full manual fine-tuning.
          </p>

          {/* AI MATCHING INTENSITY MODE SELECTOR */}
          <div className="bg-key-color-row" style={{ marginBottom: "8px" }}>
            <label className="ai-lang-label" style={{ margin: 0 }}>
              Matching Intensity:
            </label>
            <div className="bg-key-swatches">
              {(
                [
                  { id: "subtle", label: "Subtle", tip: "Light adjustments preserving original look" },
                  { id: "balanced", label: "Balanced", tip: "Natural integration with the background" },
                  { id: "strong", label: "Strong", tip: "Deeper cinematic integration while protecting skin tones" },
                ] as const
              ).map((im) => (
                <button
                  key={im.id}
                  type="button"
                  className={`key-swatch-btn ${sceneMatchIntensity === im.id ? "active" : ""}`}
                  title={im.tip}
                  onClick={() => {
                    onUpdateSetting("sceneMatchIntensity", im.id);
                    void handleRunSceneMatch(sceneMatchMood, im.id);
                  }}
                >
                  {im.label}
                </button>
              ))}
            </div>
          </div>

          {/* 10 DISTINCT PROFESSIONAL SCENE MATCH PRESETS */}
          <label className="ai-lang-label" style={{ marginBottom: "4px" }}>
            Matching Style Presets (10 Distinct Profiles):
          </label>
          <div className="gs-preset-grid-10">
            {SCENE_MATCH_PRESETS.map((m) => (
              <button
                key={m.id}
                type="button"
                className={`gs-preset-card ${sceneMatchMood === m.id ? "active" : ""}`}
                title={m.desc}
                onClick={() => {
                  setSceneMatchMood(m.id);
                  onUpdateSetting("sceneMatchPreset", m.id);
                  void handleRunSceneMatch(m.id, sceneMatchIntensity);
                }}
              >
                <span className="gs-preset-title">{m.label}</span>
                <span className="gs-preset-desc">{m.desc}</span>
              </button>
            ))}
          </div>

          <button
            type="button"
            className="ai-primary-btn"
            style={{ width: "100%", marginTop: "6px", marginBottom: "8px" }}
            disabled={matchingScene}
            onClick={() => void handleRunSceneMatch()}
          >
            {matchingScene
              ? "✨ Analyzing Subject & Background..."
              : "✨ Auto-Match Subject to Background (AI Scene Match)"}
          </button>

          {sceneMatchSummary && (
            <div className="gs-match-summary-banner">
              <span>{sceneMatchSummary}</span>
            </div>
          )}

          {/* MEASURED SCENE ANALYSIS TELEMETRY CARD */}
          {sceneAnalysisStats && (
            <div className="gs-telemetry-grid">
              <div className="gs-telemetry-col">
                <div className="gs-telemetry-title">🧑 Subject Analysis</div>
                <div className="gs-telemetry-row">
                  <span>Framing:</span>
                  <strong>{sceneAnalysisStats.fg.body_orientation || "Centered"}</strong>
                </div>
                <div className="gs-telemetry-row">
                  <span>Key Light:</span>
                  <strong>{sceneAnalysisStats.fg.lighting_direction || "Balanced"}</strong>
                </div>
                <div className="gs-telemetry-row">
                  <span>Skin Tone:</span>
                  <strong>
                    <span
                      style={{
                        display: "inline-block",
                        width: 10,
                        height: 10,
                        borderRadius: "50%",
                        background: sceneAnalysisStats.fg.skin_tone_hex || "#D8A484",
                        marginRight: 4,
                        verticalAlign: "middle",
                      }}
                    />
                    {sceneAnalysisStats.fg.skin_tone_hex || "#D8A484"}
                  </strong>
                </div>
                <div className="gs-telemetry-row">
                  <span>Separation:</span>
                  <strong>{sceneAnalysisStats.fg.fg_bg_separation ?? 92}%</strong>
                </div>
              </div>
              <div className="gs-telemetry-col">
                <div className="gs-telemetry-title">🏛️ Background Analysis</div>
                <div className="gs-telemetry-row">
                  <span>Light Source:</span>
                  <strong>{sceneAnalysisStats.bg.main_light_source || "Ambient"}</strong>
                </div>
                <div className="gs-telemetry-row">
                  <span>Color Temp:</span>
                  <strong>{sceneAnalysisStats.bg.color_temperature_kelvin || 5200}K</strong>
                </div>
                <div className="gs-telemetry-row">
                  <span>Ambient Cast:</span>
                  <strong>
                    <span
                      style={{
                        display: "inline-block",
                        width: 10,
                        height: 10,
                        borderRadius: "50%",
                        background: sceneAnalysisStats.bg.ambient_light_hex || "#2A6F7F",
                        marginRight: 4,
                        verticalAlign: "middle",
                      }}
                    />
                    {sceneAnalysisStats.bg.ambient_light_hex || "#2A6F7F"}
                  </strong>
                </div>
                <div className="gs-telemetry-row">
                  <span>Depth Score:</span>
                  <strong>{sceneAnalysisStats.bg.depth_score ?? 80}/100</strong>
                </div>
              </div>
            </div>
          )}

          {/* COLLAPSIBLE ADVANCED ADJUSTMENTS TOGGLE */}
          <button
            type="button"
            className="ai-secondary-btn"
            style={{ width: "100%", marginTop: "6px", marginBottom: "6px" }}
            onClick={() => setShowAdvancedSceneMatch((v) => !v)}
          >
            {showAdvancedSceneMatch
              ? "▾ Hide Advanced Adjustments (Lighting · Color · Integration · Environment)"
              : "▸ Show Advanced Adjustments (Lighting · Color · Integration · Environment)"}
          </button>

          {showAdvancedSceneMatch && (
            <div className="gs-advanced-panel">
              <div className="bg-studio-tabs" style={{ marginBottom: "8px" }}>
                <button
                  type="button"
                  className={`bg-tab-btn ${advMatchSection === "lighting" ? "active" : ""}`}
                  onClick={() => setAdvMatchSection("lighting")}
                >
                  💡 Lighting
                </button>
                <button
                  type="button"
                  className={`bg-tab-btn ${advMatchSection === "color" ? "active" : ""}`}
                  onClick={() => setAdvMatchSection("color")}
                >
                  🎨 Color
                </button>
                <button
                  type="button"
                  className={`bg-tab-btn ${advMatchSection === "subject" ? "active" : ""}`}
                  onClick={() => setAdvMatchSection("subject")}
                >
                  🧍 Subject
                </button>
                <button
                  type="button"
                  className={`bg-tab-btn ${advMatchSection === "environment" ? "active" : ""}`}
                  onClick={() => setAdvMatchSection("environment")}
                >
                  🌫️ Environment
                </button>
              </div>

              {/* 1. LIGHTING CONTROLS */}
              {advMatchSection === "lighting" && (
                <div className="bg-optics-sliders">
                  <div className="bg-mini-slider">
                    <div className="bg-mini-slider-top">
                      <label>Exposure</label>
                      <span>{fgExposure > 0 ? `+${fgExposure}` : fgExposure}</span>
                    </div>
                    <input
                      aria-label="Subject Exposure"
                      type="range"
                      min={-35}
                      max={35}
                      step={1}
                      value={fgExposure}
                      onChange={(e) => onUpdateSetting("fgExposure", Number(e.target.value))}
                    />
                  </div>

                  <div className="bg-mini-slider">
                    <div className="bg-mini-slider-top">
                      <label>Brightness</label>
                      <span>{fgBrightness > 0 ? `+${fgBrightness}` : fgBrightness}</span>
                    </div>
                    <input
                      aria-label="Subject Brightness"
                      type="range"
                      min={-35}
                      max={35}
                      step={1}
                      value={fgBrightness}
                      onChange={(e) => onUpdateSetting("fgBrightness", Number(e.target.value))}
                    />
                  </div>

                  <div className="bg-mini-slider">
                    <div className="bg-mini-slider-top">
                      <label>Contrast</label>
                      <span>{fgContrast > 0 ? `+${fgContrast}` : fgContrast}</span>
                    </div>
                    <input
                      aria-label="Subject Contrast"
                      type="range"
                      min={-30}
                      max={35}
                      step={1}
                      value={fgContrast}
                      onChange={(e) => onUpdateSetting("fgContrast", Number(e.target.value))}
                    />
                  </div>

                  <div className="bg-mini-slider">
                    <div className="bg-mini-slider-top">
                      <label>Highlights</label>
                      <span>{fgHighlights > 0 ? `+${fgHighlights}` : fgHighlights}</span>
                    </div>
                    <input
                      aria-label="Subject Highlights"
                      type="range"
                      min={-35}
                      max={35}
                      step={1}
                      value={fgHighlights}
                      onChange={(e) => onUpdateSetting("fgHighlights", Number(e.target.value))}
                    />
                  </div>

                  <div className="bg-mini-slider">
                    <div className="bg-mini-slider-top">
                      <label>Shadows</label>
                      <span>{fgShadows > 0 ? `+${fgShadows}` : fgShadows}</span>
                    </div>
                    <input
                      aria-label="Subject Shadows"
                      type="range"
                      min={-35}
                      max={35}
                      step={1}
                      value={fgShadows}
                      onChange={(e) => onUpdateSetting("fgShadows", Number(e.target.value))}
                    />
                  </div>

                  <div className="bg-mini-slider">
                    <div className="bg-mini-slider-top">
                      <label>White Balance / Temp</label>
                      <span>{fgTemperature > 0 ? `+${fgTemperature}` : fgTemperature}</span>
                    </div>
                    <input
                      aria-label="Subject Temperature"
                      type="range"
                      min={-35}
                      max={35}
                      step={1}
                      value={fgTemperature}
                      onChange={(e) => onUpdateSetting("fgTemperature", Number(e.target.value))}
                    />
                  </div>

                  <div className="bg-mini-slider">
                    <div className="bg-mini-slider-top">
                      <label>Tint (Green / Magenta)</label>
                      <span>{fgTint > 0 ? `+${fgTint}` : fgTint}</span>
                    </div>
                    <input
                      aria-label="Subject Tint"
                      type="range"
                      min={-30}
                      max={30}
                      step={1}
                      value={fgTint}
                      onChange={(e) => onUpdateSetting("fgTint", Number(e.target.value))}
                    />
                  </div>
                </div>
              )}

              {/* 2. COLOR MATCHING CONTROLS */}
              {advMatchSection === "color" && (
                <div className="bg-optics-sliders">
                  <div className="bg-mini-slider">
                    <div className="bg-mini-slider-top">
                      <label>Saturation</label>
                      <span>{fgSaturation > 0 ? `+${fgSaturation}` : fgSaturation}</span>
                    </div>
                    <input
                      aria-label="Subject Saturation"
                      type="range"
                      min={-35}
                      max={35}
                      step={1}
                      value={fgSaturation}
                      onChange={(e) => onUpdateSetting("fgSaturation", Number(e.target.value))}
                    />
                  </div>

                  <div className="bg-mini-slider">
                    <div className="bg-mini-slider-top">
                      <label>Vibrance</label>
                      <span>{fgVibrance > 0 ? `+${fgVibrance}` : fgVibrance}</span>
                    </div>
                    <input
                      aria-label="Subject Vibrance"
                      type="range"
                      min={-35}
                      max={35}
                      step={1}
                      value={fgVibrance}
                      onChange={(e) => onUpdateSetting("fgVibrance", Number(e.target.value))}
                    />
                  </div>

                  <div className="bg-mini-slider">
                    <div className="bg-mini-slider-top">
                      <label>Skin Tone Preservation</label>
                      <span>{fgSkinPreserve}%</span>
                    </div>
                    <input
                      aria-label="Skin Tone Preservation"
                      type="range"
                      min={0}
                      max={100}
                      step={2}
                      value={fgSkinPreserve}
                      onChange={(e) => onUpdateSetting("fgSkinPreserve", Number(e.target.value))}
                    />
                  </div>

                  <div className="bg-mini-slider">
                    <div className="bg-mini-slider-top">
                      <label>Color Balance (Split-Tone)</label>
                      <span>{fgSplitTone}%</span>
                    </div>
                    <input
                      aria-label="Split Tone Strength"
                      type="range"
                      min={0}
                      max={100}
                      step={2}
                      value={fgSplitTone}
                      onChange={(e) => onUpdateSetting("fgSplitTone", Number(e.target.value))}
                    />
                  </div>

                  <div className="bg-mini-slider">
                    <div className="bg-mini-slider-top">
                      <label>Highlight Color</label>
                      <input
                        aria-label="Highlight Color"
                        type="color"
                        className="key-color-picker"
                        value={fgHighlightColor}
                        onChange={(e) => onUpdateSetting("fgHighlightColor", e.target.value)}
                      />
                    </div>
                  </div>

                  <div className="bg-mini-slider">
                    <div className="bg-mini-slider-top">
                      <label>Shadow Color</label>
                      <input
                        aria-label="Shadow Color"
                        type="color"
                        className="key-color-picker"
                        value={fgShadowColor}
                        onChange={(e) => onUpdateSetting("fgShadowColor", e.target.value)}
                      />
                    </div>
                  </div>
                </div>
              )}

              {/* 3. SUBJECT INTEGRATION CONTROLS */}
              {advMatchSection === "subject" && (
                <div className="bg-optics-sliders">
                  <div className="bg-mini-slider">
                    <div className="bg-mini-slider-top">
                      <label>Subject Scale</label>
                      <span>{Math.round(fgScale * 100)}%</span>
                    </div>
                    <input
                      aria-label="Subject Scale"
                      type="range"
                      min={50}
                      max={160}
                      step={2}
                      value={Math.round(fgScale * 100)}
                      onChange={(e) => onUpdateSetting("fgScale", Number((Number(e.target.value) / 100).toFixed(2)))}
                    />
                  </div>

                  <div className="bg-mini-slider">
                    <div className="bg-mini-slider-top">
                      <label>Horizontal Position (X)</label>
                      <span>{fgPosX}%</span>
                    </div>
                    <input
                      aria-label="Subject Position X"
                      type="range"
                      min={-40}
                      max={40}
                      step={1}
                      value={fgPosX}
                      onChange={(e) => onUpdateSetting("fgPosX", Number(e.target.value))}
                    />
                  </div>

                  <div className="bg-mini-slider">
                    <div className="bg-mini-slider-top">
                      <label>Vertical Position (Y)</label>
                      <span>{fgPosY}%</span>
                    </div>
                    <input
                      aria-label="Subject Position Y"
                      type="range"
                      min={-40}
                      max={40}
                      step={1}
                      value={fgPosY}
                      onChange={(e) => onUpdateSetting("fgPosY", Number(e.target.value))}
                    />
                  </div>

                  <div className="bg-mini-slider">
                    <div className="bg-mini-slider-top">
                      <label>Subject Rotation</label>
                      <span>{fgRotation}°</span>
                    </div>
                    <input
                      aria-label="Subject Rotation"
                      type="range"
                      min={-25}
                      max={25}
                      step={1}
                      value={fgRotation}
                      onChange={(e) => onUpdateSetting("fgRotation", Number(e.target.value))}
                    />
                  </div>

                  <div className="bg-mini-slider">
                    <div className="bg-mini-slider-top">
                      <label>Edge Softness</label>
                      <span>{chromaBlur.toFixed(1)} px</span>
                    </div>
                    <input
                      aria-label="Subject Edge Softness"
                      type="range"
                      min={0.1}
                      max={2.5}
                      step={0.1}
                      value={chromaBlur}
                      onChange={(e) => onUpdateSetting("chromaBlur", Number(e.target.value))}
                    />
                  </div>

                  <div className="bg-mini-slider">
                    <div className="bg-mini-slider-top">
                      <label>Shadow Intensity</label>
                      <span>{fgShadowOpacity}%</span>
                    </div>
                    <input
                      aria-label="Shadow Intensity"
                      type="range"
                      min={0}
                      max={90}
                      step={2}
                      value={fgShadowOpacity}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        onUpdateSetting("fgShadowOpacity", val);
                        onUpdateSetting("enableSpeakerShadow", val > 2);
                      }}
                    />
                  </div>

                  <div className="bg-mini-slider">
                    <div className="bg-mini-slider-top">
                      <label>Shadow Blur</label>
                      <span>{fgShadowBlur} px</span>
                    </div>
                    <input
                      aria-label="Shadow Blur"
                      type="range"
                      min={4}
                      max={45}
                      step={1}
                      value={fgShadowBlur}
                      onChange={(e) => onUpdateSetting("fgShadowBlur", Number(e.target.value))}
                    />
                  </div>

                  <div className="bg-mini-slider">
                    <div className="bg-mini-slider-top">
                      <label>Shadow Direction</label>
                      <span>{fgShadowAngle}°</span>
                    </div>
                    <input
                      aria-label="Shadow Direction Angle"
                      type="range"
                      min={0}
                      max={360}
                      step={5}
                      value={fgShadowAngle}
                      onChange={(e) => onUpdateSetting("fgShadowAngle", Number(e.target.value))}
                    />
                  </div>

                  <div className="bg-mini-slider">
                    <div className="bg-mini-slider-top">
                      <label>Shadow Distance</label>
                      <span>{fgShadowDistance} px</span>
                    </div>
                    <input
                      aria-label="Shadow Distance"
                      type="range"
                      min={0}
                      max={50}
                      step={1}
                      value={fgShadowDistance}
                      onChange={(e) => onUpdateSetting("fgShadowDistance", Number(e.target.value))}
                    />
                  </div>
                </div>
              )}

              {/* 4. ENVIRONMENTAL EFFECTS */}
              {advMatchSection === "environment" && (
                <div className="bg-optics-sliders">
                  <div className="bg-mini-slider">
                    <div className="bg-mini-slider-top">
                      <label>Ambient Light Intensity</label>
                      <span>{fgAmbientIntensity}%</span>
                    </div>
                    <input
                      aria-label="Ambient Light Intensity"
                      type="range"
                      min={0}
                      max={100}
                      step={2}
                      value={fgAmbientIntensity}
                      onChange={(e) => onUpdateSetting("fgAmbientIntensity", Number(e.target.value))}
                    />
                  </div>

                  <div className="bg-mini-slider">
                    <div className="bg-mini-slider-top">
                      <label>Background Light Spill</label>
                      <span>{fgLightSpill}%</span>
                    </div>
                    <input
                      aria-label="Background Light Spill"
                      type="range"
                      min={0}
                      max={100}
                      step={2}
                      value={fgLightSpill}
                      onChange={(e) => onUpdateSetting("fgLightSpill", Number(e.target.value))}
                    />
                  </div>

                  <div className="bg-mini-slider">
                    <div className="bg-mini-slider-top">
                      <label>Rim Lighting</label>
                      <span>{fgRimLight}%</span>
                    </div>
                    <input
                      aria-label="Subject Rim Light"
                      type="range"
                      min={0}
                      max={100}
                      step={2}
                      value={fgRimLight}
                      onChange={(e) => onUpdateSetting("fgRimLight", Number(e.target.value))}
                    />
                  </div>

                  <div className="bg-mini-slider">
                    <div className="bg-mini-slider-top">
                      <label>Edge Light-Wrap</label>
                      <span>{fgLightWrap}%</span>
                    </div>
                    <input
                      aria-label="Edge Light Wrap"
                      type="range"
                      min={0}
                      max={100}
                      step={2}
                      value={fgLightWrap}
                      onChange={(e) => onUpdateSetting("fgLightWrap", Number(e.target.value))}
                    />
                  </div>

                  <div className="bg-mini-slider">
                    <div className="bg-mini-slider-top">
                      <label>Depth Separation</label>
                      <span>{fgDepthContrast}%</span>
                    </div>
                    <input
                      aria-label="3D Depth Contrast"
                      type="range"
                      min={0}
                      max={50}
                      step={1}
                      value={fgDepthContrast}
                      onChange={(e) => onUpdateSetting("fgDepthContrast", Number(e.target.value))}
                    />
                  </div>

                  <div className="bg-mini-slider">
                    <div className="bg-mini-slider-top">
                      <label>Atmospheric Integration</label>
                      <span>{fgAtmosphere}%</span>
                    </div>
                    <input
                      aria-label="Atmospheric Integration"
                      type="range"
                      min={0}
                      max={60}
                      step={2}
                      value={fgAtmosphere}
                      onChange={(e) => onUpdateSetting("fgAtmosphere", Number(e.target.value))}
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          <button
            type="button"
            className="ai-primary-btn"
            style={{ width: "100%", marginTop: "8px" }}
            onClick={() => setWorkflowStep(6)}
          >
            Next: Step 6 — AI Refinement Prompt →
          </button>
        </div>
      )}

      {/* =====================================================================
          STEP 6: AI REFINEMENT PROMPT & REFINEMENT HISTORY (PHASE 5)
         ===================================================================== */}
      {workflowStep === 6 && (
        <div className="bg-optics-box">
          <div className="bg-optics-header">
            <span>💬 Step 6 — AI Refinement</span>
            {refinementHistory.length > 0 && (
              <button
                type="button"
                className="aperture-pill"
                onClick={handleUndoLatestRefinement}
                title="Undo latest AI refinement"
              >
                ↶ Undo Latest
              </button>
            )}
          </div>

          <label className="ai-lang-label" style={{ fontWeight: 700, color: "#e2e8f0" }}>
            Customize Your Result
          </label>
          <p className="ai-card-hint" style={{ marginTop: "2px", marginBottom: "6px" }}>
            Not satisfied with the result? Describe your desired adjustments and let AI refine the scene.
          </p>

          <textarea
            className="bg-ai-prompt-input"
            rows={3}
            value={refinePrompt}
            onChange={(e) => setRefinePrompt(e.target.value)}
            placeholder="Describe what you'd like to change... e.g., Make the subject slightly brighter, add warmer skin tones, reduce contrast, enhance the cinematic lighting, and create more depth."
          />

          <div className="bg-aperture-pills" style={{ marginTop: "6px", marginBottom: "6px" }}>
            {[
              "Make the subject slightly brighter and warmer",
              "Blur the background more and add depth",
              "Enhance cinematic rim lighting and reduce contrast",
              "Make the background darker and more dramatic",
            ].map((chip) => (
              <button
                key={chip}
                type="button"
                className="aperture-pill"
                onClick={() => setRefinePrompt(chip)}
              >
                + {chip}
              </button>
            ))}
          </div>

          <button
            type="button"
            className="ai-primary-btn"
            style={{ width: "100%" }}
            disabled={applyingRefine}
            onClick={() => void handleApplyAiRefinement()}
          >
            {applyingRefine ? "✨ Applying AI Adjustments..." : "✨ Apply AI Adjustments"}
          </button>

          {refinementHistory.length > 0 && (
            <div className="gs-refinement-history">
              <div className="gs-history-header">
                <span>Refinement History ({refinementHistory.length})</span>
              </div>
              <div className="gs-history-list">
                {refinementHistory.map((item) => (
                  <div key={item.id} className="gs-history-item">
                    <div className="gs-history-top">
                      <strong>“{item.prompt}”</strong>
                      <span className="gs-history-scope">{item.targetScope.toUpperCase()}</span>
                    </div>
                    <div className="gs-history-changes">{item.changesApplied.join(" · ")}</div>
                    <div className="gs-history-actions">
                      <button
                        type="button"
                        className="aperture-pill"
                        onClick={() => void handleApplyAiRefinement(item.prompt)}
                      >
                        ↻ Reapply
                      </button>
                      <button
                        type="button"
                        className={`aperture-pill ${comparingHistoryId === item.id ? "active" : ""}`}
                        onClick={() => handleToggleCompareHistory(item)}
                      >
                        {comparingHistoryId === item.id ? "👁️ Viewing Previous (Click for Current)" : "🌓 Compare Prev vs Current"}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <button
            type="button"
            className="ai-primary-btn"
            style={{ width: "100%", marginTop: "8px" }}
            onClick={() => setWorkflowStep(7)}
          >
            Next: Step 7 — Timeline Editing →
          </button>
        </div>
      )}

      {/* =====================================================================
          STEP 7: MULTITRACK TIMELINE EDITING
         ===================================================================== */}
      {workflowStep === 7 && (
        <div className="bg-optics-box">
          <div className="bg-optics-header">
            <span>🎞️ Step 7 — Multitrack Timeline Editing</span>
            <span className="aperture-pill active">V1 · V2 · V3 · S1 · A1 · A2</span>
          </div>
          <p className="ai-card-hint">
            Your extracted subject (<strong>V1</strong>), studio background (<strong>V2</strong>), overlays &amp; cards (
            <strong>V3</strong>), subtitles (<strong>S1</strong>), original voice (<strong>A1</strong>), and music (
            <strong>A2</strong>) are all live editable tracks on the timeline below.
          </p>
          <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", marginBottom: "8px" }}>
            {onFocusTimeline && (
              <button type="button" className="ai-secondary-btn" style={{ flex: 1 }} onClick={onFocusTimeline}>
                🎯 Focus Multitrack Timeline
              </button>
            )}
            {onAddBackgroundClipToTimeline && (
              <button
                type="button"
                className="ai-secondary-btn"
                style={{ flex: 1 }}
                onClick={() => {
                  const activeItem = items.find((i) => i.id === activeBgId);
                  onAddBackgroundClipToTimeline(
                    activeBgId,
                    activeItem?.label || activeItem?.name || activeBgId,
                    activeItem?.preview_url
                  );
                }}
              >
                ➕ Add Second Background Clip on V2
              </button>
            )}
          </div>
          <button
            type="button"
            className="ai-primary-btn"
            style={{ width: "100%" }}
            onClick={() => setWorkflowStep(8)}
          >
            Next: Step 8 — Final Preview &amp; Export →
          </button>
        </div>
      )}

      {/* =====================================================================
          STEP 8: FINAL PREVIEW & EXPORT
         ===================================================================== */}
      {workflowStep === 8 && (
        <div className="bg-optics-box">
          <div className="bg-optics-header">
            <span>🚀 Step 8 — Final Composition Preview &amp; Export</span>
            <span className="aperture-pill active">
              {seqWidth} × {seqHeight} · {seqAspect}
            </span>
          </div>

          <p className="ai-card-hint">
            All processing is non-destructive and synchronized with your multitrack timeline. Your original green-screen
            footage and cached transparent foreground remain untouched.
          </p>

          <label className="ai-toggle-row" style={{ marginBottom: "8px" }}>
            <input
              type="checkbox"
              checked={enableShadow}
              onChange={(e) => onUpdateSetting("enableSpeakerShadow", e.target.checked)}
            />
            <span>Ambient Grounding Shadow behind Subject</span>
          </label>

          <div className="bg-action-footer" style={{ flexDirection: "column", gap: "6px" }}>
            <button
              type="button"
              className="ai-primary-btn"
              style={{ width: "100%" }}
              disabled={removingGreenScreen || !isVideoSource}
              onClick={onRemoveGreenScreenNow}
            >
              {removingGreenScreen
                ? "⏳ Rendering Scene Composite (.MP4)..."
                : "🎬 Render Scene Composite Video (.MP4)"}
            </button>

            {onStartFullExport && (
              <button
                type="button"
                className="ai-secondary-btn"
                style={{ width: "100%" }}
                onClick={onStartFullExport}
              >
                ⚡ Full 60fps Master Export (Timeline Scene + Captions + Overlays + Audio)
              </button>
            )}

            {keyedDownloadUrl && (
              <a
                href={`${apiBase}${keyedDownloadUrl}`}
                download
                className="ai-secondary-btn"
                style={{ width: "100%", textAlign: "center", textDecoration: "none" }}
              >
                ⬇ Download Latest Rendered Scene (.MP4)
              </a>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
