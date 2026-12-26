import type { AudioPlayer } from "./index.js";

export const buildTimestampParam = (seconds: number): string => {
  if (!Number.isFinite(seconds) || seconds < 0) {
    throw new RangeError("Timestamp seconds must be a non-negative finite number.");
  }
  const total = Math.floor(seconds);
  if (total === 0) return "0s";
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  return `${hours ? `${hours}h` : ""}${minutes ? `${minutes}m` : ""}${secs ? `${secs}s` : ""}`;
};

export const parseTimestampParam = (
  value: string | number | null | undefined,
  duration?: number,
): number | null => {
  if (value === null || value === undefined) return null;
  let seconds: number | null = null;

  if (typeof value === "number") {
    seconds = Number.isFinite(value) && value >= 0 ? value : null;
  } else {
    const trimmed = value.trim();
    if (!trimmed) return null;

    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      const parsed = Number(trimmed);
      seconds = Number.isFinite(parsed) ? parsed : null;
    } else if (/^\d+:\d{1,2}(?::\d{1,2})?$/.test(trimmed)) {
      const parts = trimmed.split(":").map(Number);
      if (parts.length === 2) {
        const [m, s] = parts;
        if (s < 60) seconds = m * 60 + s;
      } else {
        const [h, m, s] = parts;
        if (m < 60 && s < 60) seconds = h * 3600 + m * 60 + s;
      }
    } else {
      const match = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?$/i.exec(trimmed);
      if (match && (match[1] !== undefined || match[2] !== undefined || match[3] !== undefined)) {
        const h = match[1] ? Number(match[1]) : 0;
        const m = match[2] ? Number(match[2]) : 0;
        const s = match[3] ? Number(match[3]) : 0;
        const total = h * 3600 + m * 60 + s;
        seconds = Number.isFinite(total) ? total : null;
      }
    }
  }

  if (seconds === null) return null;
  if (duration !== undefined && Number.isFinite(duration) && duration >= 0) {
    return Math.min(seconds, duration);
  }
  return seconds;
};

export const seekWhenReady = (player: AudioPlayer, seconds: number): (() => void) => {
  if (!Number.isFinite(seconds)) return () => {};
  const target = Math.max(0, seconds);
  const initialSourceId = player.getState().currentSourceId;

  const isReady = () => {
    const state = player.getState();
    return Boolean(
      state.currentSource &&
      state.status !== "loading" &&
      state.status !== "error" &&
      (state.duration > 0 ||
        (state.media.readyState !== null && state.media.readyState >= 1) ||
        state.status === "ready" ||
        state.status === "playing" ||
        state.status === "paused"),
    );
  };

  if (isReady()) {
    player.seek(target);
    return () => {};
  }

  let done = false;
  let unsubscribe: (() => void) | undefined;
  let offSeeking: (() => void) | undefined;
  let offDestroy: (() => void) | undefined;

  const cancel = (): void => {
    if (done) return;
    done = true;
    unsubscribe?.();
    offSeeking?.();
    offDestroy?.();
  };

  offDestroy = player.on("destroy", cancel);
  offSeeking = player.on("seeking", cancel);
  unsubscribe = player.subscribe((state) => {
    if (done) return;
    if (initialSourceId !== null && state.currentSourceId !== initialSourceId) {
      cancel();
      return;
    }
    if (isReady()) {
      cancel();
      player.seek(target);
    }
  });

  return cancel;
};
