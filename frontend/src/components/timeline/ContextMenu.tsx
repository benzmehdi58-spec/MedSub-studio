import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ClipPropertyCommand,
  editingEngine,
} from "../../services/editingEngine";
import { useHistoryStore } from "../../store/historyStore";
import {
  useNavigationStore,
  useShowClipNames,
  useShowThumbnails,
  useShowWaveforms,
} from "../../store/navigationStore";
import { useSequenceStore } from "../../store/sequenceStore";
import {
  useClipboard,
  useClips,
  useSelectedClipIds,
  useTimelineStore,
  useTracks,
} from "../../store/timelineStore";
import type {
  GapSpan,
  TimelineClip,
  TimelineTrack,
  TrackType,
} from "../../types/clip";
import { addTrackByType } from "./TrackHeaderColumn";

export type ContextMenuTarget =
  | {
      mode: "track";
      track: TimelineTrack;
      gapRange?: GapSpan | null;
      clickFrame?: number;
    }
  | {
      mode: "clip";
      clip: TimelineClip;
      track?: TimelineTrack;
      clickFrame?: number;
    };

export interface ContextMenuProps {
  isOpen: boolean;
  x: number;
  y: number;
  target: ContextMenuTarget | null;
  onClose: () => void;
  onAddTrack?: (type: TrackType) => void;
  onRenameTrack?: (track: TimelineTrack) => void;
  onCloseGap?: (trackId: string, startFrame: number, endFrame: number) => void;
  onRequestAiMatte?: (
    clipId: string,
    options?: { force?: boolean },
  ) => void;
  onCancelAiMatte?: (clipId: string) => void;
}

interface MenuItemRowProps {
  testId: string;
  label: string;
  shortcut?: string;
  checked?: boolean;
  danger?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

const MenuItemRow: React.FC<MenuItemRowProps> = ({
  testId,
  label,
  shortcut,
  checked,
  danger = false,
  disabled = false,
  onSelect,
}) => (
  <button
    type="button"
    role="menuitem"
    data-testid={testId}
    disabled={disabled}
    className={`nle-context-menu-item ${danger ? "danger" : ""}`.trim()}
    style={
      disabled
        ? { opacity: 0.42, cursor: "not-allowed" }
        : { cursor: "pointer" }
    }
    onClick={(e) => {
      e.stopPropagation();
      if (disabled) return;
      onSelect();
    }}
  >
    <span style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
      {checked !== undefined ? (
        <span
          aria-hidden="true"
          style={{
            width: "12px",
            display: "inline-block",
            color: checked ? "#818cf8" : "transparent",
            fontWeight: 800,
          }}
        >
          ✓
        </span>
      ) : null}
      <span>{label}</span>
    </span>
    {shortcut ? (
      <span className="nle-context-menu-shortcut">{shortcut}</span>
    ) : null}
  </button>
);

export const ContextMenu: React.FC<ContextMenuProps> = ({
  isOpen,
  x,
  y,
  target,
  onClose,
  onAddTrack,
  onRenameTrack,
  onCloseGap,
  onRequestAiMatte,
  onCancelAiMatte,
}) => {
  const tracks = useTracks();
  const clips = useClips();
  const selectedClipIds = useSelectedClipIds();
  const clipboard = useClipboard();

  const showWaveforms = useShowWaveforms();
  const showThumbnails = useShowThumbnails();
  const showClipNames = useShowClipNames();

  const updateTrack = useTimelineStore((s) => s.updateTrack);
  const deleteTrack = useTimelineStore((s) => s.deleteTrack);
  const toggleWaveforms = useNavigationStore((s) => s.toggleWaveforms);
  const toggleThumbnails = useNavigationStore((s) => s.toggleThumbnails);
  const toggleClipNames = useNavigationStore((s) => s.toggleClipNames);

  const menuRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({
    left: x,
    top: y,
  });

  useLayoutEffect(() => {
    if (!isOpen) return;
    const el = menuRef.current;
    if (!el) {
      setPos({ left: Math.max(8, x), top: Math.max(8, y) });
      return;
    }

    const rect = el.getBoundingClientRect();
    const menuW = rect.width > 0 ? rect.width : 220;
    const menuH = rect.height > 0 ? rect.height : 320;
    const margin = 8;

    const maxLeft = Math.max(margin, window.innerWidth - menuW - margin);
    const maxTop = Math.max(margin, window.innerHeight - menuH - margin);
    setPos({
      left: Math.min(Math.max(margin, x), maxLeft),
      top: Math.min(Math.max(margin, y), maxTop),
    });
  }, [isOpen, x, y, target]);

  useEffect(() => {
    if (!isOpen) return;

    const handleOutsidePointerDown = (e: PointerEvent) => {
      if (menuRef.current?.contains(e.target as Node)) return;
      onClose();
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };

    window.addEventListener("pointerdown", handleOutsidePointerDown, true);
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", handleOutsidePointerDown, true);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [isOpen, onClose]);

  if (!isOpen || !target) {
    return null;
  }

  const runAndClose = (action: () => void) => {
    action();
    onClose();
  };

  if (target.mode === "track") {
    const liveTrack =
      tracks.find((t) => t.id === target.track.id) ?? target.track;
    const gapRange = target.gapRange ?? null;
    const canDeleteTrack = tracks.length > 1;

    const handleAddTrack = (type: TrackType) => {
      if (onAddTrack) {
        onAddTrack(type);
      } else {
        addTrackByType(type);
      }
    };

    return (
      <div
        ref={menuRef}
        role="menu"
        aria-label={`Track actions for ${liveTrack.name}`}
        data-testid="timeline-context-menu"
        data-menu-mode="track"
        className="nle-context-menu"
        style={{
          left: `${pos.left}px`,
          top: `${pos.top}px`,
          maxHeight: "calc(100vh - 16px)",
          overflowY: "auto",
        }}
        onContextMenu={(e) => e.preventDefault()}
      >
        <div className="nle-cm-header">
          Track: <b>{liveTrack.name}</b>
        </div>

        {gapRange && gapRange.endFrame > gapRange.startFrame ? (
          <>
            <MenuItemRow
              testId="ctx-close-gap"
              label={`Close Gap (${gapRange.durationFrames}f)`}
              disabled={liveTrack.locked}
              onSelect={() =>
                runAndClose(() => {
                  if (onCloseGap) {
                    onCloseGap(
                      liveTrack.id,
                      gapRange.startFrame,
                      gapRange.endFrame,
                    );
                  } else {
                    editingEngine.closeGap(
                      liveTrack.id,
                      gapRange.startFrame,
                      gapRange.endFrame,
                    );
                  }
                })
              }
            />
            <div className="nle-context-menu-separator" />
          </>
        ) : null}

        <MenuItemRow
          testId="ctx-add-video-track"
          label="Add Video Track"
          shortcut="+V"
          onSelect={() => runAndClose(() => handleAddTrack("video"))}
        />
        <MenuItemRow
          testId="ctx-add-audio-track"
          label="Add Audio Track"
          shortcut="+A"
          onSelect={() => runAndClose(() => handleAddTrack("audio"))}
        />
        <MenuItemRow
          testId="ctx-add-subtitle-track"
          label="Add Subtitle Track"
          shortcut="+S"
          onSelect={() => runAndClose(() => handleAddTrack("subtitle"))}
        />

        <div className="nle-context-menu-separator" />

        <MenuItemRow
          testId="ctx-rename-track"
          label="Rename Track"
          onSelect={() =>
            runAndClose(() => {
              onRenameTrack?.(liveTrack);
            })
          }
        />
        <MenuItemRow
          testId="ctx-toggle-lock"
          label={liveTrack.locked ? "Unlock Track" : "Lock Track"}
          checked={liveTrack.locked}
          onSelect={() =>
            runAndClose(() => {
              updateTrack(liveTrack.id, { locked: !liveTrack.locked });
            })
          }
        />
        <MenuItemRow
          testId="ctx-toggle-synclock"
          label={
            liveTrack.syncLock ? "Disable Sync Lock" : "Enable Sync Lock"
          }
          checked={liveTrack.syncLock}
          onSelect={() =>
            runAndClose(() => {
              updateTrack(liveTrack.id, { syncLock: !liveTrack.syncLock });
            })
          }
        />
        <MenuItemRow
          testId="ctx-delete-track"
          label="Delete Track"
          danger
          disabled={!canDeleteTrack}
          onSelect={() =>
            runAndClose(() => {
              if (canDeleteTrack) {
                deleteTrack(liveTrack.id);
              }
            })
          }
        />

        <div className="nle-context-menu-separator" />

        <div className="nle-cm-header">Display Settings</div>
        <MenuItemRow
          testId="ctx-toggle-waveforms"
          label="Show Audio Waveforms"
          checked={showWaveforms}
          onSelect={() => runAndClose(toggleWaveforms)}
        />
        <MenuItemRow
          testId="ctx-toggle-thumbnails"
          label="Show Video Thumbnails"
          checked={showThumbnails}
          onSelect={() => runAndClose(toggleThumbnails)}
        />
        <MenuItemRow
          testId="ctx-toggle-clip-names"
          label="Show Clip Names"
          checked={showClipNames}
          onSelect={() => runAndClose(toggleClipNames)}
        />
      </div>
    );
  }

  // Clip mode
  const liveClip = clips.find((c) => c.id === target.clip.id) ?? target.clip;
  const clipTrack =
    tracks.find((t) => t.id === liveClip.trackId) ?? target.track;
  const isTrackLocked = Boolean(clipTrack?.locked);

  const targetIds = selectedClipIds.includes(liveClip.id)
    ? selectedClipIds
    : [liveClip.id];
  const targetIdSet = new Set(targetIds);
  const targetClips = clips.filter((c) => targetIdSet.has(c.id));

  const firstLinkId = targetClips[0]?.linkGroupId;
  const allLinked =
    Boolean(firstLinkId) &&
    targetClips.every((c) => c.linkGroupId === firstLinkId);

  const firstGroupId = targetClips[0]?.groupId;
  const allGrouped =
    Boolean(firstGroupId) &&
    targetClips.every((c) => c.groupId === firstGroupId);

  const hasKeyframes = targetClips.some(
    (c) =>
      !tracks.find((t) => t.id === c.trackId)?.locked &&
      Array.isArray(c.keyframes) &&
      c.keyframes.some((kt) => kt.keyframes.length > 0),
  );

  const playheadFrame = useNavigationStore.getState().playheadFrame;
  const canSplitAtPlayhead =
    !isTrackLocked &&
    playheadFrame > liveClip.startFrame &&
    playheadFrame < liveClip.endFrame;

  const canPaste = Boolean(clipboard && clipboard.clips.length > 0);
  const canLinkOrUnlink =
    !isTrackLocked && (allLinked || targetClips.length >= 2);
  const canGroupOrUngroup =
    !isTrackLocked && (allGrouped || targetClips.length >= 2);

  const handleClearKeyframes = () => {
    const tl = useTimelineStore.getState();
    const seqId = useSequenceStore.getState().activeSequenceId || "seq_default";
    const beforeClips = editingEngine.cloneClips(tl.clips);
    const trackMap = new Map(tl.tracks.map((t) => [t.id, t]));
    let changed = false;

    const afterClips = beforeClips.map((c) => {
      if (!targetIdSet.has(c.id)) return c;
      if (trackMap.get(c.trackId)?.locked) return c;
      if (!c.keyframes || c.keyframes.length === 0) return c;
      changed = true;
      const copy = { ...c };
      delete copy.keyframes;
      return copy;
    });

    if (!changed) return;

    const cmd = new ClipPropertyCommand(
      seqId,
      "Clear Keyframes",
      beforeClips,
      afterClips,
    );
    useHistoryStore.getState().commitCommand(cmd);
  };

  const isSpeakerVideoClip =
    clipTrack?.kind === "speaker" && liveClip.mediaType === "video";
  const isAiMatteProcessing =
    liveClip.matteStatus === "processing" || liveClip.matteStatus === "queued";
  const aiProgressPct = Math.round(
    Math.max(0, Math.min(1, liveClip.matteProgress ?? 0)) * 100,
  );
  const showAiMatteActions =
    isSpeakerVideoClip &&
    Boolean(
      onRequestAiMatte ||
        onCancelAiMatte ||
        liveClip.matteCacheKey ||
        liveClip.keyMode === "ai" ||
        isAiMatteProcessing,
    );

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label={`Clip actions for ${liveClip.name}`}
      data-testid="timeline-context-menu"
      data-menu-mode="clip"
      className="nle-context-menu"
      style={{
        left: `${pos.left}px`,
        top: `${pos.top}px`,
        maxHeight: "calc(100vh - 16px)",
        overflowY: "auto",
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="nle-cm-header">
        Clip: <b>{liveClip.name}</b>
      </div>

      <MenuItemRow
        testId="ctx-clip-cut"
        label="Cut"
        shortcut="Ctrl+X"
        disabled={isTrackLocked}
        onSelect={() =>
          runAndClose(() => editingEngine.cutSelection(targetIds))
        }
      />
      <MenuItemRow
        testId="ctx-clip-copy"
        label="Copy"
        shortcut="Ctrl+C"
        onSelect={() =>
          runAndClose(() => editingEngine.copySelection(targetIds))
        }
      />
      <MenuItemRow
        testId="ctx-clip-paste"
        label="Paste at Playhead"
        shortcut="Ctrl+V"
        disabled={!canPaste}
        onSelect={() =>
          runAndClose(() => editingEngine.pasteAtPlayhead())
        }
      />
      <MenuItemRow
        testId="ctx-clip-duplicate"
        label="Duplicate"
        shortcut="Ctrl+D"
        disabled={isTrackLocked}
        onSelect={() =>
          runAndClose(() => editingEngine.duplicateSelection(targetIds))
        }
      />

      <div className="nle-context-menu-separator" />

      <MenuItemRow
        testId="ctx-clip-split"
        label="Split at Playhead"
        shortcut="C"
        disabled={!canSplitAtPlayhead}
        onSelect={() =>
          runAndClose(() =>
            editingEngine.splitClipAtFrame(liveClip.id, playheadFrame),
          )
        }
      />
      <MenuItemRow
        testId="ctx-clip-ripple-delete"
        label="Ripple Delete"
        shortcut="Shift+Del"
        danger
        disabled={isTrackLocked}
        onSelect={() =>
          runAndClose(() => editingEngine.rippleDeleteClips(targetIds))
        }
      />

      <div className="nle-context-menu-separator" />

      <MenuItemRow
        testId="ctx-clip-link"
        label={allLinked ? "Unlink" : "Link"}
        shortcut="Ctrl+L"
        disabled={!canLinkOrUnlink}
        onSelect={() =>
          runAndClose(() => {
            const wasLinked = allLinked;
            const res = editingEngine.toggleLinkSelection(targetIds);
            if (wasLinked && res.ok) {
              useTimelineStore.getState().selectClips([liveClip.id]);
            }
            return res;
          })
        }
      />
      <MenuItemRow
        testId="ctx-clip-group"
        label={allGrouped ? "Ungroup" : "Group"}
        shortcut="Ctrl+G"
        disabled={!canGroupOrUngroup}
        onSelect={() =>
          runAndClose(() => editingEngine.toggleGroupSelection(targetIds))
        }
      />
      <MenuItemRow
        testId="ctx-clip-toggle-enabled"
        label={liveClip.enabled ? "Disable Clip" : "Enable Clip"}
        checked={liveClip.enabled}
        disabled={isTrackLocked}
        onSelect={() =>
          runAndClose(() =>
            editingEngine.setClipEnabled(targetIds, !liveClip.enabled),
          )
        }
      />
      <MenuItemRow
        testId="ctx-clip-clear-keyframes"
        label="Clear Keyframes"
        disabled={isTrackLocked || !hasKeyframes}
        onSelect={() => runAndClose(handleClearKeyframes)}
      />
      {showAiMatteActions ? (
        <>
          <div className="nle-context-menu-separator" />
          {isAiMatteProcessing && onCancelAiMatte ? (
            <MenuItemRow
              testId="ctx-clip-ai-matte-cancel"
              label={`Cancel AI Matte (${aiProgressPct}%)`}
              danger
              onSelect={() =>
                runAndClose(() => onCancelAiMatte(liveClip.id))
              }
            />
          ) : liveClip.keyMode === "ai" ? (
            <>
              <MenuItemRow
                testId="ctx-clip-use-chroma"
                label="Switch to Chroma Key"
                checked={false}
                disabled={isTrackLocked}
                onSelect={() =>
                  runAndClose(() =>
                    editingEngine.setClipKeyingProperties(
                      [liveClip.id],
                      { keyMode: "chroma" },
                      { description: "Switch clip to Chroma Key" },
                    ),
                  )
                }
              />
              {onRequestAiMatte ? (
                <MenuItemRow
                  testId="ctx-clip-ai-matte-regenerate"
                  label="Regenerate background matte (AI)"
                  disabled={isTrackLocked}
                  onSelect={() =>
                    runAndClose(() =>
                      onRequestAiMatte(liveClip.id, { force: true }),
                    )
                  }
                />
              ) : null}
            </>
          ) : (
            <>
              {liveClip.matteCacheKey && liveClip.matteUrl ? (
                <>
                  <MenuItemRow
                    testId="ctx-clip-ai-matte"
                    label="Remove background (AI)"
                    disabled={isTrackLocked}
                    onSelect={() =>
                      runAndClose(() =>
                        editingEngine.setClipKeyingProperties(
                          [liveClip.id],
                          { keyMode: "ai", matteStatus: "ready" },
                          { description: "Enable AI Matte" },
                        ),
                      )
                    }
                  />
                  {onRequestAiMatte ? (
                    <MenuItemRow
                      testId="ctx-clip-ai-matte-regenerate"
                      label="Regenerate background matte (AI)"
                      disabled={isTrackLocked}
                      onSelect={() =>
                        runAndClose(() =>
                          onRequestAiMatte(liveClip.id, { force: true }),
                        )
                      }
                    />
                  ) : null}
                </>
              ) : onRequestAiMatte ? (
                <MenuItemRow
                  testId="ctx-clip-ai-matte"
                  label="Remove background (AI)"
                  disabled={isTrackLocked}
                  onSelect={() =>
                    runAndClose(() => onRequestAiMatte(liveClip.id))
                  }
                />
              ) : null}
            </>
          )}
        </>
      ) : null}
    </div>
  );
};

export default ContextMenu;
