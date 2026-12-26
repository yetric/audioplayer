import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAudioPlayer } from "./index.js";
import { buildTimestampParam, parseTimestampParam, seekWhenReady } from "./timestamp.js";

class DeferredAudio extends EventTarget {
  static last: DeferredAudio;
  src = "";
  preload = "";
  duration = 0;
  currentTime = 0;
  playbackRate = 1;
  volume = 1;
  muted = false;
  readyState = 0;
  buffered = { length: 0 };
  constructor() { super(); DeferredAudio.last = this; }
  load() {}
  async play() { this.dispatchEvent(new Event("play")); }
  pause() { this.dispatchEvent(new Event("pause")); }
}

describe("timestamp helpers", () => {
  beforeEach(() => vi.stubGlobal("Audio", DeferredAudio));
  afterEach(() => vi.unstubAllGlobals());

  it("builds and round-trips timestamp params", () => {
    expect(buildTimestampParam(0)).toBe("0s");
    expect(buildTimestampParam(45)).toBe("45s");
    expect(buildTimestampParam(60)).toBe("1m");
    expect(buildTimestampParam(734)).toBe("12m14s");
    expect(buildTimestampParam(3600)).toBe("1h");
    expect(buildTimestampParam(3723.9)).toBe("1h2m3s");

    for (const s of [0, 5, 60, 734, 3600, 3723]) {
      expect(parseTimestampParam(buildTimestampParam(s))).toBe(s);
    }
  });

  it("rejects invalid build inputs", () => {
    expect(() => buildTimestampParam(-1)).toThrow(RangeError);
    expect(() => buildTimestampParam(Number.NaN)).toThrow(RangeError);
    expect(() => buildTimestampParam(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });

  it("parses numeric, colon, and unit-labeled timestamps and clamps to duration", () => {
    expect(parseTimestampParam("734")).toBe(734);
    expect(parseTimestampParam(734)).toBe(734);
    expect(parseTimestampParam("12:14")).toBe(734);
    expect(parseTimestampParam("1:02:03")).toBe(3723);
    expect(parseTimestampParam("12m14s")).toBe(734);
    expect(parseTimestampParam("1H2M3S")).toBe(3723);
    expect(parseTimestampParam("  45s  ")).toBe(45);
    expect(parseTimestampParam("734", 500)).toBe(500);
    expect(parseTimestampParam("12:14", 1000)).toBe(734);
  });

  it("returns null for invalid inputs", () => {
    for (const bad of [null, undefined, "", "   ", "-5", "abc", "12:60", "1:60:00", "1:2:3:4", "10x", Number.NaN, -1]) {
      expect(parseTimestampParam(bad as string)).toBeNull();
    }
  });

  it("seekWhenReady defers seek until metadata loads and cancels on source change", async () => {
    const player = createAudioPlayer();
    const cancel = seekWhenReady(player, 120);
    await player.load({ id: "ep1", src: "https://example.com/ep1.mp3" });
    expect(DeferredAudio.last.currentTime).toBe(0);

    DeferredAudio.last.duration = 300;
    DeferredAudio.last.readyState = 1;
    DeferredAudio.last.dispatchEvent(new Event("loadedmetadata"));
    expect(DeferredAudio.last.currentTime).toBe(120);
    cancel();

    // Immediate seek when already ready
    seekWhenReady(player, 42);
    expect(DeferredAudio.last.currentTime).toBe(42);

    // Cancels if source changes before ready
    await player.load({ id: "ep2", src: "https://example.com/ep2.mp3" });
    DeferredAudio.last.duration = 0;
    DeferredAudio.last.readyState = 0;
    seekWhenReady(player, 90);
    await player.load({ id: "ep3", src: "https://example.com/ep3.mp3" });
    DeferredAudio.last.duration = 200;
    DeferredAudio.last.readyState = 1;
    DeferredAudio.last.dispatchEvent(new Event("loadedmetadata"));
    expect(DeferredAudio.last.currentTime).toBe(0);

    player.destroy();
  });
});
