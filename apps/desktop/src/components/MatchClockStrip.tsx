import React, { useSyncExternalStore } from 'react';
import { Camp } from '../types/xiangqi';
import { PlayerSeatBar } from './PlayerSeatBar';

export interface ClockIncrementEvent {
  deltaMs: number;
  seq: number;
}

export interface MatchClockStore {
  getMs: (camp: Camp) => number;
  getLastIncrement: (camp: Camp) => ClockIncrementEvent | null;
  setBoth: (redMs: number, blackMs: number) => void;
  setCampMs: (camp: Camp, ms: number) => void;
  addCampMs: (camp: Camp, deltaMs: number) => void;
  subscribe: (listener: () => void) => () => void;
}

/**
 * External store isolating 10Hz clock ticks inside the two leaf seat bars so
 * root `App` never re-renders 10 times per second while playing with a clock.
 */
export function createMatchClockStore(initialRedMs: number, initialBlackMs: number): MatchClockStore {
  let redMs = initialRedMs;
  let blackMs = initialBlackMs;
  let redInc: ClockIncrementEvent | null = null;
  let blackInc: ClockIncrementEvent | null = null;
  let incSeq = 0;
  const listeners = new Set<() => void>();

  const notify = () => {
    for (const fn of listeners) {
      fn();
    }
  };

  return {
    getMs: (camp) => (camp === 'red' ? redMs : blackMs),
    getLastIncrement: (camp) => (camp === 'red' ? redInc : blackInc),
    setBoth: (r, b) => {
      if (r === redMs && b === blackMs && redInc === null && blackInc === null) return;
      redMs = r;
      blackMs = b;
      redInc = null;
      blackInc = null;
      notify();
    },
    setCampMs: (camp, ms) => {
      if (camp === 'red') {
        if (ms === redMs) return;
        redMs = ms;
      } else {
        if (ms === blackMs) return;
        blackMs = ms;
      }
      notify();
    },
    addCampMs: (camp, deltaMs) => {
      if (deltaMs === 0) return;
      if (camp === 'red') {
        redMs = Math.max(0, redMs + deltaMs);
        if (deltaMs > 0) {
          incSeq += 1;
          redInc = { deltaMs, seq: incSeq };
        }
      } else {
        blackMs = Math.max(0, blackMs + deltaMs);
        if (deltaMs > 0) {
          incSeq += 1;
          blackInc = { deltaMs, seq: incSeq };
        }
      }
      notify();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export function useMatchClockMs(store: MatchClockStore, camp: Camp): number {
  return useSyncExternalStore(
    store.subscribe,
    () => store.getMs(camp),
    () => store.getMs(camp),
  );
}

export function useMatchClockIncrement(
  store: MatchClockStore,
  camp: Camp,
): ClockIncrementEvent | null {
  return useSyncExternalStore(
    store.subscribe,
    () => store.getLastIncrement(camp),
    () => store.getLastIncrement(camp),
  );
}

type SeatBarProps = React.ComponentProps<typeof PlayerSeatBar>;

export interface MatchClockSeatBarProps
  extends Omit<SeatBarProps, 'clockMs' | 'clockIncrementEvent'> {
  store: MatchClockStore;
  clockEnabled: boolean;
}

export const MatchClockSeatBar: React.FC<MatchClockSeatBarProps> = React.memo(
  ({ store, clockEnabled, camp, ...rest }) => {
    const ms = useMatchClockMs(store, camp);
    const inc = useMatchClockIncrement(store, camp);
    return (
      <PlayerSeatBar
        {...rest}
        camp={camp}
        clockMs={clockEnabled ? ms : null}
        clockIncrementEvent={clockEnabled ? inc : null}
      />
    );
  },
);
