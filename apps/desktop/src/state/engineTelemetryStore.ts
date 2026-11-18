import { useSyncExternalStore } from 'react';

export type EngineSlotKey = 'primary' | 'secondary';

export interface EngineStreamTelemetrySnapshot {
  depth: number;
  selDepth: number;
  nodes: number;
  nps: number;
  hashfull: number;
  elapsedMs: number;
}

const EMPTY_TELEMETRY: EngineStreamTelemetrySnapshot = Object.freeze({
  depth: 0,
  selDepth: 0,
  nodes: 0,
  nps: 0,
  hashfull: 0,
  elapsedMs: 0,
});

const snapshots: Record<EngineSlotKey, EngineStreamTelemetrySnapshot> = {
  primary: EMPTY_TELEMETRY,
  secondary: EMPTY_TELEMETRY,
};

const listeners: Record<EngineSlotKey, Set<() => void>> = {
  primary: new Set(),
  secondary: new Set(),
};

function notify(slot: EngineSlotKey): void {
  for (const listener of listeners[slot]) {
    listener();
  }
}

export function publishEngineTelemetry(
  slot: EngineSlotKey,
  next: Partial<EngineStreamTelemetrySnapshot>,
): void {
  const prev = snapshots[slot];
  const merged: EngineStreamTelemetrySnapshot = {
    depth: next.depth ?? prev.depth,
    selDepth: next.selDepth ?? prev.selDepth,
    nodes: next.nodes ?? prev.nodes,
    nps: next.nps ?? prev.nps,
    hashfull: next.hashfull ?? prev.hashfull,
    elapsedMs: next.elapsedMs ?? prev.elapsedMs,
  };
  if (
    merged.depth === prev.depth &&
    merged.selDepth === prev.selDepth &&
    merged.nodes === prev.nodes &&
    merged.nps === prev.nps &&
    merged.hashfull === prev.hashfull &&
    merged.elapsedMs === prev.elapsedMs
  ) {
    return;
  }
  snapshots[slot] = Object.freeze(merged);
  notify(slot);
}

export function patchEngineElapsed(slot: EngineSlotKey, elapsedMs: number): void {
  const prev = snapshots[slot];
  if (prev.elapsedMs === elapsedMs) return;
  snapshots[slot] = Object.freeze({ ...prev, elapsedMs });
  notify(slot);
}

export function resetEngineTelemetry(slot: EngineSlotKey): void {
  if (snapshots[slot] === EMPTY_TELEMETRY) return;
  snapshots[slot] = EMPTY_TELEMETRY;
  notify(slot);
}

export function getEngineTelemetrySnapshot(
  slot: EngineSlotKey = 'primary',
): EngineStreamTelemetrySnapshot {
  return snapshots[slot];
}

export function useEngineTelemetry(
  slot: EngineSlotKey = 'primary',
): EngineStreamTelemetrySnapshot {
  return useSyncExternalStore(
    (onStoreChange) => {
      listeners[slot].add(onStoreChange);
      return () => {
        listeners[slot].delete(onStoreChange);
      };
    },
    () => snapshots[slot],
    () => EMPTY_TELEMETRY,
  );
}
