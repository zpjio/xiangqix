import { useCallback, useRef, useState } from 'react';

export type EngineTaskKind =
  | 'idle'
  | 'live-stream'
  | 'bot-thinking'
  | 'hint'
  | 'game-review';

export type EngineSchedulerState = {
  activeTask: EngineTaskKind;
  gen: number;
  resumeStreamAfterTask: boolean;
};

/**
 * Coordinates mutually-exclusive primary-engine tasks (Live MultiPV, Bot Move,
 * Hint, Whole-Game Review) using monotonic generations for cancellation safety.
 */
export function useEngineScheduler() {
  const [taskState, setTaskState] = useState<EngineSchedulerState>({
    activeTask: 'idle',
    gen: 0,
    resumeStreamAfterTask: false,
  });
  const stateRef = useRef<EngineSchedulerState>(taskState);

  const commit = useCallback((next: EngineSchedulerState) => {
    stateRef.current = next;
    setTaskState(next);
  }, []);

  const beginTask = useCallback(
    (kind: Exclude<EngineTaskKind, 'idle'>, opts?: { resumeStream?: boolean }): number => {
      const nextGen = stateRef.current.gen + 1;
      const prevWasStream = stateRef.current.activeTask === 'live-stream';
      commit({
        activeTask: kind,
        gen: nextGen,
        resumeStreamAfterTask:
          opts?.resumeStream ??
          (kind === 'hint' ? prevWasStream : false),
      });
      return nextGen;
    },
    [commit],
  );

  const finishTask = useCallback(
    (gen: number): { wasCurrent: boolean; shouldResumeStream: boolean } => {
      if (stateRef.current.gen !== gen) {
        return { wasCurrent: false, shouldResumeStream: false };
      }
      const shouldResumeStream = stateRef.current.resumeStreamAfterTask;
      commit({
        activeTask: 'idle',
        gen,
        resumeStreamAfterTask: false,
      });
      return { wasCurrent: true, shouldResumeStream };
    },
    [commit],
  );

  const cancelAll = useCallback((): number => {
    const nextGen = stateRef.current.gen + 1;
    commit({
      activeTask: 'idle',
      gen: nextGen,
      resumeStreamAfterTask: false,
    });
    return nextGen;
  }, [commit]);

  const isCurrentGen = useCallback((gen: number) => stateRef.current.gen === gen, []);

  return {
    taskState,
    taskRef: stateRef,
    beginTask,
    finishTask,
    cancelAll,
    isCurrentGen,
  };
}
