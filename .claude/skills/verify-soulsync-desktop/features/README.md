# SoulSync desktop verification map

This folder is the maintained source for verifying what a user sees and does in the SoulSync desktop app. Read this index, then use the matching feature file as the recipe. `S` is the scripts folder from `SKILL.md`.

## Baseline preconditions

- A session started by `$S/up.sh` in this run, with `$S/doctor.sh` passing. Never drive an instance this run did not start.
- The default test library: three named playlists with up to 3 tracks each, plus `Loose Tracks` holding `Fixture Tone`. Names come from the user's SoulseekSync folder, so read them with `node $S/drive.mjs read` (`sidebarPlaylists`) and never hard-code them.
- The dock is muted (`label=Mute` clicked) before anything plays.

## Driving conventions

- Start from `/listen` (`label=All Playlists`) unless a recipe says otherwise.
- Prefer `label=` locators (aria-label or title), then `text=` scoped with ` >> `, then `css=`.
- After each step that changes the screen, run `read` or `rows`, then `snap <feature>-<step>`.

## Proof and skip reporting

- Report the evidence folder, the screenshots, and the `drive-log.jsonl` lines for the steps.
- When a precondition is missing (for example the SSD is not mounted, so no MP3 rows exist), report the step as failed with the reason. Do not swap in an easier path.
- Report the `down.sh` isolation line with every run.

## Features

| File | Feature | Status |
|---|---|---|
| [library-navigation.md](library-navigation.md) | Crate grid, sidebar playlists, opening a playlist | proven 2026-12-04 |
| [playlist-views.md](playlist-views.md) | Stream and table views, track rows, filter field, format pills | proven 2026-12-04 |
| [playback.md](playback.md) | Play, pause, mute, dock, audio element state | proven 2026-12-04 |
| [track-moves.md](track-moves.md) | Drag tracks onto Finder pane folders, files keep their metadata, playback continues | proven 2026-12-04 |
| [fill-empty-writes.md](fill-empty-writes.md) | Detected key and BPM written into empty tag fields, playing track held until another plays | proven 2026-12-04 |
| [library-roots.md](library-roots.md) | Settings read-only dest root and optional share root, guarded `set-root`, clear share root, availability badge | proven 2026-12-06 |
| [sources-and-manual-search.md](sources-and-manual-search.md) | Built-in engine switch, text file sources CRUD, Source Detail rows and status filter, Manual Search, supervised slskd transfer check and cancel | proven 2026-12-07 |
| [pipeline-downloads-activity.md](pipeline-downloads-activity.md) | Daily schedule, Activity runs, Downloads retry and remove, `run-now`, sleep and wake, `engine-log`, live-window folders | proven 2026-12-07 without a Soulseek login; transfers, delivery and the live window not driven |
| [external-sources-and-probe.md](external-sources-and-probe.md) | YouTube, Spotify and Discogs source forms, `Fetch playlist name`, provider account status in Settings, Discogs tracklist rows | proven 2026-12-07 without provider requests; probe and remote sync not driven |
| [menu-bar-and-window.md](menu-bar-and-window.md) | Tray items, close and reopen the window, playing while hidden, Pause and Resume, `--background`, the Dock setting, the login item state, WebKit memory before and after a close | proven 2026-12-12 on fresh scratch folders with the stub slskd; the tray icon, a real menu bar click, the Dock and System Settings not shown |
| [onboarding.md](onboarding.md) | A fresh install: Soulseek account, library folders, optional keys, port forwarding note, Finish | steps 1 to 3 and Finish proven 2026-12-12 with `--fresh-install --stub-slskd`; the port step written from #148 |

Planned, with no recipe until the feature exists:

- Key and BPM on track rows. Expect new cells in `rows` headers and cells in table view, and new text in stream rows.
- Tag bar with filtering. Needs `fill` or `click` on tag chips, then `rows` to check which tracks remain.

## Feature entry contract

Each feature file starts with an H1 and one paragraph on the user-visible behavior, then four H2 sections in this order: `Sub-features`, `How to get to it (user POV)`, `Driving it with drive.mjs`, `Gotchas`.
