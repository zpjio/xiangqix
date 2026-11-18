import React, { useSyncExternalStore } from 'react';
import { Camp } from '../types/xiangqi';
import { PlayerSeatBar } from './PlayerSeatBar';

export interface MatchClockStore {
  getMs: (camp: Camp) => number;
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
  const listeners = new Set<() => void>();

  const notify = () => {
    for (const fn of listeners) {
      fn();
    }
  };

  return {
    getMs: (camp) => (camp === 'red' ? redMs : blackMs),
    setBoth: (r, b) => {
      if (r === redMs && b === blackMs) return;
      redMs = r;
      blackMs = b;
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
      } else {
        blackMs = Math.max(0, blackMs + deltaMs);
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

type SeatBarProps = React.ComponentProps<typeof PlayerSeatBar>;

export interface MatchClockSeatBarProps extends Omit<SeatBarProps, 'clockMs'> {
  store: MatchClockStore;
  clockEnabled: boolean;
}

export const MatchClockSeatBar: React.FC<MatchClockSeatBarProps> = React.memo(
  ({ store, clockEnabled, camp, ...rest }) => {
    const ms = useMatchClockMs(store, camp);
    return <PlayerSeatBar {...rest} camp={camp} clockMs={clockEnabled ? ms : null} />;
  },
);
