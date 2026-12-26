import type { AudioPlayer, AudioPlayerState } from "./index.js";

export type SleepTimerEventName = "sleepstart" | "sleepend" | "sleepcancel";

export interface AudioPlayerSleepTimerState {
  active: boolean;
  endsAt: number | "end-of-source" | null;
  remainingSeconds: number | null;
}

export type SleepTimerStartOptions =
  | { minutes: number; atEndOfSource?: false }
  | { atEndOfSource: true; minutes?: undefined };

export interface AudioPlayerSleepTimerOptions {
  /** Fade volume down to 0 over the final N seconds, then restore after pausing. Defaults to 0 (no fade). */
  fadeOutSeconds?: number;
  /** When true (default), countdown pauses whenever playback is not playing. */
  countOnlyWhilePlaying?: boolean;
  /** Update interval in milliseconds for remainingSeconds and fade steps. Defaults to 250. */
  tickMs?: number;
}

export interface AudioPlayerSleepTimerController {
  getState(): AudioPlayerSleepTimerState;
  subscribe(listener: (state: AudioPlayerSleepTimerState) => void): () => void;
  on(event: SleepTimerEventName, listener: (state: AudioPlayerSleepTimerState) => void): () => void;
  start(options: SleepTimerStartOptions): void;
  extend(minutes: number): void;
  cancel(): void;
  destroy(): void;
}

const INACTIVE: AudioPlayerSleepTimerState = {
  active: false,
  endsAt: null,
  remainingSeconds: null,
};

export const attachAudioPlayerSleepTimer = (
  player: AudioPlayer,
  options: AudioPlayerSleepTimerOptions = {},
): AudioPlayerSleepTimerController => {
  const fadeOutSeconds = options.fadeOutSeconds ?? 0;
  const countOnlyWhilePlaying = options.countOnlyWhilePlaying ?? true;
  const tickMs = options.tickMs ?? 250;

  if (!Number.isFinite(fadeOutSeconds) || fadeOutSeconds < 0) {
    throw new RangeError("fadeOutSeconds must be a non-negative finite number.");
  }
  if (!Number.isFinite(tickMs) || tickMs <= 0) {
    throw new RangeError("tickMs must be a positive finite number.");
  }

  let destroyed = false;
  let playerDestroyed = false;
  let mode: "idle" | "countdown" | "end-of-source" = "idle";
  let remainingMs = 0;
  let lastTickAt: number | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let savedVolume: number | null = null;
  let trackedSourceId: string | null = null;
  let stopOnReadySourceId: string | null = null;
  let prevState: AudioPlayerState = player.getState();
  let state: AudioPlayerSleepTimerState = INACTIVE;

  const subscribers = new Set<(next: AudioPlayerSleepTimerState) => void>();
  const listeners: Record<SleepTimerEventName, Set<(next: AudioPlayerSleepTimerState) => void>> = {
    sleepstart: new Set(),
    sleepend: new Set(),
    sleepcancel: new Set(),
  };

  const clearScheduled = (): void => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    lastTickAt = null;
  };

  const restoreVolume = (): void => {
    if (savedVolume === null) return;
    const volume = savedVolume;
    savedVolume = null;
    if (!playerDestroyed) {
      player.setVolume(volume);
    }
  };

  const publish = (next: AudioPlayerSleepTimerState): void => {
    if (
      state.active === next.active &&
      state.endsAt === next.endsAt &&
      state.remainingSeconds === next.remainingSeconds
    ) {
      return;
    }
    state = next;
    for (const listener of subscribers) {
      if (destroyed || state !== next) break;
      listener(next);
    }
  };

  const emit = (event: SleepTimerEventName, snapshot: AudioPlayerSleepTimerState): void => {
    for (const listener of listeners[event]) {
      if (destroyed) break;
      listener(snapshot);
    }
  };

  const applyFade = (remSeconds: number): void => {
    if (fadeOutSeconds <= 0 || playerDestroyed) return;
    if (remSeconds <= fadeOutSeconds) {
      if (savedVolume === null) {
        savedVolume = player.getState().volume;
      }
      const ratio = Math.max(0, Math.min(1, remSeconds / fadeOutSeconds));
      player.setVolume(savedVolume * ratio);
    } else if (savedVolume !== null) {
      restoreVolume();
    }
  };

  const finish = (): void => {
    clearScheduled();
    mode = "idle";
    remainingMs = 0;
    trackedSourceId = null;
    stopOnReadySourceId = null;
    if (!playerDestroyed) {
      player.pause();
    }
    restoreVolume();
    publish(INACTIVE);
    emit("sleepend", state);
  };

  const cancelInternal = (shouldEmit: boolean): void => {
    if (mode === "idle") return;
    clearScheduled();
    mode = "idle";
    remainingMs = 0;
    trackedSourceId = null;
    stopOnReadySourceId = null;
    restoreVolume();
    publish(INACTIVE);
    if (shouldEmit) emit("sleepcancel", state);
  };

  const shouldCount = (): boolean =>
    !countOnlyWhilePlaying || player.getState().status === "playing";

  const scheduleTick = (): void => {
    clearScheduled();
    if (destroyed || mode !== "countdown") return;

    if (!shouldCount()) {
      publish({
        active: true,
        endsAt: null,
        remainingSeconds: Math.max(0, Math.ceil(remainingMs / 1000)),
      });
      return;
    }

    const now = Date.now();
    lastTickAt = now;
    const remSeconds = Math.max(0, remainingMs / 1000);
    applyFade(remSeconds);
    publish({
      active: true,
      endsAt: now + remainingMs,
      remainingSeconds: Math.ceil(remSeconds),
    });

    const delay = Math.min(tickMs, Math.max(0, remainingMs));
    timer = setTimeout(() => {
      timer = undefined;
      if (destroyed || mode !== "countdown") return;
      const elapsed = lastTickAt !== null ? Math.max(0, Date.now() - lastTickAt) : delay;
      remainingMs = Math.max(0, remainingMs - elapsed);
      if (remainingMs <= 0) {
        finish();
        return;
      }
      scheduleTick();
    }, delay);
  };

  const syncElapsed = (): void => {
    if (lastTickAt !== null) {
      const elapsed = Math.max(0, Date.now() - lastTickAt);
      remainingMs = Math.max(0, remainingMs - elapsed);
      lastTickAt = null;
    }
  };

  const unsubscribePlayer = player.subscribe((next) => {
    const previous = prevState;
    prevState = next;
    if (destroyed || mode === "idle") return;

    if (mode === "end-of-source") {
      if (stopOnReadySourceId && next.currentSourceId === stopOnReadySourceId) {
        if (next.status === "ready" || next.status === "playing") {
          finish();
        }
        return;
      }

      if (next.status === "ended") {
        finish();
        return;
      }

      if (next.currentSourceId !== trackedSourceId) {
        const expectedNextIndex =
          previous.queue.items.length > 0 && previous.queue.position.currentIndex >= 0
            ? previous.queue.position.currentIndex + 1
            : -1;
        const expectedNextId =
          expectedNextIndex >= 0 ? (previous.queue.items[expectedNextIndex]?.id ?? null) : null;
        const isQueueAdvance =
          previous.status === "playing" &&
          next.status === "loading" &&
          next.currentSourceId !== null &&
          (next.currentSourceId === expectedNextId ||
            (previous.queue.position.repeatMode === "all" &&
              previous.queue.position.currentIndex === previous.queue.items.length - 1 &&
              next.currentSourceId === previous.queue.items[0]?.id));

        if (isQueueAdvance) {
          stopOnReadySourceId = next.currentSourceId;
        } else {
          cancelInternal(true);
        }
        return;
      }

      if (
        previous.queue.position.repeatMode === "one" &&
        previous.status === "playing" &&
        next.status === "loading"
      ) {
        stopOnReadySourceId = next.currentSourceId;
      }
      return;
    }

    // Countdown mode
    if (next.currentSourceId !== trackedSourceId) {
      cancelInternal(true);
      return;
    }

    if (next.status === "ended") {
      finish();
      return;
    }

    if (countOnlyWhilePlaying) {
      const wasPlaying = previous.status === "playing";
      const isPlaying = next.status === "playing";
      if (wasPlaying && !isPlaying) {
        syncElapsed();
        clearScheduled();
        if (remainingMs <= 0) {
          finish();
        } else {
          publish({
            active: true,
            endsAt: null,
            remainingSeconds: Math.ceil(remainingMs / 1000),
          });
        }
      } else if (!wasPlaying && isPlaying) {
        scheduleTick();
      }
    }
  });

  const destroy = (): void => {
    if (destroyed) return;
    destroyed = true;
    clearScheduled();
    mode = "idle";
    remainingMs = 0;
    trackedSourceId = null;
    stopOnReadySourceId = null;
    restoreVolume();
    unsubscribePlayer();
    offDestroy();
    state = INACTIVE;
    subscribers.clear();
    listeners.sleepstart.clear();
    listeners.sleepend.clear();
    listeners.sleepcancel.clear();
  };

  const offDestroy = player.on("destroy", () => {
    playerDestroyed = true;
    destroy();
  });

  return {
    getState: () => state,

    subscribe(listener) {
      if (destroyed) return () => {};
      subscribers.add(listener);
      listener(state);
      return () => {
        subscribers.delete(listener);
      };
    },

    on(event, listener) {
      if (destroyed) return () => {};
      listeners[event].add(listener);
      return () => {
        listeners[event].delete(listener);
      };
    },

    start(startOptions) {
      if (destroyed) return;
      clearScheduled();
      restoreVolume();
      stopOnReadySourceId = null;
      trackedSourceId = player.getState().currentSourceId;

      if (startOptions.atEndOfSource) {
        mode = "end-of-source";
        remainingMs = 0;
        publish({ active: true, endsAt: "end-of-source", remainingSeconds: null });
        emit("sleepstart", state);
        return;
      }

      const minutes = startOptions.minutes;
      if (!Number.isFinite(minutes) || minutes <= 0) {
        throw new RangeError("Sleep timer minutes must be a positive finite number.");
      }
      mode = "countdown";
      remainingMs = minutes * 60 * 1000;
      scheduleTick();
      emit("sleepstart", state);
    },

    extend(minutes) {
      if (destroyed || mode !== "countdown") return;
      if (!Number.isFinite(minutes) || minutes <= 0) {
        throw new RangeError("Extension minutes must be a positive finite number.");
      }
      syncElapsed();
      remainingMs += minutes * 60 * 1000;
      scheduleTick();
    },

    cancel() {
      if (destroyed) return;
      cancelInternal(true);
    },

    destroy,
  };
};
