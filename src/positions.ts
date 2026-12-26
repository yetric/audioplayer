import type { AudioPlayer, AudioSource } from "./index.js";

export interface StoredSourcePosition {
  readonly sourceId: string;
  readonly currentTime: number;
  readonly duration: number;
  readonly played: boolean;
  readonly updatedAt: number;
}

export interface StoredRateEntry {
  readonly rate: number;
  readonly updatedAt: number;
}

export interface StoredPositionsData {
  version: 1;
  positions: Record<string, StoredSourcePosition>;
  rates: Record<string, StoredRateEntry>;
}

export interface PositionsStorageAdapter {
  load(): StoredPositionsData | null;
  save(data: StoredPositionsData): void;
  clear?(): void;
}

export interface PlayedEventPayload {
  sourceId: string;
  currentTime: number;
  duration: number;
  played: true;
}

export interface AudioPlayerPositionsOptions {
  adapter?: PositionsStorageAdapter;
  storageKey?: string;
  /** Hard cap on stored position entries (and rate entries). Defaults to 200. */
  maxEntries?: number;
  /** Maximum age of stored entries in milliseconds. Defaults to 90 days. */
  maxAgeMs?: number;
  /** Fraction of duration (0..1] at which a source is marked played. Defaults to 0.95. */
  playedThreshold?: number;
  /** Minimum interval in milliseconds between storage writes during timeupdate. Defaults to 5000. */
  saveIntervalMs?: number;
  /** Whether to automatically restore saved non-played positions on load. Defaults to true. */
  autoRestorePosition?: boolean;
  /** Resolves the rate-memory key for a source (e.g. show/podcast ID). Defaults to source.id. */
  getRateKey?: (source: AudioSource) => string | null | undefined;
  /** Default rate applied when switching to a group with no stored rate. Defaults to 1. */
  defaultRate?: number;
}

export interface AudioPlayerPositionsController {
  getPosition(sourceId: string): StoredSourcePosition | null;
  list(): StoredSourcePosition[];
  isPlayed(sourceId: string): boolean;
  clear(sourceId?: string): void;
  getRate(key: string): number | null;
  clearRate(key?: string): void;
  subscribe(listener: () => void): () => void;
  on(event: "played", listener: (payload: PlayedEventPayload) => void): () => void;
  destroy(): void;
}

const DEFAULT_STORAGE_KEY = "yetric.audioplayer.positions.v1";
const DEFAULT_MAX_ENTRIES = 200;
const DEFAULT_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;
const DEFAULT_PLAYED_THRESHOLD = 0.95;
const DEFAULT_SAVE_INTERVAL_MS = 5000;

export const createLocalStoragePositionsAdapter = (
  storageKey = DEFAULT_STORAGE_KEY,
): PositionsStorageAdapter => ({
  load() {
    try {
      if (typeof localStorage === "undefined") return null;
      const raw = localStorage.getItem(storageKey);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<StoredPositionsData>;
      if (!parsed || parsed.version !== 1) return null;
      return {
        version: 1,
        positions: parsed.positions && typeof parsed.positions === "object" ? parsed.positions : {},
        rates: parsed.rates && typeof parsed.rates === "object" ? parsed.rates : {},
      };
    } catch {
      return null;
    }
  },
  save(data) {
    try {
      if (typeof localStorage === "undefined") return;
      localStorage.setItem(storageKey, JSON.stringify(data));
    } catch {
      // Ignore storage quota or security errors
    }
  },
  clear() {
    try {
      if (typeof localStorage === "undefined") return;
      localStorage.removeItem(storageKey);
    } catch {
      // Ignore storage errors
    }
  },
});

const pruneRecord = <T extends { updatedAt: number }>(
  record: Record<string, T>,
  maxEntries: number,
  maxAgeMs: number,
  now: number,
): Record<string, T> => {
  const entries = Object.entries(record).filter(
    ([, value]) =>
      value &&
      typeof value.updatedAt === "number" &&
      Number.isFinite(value.updatedAt) &&
      now - value.updatedAt <= maxAgeMs,
  );
  entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
  const kept = entries.slice(0, maxEntries);
  const result: Record<string, T> = {};
  for (const [key, value] of kept) result[key] = value;
  return result;
};

export const attachAudioPlayerPositions = (
  player: AudioPlayer,
  options: AudioPlayerPositionsOptions = {},
): AudioPlayerPositionsController => {
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const maxAgeMs = options.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
  const playedThreshold = options.playedThreshold ?? DEFAULT_PLAYED_THRESHOLD;
  const saveIntervalMs = options.saveIntervalMs ?? DEFAULT_SAVE_INTERVAL_MS;
  const autoRestorePosition = options.autoRestorePosition ?? true;
  const getRateKey = options.getRateKey ?? ((source: AudioSource) => source.id);
  const defaultRate = options.defaultRate ?? 1;

  if (!Number.isInteger(maxEntries) || maxEntries <= 0) {
    throw new RangeError("maxEntries must be a positive integer.");
  }
  if (!Number.isFinite(maxAgeMs) || maxAgeMs <= 0) {
    throw new RangeError("maxAgeMs must be a positive finite number.");
  }
  if (!Number.isFinite(playedThreshold) || playedThreshold <= 0 || playedThreshold > 1) {
    throw new RangeError("playedThreshold must be in (0, 1].");
  }
  if (!Number.isFinite(saveIntervalMs) || saveIntervalMs < 0) {
    throw new RangeError("saveIntervalMs must be a non-negative finite number.");
  }
  if (!Number.isFinite(defaultRate) || defaultRate <= 0) {
    throw new RangeError("defaultRate must be a positive finite number.");
  }

  const adapter = options.adapter ?? createLocalStoragePositionsAdapter(options.storageKey);
  const now = Date.now();
  let loaded: StoredPositionsData | null = null;
  try {
    loaded = adapter.load();
  } catch {
    loaded = null;
  }

  let positions: Record<string, StoredSourcePosition> = loaded
    ? pruneRecord(loaded.positions ?? {}, maxEntries, maxAgeMs, now)
    : {};
  let rates: Record<string, StoredRateEntry> = loaded
    ? pruneRecord(loaded.rates ?? {}, maxEntries, maxAgeMs, now)
    : {};

  let destroyed = false;
  let lastSavedAt = 0;
  let lastSourceId: string | null = null;
  let restoredPositionForSourceId: string | null = null;
  let restoringRate = false;
  let pendingAppliedRate: number | null = null;

  const subscribers = new Set<() => void>();
  const playedListeners = new Set<(payload: PlayedEventPayload) => void>();

  const notify = (): void => {
    for (const listener of subscribers) {
      if (destroyed) break;
      listener();
    }
  };

  const emitPlayed = (payload: PlayedEventPayload): void => {
    for (const listener of playedListeners) {
      if (destroyed) break;
      listener(payload);
    }
  };

  const persist = (): void => {
    const ts = Date.now();
    positions = pruneRecord(positions, maxEntries, maxAgeMs, ts);
    rates = pruneRecord(rates, maxEntries, maxAgeMs, ts);
    lastSavedAt = ts;
    try {
      adapter.save({ version: 1, positions, rates });
    } catch {
      // Ignore storage errors
    }
  };

  const recordPosition = (
    sourceId: string,
    currentTime: number,
    duration: number,
    forceEnded: boolean,
    flush: boolean,
  ): void => {
    const ts = Date.now();
    const existing = positions[sourceId];
    const safeTime = Number.isFinite(currentTime) && currentTime >= 0 ? currentTime : 0;
    const safeDuration = Number.isFinite(duration) && duration > 0 ? duration : (existing?.duration ?? 0);
    const crossedThreshold =
      forceEnded || (safeDuration > 0 && safeTime / safeDuration >= playedThreshold);
    const wasPlayed = existing?.played === true;
    const played = wasPlayed || crossedThreshold;

    const nextEntry: StoredSourcePosition = {
      sourceId,
      currentTime: safeTime,
      duration: safeDuration,
      played,
      updatedAt: ts,
    };

    const changed =
      !existing ||
      existing.currentTime !== nextEntry.currentTime ||
      existing.duration !== nextEntry.duration ||
      existing.played !== nextEntry.played;

    positions[sourceId] = nextEntry;

    if (flush || (!wasPlayed && played) || ts - lastSavedAt >= saveIntervalMs) {
      persist();
    }

    if (changed) notify();
    if (!wasPlayed && played) {
      emitPlayed({ sourceId, currentTime: safeTime, duration: safeDuration, played: true });
    }
  };

  const applyRateForSource = (source: AudioSource): void => {
    const key = getRateKey(source);
    const entry = key ? rates[key] : undefined;
    const targetRate = entry && Date.now() - entry.updatedAt <= maxAgeMs ? entry.rate : defaultRate;
    if (player.getState().rate === targetRate) return;
    restoringRate = true;
    pendingAppliedRate = targetRate;
    try {
      player.setRate(targetRate);
    } finally {
      restoringRate = false;
    }
  };

  const maybeRestorePosition = (sourceId: string): void => {
    if (!autoRestorePosition || restoredPositionForSourceId === sourceId) return;
    const state = player.getState();
    if (state.currentSourceId !== sourceId || state.status === "loading" || state.status === "error") {
      return;
    }
    restoredPositionForSourceId = sourceId;
    const saved = positions[sourceId];
    if (
      saved &&
      !saved.played &&
      saved.currentTime > 0 &&
      Date.now() - saved.updatedAt <= maxAgeMs &&
      state.currentTime === 0
    ) {
      player.seek(saved.currentTime);
    }
  };

  const unsubscribePlayer = player.subscribe((state) => {
    if (destroyed) return;
    const source = state.currentSource;
    const sourceId = source?.id ?? null;

    if (sourceId !== lastSourceId) {
      lastSourceId = sourceId;
      restoredPositionForSourceId = null;
      if (source) {
        applyRateForSource(source);
        maybeRestorePosition(source.id);
      }
      return;
    }

    if (source) {
      maybeRestorePosition(source.id);
    }
  });

  const offTimeupdate = player.on("timeupdate", ({ currentTime, duration, state }) => {
    if (destroyed || !state.currentSourceId) return;
    if (state.status === "loading") return;
    recordPosition(state.currentSourceId, currentTime, duration, false, false);
  });

  const offPause = player.on("pause", ({ state }) => {
    if (destroyed || !state.currentSourceId) return;
    recordPosition(state.currentSourceId, state.currentTime, state.duration, false, true);
  });

  const offSeeked = player.on("seeked", ({ currentTime, state }) => {
    if (destroyed || !state.currentSourceId) return;
    recordPosition(state.currentSourceId, currentTime, state.duration, false, true);
  });

  const offEnded = player.on("ended", ({ state }) => {
    if (destroyed || !state.currentSourceId) return;
    recordPosition(state.currentSourceId, state.currentTime, state.duration, true, true);
  });

  const offRatechange = player.on("ratechange", ({ rate, state }) => {
    if (destroyed || restoringRate || !state.currentSource) return;
    if (pendingAppliedRate !== null && rate === pendingAppliedRate) {
      pendingAppliedRate = null;
      return;
    }
    pendingAppliedRate = null;
    const key = getRateKey(state.currentSource);
    if (!key) return;
    rates[key] = { rate, updatedAt: Date.now() };
    persist();
    notify();
  });

  const handleBeforeUnload = (): void => {
    if (destroyed) return;
    const state = player.getState();
    if (state.currentSourceId && state.status !== "loading") {
      recordPosition(state.currentSourceId, state.currentTime, state.duration, false, true);
    }
  };
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("beforeunload", handleBeforeUnload);
  }

  const destroy = (): void => {
    if (destroyed) return;
    destroyed = true;
    unsubscribePlayer();
    offTimeupdate();
    offPause();
    offSeeked();
    offEnded();
    offRatechange();
    offDestroy();
    if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
      window.removeEventListener("beforeunload", handleBeforeUnload);
    }
    subscribers.clear();
    playedListeners.clear();
  };

  const offDestroy = player.on("destroy", destroy);

  return {
    getPosition(sourceId) {
      const entry = positions[sourceId];
      if (!entry) return null;
      if (Date.now() - entry.updatedAt > maxAgeMs) {
        delete positions[sourceId];
        return null;
      }
      return entry;
    },

    list() {
      const ts = Date.now();
      return Object.values(positions)
        .filter((entry) => ts - entry.updatedAt <= maxAgeMs)
        .sort((a, b) => b.updatedAt - a.updatedAt);
    },

    isPlayed(sourceId) {
      return this.getPosition(sourceId)?.played === true;
    },

    clear(sourceId) {
      if (destroyed) return;
      if (sourceId === undefined) {
        positions = {};
      } else {
        if (!(sourceId in positions)) return;
        delete positions[sourceId];
      }
      persist();
      notify();
    },

    getRate(key) {
      const entry = rates[key];
      if (!entry) return null;
      if (Date.now() - entry.updatedAt > maxAgeMs) {
        delete rates[key];
        return null;
      }
      return entry.rate;
    },

    clearRate(key) {
      if (destroyed) return;
      if (key === undefined) {
        rates = {};
      } else {
        if (!(key in rates)) return;
        delete rates[key];
      }
      persist();
      notify();
    },

    subscribe(listener) {
      if (destroyed) return () => {};
      subscribers.add(listener);
      return () => {
        subscribers.delete(listener);
      };
    },

    on(event, listener) {
      if (destroyed || event !== "played") return () => {};
      playedListeners.add(listener);
      return () => {
        playedListeners.delete(listener);
      };
    },

    destroy,
  };
};
