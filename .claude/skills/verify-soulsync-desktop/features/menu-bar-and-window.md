# Menu bar app and window lifecycle

SoulSync keeps running in the menu bar when its window closes. The window is destroyed when nothing plays, which frees WebKit's page and GPU processes, and hidden while music plays, so the music keeps going. The tray menu has Open SoulSync, Run now, Pause (Resume while paused) and Quit SoulSync. `soulsync --background` starts with the tray only.

## Sub-features

- `window-close` closes the window like its close button: hide while music plays, destroy otherwise.
- `window-reopen` opens it again on the last route, from the tray, a second launch or the Dock.
- `hidden-playback` keeps playing in a hidden window and destroys the window when playback stops.
- `tray-items` runs Open, Run now, Pause, Resume and Quit.
- `pause` holds the engine's scheduled runs, like sleep, until Resume.
- `background-launch` starts with no window until an open request.
- `dock-setting` hides the Dock icon while the window is closed.
- `login-item` shows the Open at login state. The skill never changes it.
- `webkit-memory` reads the WebKit processes' RSS before and after a close.

## How to get to it (user POV)

- Close the window with the red button.
- Click the menu bar icon, then Open SoulSync, Run now, Pause or Resume, or Quit SoulSync. Click the Dock icon, or start SoulSync again from Finder, to open the window.
- Settings, desktop card: "Hide the Dock icon while the window is closed" and "Open at login".
- Start the app with `soulsync --background`.

The skill cannot click the menu bar, the Dock or System Settings. `dev_drive.rs` calls the code those controls run, and `status` reports what that code did. The icon's look and a click on a real menu bar item are not shown by this skill.

## Driving it with drive.mjs

Preconditions: `$S/up.sh --test-data --data-dir <new scratch folder> --stub-slskd` passed `doctor.sh`, and the dock is muted. Save each `status` next to the step: `node $S/drive.mjs status` prints the page connection and, under `app`, `window`, `last_route`, `playback`, `paused`, `dock`, `background_launch`, `login_item` and `webkit`.

- **Close while music plays.** Play a track (`label=Play <title>`), then `node $S/drive.mjs close-window`. It answers `window: "hidden"`. `status` shows `window: hidden`, `playback: playing`, and two `audio` reads 3 s apart show `currentTime` growing with `paused: false`. `snap` still works, because the page is alive.
- **Stop playback while hidden.** `node $S/drive.mjs click 'label=Stop playback'`. The window is destroyed at once, so the click's own answer is lost and `click` fails with `page did not answer within 15000 ms`. That error is the expected result here. `status` shows `window: closed`, `playback: stopped`, `last_route` unchanged, and `snap` answers `ERR no window`.
- **Reopen on the last route.** `node $S/drive.mjs tray open`. It waits until `window` is `open` and the new page's client has connected, then answers `pageConnected: true`. `read` shows the same `route` as `last_route`.
- **Close with nothing playing.** `node $S/drive.mjs close-window` answers `window: "closed"`. A hidden window is never the result when `playback` is not `playing`. Closing a window that is already hidden changes nothing.
- **Close in full screen.** The drive server has no full screen command, so send the hook's own request: `node --input-type=module -e "import {sendDevDriveCommand} from '$S/dev-drive.mjs'; console.log(await sendDevDriveCommand(Number(process.env.SNAP_PORT), 'fullscreen on'))"` with `SNAP_PORT` from `state.env`. `status` then shows `native_window.fullscreen: true` at the screen's size. `close-window` leaves full screen first, and `app.log` reads `main window closed in full screen; leaving full screen first`, then `main window destroyed` about 0.7 s later, or a hidden window with `fullscreen: false` while music plays. `tray open` within that 0.7 s keeps the window open. A black Space is native UI and does not show in `snap`.
- **Pause and Resume.** Needs the built-in engine on. Turn it on in Settings: `fill` a fake username and password (`soulsync-verify-fake-<n>`, never a real one), `click text=Save Soulseek account`, then `click 'label=Built-in engine (experimental)'`. The stub slskd, and the supervisor's refusal to start next to another slskd on the Mac, mean the engine runs without a login. Then `node $S/drive.mjs tray pause` answers `paused=true` and `status` shows `paused: true`. `tray resume` answers `paused=false`. `tray pause` while paused fails with `the tray item reads Resume`, and `tray resume` while running with `the tray item reads Pause`: the menu has one item, so no user could click the other. `tray run-now` answers `accepted; the run starts once ...` while the engine waits for a login, and with the engine off it fails with `the built-in engine is off`.
- **Quit.** `node $S/drive.mjs tray quit` runs the tray's Quit handler and waits for the process to exit. The log shows `tray: Quit SoulSync` and one shutdown sequence. Then `$S/up.sh --relaunch-app` or `$S/down.sh`.
- **Second launch.** `$S/up.sh --second-instance` opens the window of a running app whose window is closed, on the last route (source `SecondLaunch` in `app.log`). `$S/up.sh --second-instance --background` leaves it closed or open as it was (`received second launch with --background ... left as it is`).
- **Background launch.** `$S/up.sh --background --test-data --data-dir <new scratch folder> --stub-slskd`. `doctor.sh` passes with `window: closed`, and `status` shows `background_launch: true`, `window: closed` and `webkit` all null: a launch that never builds a window starts no WebKit process. Page operations fail, and `snap` answers `ERR no window`, until `node $S/drive.mjs tray open`. On a data folder with no dest root, the window then shows onboarding, and `doctor.sh` fails its dest root checks until you run `node $S/drive.mjs set-root dest "$SOULSYNC_VERIFY_DIR/library"`, reload the page (`eval 'setTimeout(() => window.location.reload(), 200); return 1'`) and run `doctor.sh` again.
- **Dock setting.** `click 'label=Hide the Dock icon while the window is closed'` with the window open: `status` shows `dock: regular`. `close-window`: `dock: accessory`. `tray open`: `dock: regular`. Click the checkbox again to turn it off. `status` reads the activation policy the lifecycle asked for, not the Dock itself: `lsappinfo info -only applicationType -pid <app pid>` shows `Foreground` for `regular` and `UIElement` for `accessory`.
- **Open at login.** `status` shows `login_item: {adapter: "recording_fake", status: ...}`. A fresh app reads `not_found`. `click 'label=Open at login'` and `click 'text=Open System Settings'` are refused. `app.log` has `login item: debug build, using the recording fake`.
- **WebKit memory.** Run `$S/webkit-procs.sh` with the window open and nothing playing, then `close-window`, then again right away and about 75 s later. On 2026-12-12 the debug build went from 251,984 KiB (WebContent 115,824, GPU 79,504, Networking 56,656) to 56,592 KiB (Networking only): WebContent was gone at once, GPU after its 60 s idle exit. The script keeps every pid it has seen in the session, so it lists a process that outlived the close and prints `LINGERING:` for a WebContent or GPU process still alive 120 s after it first saw the window closed.

## Gotchas

- With the window closed there is no page. `read`, `click` and the other page operations time out after 15 s, and `snap` answers `ERR no window`. Run `tray open` first.
- `status` reads `closed` while the window is being created or destroyed. After `tray open` it reads `open` once the window exists. `drive.mjs tray open` also waits for the page client, so run the next page command after it returns.
- `close-window` answers after `status` leaves `open`. It fails with `ERR no window` when there is none.
- A hidden window keeps its page running only because the app turns off WebKit's suspension for hidden pages in verify runs (`dev_drive.rs`, `keep_page_running`, and `backgroundThrottling: disabled` in `tauri.conf.json`). Hidden playback in the release build rests on the config alone, which this skill does not show: it drives the debug build.
- A page that hangs without crashing leaves Rust at its last playback report, so a hidden window stays (known gap from the #138 spike).
- The debug build's WebContent is about 40 MiB larger than the release build's. Memory limits are judged on the release build.
- `webkit` in `status` is filled only while a window exists. `webkit-procs.sh` stays useful after a close because it remembers the pids.
- `tray run-now` queues a run when the engine has no login. It starts when slskd logs in, so use the stub slskd and never a real Soulseek account.
- Not shown by this skill: the tray icon's look, a click on a real menu bar item, a click on the Dock icon, System Settings, slskd staying up through a close with a Soulseek login, and the registration of a real login item.
