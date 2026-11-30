import React, { useEffect, useRef, useState } from "react";
import {
  createDefaultSequence,
  useActiveSequenceId,
  useSequenceList,
  useSequenceStore,
} from "../../store/sequenceStore";
import type { AspectRatioPreset, Sequence } from "../../types/sequence";

export interface SequenceTabBarProps {
  className?: string;
  onSequenceChange?: (sequenceId: string) => void;
}

interface SequencePresetOption {
  key: "9-16" | "16-9" | "1-1" | "custom";
  label: string;
  aspectRatio: AspectRatioPreset;
  width: number;
  height: number;
  fps: number;
}

const SEQUENCE_PRESETS: SequencePresetOption[] = [
  {
    key: "9-16",
    label: "9:16 (1080×1920)",
    aspectRatio: "9:16",
    width: 1080,
    height: 1920,
    fps: 30,
  },
  {
    key: "16-9",
    label: "16:9 (1920×1080)",
    aspectRatio: "16:9",
    width: 1920,
    height: 1080,
    fps: 30,
  },
  {
    key: "1-1",
    label: "1:1 (1080×1080)",
    aspectRatio: "1:1",
    width: 1080,
    height: 1080,
    fps: 30,
  },
  {
    key: "custom",
    label: "Custom 1440×1440",
    aspectRatio: "custom",
    width: 1440,
    height: 1440,
    fps: 30,
  },
];

let nextSequenceCounter = 0;

function formatSequenceBadge(seq: Sequence): string {
  const { aspectRatio, width, height, fps } = seq.config;
  const ratioLabel =
    aspectRatio === "custom" ? `${width}×${height}` : aspectRatio;
  return `${ratioLabel} ${fps}fps`;
}

function generateUniqueSequenceId(existing: Sequence[]): string {
  const used = new Set(existing.map((s) => s.id));
  let candidate = "";
  do {
    nextSequenceCounter += 1;
    candidate = `seq_${Date.now().toString(36)}_${nextSequenceCounter}`;
  } while (used.has(candidate));
  return candidate;
}

function generateNextSequenceName(existing: Sequence[]): string {
  const usedNames = new Set(existing.map((s) => s.name.trim().toLowerCase()));
  let idx = existing.length + 1;
  while (usedNames.has(`sequence ${idx}`)) {
    idx += 1;
  }
  return `Sequence ${idx}`;
}

export const SequenceTabBar: React.FC<SequenceTabBarProps> = ({
  className,
  onSequenceChange,
}) => {
  const sequences = useSequenceList();
  const activeSequenceId = useActiveSequenceId();
  const setActiveSequenceId = useSequenceStore((s) => s.setActiveSequenceId);
  const renameSequence = useSequenceStore((s) => s.renameSequence);
  const deleteSequence = useSequenceStore((s) => s.deleteSequence);
  const addSequence = useSequenceStore((s) => s.addSequence);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState<string>("");
  const [menuOpen, setMenuOpen] = useState<boolean>(false);
  const [menuPosition, setMenuPosition] = useState<{ top: number; left: number }>({
    top: 34,
    left: 12,
  });

  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const addButtonRef = useRef<HTMLButtonElement | null>(null);
  const presetMenuRef = useRef<HTMLDivElement | null>(null);
  const cancelledRenameRef = useRef<boolean>(false);

  useEffect(() => {
    if (editingId && renameInputRef.current) {
      renameInputRef.current.focus();
      renameInputRef.current.select();
    }
  }, [editingId]);

  useEffect(() => {
    if (!menuOpen) return;

    const handleOutsidePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (
        presetMenuRef.current?.contains(target) ||
        addButtonRef.current?.contains(target)
      ) {
        return;
      }
      setMenuOpen(false);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMenuOpen(false);
      }
    };

    window.addEventListener("pointerdown", handleOutsidePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("pointerdown", handleOutsidePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [menuOpen]);

  const beginRename = (seq: Sequence) => {
    cancelledRenameRef.current = false;
    setEditingId(seq.id);
    setDraftName(seq.name);
  };

  const commitRename = (seqId: string) => {
    if (cancelledRenameRef.current) {
      cancelledRenameRef.current = false;
      return;
    }
    const trimmed = draftName.trim();
    if (trimmed) {
      renameSequence(seqId, trimmed);
    }
    setEditingId(null);
  };

  const cancelRename = () => {
    cancelledRenameRef.current = true;
    setEditingId(null);
  };

  const handleSelectSequence = (seqId: string) => {
    setActiveSequenceId(seqId);
    onSequenceChange?.(seqId);
  };

  const handleTogglePresetMenu = () => {
    if (!menuOpen && addButtonRef.current) {
      const rect = addButtonRef.current.getBoundingClientRect();
      const estimatedWidth = 200;
      const maxLeft = Math.max(8, window.innerWidth - estimatedWidth - 8);
      setMenuPosition({
        top: Math.min(window.innerHeight - 160, rect.bottom + 4),
        left: Math.min(Math.max(8, rect.left), maxLeft),
      });
    }
    setMenuOpen((prev) => !prev);
  };

  const handleCreateFromPreset = (preset: SequencePresetOption) => {
    const newId = generateUniqueSequenceId(sequences);
    const newName = generateNextSequenceName(sequences);
    const newSeq = createDefaultSequence({
      id: newId,
      name: newName,
      config: {
        id: newId,
        name: newName,
        aspectRatio: preset.aspectRatio,
        width: preset.width,
        height: preset.height,
        fps: preset.fps,
        sampleRate: 48000,
        timecodeDropFrame: false,
        totalDurationFrames: 0,
      },
    });

    addSequence(newSeq);
    setActiveSequenceId(newId);
    onSequenceChange?.(newId);
    setMenuOpen(false);
  };

  const canClose = sequences.length > 1;

  return (
    <div
      data-testid="sequence-tab-bar"
      role="tablist"
      aria-label="Sequences"
      className={`nle-sequence-tabs-bar ${className ?? ""}`.trim()}
    >
      {sequences.map((seq) => {
        const isActive = seq.id === activeSequenceId;
        const isEditing = editingId === seq.id;

        return (
          <div
            key={seq.id}
            role="tab"
            tabIndex={0}
            aria-selected={isActive}
            data-testid={`seq-tab-${seq.id}`}
            className={`nle-sequence-tab ${isActive ? "active" : ""}`.trim()}
            onClick={() => {
              if (!isEditing) {
                handleSelectSequence(seq.id);
              }
            }}
            onKeyDown={(e) => {
              if (isEditing) return;
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                handleSelectSequence(seq.id);
              }
            }}
          >
            {isEditing ? (
              <input
                ref={renameInputRef}
                type="text"
                data-testid={`seq-tab-rename-input-${seq.id}`}
                className="nle-track-rename-input"
                style={{ width: "110px" }}
                value={draftName}
                aria-label="Sequence name"
                onChange={(e) => setDraftName(e.target.value)}
                onClick={(e) => e.stopPropagation()}
                onDoubleClick={(e) => e.stopPropagation()}
                onBlur={() => commitRename(seq.id)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Enter") {
                    e.preventDefault();
                    commitRename(seq.id);
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    cancelRename();
                  }
                }}
              />
            ) : (
              <span
                data-testid={`seq-tab-title-${seq.id}`}
                title="Double-click to rename sequence"
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  beginRename(seq);
                }}
              >
                {seq.name}
              </span>
            )}

            <span
              data-testid={`seq-tab-badge-${seq.id}`}
              className="nle-sequence-tab-badge"
            >
              {formatSequenceBadge(seq)}
            </span>

            <button
              type="button"
              data-testid={`seq-tab-close-${seq.id}`}
              className="nle-sequence-tab-close"
              aria-label={`Close ${seq.name}`}
              title={
                canClose
                  ? `Close ${seq.name}`
                  : "Cannot close the last remaining sequence"
              }
              disabled={!canClose}
              style={!canClose ? { display: "none" } : undefined}
              onClick={(e) => {
                e.stopPropagation();
                if (canClose) {
                  deleteSequence(seq.id);
                }
              }}
            >
              ×
            </button>
          </div>
        );
      })}

      <button
        ref={addButtonRef}
        type="button"
        data-testid="seq-tab-add"
        className="nle-sequence-tab-add"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={handleTogglePresetMenu}
      >
        + New Sequence
      </button>

      {menuOpen ? (
        <div
          ref={presetMenuRef}
          role="menu"
          data-testid="seq-tab-add-menu"
          className="nle-context-menu"
          style={{
            top: `${menuPosition.top}px`,
            left: `${menuPosition.left}px`,
          }}
        >
          <div className="nle-cm-header">New Sequence Preset</div>
          {SEQUENCE_PRESETS.map((preset) => (
            <button
              key={preset.key}
              type="button"
              role="menuitem"
              data-testid={`seq-preset-${preset.key}`}
              className="nle-context-menu-item"
              onClick={() => handleCreateFromPreset(preset)}
            >
              <span>{preset.label}</span>
              <span className="nle-context-menu-shortcut">
                {preset.fps}fps
              </span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
};

export default SequenceTabBar;
