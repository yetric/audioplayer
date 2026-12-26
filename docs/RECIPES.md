---
id: recipes
slug: /recipes
---

# Recipes

## Let the React provider manage integrations

```tsx
import { createLocalStoragePersistenceAdapter } from "@yetric/audioplayer";
import { AudioPlayerProvider } from "@yetric/audioplayer/react";

export const App = () => (
  <AudioPlayerProvider
    persistence={{ adapter: createLocalStoragePersistenceAdapter("audio-player") }}
    mediaSession
    progressReporter={{ intervalMs: 5000, onReport: (snapshot) => console.log(snapshot) }}>
    <PlayerScreen />
  </AudioPlayerProvider>
);
```

The provider restores saved state without autoplay and cleans up integrations on unmount. Keep queue setup separate from automatic restore so it does not overwrite a restored queue. See the [React guide](./REACT_GUIDE.md) for option lifetimes and state selectors.

## Relative seek controls

```tsx
const player = useAudioPlayer();
const controls = <>
  <button onClick={() => player.skip(-10)}>Back 10 seconds</button>
  <button onClick={() => player.skip(30)}>Forward 30 seconds</button>
</>;
```

`skip` uses seconds and clamps at zero and, once metadata is available, the duration. For a timeline without polling, use [useAudioPlayerProgress](./REACT_GUIDE.md#throttled-progress-for-a-timeline).

## Convert a podcast episode into `AudioSource`

```ts
const toAudioSource = (episode, podcast) => ({
  id: episode.id.toString(),
  src: episode.url,
  title: episode.title,
  artist: podcast.name,
  artwork: podcast.imageUrl,
  album: podcast.name,
});
```

## Keep one queue for the whole app

```ts
await player.setQueue(episodes.map((episode) => toAudioSource(episode, podcast)), {
  startAtId: activeEpisodeId,
  autoplay: true,
});
```

## Use progress for a slider

```ts
player.subscribe((state) => {
  slider.value = String(state.progress.playedFraction * 100);
});
```

## Handle errors in UI

```ts
player.subscribe((state) => {
  if (!state.error) {
    hideError();
    return;
  }

  showError(state.error.message);
});
```

## Handle first play vs resume

```ts
if (player.getState().currentSourceId === source.id) {
  await player.play();
} else {
  await player.play(source);
}
```

## Share a moment (`?t=`) and deep-link seek

```ts
import { buildTimestampParam, parseTimestampParam, seekWhenReady } from "@yetric/audioplayer/timestamp";

const shareUrl = `${location.origin}${location.pathname}?t=${buildTimestampParam(player.getState().currentTime)}`;

const target = parseTimestampParam(new URLSearchParams(location.search).get("t"));
if (target !== null) {
  const cancel = seekWhenReady(player, target);
  await player.load(episode);
  // Call cancel() on unmount if the user navigates away before metadata loads.
}
```

## Sleep timer with fade-out

```ts
import { attachAudioPlayerSleepTimer } from "@yetric/audioplayer/sleep-timer";
import { useAudioPlayerSleepTimer } from "@yetric/audioplayer/react";

const sleepTimer = attachAudioPlayerSleepTimer(player, { fadeOutSeconds: 10 });
sleepTimer.start({ minutes: 15 });
// Or stop at the end of the current episode before queue auto-advance:
sleepTimer.start({ atEndOfSource: true });
```

## Per-source position memory, played state, and per-show rate

```ts
import { attachAudioPlayerPositions } from "@yetric/audioplayer/positions";
import { useAudioPlayerPosition } from "@yetric/audioplayer/react";

const positions = attachAudioPlayerPositions(player, {
  getRateKey: (source) => source.album ?? source.id,
  playedThreshold: 0.95,
});

positions.on("played", ({ sourceId }) => {
  console.log("Marked played:", sourceId);
});
```
