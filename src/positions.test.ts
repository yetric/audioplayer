import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAudioPlayer } from "./index.js";
import {
  attachAudioPlayerPositions,
  createLocalStoragePositionsAdapter,
  type PositionsStorageAdapter,
  type StoredPositionsData,
} from "./positions.js";

class FakeAudio extends EventTarget {
  static last: FakeAudio;
  src = "";
  preload = "";
  duration = 100;
  currentTime = 0;
  playbackRate = 1;
  volume = 1;
  muted = false;
  buffered = { length: 0 };
  constructor() { super(); FakeAudio.last = this; }
  load() { this.dispatchEvent(new Event("loadedmetadata")); }
  async play() { this.dispatchEvent(new Event("play")); }
  pause() { this.dispatchEvent(new Event("pause")); }
}

const createMemoryAdapter = (initial: StoredPositionsData | null = null): PositionsStorageAdapter & { data: StoredPositionsData | null } => ({
  data: initial,
  load() { return this.data ? JSON.parse(JSON.stringify(this.data)) : null; },
  save(next) { this.data = JSON.parse(JSON.stringify(next)); },
  clear() { this.data = null; },
});

const ep1 = { id: "ep1", src: "https://example.com/1.mp3", album: "show-a" };
const ep2 = { id: "ep2", src: "https://example.com/2.mp3", album: "show-a" };
const ep3 = { id: "ep3", src: "https://example.com/3.mp3", album: "show-b" };

describe("attachAudioPlayerPositions", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-26T12:00:00Z"));
    vi.stubGlobal("Audio", FakeAudio);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("stores and restores positions per source across player instances", async () => {
    const adapter = createMemoryAdapter();
    const player1 = createAudioPlayer();
    const store1 = attachAudioPlayerPositions(player1, { adapter, saveIntervalMs: 0 });

    await player1.play(ep1);
    FakeAudio.last.currentTime = 35;
    FakeAudio.last.dispatchEvent(new Event("timeupdate"));
    player1.pause();

    vi.advanceTimersByTime(1000);
    await player1.play(ep3);
    FakeAudio.last.currentTime = 60;
    FakeAudio.last.dispatchEvent(new Event("timeupdate"));
    player1.pause();
    player1.destroy();

    // New player instance restores any source, not only the last one
    const player2 = createAudioPlayer();
    const store2 = attachAudioPlayerPositions(player2, { adapter });
    expect(store2.getPosition("ep1")?.currentTime).toBe(35);
    expect(store2.getPosition("ep3")?.currentTime).toBe(60);
    expect(store2.list().map((p) => p.sourceId)).toEqual(["ep3", "ep1"]);

    await player2.load(ep1);
    expect(FakeAudio.last.currentTime).toBe(35);

    await player2.load(ep3);
    expect(FakeAudio.last.currentTime).toBe(60);

    store2.clear("ep1");
    expect(store2.getPosition("ep1")).toBeNull();
    player2.destroy();
  });

  it("fires played once when crossing threshold or seeking past it, and handles unknown duration", async () => {
    const adapter = createMemoryAdapter();
    const player = createAudioPlayer();
    const store = attachAudioPlayerPositions(player, { adapter, playedThreshold: 0.95 });
    const played = vi.fn();
    store.on("played", played);

    await player.play(ep1);
    // Unknown duration: should not falsely mark played
    FakeAudio.last.duration = 0;
    FakeAudio.last.currentTime = 50;
    FakeAudio.last.dispatchEvent(new Event("timeupdate"));
    expect(store.isPlayed("ep1")).toBe(false);
    expect(played).not.toHaveBeenCalled();

    // Known duration: seeking past 95% fires played once
    FakeAudio.last.duration = 100;
    player.seek(96);
    FakeAudio.last.dispatchEvent(new Event("seeked"));
    expect(store.isPlayed("ep1")).toBe(true);
    expect(played).toHaveBeenCalledTimes(1);
    expect(played).toHaveBeenCalledWith({
      sourceId: "ep1",
      currentTime: 96,
      duration: 100,
      played: true,
    });

    // Further updates do not re-fire played
    FakeAudio.last.currentTime = 99;
    FakeAudio.last.dispatchEvent(new Event("timeupdate"));
    FakeAudio.last.dispatchEvent(new Event("ended"));
    expect(played).toHaveBeenCalledTimes(1);

    player.destroy();
  });

  it("remembers rate per group without leaking between groups", async () => {
    const adapter = createMemoryAdapter();
    const player = createAudioPlayer();
    const store = attachAudioPlayerPositions(player, {
      adapter,
      getRateKey: (source) => source.album ?? source.id,
      defaultRate: 1,
    });

    await player.load(ep1);
    player.setRate(1.5);
    FakeAudio.last.dispatchEvent(new Event("ratechange"));
    expect(store.getRate("show-a")).toBe(1.5);

    // Another episode in the same show inherits 1.5x
    await player.load(ep2);
    expect(player.getState().rate).toBe(1.5);

    // Episode in a different show resets to default 1x and does not store 1x as user override
    await player.load(ep3);
    expect(player.getState().rate).toBe(1);
    FakeAudio.last.dispatchEvent(new Event("ratechange"));
    expect(store.getRate("show-b")).toBeNull();

    // Returning to show-a restores 1.5x
    await player.load(ep1);
    expect(player.getState().rate).toBe(1.5);

    player.destroy();
  });

  it("enforces maxEntries cap and maxAgeMs expiry", async () => {
    const now = Date.now();
    const adapter = createMemoryAdapter({
      version: 1,
      positions: {
        expired: { sourceId: "expired", currentTime: 10, duration: 100, played: false, updatedAt: now - 10_000 },
        older: { sourceId: "older", currentTime: 20, duration: 100, played: false, updatedAt: now - 2000 },
        newer: { sourceId: "newer", currentTime: 30, duration: 100, played: false, updatedAt: now - 1000 },
      },
      rates: {},
    });

    const player = createAudioPlayer();
    const store = attachAudioPlayerPositions(player, {
      adapter,
      maxEntries: 2,
      maxAgeMs: 5000,
    });

    expect(store.getPosition("expired")).toBeNull();
    expect(store.list().map((p) => p.sourceId)).toEqual(["newer", "older"]);

    // Adding a 3rd entry evicts "older"
    vi.advanceTimersByTime(1000);
    await player.play(ep1);
    FakeAudio.last.currentTime = 40;
    player.pause();
    expect(store.list().map((p) => p.sourceId)).toEqual(["ep1", "newer"]);
    expect(store.getPosition("older")).toBeNull();

    player.destroy();
  });

  it("tolerates unavailable or throwing storage without breaking playback", async () => {
    vi.stubGlobal("localStorage", {
      getItem() { throw new Error("SecurityError"); },
      setItem() { throw new Error("QuotaExceededError"); },
      removeItem() { throw new Error("SecurityError"); },
    });

    const player = createAudioPlayer();
    const store = attachAudioPlayerPositions(player, {
      adapter: createLocalStoragePositionsAdapter("test-key"),
    });

    await player.play(ep1);
    FakeAudio.last.currentTime = 25;
    player.pause();
    expect(store.getPosition("ep1")?.currentTime).toBe(25);
    expect(player.getState().error).toBeNull();
    player.destroy();
  });
});
