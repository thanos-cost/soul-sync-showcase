# Playback

Choosing a track plays it through the app's loopback audio server. The media dock at the bottom shows the track, the elapsed time and the transport controls, and the playing row shows a pause control.

## Sub-features

- `play-row-stream` starts a track from its play overlay in stream view.
- `play-row-table` starts a track by choosing its row in table view.
- `play-dock` pauses and resumes from the dock.
- `play-mute` mutes and unmutes from the dock.
- `play-next` skips to the next track.

## How to get to it (user POV)

- Open a playlist and choose a track's play button (stream) or row (table).
- Use the dock controls: Play/Pause, Previous, Stop, Next, Mute, Volume.

## Driving it with drive.mjs

Preconditions:

- A playlist is open. The dock is muted: run `node $S/drive.mjs click 'label=Mute'`, then `node $S/drive.mjs list 'label=Unmute'` returns one element.

- **Play from stream view.** Run `node $S/drive.mjs click 'label=Play <title>'`, then `node $S/drive.mjs wait 'label=Pause <title>'`. In `rows`, that row has `playing: true`.
- **Play from table view.** Switch to table and run `node $S/drive.mjs click 'css=main table >> text=<title>'`, then `node $S/drive.mjs wait 'label=Pause'`.
- **Confirm audio flows.** Run `node $S/drive.mjs audio` twice, about 3 s apart. Expect `paused: false`, `muted: true`, `src` of `http://127.0.0.1:<port>/tracks/<16 hex>/stream?token=REDACTED`, `readyState` 4, and a larger `currentTime` on the second read. `read` shows `dock` starting with `<title> <artist> <format> <playlist> <elapsed> <total>`. Run `node $S/drive.mjs snap playback-playing`.
- **Pause from the dock.** Run `node $S/drive.mjs click 'label=Pause'`. `audio` shows `paused: true`, and the dock button label becomes `Play`.
- **Next track.** Start a track that is not the last row, then run `node $S/drive.mjs click 'label=Next track'`. `audio` shows a different `src` with `paused: false`, the dock shows the next title, and in `rows` the next index has `playing: true`.

## Gotchas

- Always mute first. Playback is real audio on the user's speakers.
- `label=Play` alone is ambiguous on a playlist page when rows show `Play <title>` overlays. `label=` matches exactly, so `label=Play` means the dock button only. `label~=Play` matches every row.
- In table view the whole row toggles play, so clicking a playing row pauses it. The playing row's `#` cell reads `""` because it shows a pause icon.
- `Next track` on the last row of a playlist with repeat off stops playback: `audio` shows the same `src`, `currentTime` 0 and `readyState` 0. That is app behavior, not a harness failure.
- The dock's `label=Pause` exists only while something plays. After a pause, the same button is `label=Play`.
- `audio` lists elements only after the app calls `play()` once. Before the first play it returns `[]`.
- A track at the start can read `currentTime: 0` for a moment while it buffers. Read again before you call it stalled.
