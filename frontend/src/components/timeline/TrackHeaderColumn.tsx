import React, { useEffect, useRef, useState } from "react";
import {
  MAX_TRACK_HEIGHT,
  MIN_TRACK_HEIGHT,
  useSelectedTrackId,
  useTimelineStore,
  useTracks,
} from "../../store/timelineStore";
import type { TimelineTrack, TrackKind, TrackType } from "../../types/sequence";

export interface TrackHeaderColumnProps {
  tracks?: TimelineTrack[];
  width?: number;
  selectedTrackId?: string | null;
  renamingTrackId?: string | null;
  onRenameComplete?: () => void;
  onSelectTrack?: (trackId: string) => void;
  onOpenSubtitleStyle?: (trackId: string) => void;
  onContextMenuTrack?: (e: React.MouseEvent, track: TimelineTrack) => void;
  onReorderTracks?: (orderedIds: string[]) => void;
  onResizeTrackHeight?: (trackId: string, nextHeight: number) => void;
  className?: string;
}

const TRACK_KIND_TAGS: Record<TrackKind, string> = {
  speaker: "V1",
  background: "V2",
  overlay: "V3",
  broll: "BROLL",
  motion: "MTN",
  subtitle: "S1",
  voice: "A1",
  music: "A2",
  sfx: "SFX",
};

let nextTrackIdCounter = 0;

function nextTrackNumber(
  existingTracks: TimelineTrack[],
  type: TrackType,
  prefix: "V" | "S" | "A",
): number {
  const ofType = existingTracks.filter((t) => t.type === type);
  const regex = new RegExp(`\\(${prefix}(\\d+)\\)`, "i");
  let maxNum = 0;
  for (const t of ofType) {
    const match = regex.exec(t.name);
    if (match) {
      const parsed = Number.parseInt(match[1], 10);
      if (Number.isFinite(parsed) && parsed > maxNum) {
        maxNum = parsed;
      }
    }
  }
  if (type === "video") {
    return Math.max(3, maxNum, ofType.length) + 1;
  }
  return Math.max(maxNum, ofType.length) + 1;
}

export function createTrackForType(
  type: TrackType,
  existingTracks: TimelineTrack[],
): TimelineTrack {
  nextTrackIdCounter += 1;
  const uid = `trk_${type[0]}_${Date.now().toString(36)}_${nextTrackIdCounter}`;
  const firstAudio = existingTracks.find((t) => t.type === "audio");

  if (type === "video") {
    const num = nextTrackNumber(existingTracks, "video", "V");
    const videos = existingTracks.filter((t) => t.type === "video");
    const lastVideo = videos[videos.length - 1];
    const insertIndex = lastVideo
      ? lastVideo.index + 0.5
      : firstAudio
        ? firstAudio.index - 0.5
        : 0;
    return {
      id: uid,
      type: "video",
      kind: "overlay",
      name: `Video Track (V${num})`,
      index: insertIndex,
      height: 44,
      locked: false,
      hidden: false,
      muted: false,
      solo: false,
      syncLock: true,
      targeted: false,
    };
  }

  if (type === "subtitle") {
    const num = nextTrackNumber(existingTracks, "subtitle", "S");
    const subs = existingTracks.filter((t) => t.type === "subtitle");
    const lastSub = subs[subs.length - 1];
    const videos = existingTracks.filter((t) => t.type === "video");
    const lastVideo = videos[videos.length - 1];
    const insertIndex = lastSub
      ? lastSub.index + 0.5
      : firstAudio
        ? firstAudio.index - 0.5
        : lastVideo
          ? lastVideo.index + 0.5
          : existingTracks.length;
    return {
      id: uid,
      type: "subtitle",
      kind: "subtitle",
      name: `Subtitle Track (S${num})`,
      index: insertIndex,
      height: 48,
      locked: false,
      hidden: false,
      muted: false,
      solo: false,
      syncLock: true,
      targeted: false,
    };
  }

  const num = nextTrackNumber(existingTracks, "audio", "A");
  return {
    id: uid,
    type: "audio",
    kind: "voice",
    name: `Audio Track (A${num})`,
    index: existingTracks.length,
    height: 48,
    locked: false,
    hidden: false,
    muted: false,
    solo: false,
    syncLock: true,
    targeted: false,
  };
}

export function addTrackByType(type: TrackType): TimelineTrack {
  const tl = useTimelineStore.getState();
  const track = createTrackForType(type, tl.tracks);
  tl.addTrack(track);
  return track;
}

export function getTrackTagBadge(track: TimelineTrack): string {
  const match = /\(([VSA]\d+)\)/i.exec(track.name);
  if (match) {
    return match[1].toUpperCase();
  }
  return TRACK_KIND_TAGS[track.kind] ?? track.type[0].toUpperCase();
}

function LockIcon({ locked }: { locked: boolean }) {
  return (
    <svg
      width="10"
      height="10"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3.5" y="7.5" width="9" height="6.5" rx="1.5" />
      {locked ? (
        <path d="M5.5 7.5V5a2.5 2.5 0 0 1 5 0v2.5" />
      ) : (
        <path d="M5.5 7.5V5a2.5 2.5 0 0 1 4.8-.9" />
      )}
    </svg>
  );
}

function EyeIcon({ hidden }: { hidden: boolean }) {
  return (
    <svg
      width="11"
      height="11"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M1.5 8s2.4-4 6.5-4 6.5 4 6.5 4-2.4 4-6.5 4-6.5-4-6.5-4z" />
      <circle cx="8" cy="8" r="1.8" />
      {hidden ? <path d="M2.5 13.5 13.5 2.5" /> : null}
    </svg>
  );
}

export const TrackHeaderColumn: React.FC<TrackHeaderColumnProps> = ({
  tracks: tracksProp,
  width,
  selectedTrackId: selectedTrackIdProp,
  renamingTrackId,
  onRenameComplete,
  onSelectTrack,
  onOpenSubtitleStyle,
  onContextMenuTrack,
  onReorderTracks,
  onResizeTrackHeight,
  className,
}) => {
  const storeTracks = useTracks();
  const storeSelectedTrackId = useSelectedTrackId();
  const updateTrack = useTimelineStore((s) => s.updateTrack);
  const reorderTracks = useTimelineStore((s) => s.reorderTracks);
  const selectTrack = useTimelineStore((s) => s.selectTrack);

  const tracks = tracksProp ?? storeTracks;
  const activeSelectedTrackId =
    selectedTrackIdProp !== undefined ? selectedTrackIdProp : storeSelectedTrackId;

  const [editingTrackId, setEditingTrackId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState<string>("");
  const [draggingTrackId, setDraggingTrackId] = useState<string | null>(null);

  const columnRef = useRef<HTMLDivElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const cancelRenameRef = useRef<boolean>(false);

  useEffect(() => {
    if (!renamingTrackId) return;
    const match = tracks.find((t) => t.id === renamingTrackId);
    if (match) {
      cancelRenameRef.current = false;
      setEditingTrackId(match.id);
      setDraftName(match.name);
    }
  }, [renamingTrackId, tracks]);

  useEffect(() => {
    if (editingTrackId && renameInputRef.current) {
      renameInputRef.current.focus();
      renameInputRef.current.select();
    }
  }, [editingTrackId]);

  const handleSelectTrack = (trackId: string) => {
    selectTrack(trackId);
    onSelectTrack?.(trackId);
  };

  const commitRename = (trackId: string) => {
    if (cancelRenameRef.current) {
      cancelRenameRef.current = false;
      return;
    }
    const trimmed = draftName.trim();
    if (trimmed) {
      updateTrack(trackId, { name: trimmed });
    }
    setEditingTrackId(null);
    onRenameComplete?.();
  };

  const cancelRename = () => {
    cancelRenameRef.current = true;
    setEditingTrackId(null);
    onRenameComplete?.();
  };

  const moveTrackRelative = (sourceId: string, targetId: string) => {
    if (sourceId === targetId) return;
    const allIds = useTimelineStore.getState().tracks.map((t) => t.id);
    const fromIdx = allIds.indexOf(sourceId);
    const toIdx = allIds.indexOf(targetId);
    if (fromIdx === -1 || toIdx === -1) return;

    const nextIds = [...allIds];
    nextIds.splice(fromIdx, 1);
    nextIds.splice(toIdx, 0, sourceId);

    if (onReorderTracks) {
      onReorderTracks(nextIds);
    } else {
      reorderTracks(nextIds);
    }
  };

  const startGripReorder = (
    e: React.PointerEvent<HTMLElement>,
    trackId: string,
  ) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    setDraggingTrackId(trackId);

    const handlePointerMove = (moveEvent: PointerEvent) => {
      const container = columnRef.current;
      if (!container) return;
      const items = Array.from(
        container.querySelectorAll<HTMLElement>("[data-track-id]"),
      );
      for (const el of items) {
        const candidateId = el.dataset.trackId;
        if (!candidateId || candidateId === trackId) continue;
        const rect = el.getBoundingClientRect();
        if (moveEvent.clientY >= rect.top && moveEvent.clientY <= rect.bottom) {
          moveTrackRelative(trackId, candidateId);
          break;
        }
      }
    };

    const handlePointerUp = () => {
      setDraggingTrackId(null);
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerUp);
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerUp);
  };

  const startHeightResize = (
    e: React.PointerEvent<HTMLDivElement>,
    track: TimelineTrack,
  ) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const startY = e.clientY;
    const startHeight = track.height;

    const handlePointerMove = (moveEvent: PointerEvent) => {
      const rawNext = startHeight + (moveEvent.clientY - startY);
      const clamped = Math.max(
        MIN_TRACK_HEIGHT,
        Math.min(MAX_TRACK_HEIGHT, Math.round(rawNext)),
      );
      if (onResizeTrackHeight) {
        onResizeTrackHeight(track.id, clamped);
      } else {
        updateTrack(track.id, { height: clamped });
      }
    };

    const handlePointerUp = () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerUp);
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerUp);
  };

  const handleGripKeyDown = (
    e: React.KeyboardEvent<HTMLElement>,
    idx: number,
    trackId: string,
  ) => {
    if (e.key === "ArrowUp" && idx > 0) {
      e.preventDefault();
      e.stopPropagation();
      moveTrackRelative(trackId, tracks[idx - 1].id);
    } else if (e.key === "ArrowDown" && idx < tracks.length - 1) {
      e.preventDefault();
      e.stopPropagation();
      moveTrackRelative(trackId, tracks[idx + 1].id);
    }
  };

  return (
    <div
      ref={columnRef}
      data-testid="track-header-column"
      className={`nle-track-header-column ${className ?? ""}`.trim()}
      style={{
        width: width !== undefined ? `${width}px` : "100%",
        flexShrink: 0,
        display: "flex",
        flexDirection: "column",
      }}
    >
      {tracks.map((track, idx) => {
        const isSelected = activeSelectedTrackId === track.id;
        const isEditing = editingTrackId === track.id;
        const isSubtitle =
          track.kind === "subtitle" || track.type === "subtitle";
        const tag = getTrackTagBadge(track);
        const tagClass = `nle-track-tag ${track.kind} ${tag.toLowerCase()}`;

        return (
          <div
            key={track.id}
            data-testid={`track-header-${track.id}`}
            data-track-id={track.id}
            data-track-type={track.type}
            data-track-kind={track.kind}
            className={`nle-track-header ${isSelected ? "track-selected" : ""}`.trim()}
            style={{
              flex: "0 0 auto",
              flexShrink: 0,
              width: "100%",
              height: `${track.height}px`,
              boxSizing: "border-box",
              padding: "0 5px",
              gap: "4px",
              borderBottom: "1px solid #1c2235",
              background:
                draggingTrackId === track.id
                  ? "#232b45"
                  : isSelected
                    ? "#1e2439"
                    : undefined,
              borderRightColor: isSelected ? "#6366f1" : undefined,
            }}
            onClick={() => handleSelectTrack(track.id)}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              handleSelectTrack(track.id);
              onContextMenuTrack?.(e, track);
            }}
          >
            <span
              role="button"
              tabIndex={0}
              data-testid={`track-grip-${track.id}`}
              className="nle-track-grip"
              title="Drag to reorder track (or press Up/Down arrows)"
              aria-label={`Reorder ${track.name}`}
              onPointerDown={(e) => startGripReorder(e, track.id)}
              onKeyDown={(e) => handleGripKeyDown(e, idx, track.id)}
              onClick={(e) => e.stopPropagation()}
            >
              ⋮⋮
            </span>

            <span
              data-testid={`track-tag-${track.id}`}
              className={tagClass}
            >
              {tag}
            </span>

            <div className="nle-track-title-wrap">
              {isEditing ? (
                <input
                  ref={renameInputRef}
                  type="text"
                  data-testid={`track-rename-input-${track.id}`}
                  className="nle-track-rename-input"
                  value={draftName}
                  aria-label="Track name"
                  onChange={(e) => setDraftName(e.target.value)}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => e.stopPropagation()}
                  onDoubleClick={(e) => e.stopPropagation()}
                  onBlur={() => commitRename(track.id)}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === "Enter") {
                      e.preventDefault();
                      commitRename(track.id);
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      cancelRename();
                    }
                  }}
                />
              ) : (
                <span
                  data-testid={`track-name-${track.id}`}
                  className="nle-track-name"
                  title={`${track.name} (double-click to rename)`}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    cancelRenameRef.current = false;
                    setEditingTrackId(track.id);
                    setDraftName(track.name);
                  }}
                >
                  {track.name}
                </span>
              )}
            </div>

            <div className="nle-track-ctrl-group">
              {isSubtitle ? (
                <>
                  <span
                    data-testid={`track-subtitle-badge-${track.id}`}
                    title="Subtitle Track"
                    style={{
                      fontSize: "7.5px",
                      fontWeight: 800,
                      padding: "1px 3px",
                      borderRadius: "2px",
                      background: "rgba(250, 204, 21, 0.14)",
                      color: "#fde047",
                      border: "1px solid rgba(250, 204, 21, 0.3)",
                      lineHeight: 1.2,
                    }}
                  >
                    CC
                  </span>
                  <button
                    type="button"
                    data-testid={`track-subtitle-style-${track.id}`}
                    className="nle-hdr-btn"
                    title="Open Caption Styles"
                    aria-label="Open Caption Styles"
                    style={{
                      width: "auto",
                      padding: "0 4px",
                      fontSize: "8.5px",
                      color: "#fde047",
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleSelectTrack(track.id);
                      onOpenSubtitleStyle?.(track.id);
                    }}
                  >
                    Aa
                  </button>
                </>
              ) : null}

              <button
                type="button"
                data-testid={`track-target-${track.id}`}
                aria-pressed={track.targeted}
                aria-label={`Target ${track.name}`}
                title="Track Targeting (for Razor, Paste & Insert)"
                className={`nle-hdr-btn target-btn ${track.targeted ? "active" : ""}`.trim()}
                onClick={(e) => {
                  e.stopPropagation();
                  updateTrack(track.id, { targeted: !track.targeted });
                }}
              >
                T
              </button>

              <button
                type="button"
                data-testid={`track-synclock-${track.id}`}
                aria-pressed={track.syncLock}
                aria-label={`Sync Lock ${track.name}`}
                title="Toggle Sync Lock"
                className={`nle-hdr-btn synclock-btn ${track.syncLock ? "active" : ""}`.trim()}
                style={{ width: "auto", minWidth: "24px", padding: "0 3px", fontSize: "7.5px" }}
                onClick={(e) => {
                  e.stopPropagation();
                  updateTrack(track.id, { syncLock: !track.syncLock });
                }}
              >
                Sync
              </button>

              <button
                type="button"
                data-testid={`track-lock-${track.id}`}
                aria-pressed={track.locked}
                aria-label={`Lock ${track.name}`}
                title={track.locked ? "Unlock Track" : "Lock Track"}
                className={`nle-hdr-btn lock-btn ${track.locked ? "active" : ""}`.trim()}
                onClick={(e) => {
                  e.stopPropagation();
                  updateTrack(track.id, { locked: !track.locked });
                }}
              >
                <LockIcon locked={track.locked} />
              </button>

              {track.type !== "audio" ? (
                <button
                  type="button"
                  data-testid={`track-hide-${track.id}`}
                  aria-pressed={track.hidden}
                  aria-label={
                    track.hidden ? `Show ${track.name}` : `Hide ${track.name}`
                  }
                  title={track.hidden ? "Show Track" : "Hide Track"}
                  className={`nle-hdr-btn eye-btn ${track.hidden ? "active-off" : ""}`.trim()}
                  onClick={(e) => {
                    e.stopPropagation();
                    updateTrack(track.id, { hidden: !track.hidden });
                  }}
                >
                  <EyeIcon hidden={track.hidden} />
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    data-testid={`track-mute-${track.id}`}
                    aria-pressed={track.muted}
                    aria-label={`Mute ${track.name}`}
                    title={track.muted ? "Unmute Track" : "Mute Track"}
                    className={`nle-hdr-btn mute-btn ${track.muted ? "active" : ""}`.trim()}
                    onClick={(e) => {
                      e.stopPropagation();
                      updateTrack(track.id, { muted: !track.muted });
                    }}
                  >
                    M
                  </button>
                  <button
                    type="button"
                    data-testid={`track-solo-${track.id}`}
                    aria-pressed={track.solo}
                    aria-label={`Solo ${track.name}`}
                    title={track.solo ? "Unsolo Track" : "Solo Track"}
                    className={`nle-hdr-btn solo-btn ${track.solo ? "active" : ""}`.trim()}
                    onClick={(e) => {
                      e.stopPropagation();
                      updateTrack(track.id, { solo: !track.solo });
                    }}
                  >
                    S
                  </button>
                </>
              )}
            </div>

            <div
              data-testid={`track-height-resizer-${track.id}`}
              className="nle-track-height-resizer"
              style={{ bottom: 0, height: "5px" }}
              title="Drag to resize track height (24px–360px)"
              onPointerDown={(e) => startHeightResize(e, track)}
              onClick={(e) => e.stopPropagation()}
            />
          </div>
        );
      })}
    </div>
  );
};

export default TrackHeaderColumn;
