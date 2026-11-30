import { editingEngine } from "../services/editingEngine";
import { useHistoryStore } from "../store/historyStore";
import { useNavigationStore } from "../store/navigationStore";
import { useSequenceStore } from "../store/sequenceStore";
import {
  MAX_TRACK_HEIGHT,
  MIN_TRACK_HEIGHT,
  useTimelineStore,
} from "../store/timelineStore";
import type { ToolMode } from "../types/sequence";
import {
  createTimelineMarker,
  findNextMarkerFrame,
  findPrevMarkerFrame,
} from "../types/marker";
import { BASE_PIXELS_PER_SECOND } from "./timecode";

export type NleShortcutAction =
  | "TOOL_SELECT"
  | "TOOL_RAZOR"
  | "TOOL_ROLL"
  | "TOOL_HAND"
  | "TOGGLE_SNAP"
  | "TOGGLE_PLAY"
  | "SHUTTLE_REVERSE"
  | "SHUTTLE_PAUSE"
  | "SHUTTLE_FORWARD"
  | "ADD_MARKER"
  | "NEXT_MARKER"
  | "PREV_MARKER"
  | "SET_IN_MARK"
  | "SET_OUT_MARK"
  | "RIPPLE_DELETE"
  | "DELETE"
  | "FIT_ZOOM"
  | "UNDO"
  | "REDO"
  | "COPY"
  | "CUT"
  | "PASTE"
  | "DUPLICATE"
  | "TOGGLE_LINK"
  | "TOGGLE_GROUP"
  | "INSERT_AT_PLAYHEAD"
  | "OVERWRITE_AT_PLAYHEAD"
  | "TRACK_HEIGHT_INCREASE"
  | "TRACK_HEIGHT_DECREASE";

export interface ShortcutHandlers {
  onTogglePlay: () => void;
  onShuttle: (direction: -1 | 0 | 1) => void;
  onToolChange: (tool: ToolMode) => void;
  onRazorSplit: (frame: number) => void;
  onToggleSnap: (enabled: boolean) => void;
  onAddMarker: (frame: number) => void;
  onSetInMark: (frame: number) => void;
  onSetOutMark: (frame: number) => void;
  onDelete: () => void;
  onRippleDelete: () => void;
  onFitZoom: (zoom: number) => void;
  onUndo: () => void;
  onRedo: () => void;
  onCopy: () => void;
  onCut: () => void;
  onPaste: () => void;
  onDuplicate: () => void;
  onToggleLink: () => void;
  onToggleGroup: () => void;
  onInsertAtPlayhead: (frame: number) => void;
  onOverwriteAtPlayhead: (frame: number) => void;
  onAdjustTrackHeights: (delta: number) => void;
  viewportWidth: number;
}

const TRACK_HEIGHT_STEP = 12;

/**
 * Returns `true` when keyboard event originated inside an editable input,
 * textarea, select, or contentEditable element so typing never triggers NLE shortcuts.
 */
export function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as {
    tagName?: string;
    isContentEditable?: boolean;
    closest?: (selector: string) => unknown;
  };
  const tag = typeof el.tagName === "string" ? el.tagName.toUpperCase() : "";
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  if (el.isContentEditable) {
    return true;
  }
  if (
    typeof el.closest === "function" &&
    el.closest('[contenteditable="true"]')
  ) {
    return true;
  }
  return false;
}

/**
 * Resolves a `KeyboardEvent` to a canonical `NleShortcutAction` or `null`.
 */
export function resolveNleShortcutAction(
  event: KeyboardEvent,
): NleShortcutAction | null {
  if (isEditableKeyboardTarget(event.target)) {
    return null;
  }

  const mod = Boolean(event.ctrlKey || event.metaKey);
  const shift = Boolean(event.shiftKey);
  const alt = Boolean(event.altKey);
  const key = (event.key ?? "").toLowerCase();
  const code = event.code ?? "";

  if (mod && !alt) {
    if (key === "z" && shift) return "REDO";
    if (key === "z" && !shift) return "UNDO";
    if (key === "y" && !shift) return "REDO";
    if (key === "c" && !shift) return "COPY";
    if (key === "x" && !shift) return "CUT";
    if (key === "v" && !shift) return "PASTE";
    if (key === "d" && !shift) return "DUPLICATE";
    if (key === "l" && !shift) return "TOGGLE_LINK";
    if (key === "g" && !shift) return "TOGGLE_GROUP";
    if (key === "m" && shift) return "PREV_MARKER";
    return null;
  }

  if (mod || alt) {
    return null;
  }

  if (event.key === "Delete" || event.key === "Backspace") {
    return shift ? "RIPPLE_DELETE" : "DELETE";
  }

  if (
    (shift && (event.key === "+" || event.key === "=" || code === "Equal")) ||
    (event.key === "+" && code === "NumpadAdd")
  ) {
    return "TRACK_HEIGHT_INCREASE";
  }

  if (
    (shift && (event.key === "_" || event.key === "-" || code === "Minus")) ||
    (event.key === "-" && code === "NumpadSubtract")
  ) {
    return "TRACK_HEIGHT_DECREASE";
  }

  if (event.key === "\\" || code === "Backslash") {
    return "FIT_ZOOM";
  }

  if (shift) {
    if (key === "m") return "NEXT_MARKER";
    return null;
  }

  if (code === "Space" || event.key === " ") return "TOGGLE_PLAY";
  if (event.key === ",") return "INSERT_AT_PLAYHEAD";
  if (event.key === ".") return "OVERWRITE_AT_PLAYHEAD";

  switch (key) {
    case "v":
      return "TOOL_SELECT";
    case "c":
      return "TOOL_RAZOR";
    case "b":
      return "TOOL_ROLL";
    case "n":
      return "TOGGLE_SNAP";
    case "h":
      return "TOOL_HAND";
    case "j":
      return "SHUTTLE_REVERSE";
    case "k":
      return "SHUTTLE_PAUSE";
    case "l":
      return "SHUTTLE_FORWARD";
    case "m":
      return "ADD_MARKER";
    case "i":
      return "SET_IN_MARK";
    case "o":
      return "SET_OUT_MARK";
    default:
      return null;
  }
}

function computeFitZoom(viewportWidthOverride?: number): number {
  const seqState = useSequenceStore.getState();
  const activeSeq = seqState.sequences.find(
    (s) => s.id === seqState.activeSequenceId,
  );
  const fps = Math.max(1, Math.round(activeSeq?.config.fps || 30));
  const clips = useTimelineStore.getState().clips;

  let maxEndFrame = activeSeq?.config.totalDurationFrames ?? 0;
  for (const clip of clips) {
    if (clip.endFrame > maxEndFrame) maxEndFrame = clip.endFrame;
  }
  const spanFrames = Math.max(fps * 5, maxEndFrame);

  const viewportWidth =
    viewportWidthOverride ??
    (typeof window !== "undefined"
      ? Math.max(320, window.innerWidth - 520)
      : 900);

  const neededPpf = (viewportWidth * 0.92) / spanFrames;
  const rawZoom = (neededPpf * fps) / BASE_PIXELS_PER_SECOND;
  return Math.max(0.1, Math.min(64, rawZoom));
}

function adjustAllTrackHeights(delta: number): void {
  const tl = useTimelineStore.getState();
  for (const track of tl.tracks) {
    const nextHeight = Math.max(
      MIN_TRACK_HEIGHT,
      Math.min(MAX_TRACK_HEIGHT, track.height + delta),
    );
    if (nextHeight !== track.height) {
      tl.updateTrack(track.id, { height: nextHeight });
    }
  }
}

/**
 * Dispatches NLE keyboard shortcuts against frozen stores and `editingEngine`.
 * Returns `true` if a shortcut matched and was handled.
 */
export function handleNleKeyDown(
  event: KeyboardEvent,
  handlers?: Partial<ShortcutHandlers>,
): boolean {
  const action = resolveNleShortcutAction(event);
  if (!action) return false;

  if (typeof event.preventDefault === "function") {
    event.preventDefault();
  }

  const tl = useTimelineStore.getState();
  const nav = useNavigationStore.getState();
  const playhead = nav.playheadFrame;

  switch (action) {
    case "TOOL_SELECT":
      tl.setTool("select");
      handlers?.onToolChange?.("select");
      return true;
    case "TOOL_RAZOR":
      tl.setTool("razor");
      handlers?.onToolChange?.("razor");
      if (handlers?.onRazorSplit) {
        handlers.onRazorSplit(playhead);
      } else {
        editingEngine.splitClipsAtFrame(playhead);
      }
      return true;
    case "TOOL_ROLL":
      tl.setTool("roll");
      handlers?.onToolChange?.("roll");
      return true;
    case "TOOL_HAND":
      tl.setTool("hand");
      handlers?.onToolChange?.("hand");
      return true;
    case "TOGGLE_SNAP": {
      const next = !nav.snapEnabled;
      nav.setSnapEnabled(next);
      handlers?.onToggleSnap?.(next);
      return true;
    }
    case "TOGGLE_PLAY":
      handlers?.onTogglePlay?.();
      return true;
    case "SHUTTLE_REVERSE":
      handlers?.onShuttle?.(-1);
      return true;
    case "SHUTTLE_PAUSE":
      handlers?.onShuttle?.(0);
      return true;
    case "SHUTTLE_FORWARD":
      handlers?.onShuttle?.(1);
      return true;
    case "ADD_MARKER":
      if (handlers?.onAddMarker) {
        handlers.onAddMarker(playhead);
      } else {
        nav.addMarker(createTimelineMarker(playhead));
      }
      return true;
    case "NEXT_MARKER": {
      const nextFrame = findNextMarkerFrame(nav.markers, playhead);
      if (nextFrame !== null) nav.setPlayheadFrame(nextFrame);
      return true;
    }
    case "PREV_MARKER": {
      const prevFrame = findPrevMarkerFrame(nav.markers, playhead);
      if (prevFrame !== null) nav.setPlayheadFrame(prevFrame);
      return true;
    }
    case "SET_IN_MARK":
      nav.setInOutMarks(playhead, nav.outMarkFrame);
      handlers?.onSetInMark?.(playhead);
      return true;
    case "SET_OUT_MARK":
      nav.setInOutMarks(nav.inMarkFrame, playhead);
      handlers?.onSetOutMark?.(playhead);
      return true;
    case "RIPPLE_DELETE":
      if (handlers?.onRippleDelete) {
        handlers.onRippleDelete();
      } else {
        editingEngine.rippleDeleteClips();
      }
      return true;
    case "DELETE":
      if (handlers?.onDelete) {
        handlers.onDelete();
      } else {
        editingEngine.deleteSelectedOrIds(undefined, false);
      }
      return true;
    case "FIT_ZOOM": {
      const fitZoom = computeFitZoom(handlers?.viewportWidth);
      nav.setZoom(fitZoom);
      nav.setScrollLeft(0);
      handlers?.onFitZoom?.(fitZoom);
      return true;
    }
    case "UNDO":
      if (handlers?.onUndo) {
        handlers.onUndo();
      } else {
        useHistoryStore.getState().undo();
      }
      return true;
    case "REDO":
      if (handlers?.onRedo) {
        handlers.onRedo();
      } else {
        useHistoryStore.getState().redo();
      }
      return true;
    case "COPY":
      if (handlers?.onCopy) {
        handlers.onCopy();
      } else {
        editingEngine.copySelection();
      }
      return true;
    case "CUT":
      if (handlers?.onCut) {
        handlers.onCut();
      } else {
        editingEngine.cutSelection();
      }
      return true;
    case "PASTE":
      if (handlers?.onPaste) {
        handlers.onPaste();
      } else {
        editingEngine.pasteAtPlayhead();
      }
      return true;
    case "DUPLICATE":
      if (handlers?.onDuplicate) {
        handlers.onDuplicate();
      } else {
        editingEngine.duplicateSelection();
      }
      return true;
    case "TOGGLE_LINK":
      if (handlers?.onToggleLink) {
        handlers.onToggleLink();
      } else {
        editingEngine.toggleLinkSelection();
      }
      return true;
    case "TOGGLE_GROUP":
      if (handlers?.onToggleGroup) {
        handlers.onToggleGroup();
      } else {
        editingEngine.toggleGroupSelection();
      }
      return true;
    case "INSERT_AT_PLAYHEAD":
      if (handlers?.onInsertAtPlayhead) {
        handlers.onInsertAtPlayhead(playhead);
      } else if (tl.clipboard?.clips.length) {
        editingEngine.insertClipsAtFrame(tl.clipboard.clips, playhead);
      }
      return true;
    case "OVERWRITE_AT_PLAYHEAD":
      if (handlers?.onOverwriteAtPlayhead) {
        handlers.onOverwriteAtPlayhead(playhead);
      } else if (tl.clipboard?.clips.length) {
        editingEngine.overwriteClipsAtFrame(tl.clipboard.clips, playhead);
      }
      return true;
    case "TRACK_HEIGHT_INCREASE":
      if (handlers?.onAdjustTrackHeights) {
        handlers.onAdjustTrackHeights(TRACK_HEIGHT_STEP);
      } else {
        adjustAllTrackHeights(TRACK_HEIGHT_STEP);
      }
      return true;
    case "TRACK_HEIGHT_DECREASE":
      if (handlers?.onAdjustTrackHeights) {
        handlers.onAdjustTrackHeights(-TRACK_HEIGHT_STEP);
      } else {
        adjustAllTrackHeights(-TRACK_HEIGHT_STEP);
      }
      return true;
    default:
      return false;
  }
}

/**
 * Attaches global window `keydown` listener for NLE shortcuts and returns a cleanup function.
 */
export function registerGlobalNleShortcuts(
  handlers?: Partial<ShortcutHandlers>,
): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }

  const listener = (event: KeyboardEvent) => {
    if (event.defaultPrevented) return;
    handleNleKeyDown(event, handlers);
  };

  window.addEventListener("keydown", listener);
  return () => {
    window.removeEventListener("keydown", listener);
  };
}
