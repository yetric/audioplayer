---
id: api-contract
slug: /api-contract
---

# API Contract

This document freezes the intended `Issue 001` contract for `1.0.0`.

It is not the full implementation spec for browser playback internals. It is the public TypeScript surface and the behavior a developer should build against.

The current implementation target is a browser `HTMLAudioElement` engine. Non-browser environments may construct the player, but actual playback commands require a browser audio implementation.

## Core Principles

- Imperative instance API first
- One active player instance per app/page is the intended `1.0` model
- Queue is built into the player instance
- Persistence is opt-in
- One flat source object per item
- Stable caller-provided IDs are required
- `subscribe(state)` is for UI consumption
- Typed events are for integrations and side effects

## Main Types

See [src/index.ts](https://github.com/yetric/audioplayer/blob/main/src/index.ts) for the canonical type definitions.

Primary exported types:

- `AudioSource`
- `AudioPlayerState`
- `AudioPlayerProgressState`
- `AudioPlayerQueueState`
- `AudioPlayerQueuePositionState`
- `AudioPlayerErrorState`
- `AudioPlayerRuntimeError`
- `AudioPlayerEventMap`
- `AudioPlayer`
- `PersistedPlayerState`
- `AudioPlayerPersistenceAdapter`
- `AudioPlayerPersistenceOptions`
- `AudioPlayerPersistenceController`
- `AudioPlayerProgressSnapshot`
- `AudioPlayerProgressReporterOptions`
- `AudioPlayerProgressReporterController`
- `AudioPlayerMediaSessionOptions`
- `AudioPlayerMediaSessionController`
- `AudioPlayerProvider`
- `useAudioPlayer`
- `useAudioPlayerState`
- `useAudioPlayerProgress`
- `useAudioPlayerCues`
- `useAudioPlayerSleepTimer`
- `useAudioPlayerPosition`

## Command Semantics

### Persistence

- Persistence is opt-in through `attachAudioPlayerPersistence(...)`
- The first built-in adapter is `createLocalStoragePersistenceAdapter(key)`
- Restore must not auto-play by itself
- Persistence saves plain-data only
- Persistence should save on pause, ended, source change, queue change, rate/volume changes, and periodically while playing

### Progress Reporting

- Progress reporting is opt-in through `attachAudioPlayerProgressReporter(...)`
- The library emits normalized progress snapshots and does not own network requests
- Reporting should happen on an interval while playing
- Reporting should also happen on pause, ended, seek completion, and source changes

### Media Session

- Media Session integration is opt-in through `attachAudioPlayerMediaSession(...)`
- Unsupported browsers should no-op cleanly
- Metadata should come from the current `AudioSource`
- Play, pause, seek backward, seek forward, previous track, next track, seek to, and stop should be wired when supported
- Playback state and position state should stay in sync while the player changes

### React Adapter

- React integration lives at `@yetric/audioplayer/react`
- `AudioPlayerProvider` is the primary app-level integration
- The provider owns a singleton player unless a caller supplies an existing player instance
- `useAudioPlayer()` exposes the underlying imperative player
- `useAudioPlayerState()` exposes subscribed player state without adding a separate React-owned playback model

### `load(source)`

- Requires a stable `source.id` and `source.src`
- Replaces the active source
- Does not start playback by itself
- Resets `currentTime` to `0`
- Transitions to `loading`, then to `ready` when metadata becomes available

### `play(source?)`

- If `source` is provided, the player auto-loads it first
- If no source is active, this is an error condition
- Intended to return `Promise<void>` because browser playback can be async and reject
- If a source is still loading, play intent should be remembered and start once loading completes

### `pause()`

- Pauses the active source
- Keeps the current source and playback position intact

### `toggle()`

- If currently playing, pauses
- Otherwise tries to play the active source

### `unload()`

- Pauses and clears the active source without destroying the player instance
- Resets playback progress to `0`
- Moves the player to `status: "idle"`
- Keeps queue items intact but clears the active queue selection

### `seek(time)`

- Clamps to `>= 0`
- Clamps to duration when duration is known
- `1.0` contract should not throw for normal out-of-range values
- Sets a `SEEK_ERROR` without an active source, or when `time` is `NaN`

### `skip(seconds)`

- Seeks relative to the current position, so negative values go back
- Follows the clamping and errors of `seek(time)`
- While the duration is unknown, a forward skip advances from the current time with no upper limit

### `setRate(rate)`

- Must reject invalid values through the typed error path

### `setVolume(volume)`

- Volume is normalized to `0..1`
- Invalid values go through the typed error path

### `setQueue(items, options?)`

- Replaces the queue
- `startAtId` selects the active item if provided
- `autoplay` starts playback after selection

### `next()`

- Moves to the next queue item and plays it
- If there is no next item and repeat is off, manual `next()` is a no-op
- If `repeatMode === "all"` and the queue is exhausted, wraps to the first item
- If `repeatMode === "one"`, keeps the current item
- Only actual playback end should move the player into `status: "ended"` when repeat is off

### `previous(options?)`

- If current time is greater than the restart threshold, restarts the current item
- Otherwise moves to the previous queue item
- If there is no previous item and repeat is off, restarts the current item

### Queue mutation behavior

- Removing the active item from the queue does not forcibly unload the current source
- Clearing the queue removes queue navigation state but does not forcibly unload the current source
- Queue mutations should keep active playback stable unless the caller explicitly loads another item

### `destroy()`

- Tears down the player instance and listeners
- Caller should treat the instance as unusable after destroy

## State Semantics

The exported player state is intended to be plain-data and serializable:

- no DOM nodes
- no functions
- no runtime-only error causes in the state snapshot
- enough derived data that UI consumers do not need to inspect `HTMLAudioElement`

### `status`

- `idle`: no active source
- `loading`: source change in progress
- `ready`: source loaded but not currently playing
- `playing`: currently playing
- `paused`: paused with active source
- `ended`: playback finished without silent reset
- `error`: last operation failed

### `media` (1.4.0-beta.2)

An additive `AudioPlayerMediaState` snapshot reports `readyState: number | null`, `buffering: boolean` and `seeking: boolean`. It is independent of `PlayerStatus` and native destination connection state. These values describe observed media activity, not automatic network recovery or audible hardware confirmation. See the [readiness contract](./CORE_GUIDE.md#media-readiness-unreleased-14).

### Chapter navigation (1.4.0-beta.2)

`attachAudioPlayerChapters` owns an existing-style cue controller and adds stable chapter navigation snapshots and seek helpers. It does not own a separate playback timeline. Hidden markers, ties, explicit ends and previous/restart behavior are specified in [timed metadata](./TIMED_METADATA.md#chapter-navigation-unreleased-14).

### Optional subpath exports (1.4.0-beta.2)

To keep core `@yetric/audioplayer` within its 8 KiB gzip budget, additional podcast helpers ship as opt-in subpath exports:

- `@yetric/audioplayer/timestamp`: `buildTimestampParam(seconds)`, `parseTimestampParam(value, duration?)`, and `seekWhenReady(player, seconds)`.
- `@yetric/audioplayer/sleep-timer`: `attachAudioPlayerSleepTimer(player, options?)` with `start({ minutes })`, `start({ atEndOfSource: true })`, `extend(minutes)`, `cancel()`, optional volume fade-out/restore, and `sleepstart` / `sleepend` / `sleepcancel` events.
- `@yetric/audioplayer/positions`: `attachAudioPlayerPositions(player, options?)` and `createLocalStoragePositionsAdapter(key?)` with bounded per-source position storage (`getPosition`, `list`, `isPlayed`, `clear`), once-per-source `played` event, automatic position restore, and per-group playback rate memory (`getRate`, `clearRate`).

See [Recipes](./RECIPES.md) for usage examples.

### `queue`

- Queue state is always present, even when empty
- `queue.position.currentIndex = -1` means no active queued item
- `queue.itemIds` exists so consumers can compare queue identity without walking full item payloads

### `progress`

- `progress.currentTime`, `progress.duration`, and `progress.buffered` mirror the flat playback values
- `progress.playedFraction` and `progress.bufferedFraction` are normalized `0..1`
- UI consumers should not need direct DOM access to render sliders or progress bars

### `error`

- `state.error` is intentionally serializable and contains only `code` and `message`
- runtime-only details such as original thrown values stay in the `error` event payload, not the state snapshot
- successful operations clear stale `state.error`
- unsupported environments should surface a typed `UNSUPPORTED_ENVIRONMENT` error instead of failing silently

## Error Semantics

- `state.error` is the user-facing, serializable failure snapshot
- the `error` event payload may include richer runtime causes
- failed operations should not corrupt queue structure or silently replace the active source
- successful playback, metadata load, seek completion, rate changes, and volume changes should clear stale errors

## Event Semantics

The intent is:

- UI uses `subscribe(state)`
- Integrations use `on(eventName, listener)`

Important event families:

- `sourcechange`
- `queuechange`
- `play` / `pause`
- `seeking` / `seeked`
- `timeupdate`
- `ratechange`
- `volumechange`
- `ended`
- `error`
- `destroy`

## 1.0 Boundaries

Explicitly in scope for `1.0`:

- browser-first playback
- built-in queue
- repeat modes
- ended-state preservation
- opt-in persistence with `localStorage`
- opt-in Media Session integration
- React provider integration later

Explicitly not required for `Issue 001`:

- Media Session implementation
- persistence implementation
- React adapter implementation
- React Native engine abstraction

## Internal Engine Note

- The public contract remains `AudioPlayer`, not an exported engine interface
- The current implementation isolates browser audio behavior behind an internal engine boundary
- That boundary exists to keep future non-DOM exploration, such as React Native, from changing the public player API too early
- `1.0` still ships only the browser engine
