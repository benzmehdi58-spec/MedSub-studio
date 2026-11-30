import { create } from "zustand";
import type { TimelineCommand } from "../types/sequence";

export type { TimelineCommand } from "../types/sequence";

export const MAX_HISTORY_SIZE = 50 as const;

export interface SequenceHistoryBucket {
  undoStack: TimelineCommand[];
  redoStack: TimelineCommand[];
}

export interface HistoryState {
  activeSequenceId: string;
  hasExplicitSync: boolean;
  stacksBySequenceId: Record<string, SequenceHistoryBucket>;
  undoStack: TimelineCommand[];
  redoStack: TimelineCommand[];
  canUndo: boolean;
  canRedo: boolean;

  commitCommand: (cmd: TimelineCommand, options?: { skipExecute?: boolean }) => void;
  undo: () => void;
  redo: () => void;
  clearHistory: (sequenceId?: string) => void;
  syncActiveSequenceHistory: (sequenceId: string) => void;
}

const EMPTY_BUCKET: SequenceHistoryBucket = {
  undoStack: [],
  redoStack: [],
};

export const useHistoryStore = create<HistoryState>((set, get) => ({
  activeSequenceId: "seq_default",
  hasExplicitSync: false,
  stacksBySequenceId: {},
  undoStack: [],
  redoStack: [],
  canUndo: false,
  canRedo: false,

  commitCommand: (cmd, options) => {
    if (!options?.skipExecute) {
      cmd.execute();
    }

    set((state) => {
      const targetSeqId = cmd.sequenceId || state.activeSequenceId || "seq_default";
      const shouldAdoptActive =
        !state.hasExplicitSync &&
        Object.keys(state.stacksBySequenceId).length === 0 &&
        state.activeSequenceId === "seq_default";
      const nextActiveSeqId = shouldAdoptActive ? targetSeqId : state.activeSequenceId;

      const prevBucket = state.stacksBySequenceId[targetSeqId] ?? EMPTY_BUCKET;
      const appended = [...prevBucket.undoStack, cmd];
      const nextUndoStack =
        appended.length > MAX_HISTORY_SIZE
          ? appended.slice(appended.length - MAX_HISTORY_SIZE)
          : appended;
      const nextBucket: SequenceHistoryBucket = {
        undoStack: nextUndoStack,
        redoStack: [],
      };

      const nextStacks = {
        ...state.stacksBySequenceId,
        [targetSeqId]: nextBucket,
      };

      if (targetSeqId === nextActiveSeqId) {
        return {
          activeSequenceId: nextActiveSeqId,
          stacksBySequenceId: nextStacks,
          undoStack: nextUndoStack,
          redoStack: [],
          canUndo: nextUndoStack.length > 0,
          canRedo: false,
        };
      }

      return {
        activeSequenceId: nextActiveSeqId,
        stacksBySequenceId: nextStacks,
      };
    });
  },

  undo: () => {
    const state = get();
    const seqId = state.activeSequenceId;
    const bucket = state.stacksBySequenceId[seqId] ?? {
      undoStack: state.undoStack,
      redoStack: state.redoStack,
    };
    if (bucket.undoStack.length === 0) return;

    const cmd = bucket.undoStack[bucket.undoStack.length - 1];
    cmd.undo();

    set((curr) => {
      const activeBucket = curr.stacksBySequenceId[seqId] ?? {
        undoStack: curr.undoStack,
        redoStack: curr.redoStack,
      };
      if (activeBucket.undoStack.length === 0) return curr;
      const nextUndo = activeBucket.undoStack.slice(0, -1);
      const rawRedo = [...activeBucket.redoStack, cmd];
      const nextRedo =
        rawRedo.length > MAX_HISTORY_SIZE
          ? rawRedo.slice(rawRedo.length - MAX_HISTORY_SIZE)
          : rawRedo;
      const nextBucket: SequenceHistoryBucket = {
        undoStack: nextUndo,
        redoStack: nextRedo,
      };
      const nextStacks = {
        ...curr.stacksBySequenceId,
        [seqId]: nextBucket,
      };

      if (curr.activeSequenceId === seqId) {
        return {
          stacksBySequenceId: nextStacks,
          undoStack: nextUndo,
          redoStack: nextRedo,
          canUndo: nextUndo.length > 0,
          canRedo: nextRedo.length > 0,
        };
      }
      return { stacksBySequenceId: nextStacks };
    });
  },

  redo: () => {
    const state = get();
    const seqId = state.activeSequenceId;
    const bucket = state.stacksBySequenceId[seqId] ?? {
      undoStack: state.undoStack,
      redoStack: state.redoStack,
    };
    if (bucket.redoStack.length === 0) return;

    const cmd = bucket.redoStack[bucket.redoStack.length - 1];
    cmd.execute();

    set((curr) => {
      const activeBucket = curr.stacksBySequenceId[seqId] ?? {
        undoStack: curr.undoStack,
        redoStack: curr.redoStack,
      };
      if (activeBucket.redoStack.length === 0) return curr;
      const nextRedo = activeBucket.redoStack.slice(0, -1);
      const rawUndo = [...activeBucket.undoStack, cmd];
      const nextUndo =
        rawUndo.length > MAX_HISTORY_SIZE
          ? rawUndo.slice(rawUndo.length - MAX_HISTORY_SIZE)
          : rawUndo;
      const nextBucket: SequenceHistoryBucket = {
        undoStack: nextUndo,
        redoStack: nextRedo,
      };
      const nextStacks = {
        ...curr.stacksBySequenceId,
        [seqId]: nextBucket,
      };

      if (curr.activeSequenceId === seqId) {
        return {
          stacksBySequenceId: nextStacks,
          undoStack: nextUndo,
          redoStack: nextRedo,
          canUndo: nextUndo.length > 0,
          canRedo: nextRedo.length > 0,
        };
      }
      return { stacksBySequenceId: nextStacks };
    });
  },

  clearHistory: (sequenceId) => {
    if (sequenceId === undefined) {
      set({
        stacksBySequenceId: {},
        undoStack: [],
        redoStack: [],
        canUndo: false,
        canRedo: false,
      });
      return;
    }

    set((state) => {
      const nextStacks = { ...state.stacksBySequenceId };
      delete nextStacks[sequenceId];
      if (state.activeSequenceId === sequenceId) {
        return {
          stacksBySequenceId: nextStacks,
          undoStack: [],
          redoStack: [],
          canUndo: false,
          canRedo: false,
        };
      }
      return { stacksBySequenceId: nextStacks };
    });
  },

  syncActiveSequenceHistory: (sequenceId) => {
    set((state) => {
      const bucket = state.stacksBySequenceId[sequenceId] ?? EMPTY_BUCKET;
      return {
        activeSequenceId: sequenceId,
        hasExplicitSync: true,
        undoStack: bucket.undoStack,
        redoStack: bucket.redoStack,
        canUndo: bucket.undoStack.length > 0,
        canRedo: bucket.redoStack.length > 0,
      };
    });
  },
}));

// Frozen / convenience selectors
export const useCanUndo = (): boolean =>
  useHistoryStore((state) => state.canUndo);

export const useCanRedo = (): boolean =>
  useHistoryStore((state) => state.canRedo);

export const useUndoStack = (): TimelineCommand[] =>
  useHistoryStore((state) => state.undoStack);

export const useRedoStack = (): TimelineCommand[] =>
  useHistoryStore((state) => state.redoStack);
