import React, { useEffect, useRef, useState } from "react";
import { useNavigationStore, usePlayheadFrame } from "../../store/navigationStore";
import { useSequenceConfig } from "../../store/sequenceStore";
import {
  clampFrame,
  framesToTimecode,
  timecodeToFrames,
} from "../../utils/timecode";

export interface TimecodeDisplayProps {
  /** Optional controlled frame override; defaults to `navigationStore.playheadFrame`. */
  frame?: number;
  /** Optional FPS override; defaults to active sequence FPS (30). */
  fps?: number;
  /** Optional upper frame clamp when jumping via input. */
  maxFrame?: number;
  /** Optional callback when user confirms a timecode jump; defaults to `setPlayheadFrame`. */
  onJumpToFrame?: (frame: number) => void;
  /** Optional extra CSS class name. */
  className?: string;
  /** Optional accessible label. */
  ariaLabel?: string;
}

/**
 * Interactive SMPTE `HH:MM:SS:FF` playhead readout that activates an inline
 * jump input on click (`Enter` jumps and blurs, `Escape` cancels cleanly).
 */
export const TimecodeDisplay: React.FC<TimecodeDisplayProps> = ({
  frame: frameProp,
  fps: fpsProp,
  maxFrame,
  onJumpToFrame,
  className = "",
  ariaLabel = "Playhead Timecode",
}) => {
  const storeFrame = usePlayheadFrame();
  const seqConfig = useSequenceConfig();

  const currentFrame = frameProp ?? storeFrame;
  const fps = Math.max(1, Math.round(fpsProp ?? seqConfig?.fps ?? 30));
  const formatted = framesToTimecode(currentFrame, fps);

  const [isEditing, setIsEditing] = useState(false);
  const [draft, setDraft] = useState(formatted);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const cancelledRef = useRef(false);

  useEffect(() => {
    if (isEditing && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [isEditing]);

  useEffect(() => {
    if (!isEditing) {
      setDraft(formatted);
    }
  }, [formatted, isEditing]);

  const enterEditMode = () => {
    cancelledRef.current = false;
    setDraft(formatted);
    setIsEditing(true);
  };

  const commitJump = () => {
    const parsed = timecodeToFrames(draft, fps);
    if (parsed !== null) {
      const clamped = clampFrame(
        parsed,
        0,
        maxFrame !== undefined ? maxFrame : Number.MAX_SAFE_INTEGER,
      );
      if (onJumpToFrame) {
        onJumpToFrame(clamped);
      } else {
        useNavigationStore.getState().setPlayheadFrame(clamped);
      }
    }
    setIsEditing(false);
    inputRef.current?.blur();
  };

  const cancelEdit = () => {
    cancelledRef.current = true;
    setDraft(formatted);
    setIsEditing(false);
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      commitJump();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      cancelEdit();
    }
  };

  const handleInputBlur = () => {
    if (cancelledRef.current) {
      cancelledRef.current = false;
      return;
    }
    setDraft(formatted);
    setIsEditing(false);
  };

  if (isEditing) {
    return (
      <input
        ref={inputRef}
        type="text"
        data-testid="timecode-input"
        aria-label={`${ariaLabel} Input`}
        className={`nle-timecode-readout ${className}`.trim()}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={handleInputKeyDown}
        onBlur={handleInputBlur}
        style={{
          width: "96px",
          background: "#090b10",
          border: "1px solid #38bdf8",
          borderRadius: "4px",
          padding: "1px 5px",
          outline: "none",
          color: "#38bdf8",
        }}
      />
    );
  }

  return (
    <button
      type="button"
      data-testid="timecode-display"
      aria-label={ariaLabel}
      title="Click to jump to timecode (HH:MM:SS:FF or frame number)"
      className={`nle-timecode-readout ${className}`.trim()}
      onClick={enterEditMode}
      style={{
        background: "transparent",
        border: "1px solid transparent",
        borderRadius: "4px",
        padding: "1px 5px",
        cursor: "text",
      }}
    >
      {formatted}
    </button>
  );
};

export default TimecodeDisplay;
