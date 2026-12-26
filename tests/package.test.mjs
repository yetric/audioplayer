import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import * as esm from "@yetric/audioplayer";
import { createAudioPlayer, createLocalStoragePersistenceAdapter, attachAudioPlayerCues } from "@yetric/audioplayer";
import { AudioPlayerProvider, useAudioPlayerProgress, useAudioPlayerState, useAudioPlayerCues } from "@yetric/audioplayer/react";

test("ESM and CommonJS exports load without browser globals", async () => {
  assert.equal(typeof globalThis.Audio, "undefined");
  const require = createRequire(import.meta.url);
  for (const create of [createAudioPlayer, require("@yetric/audioplayer").createAudioPlayer]) {
    const player = create();
    assert.equal(player.getState().status, "idle");
    assert.deepEqual(player.getState().media, { readyState: null, buffering: false, seeking: false });
    await player.load({ id: "server", src: "https://example.com/audio.wav" });
    assert.equal(player.getState().error.code, "UNSUPPORTED_ENVIRONMENT");
    const destinations = player.destinations();
    assert.equal(destinations.getState().remote.picker, null);
    assert.equal(destinations.getState().output.canSelect, false);
    assert.equal((await destinations.promptRemote()).status, "unsupported");
    assert.equal((await destinations.setOutput("")).status, "unsupported");
    player.destroy();
    assert.equal((await destinations.selectOutput()).status, "destroyed");
  }
  assert.equal(typeof require("@yetric/audioplayer/react").AudioPlayerProvider, "function");
});

test("React provider and hooks render on a server without browser storage", () => {
  const player = createAudioPlayer();
  const cues = attachAudioPlayerCues(player, { getCues: () => [] });
  const Screen = () => createElement("p", null,
    `${useAudioPlayerState((state) => state.status)}:${useAudioPlayerProgress().currentTime}:${useAudioPlayerCues(cues).activeCues.length}`);
  const html = renderToString(createElement(AudioPlayerProvider, {
    persistence: { adapter: createLocalStoragePersistenceAdapter("ssr-test") },
    mediaSession: true,
  }, createElement(Screen)));
  assert.equal(html, "<p>idle:0:0</p>");
  player.destroy();
});

test("chapter conversion and cue controllers load from ESM and CommonJS", () => {
  const require = createRequire(import.meta.url);
  for (const api of [esm, require("@yetric/audioplayer")]) {
    const chapters = api.createPodcastChapterCues({ version: "1.2.0", chapters: [{ startTime: 0 }] }, { sourceId: "episode" });
    assert.equal(chapters[0].id, "episode:chapter:0");
    const player = api.createAudioPlayer();
    const navigation = api.attachAudioPlayerChapters(player, { getCues: () => chapters });
    assert.equal(navigation.next(), false);
    const controller = navigation.cues;
    assert.deepEqual(controller.getSnapshot(), { sourceId: null, activeCues: [] });
    player.destroy();
    assert.equal(typeof require("@yetric/audioplayer/react").useAudioPlayerCues, "function");
  }
});

test("optional subpath exports load from ESM and CommonJS without browser globals", async () => {
  const require = createRequire(import.meta.url);
  const tsEsm = await import("@yetric/audioplayer/timestamp");
  const tsCjs = require("@yetric/audioplayer/timestamp");
  assert.equal(tsEsm.buildTimestampParam(734), "12m14s");
  assert.equal(tsCjs.parseTimestampParam("12m14s"), 734);

  const sleepEsm = await import("@yetric/audioplayer/sleep-timer");
  const sleepCjs = require("@yetric/audioplayer/sleep-timer");
  assert.equal(typeof sleepEsm.attachAudioPlayerSleepTimer, "function");
  assert.equal(typeof sleepCjs.attachAudioPlayerSleepTimer, "function");

  const posEsm = await import("@yetric/audioplayer/positions");
  const posCjs = require("@yetric/audioplayer/positions");
  assert.equal(typeof posEsm.attachAudioPlayerPositions, "function");
  assert.equal(typeof posCjs.createLocalStoragePositionsAdapter, "function");

  const react = require("@yetric/audioplayer/react");
  assert.equal(typeof react.useAudioPlayerSleepTimer, "function");
  assert.equal(typeof react.useAudioPlayerPosition, "function");
});
