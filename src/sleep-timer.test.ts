import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAudioPlayer } from "./index.js";
import { attachAudioPlayerSleepTimer } from "./sleep-timer.js";

class FakeAudio extends EventTarget {
  static last: FakeAudio;
  src = "";
  preload = "";
  duration = 300;
  currentTime = 0;
  playbackRate = 1;
  volume = 1;
  muted = false;
  paused = true;
  buffered = { length: 0 };
  playCalls = 0;
  constructor() { super(); FakeAudio.last = this; }
  load() { this.dispatchEvent(new Event("loadedmetadata")); }
  async play() { this.playCalls++; this.paused = false; this.dispatchEvent(new Event("play")); }
  pause() { this.paused = true; this.dispatchEvent(new Event("pause")); }
}

const ep1 = { id: "ep1", src: "https://example.com/ep1.mp3" };
const ep2 = { id: "ep2", src: "https://example.com/ep2.mp3" };

describe("attachAudioPlayerSleepTimer", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("Audio", FakeAudio);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("counts down while playing, pauses countdown on pause, fades out, and restores volume", async () => {
    const player = createAudioPlayer();
    await player.play(ep1);
    player.setVolume(0.8);

    const events: string[] = [];
    const timer = attachAudioPlayerSleepTimer(player, { fadeOutSeconds: 10, tickMs: 1000 });
    timer.on("sleepstart", () => events.push("start"));
    timer.on("sleepend", () => events.push("end"));
    timer.on("sleepcancel", () => events.push("cancel"));

    timer.start({ minutes: 0.5 }); // 30s
    expect(timer.getState().active).toBe(true);
    expect(timer.getState().remainingSeconds).toBe(30);
    expect(events).toEqual(["start"]);

    vi.advanceTimersByTime(10_000);
    expect(timer.getState().remainingSeconds).toBe(20);
    expect(FakeAudio.last.volume).toBeCloseTo(0.8, 5);

    // Pause pauses countdown
    player.pause();
    expect(timer.getState().endsAt).toBeNull();
    vi.advanceTimersByTime(60_000);
    expect(timer.getState().remainingSeconds).toBe(20);

    // Resume and enter fade-out window (last 10s)
    await player.play();
    vi.advanceTimersByTime(15_000); // 5s remaining -> half of fadeOutSeconds
    expect(timer.getState().remainingSeconds).toBe(5);
    expect(FakeAudio.last.volume).toBeCloseTo(0.4, 2);

    // Reach deadline
    vi.advanceTimersByTime(5_000);
    expect(timer.getState().active).toBe(false);
    expect(player.getState().status).toBe("paused");
    expect(FakeAudio.last.volume).toBeCloseTo(0.8, 5);
    expect(events).toEqual(["start", "end"]);

    player.destroy();
  });

  it("extends timer and restores volume when extended outside fade window", async () => {
    const player = createAudioPlayer();
    await player.play(ep1);
    player.setVolume(0.6);

    const timer = attachAudioPlayerSleepTimer(player, { fadeOutSeconds: 10, tickMs: 1000 });
    timer.start({ minutes: 0.25 }); // 15s
    vi.advanceTimersByTime(10_000); // 5s left -> faded
    expect(FakeAudio.last.volume).toBeLessThan(0.6);

    timer.extend(1); // +60s -> 65s left
    expect(timer.getState().remainingSeconds).toBe(65);
    expect(FakeAudio.last.volume).toBeCloseTo(0.6, 5);

    timer.cancel();
    expect(timer.getState().active).toBe(false);
    player.destroy();
  });

  it("stops at end of source before queue auto-advance plays the next item", async () => {
    const player = createAudioPlayer();
    await player.setQueue([ep1, ep2], { startAtId: ep1.id, autoplay: true });
    expect(FakeAudio.last.playCalls).toBe(1);

    const ended = vi.fn();
    const timer = attachAudioPlayerSleepTimer(player);
    timer.on("sleepend", ended);
    timer.start({ atEndOfSource: true });
    expect(timer.getState()).toEqual({ active: true, endsAt: "end-of-source", remainingSeconds: null });

    // Episode 1 ends -> queue loads ep2, sleep timer stops before ep2 plays
    FakeAudio.last.dispatchEvent(new Event("ended"));
    await Promise.resolve();
    expect(FakeAudio.last.playCalls).toBe(1);
    expect(FakeAudio.last.paused).toBe(true);
    expect(timer.getState().active).toBe(false);
    expect(ended).toHaveBeenCalledTimes(1);

    player.destroy();
  });

  it("cancels and restores volume on source change, cancel, and destroy", async () => {
    const player = createAudioPlayer();
    await player.play(ep1);
    player.setVolume(0.7);

    const cancelled = vi.fn();
    const timer = attachAudioPlayerSleepTimer(player, { fadeOutSeconds: 10, tickMs: 1000 });
    timer.on("sleepcancel", cancelled);

    timer.start({ minutes: 0.1 }); // 6s -> immediately fading
    expect(FakeAudio.last.volume).toBeLessThan(0.7);

    await player.load(ep2);
    expect(timer.getState().active).toBe(false);
    expect(FakeAudio.last.volume).toBeCloseTo(0.7, 5);
    expect(cancelled).toHaveBeenCalledTimes(1);

    await player.play();
    timer.start({ minutes: 1 });
    player.destroy();
    expect(timer.getState().active).toBe(false);
  });

  it("rejects invalid options and arguments", () => {
    const player = createAudioPlayer();
    expect(() => attachAudioPlayerSleepTimer(player, { fadeOutSeconds: -1 })).toThrow(RangeError);
    expect(() => attachAudioPlayerSleepTimer(player, { tickMs: 0 })).toThrow(RangeError);
    const timer = attachAudioPlayerSleepTimer(player);
    expect(() => timer.start({ minutes: 0 })).toThrow(RangeError);
    timer.start({ minutes: 1 });
    expect(() => timer.extend(-5)).toThrow(RangeError);
    player.destroy();
  });
});
