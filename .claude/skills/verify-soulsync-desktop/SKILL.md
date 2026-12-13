---
name: verify-soulsync-desktop
description: Launch the real SoulSync desktop app (Tauri v2 debug build of webapp/ and webapp/src-tauri/) against a throwaway test library with isolated settings, then drive it the way a user does. Open playlists, switch stream and table views, play a track, drive Downloads, Activity and the daily schedule on the built-in engine, simulate sleep and wake, run `soulsync run-now`, read engine.log, read what is on screen, and save screenshots. Also drive the menu bar app: run each tray menu item, close and reopen the window, launch with `--background` or as a fresh install for onboarding, and read the window, playback, pause and Dock state and the WebKit processes' memory. Use it to prove that a change to the desktop app works in the running app and not only in unit tests, for example key and BPM on track rows, a tag filter bar, or a Finder pane.
---

# Verify the SoulSync desktop app

Scripts live in `.claude/skills/verify-soulsync-desktop/scripts/`. Set `S` from inside the active checkout, because the scripts derive the repository root from their own location and build that checkout:

```bash
S="$(git rev-parse --show-toplevel)/.claude/skills/verify-soulsync-desktop/scripts"
```

After you set `S`, run the scripts from any folder.

## Safety rules

These hold for every run. The scripts and the debug-only backend limit enforce the first six, and the recording fake of the login item enforces the one on "Open at login".

- The app never sees `/Volumes/SSD/MUSIC`. `up.sh` copies a few tracks out of it (read only) into a test library, creates a `.soulsync-dest` dest sentinel in that library when absent without overwriting an existing one, and makes the test library the only configured dest root. `doctor.sh` fails loudly if `dest_root` does not match the canonicalized test library, if `dest_available` is not `true`, or if `/Volumes/SSD/MUSIC` appears anywhere in the root config or app database.
- The app never touches your real settings or caches. It runs with `HOME` and `CFFIXED_USER_HOME` set to a temp folder (`$ISO_HOME`), even in `--test-data` mode. The isolation check below judges the test app and its child processes. `down.sh` also checks that no session `slskd` process remains after `kill -TERM`, and exits 1 if either check fails.
- The test instance has no backend server. The Vite server answers every `/api` request with 503.
- `click` refuses any element whose text, label, or field group belongs to eject, the folder picker, or library root selection (`Clear share root` is allowed because it only clears the share root). `fill` refuses read-only fields, disabled fields, and library root fields. `select` refuses disabled dropdowns, disabled options, and library root dropdowns.
- `up.sh` validates `$VERIFY_DIR` (and `$DATA_DIR` in `--test-data` mode) before creating or deleting folders and launches the debug app with `SOULSYNC_VERIFY_ROOT_LIMIT` set to `$VERIFY_DIR` (derived by `lib.sh`, default `$TMPDIR/soulsync-verify`). In debug builds (`cfg(debug_assertions)`), the Rust backend pins the canonical `$VERIFY_DIR` once at startup and enforces the library root boundary on `set_library_root`, `set_share_root`, settings writes, startup root loads, and legacy migration: any path that does not canonicalize to an existing folder strictly inside the pinned `$VERIFY_DIR` is refused with a typed error without writing to the settings table, any stored or migrated root outside the limit makes the library start with no roots loaded, and an empty, relative, unresolvable, or moved limit fails closed and refuses every root. Release builds contain none of this code and ignore the variable. As a first layer, `page-client.js` installs `window.__SOULSYNC_VERIFY_INVOKE__` for app UI calls and `drive.mjs set-root`, and `server.mjs` validates those requests on the host against the pinned `$VERIFY_DIR` with `root-guard.mjs` (blocking native folder pickers, outside paths, unresolvable paths, escaping symlinks, and unknown root commands). `eval` is not guarded in the page because page scripts share one realm with the real Tauri bridge. The backend limit stops the test app from taking a library root outside `$VERIFY_DIR` through any app action, including UI controls, commands called through `eval`, and roots already stored in the settings table or `config.json`. It is not a defense against an agent that tampers with the file system on purpose, such as replacing an accepted root folder with a symlink between scans, because an agent with shell access can already reach the file system directly. Run `node --test $S/*.test.mjs` or `scripts/check.sh` to test the script guard rules.
- Migration safety guard in `--test-data` mode. Never copy the owner's `library.db` into a test data folder. When the `settings` table is empty, `config.json` is absent, and `files` has rows, Phase 1 legacy migration falls back to `/Volumes/SSD/MUSIC/SoulseekSync`. Before launching the app, `up.sh --test-data` inspects `<data-dir>/library.db` and `<data-dir>/config.json` and refuses loudly if `files` has rows with an empty or missing `settings` table (or missing `library.roots_migrated`) and no `config.json`, if `library.db`, `config.json`, or `secrets.json` is a symlink, or if `/Volumes/SSD/MUSIC` appears in `config.json`, `library.dest_root`, or `library.share_root`. `up.sh` writes no `config.json` itself, and refuses a folder with no app settings that has one or has `files` rows. `doctor.sh` repeats the app database check after launch and fails loudly if `files` has rows while `settings` is empty or if `/Volumes/SSD/MUSIC` appears anywhere.
- Never pass real secrets to `drive.mjs fill` or `drive.mjs eval`. `server.mjs` records every drive command and its arguments in `<evidence>/drive-log.jsonl`, and the value stays in your shell history and transcript. Seed real Soulseek credentials, API keys, or tokens directly into `<data-dir>/secrets.json` at mode `0600` without printing them.
- As a second layer, `outline` and `fill` report `[REDACTED]` for every `type="password"` input, for the Soulseek username field, and for the Spotify redirect URL field. `drive-log.jsonl` keeps a `fill` value only when the page answers `redacted: false`, so a failed or timed-out `fill` logs `[REDACTED]` too. `eval` redacts nothing.
- `Connect Spotify` opens the sign-in page in the owner's real browser. Click it only when your task says to sign in.
- Never click the "Open at login" toggle or the "Open System Settings" button. Every build carries the installed app's bundle id `com.soulsync.desktop`, so a real register would change the owner's login item. `click` refuses both with a message (`control-guard.mjs`, and every control inside the Open at login row), and every debug build uses a recording fake that never reaches SMAppService (`login item: debug build, using the recording fake` in `app.log`). `eval` is not guarded in the page, so never call `set_open_at_login` or `open_login_items_settings` through it.
- Fake Soulseek credentials never meet a Soulseek server. A run that enters a username and password (onboarding, Settings) starts with `--stub-slskd`, which makes `SOULSYNC_SLSKD_BIN` a stub that exits 1 at once and opens no connection. Never enter the owner's real username.
- Fresh scratch folders only. Use a new folder under `$CARGO_TARGET_DIR` for `--data-dir`, and never `/Volumes/SSD/dev/soulsync-testdata/`, which holds the owner's Soulseek login. `--fresh-install` refuses that folder and any folder that holds files.
- Do not run `npm run tauri:dev` in the user's own app while a session runs.

## Isolation check

The owner's installed app writes to its own data folder all the time, so an unchanged folder proves nothing. The check looks at what the test app and its children were given and what they hold open. It lists and reads nothing in the owner's folders, and it records paths and process names only.

| Check | Passes when | Runs in |
|---|---|---|
| Environment | Every launch was started with `HOME` and `CFFIXED_USER_HOME` at `$ISO_HOME`, `SOULSYNC_VERIFY_ROOT_LIMIT` at `$VERIFY_DIR`, and `SOULSYNC_DATA_DIR` at `$DATA_DIR` or unset. The running app has the same values | `doctor.sh`, `down.sh` |
| Log lines | In `--test-data` mode, `app.log` has `data folder override active (SOULSYNC_DATA_DIR): data_dir=..., cache_dir=...` and both folders are inside `$DATA_DIR`. Without the override there is no such line | `doctor.sh`, `down.sh` |
| Single-instance socket | `app.log` has `single-instance guard bound at <socket>`, and the socket is the one computed for the session's data folder, never the one for the owner's. The socket's name is a hash of the data folder, so this line proves the data folder in both modes | `doctor.sh`, `down.sh` |
| `lsof` | The app, every descendant (`pgrep -P`, repeated) and its process group hold nothing in `~/Library/Application Support/com.soulsync.desktop`, `~/Library/Caches/com.soulsync.desktop`, `/Volumes/SSD/MUSIC`, `data/songs.db` of `/Volumes/SSD/dev/projects/soul-sync`, or the owner's socket | `doctor.sh`, `down.sh`, before each `drive.mjs` command, and every second in `server.mjs` |

`up.sh` ends with `doctor.sh`, so every launch passes all four. A failure is kept for the rest of the session: a file that was closed again still fails `down.sh`, and `drive.mjs` refuses further commands.

What the check cannot see:

- A file opened and closed between two `lsof` passes. The environment and log checks show where the app's own paths come from. They do not catch an absolute path written into the code.
- WebKit's helper processes. macOS starts them, so they are not children of the app. `CFFIXED_USER_HOME` moves their files.

To see the check fail without going near the owner's files, set `SOULSYNC_VERIFY_EXTRA_PROTECTED` to a path the test app holds open, such as `$DATA_DIR/library.db`. The variable takes a colon separated list and only adds paths. The failure stays with the session, so `down.sh` fails too.

## How it works

- `up.sh` builds the debug binary at `target/debug/soulsync` in the repo root, or `$CARGO_TARGET_DIR/debug/soulsync` when that variable is set. It starts `server.mjs`, which runs the app's own Vite config on port 5173 plus one extra plugin. Then it launches the binary in the isolated HOME. The debug app loads `http://localhost:5173`, as `tauri dev` does. The page talks to the real Rust commands and the real loopback audio server.
- The plugin injects `page-client.js` into the page. `drive.mjs` sends a command to the control API, the server relays it over Vite's HMR websocket, and the page answers.
- `click` works like a mouse. It scrolls the element into view and hit-tests the center point. If another element covers it, the click fails. It then fires pointer, mouse and click events at that point, so React handlers run as they would for a user.
- `snap` asks a debug-only hook in the app (`webapp/src-tauri/src/dev_drive.rs`) for a PNG of the window's web content. The hook uses `WKWebView takeSnapshot`, so it needs no Screen Recording permission. The same hook answers `status` with whether the debug-only backend root limit is active, and answers `quit` by calling `AppHandle::exit(0)` on the main thread so Tauri's normal quit path (`RunEvent::ExitRequested` and `RunEvent::Exit` into `AppQuitCoordinator`) runs without a signal or a second quit sequence. It answers `sleep` and `wake` by handing the event to the scheduler as the macOS notifications do. Release builds do not contain the hook.
- Runs work while the screen is locked or the window is hidden. By default WebKit suspends the page about a second after the screen locks, throttles a hidden page's timers more the longer it stays hidden, and App Nap slows the app after about 30 s. Drive commands and snapshots then time out. When `SOULSYNC_DEV_SNAPSHOT_PORT` is set, the same debug hook turns all three off: it sets the webview's `inactiveSchedulingPolicy` to none (macOS 14 and later), turns off hidden-page timer throttling and process suppression with private `WKPreferences` setters, and holds a user-initiated `NSProcessInfo` activity. The page still counts as hidden, and `read` reports `visibility: "hidden"`. While it is hidden, `page-client.js` turns CSS transitions off and uses a 100 ms timer in place of animation frames, so screenshots show each change's end state.
- Why not macOS accessibility or `screencapture`? On 2026-12-04 the host app (T3 Code) had neither Accessibility nor Screen Recording permission. `AXIsProcessTrusted` and `CGPreflightScreenCaptureAccess` both returned false, and System Events refused Apple events. `tauri-driver` does not support macOS.

What this cannot reach:

- Native macOS UI: the title bar and traffic lights, the menu bar, the Dock, System Settings, native dialogs (the folder picker behind `Choose Folder`), media keys and Now Playing. Screenshots show web content only. The tray's look, the Dock icon's look and a click on a real menu bar item stay out of reach: `drive.mjs tray <item>` and `close-window` call the code those controls run, and `status` reports what that code did.
- Motion in a hidden page. While the screen is locked, CSS animations such as spinners stop, `requestAnimationFrame` never fires, and `document.visibilityState` is `hidden`. The app uses none of these for state today. A feature that does will behave differently, so check `visibility` in `read` before you trust a screenshot of it.
- Trusted input. Events are synthetic (`isTrusted` is false) and CSS `:hover` does not apply. Playback starts fine today. A feature gated on a trusted gesture (clipboard, fullscreen) may behave differently.
- Drags from macOS Finder into the window, and native drag sessions. The `drag` op dispatches synthetic HTML5 drag events inside the page. It proves the page's drag and drop handlers in WKWebView, not that a real mouse drag reaches them.
- The packaged app. The session drives the debug build served by Vite at `http://localhost:5173`, not the bundled assets at `tauri://localhost`.
- Anything behind `/api`, because it returns 503. No app page calls `/api`: Sources, Source Detail, Manual Search, Downloads, Activity, and the daily schedule run on the Tauri adapter. With the built-in engine off, Sources, Downloads, and Activity show the "Built-in engine is off" banner with Open Listen and Open Settings.
- A real Mac sleep. `drive.mjs sleep` and `wake` send the engine the event, but the Mac and its network stay awake.
- Two sessions at once. Checkouts share port 5173 from the compiled `devUrl` and the default temp folder, so run one session at a time.

## Launch

```bash
$S/up.sh                                     # default isolated mode: build, make library, launch, run doctor
$S/up.sh --no-build                          # skip cargo build when the binary is current
$S/up.sh --fresh-library                     # rebuild the test library from scratch
$S/up.sh --test-data                         # persistent test data mode (default /Volumes/SSD/dev/soulsync-testdata)
$S/up.sh --test-data --data-dir <path>       # persistent test data mode on a specific scratch data folder
$S/up.sh --second-instance                   # launch a second app instance in the active session env and wait for exit 0
$S/up.sh --second-instance --background      # the same, with --background: a running app's window is left as it is
$S/up.sh --relaunch-app                      # relaunch the app inside the active session after kill -9 or normal quit
$S/up.sh --background                        # launch with --background: the tray only, no window, no page
$S/up.sh --test-data --data-dir <new folder> --fresh-install --stub-slskd   # a fresh install: dest root unset, onboarding shows
$S/up.sh --test-data --data-dir <folder> --stub-slskd                       # fake Soulseek credentials meet no server
```

Ready means `up.sh` printed `EVIDENCE_DIR=...` after a passing doctor. The first build takes a few minutes. Later builds take seconds.

- `--background` starts the debug binary with `--background`. No window opens, so no page connects: `up.sh` waits for the app's hook, requires `window: closed` in `status`, and `doctor.sh` skips the page checks until the window is open (`drive.mjs tray open`). `up.sh` does not set the dest root, because that needs a page: with `--test-data` on a folder an earlier run configured it is already set, and on an unconfigured folder run `drive.mjs set-root dest "$LIBRARY_DIR"` after `tray open`. `--relaunch-app` keeps the session's launch mode. `--second-instance --background` passes the flag to the second launch.
- `--fresh-install` needs `--test-data --data-dir <folder>`, refuses `/Volumes/SSD/dev/soulsync-testdata/` and any folder that is not new or empty, leaves the dest root unset and does not set it after launch, so onboarding shows. `doctor.sh` accepts the unset dest root in this mode only: a dest root that is set must be the session's test library, and `/Volumes/SSD/MUSIC` is refused anywhere. See `features/onboarding.md`.
- `--stub-slskd` writes `$VERIFY_DIR/slskd-stub/slskd` (an executable that exits 1 at once, opens no connection and prints nothing) and sets `SOULSYNC_SLSKD_BIN` to it. `doctor.sh` checks that the file is the stub. It refuses to run beside a `SOULSYNC_SLSKD_BIN` of your own. With it the built-in engine can be on and logged out: slskd fails to start and the engine status says so.

Phase 4 runs that call YouTube, Discogs, Spotify, or Anthropic use their own test data folder:

```bash
$S/up.sh --test-data --data-dir /Volumes/SSD/dev/soulsync-testdata-p4
```

That folder holds provider secrets only and no Soulseek username or password. Never launch on `/Volumes/SSD/dev/soulsync-testdata/` outside an approved live window, and note that `--test-data` without `--data-dir` picks that folder. See `features/external-sources-and-probe.md`.

Persistent test data mode (`--test-data`):

- Pass `--data-dir <path>` or set `SOULSYNC_TEST_DATA_DIR` to pick the persistent data folder. When neither is given, `--test-data` defaults to `/Volumes/SSD/dev/soulsync-testdata`.
- `HOME` and `CFFIXED_USER_HOME` stay set to `$ISO_HOME` so WebKit and AppKit write nothing under the owner's `~/Library`. `SOULSYNC_VERIFY_ROOT_LIMIT` stays set to `$VERIFY_DIR`. `SOULSYNC_DATA_DIR` points at the persistent data folder, which keeps `library.db`, `secrets.json`, `caches/library_cache.db`, and `slskd/` across runs.
- `up.sh --test-data` refuses any data folder under `/Volumes/SSD/MUSIC` or real `~/Library` and any path that overlaps `$ISO_HOME` or `$LIBRARY_DIR`. It runs the migration safety guard before touching any file. A fresh folder starts with no library roots, and `up.sh` sets the dest root after launch (see Dest root below). On subsequent runs it keeps `library.dest_root` and `library.dest_sentinel_uuid` aligned with `$LIBRARY_DIR` without altering `secrets.json` or sync engine settings. A folder whose stored dest root is another folder inside `$VERIFY_DIR`, such as a data folder `soulsync import` filled from a `make_import_fixture` fixture written with `--library-dir "$SOULSYNC_VERIFY_DIR/fixture-library"`, keeps its roots, and `up.sh` writes nothing to it. Before it keeps them, `up.sh` reads the rows and refuses the folder unless `library.roots_migrated` is `1`, the dest sentinel carries the stored `library.dest_sentinel_uuid`, the share root lies inside `$VERIFY_DIR`, and every `files` row lies inside `$VERIFY_DIR`. A stored dest root outside `$VERIFY_DIR` is replaced with `$LIBRARY_DIR` as before. `up.sh` records the dest root the app gets as `DEST_ROOT` in `state.env`, and `doctor.sh` checks the app against it.
- When `SOULSYNC_SLSKD_BIN` is unset and `$TARGET_DIR/slskd-helper/slskd` is missing, `up.sh --test-data` runs `scripts/prepare-slskd.sh` with `CARGO_TARGET_DIR="$TARGET_DIR"` to stage the pre-signed slskd helper before launch.
- Use `$S/up.sh --second-instance` to test single-instance handoff inside an active session without losing `HOME`, `CFFIXED_USER_HOME`, `SOULSYNC_VERIFY_ROOT_LIMIT`, or `SOULSYNC_DATA_DIR`. Use `$S/up.sh --relaunch-app` after `kill -9` or normal quit of the app to relaunch in the same isolated environment while keeping the Vite server and `state.env` in sync.

Build folder. Without `CARGO_TARGET_DIR`, `up.sh` builds into the workspace root `target/` folder inside the checkout, which takes about 3 GB. The boot disk has little free space, so set it to a folder on the SSD, one per worktree or ticket:

```bash
export CARGO_TARGET_DIR=/Volumes/SSD/dev/cargo-targets/<ticket-id>
$S/up.sh                    # builds there and launches $CARGO_TARGET_DIR/debug/soulsync
```

`up.sh --no-build` looks for the binary in the same place, so keep the variable set or unset for both. A relative value is resolved from the folder you run `up.sh` in. `up.sh` records the binary path and mode in `state.env`, so `doctor.sh`, `down.sh`, `--second-instance`, and `--relaunch-app` find the app without the variable. Do not share one target folder between worktrees: `--no-build` would launch whichever worktree built last.

- Session files live in `$SOULSYNC_VERIFY_DIR`, default `$TMPDIR/soulsync-verify`: `state.env`, `home/` (isolated HOME), `library/`, `logs/` (`build.log`, `server.log`, `app.log`), `evidence/<run-id>/`.
- Test library: the 3 smallest mp3, flac or m4a files from each of the first 3 named playlist folders in `/Volumes/SSD/MUSIC/SoulseekSync`, sorted by name. `Unsorted` and `YYYY-MM` folders are skipped. `shared/fixtures/waveform_golden.wav` is added as a loose track, which shows up as the `Loose Tracks` playlist. Set `SOULSYNC_VERIFY_SOURCE` to copy from another folder. Without the SSD, the library holds only the fixture.
- Dest root: `up.sh` writes `.soulsync-dest` (`volume_uuid` and `created_at`) in `$LIBRARY_DIR` when absent and never overwrites an existing sentinel. When the launched app reports no dest root, `up.sh` runs `set-root dest "$LIBRARY_DIR"`, which adopts that sentinel and leaves the share root unset. It does not seed a `config.json`: the app's legacy migration would add the parent of a dest root under `/Volumes` as the share root, and for `$VERIFY_DIR/library` that parent is `$VERIFY_DIR`, which the root limit refuses.
- Verify folder on the SSD: `export SOULSYNC_VERIFY_DIR="$CARGO_TARGET_DIR/verify"` puts the test library, and so every delivered file, on `/Volumes/SSD`. Export it for every script call of the session, because each one finds `state.env` through it. See `features/pipeline-downloads-activity.md` for the live-window layout.
- Boot-volume fill-empty writes: run fill-empty write checks directly against the default `$TMPDIR` test library with no throwaway APFS disk image. On the boot volume, the app clones files into `<data folder>/tmp` when the data folder sits on the boot volume (the default isolated `HOME`), or into `$TMPDIR/soulsync-desktop-tmp` when `SOULSYNC_DATA_DIR` points at another volume. On other volumes, it clones into `<mount>/.soulsync-desktop-tmp`. See `features/fill-empty-writes.md`.
- `up.sh` refuses to start when port 5173 is busy or a session is already running.

## Doctor

```bash
$S/doctor.sh                          # check the running session
$S/doctor.sh --check-data-dir <path>  # read-only migration and root safety check on a test data folder
```

It changes nothing in the app or its folders. It checks that the server and app processes are ours and alive, that our server owns port 5173, and that the snapshot hook listens. It checks that the running app reports the backend root limit as active for the canonical `$VERIFY_DIR`. In default mode it checks that `library_cache.db` sits in the isolated HOME. In `--test-data` mode it checks that `$DATA_DIR/caches/library_cache.db` exists while `$ISO_HOME` has no `library_cache.db`, that the staged slskd helper (or `SOULSYNC_SLSKD_BIN`) is executable, and that `$DATA_DIR/library.db` has populated settings matching the test library with no `/Volumes/SSD/MUSIC` paths. It checks that the page is connected inside Tauri and that the first-layer page guard is installed. It calls `get_library_root_config`, parses the JSON, checks that `dest_root` matches the canonicalized `DEST_ROOT` from `state.env` (the test library unless `up.sh --test-data` kept an imported fixture folder's dest root), checks that `dest_available` is `true`, and fails loudly if `/Volumes/SSD/MUSIC` appears anywhere in the output. Last, it runs the isolation check above and writes its records into the evidence folder. Run it first whenever anything looks off.

## Drive

```bash
node $S/drive.mjs <op> [args]     # prints JSON; exit 1 on failure
```

| Op | Use |
|---|---|
| `read` | Route, page visibility, page heading, sidebar playlists, main text, media dock text, open `[role=dialog]` heading and text (`dialog`), and visible toast notifications outside `<main>` (`toasts`) |
| `outline` | Visible buttons, switches (`[role=switch]`), links, inputs, textareas, and selects, each with a locator (`label=` for aria-label, title, associated `<label>`, or placeholder; `css=#<id>` for unlabelled form fields; `css=input[name="<name>"][value="<value>"]` for a radio or checkbox with no label and no id; scoped by `role=dialog >>`, `row=N >>`, `role=link >>`, or `>> nth=N` when duplicates exist), `checked` for switches, radios, and checkboxes, and `value` for inputs, textareas, and selects (`[REDACTED]` for secret fields, whether or not they are empty) |
| `rows` | Rows of the open view. On Downloads and Activity it returns the shapes in `features/pipeline-downloads-activity.md`. On Listen playlists (`[aria-label="Playlist view mode"]`), stream view gives `{index, playing, text}` and table view gives `headers` and `cells`. On engine pages, reads visible tables inside an open `[role=dialog]` first (`dialog-table`), then grouped `<section>` tables on Manual Search (`grouped-table` with `groups`, `headers`, and flat `rows`), then `<main>` tables on Source Detail (`table`), each with per-row `actions` locators. On Source Detail, an expanded row also has `expansion`: `{headers, rows}` for a Discogs tracklist, or `{message}` while it loads, fails, or is empty. Expansion does not change row indices |
| `audio` | Every audio element the app has played: `paused`, `muted`, `currentTime`, `duration`, `src` with the token redacted |
| `list <locator>` | What a locator matches |
| `click <locator>` | Mouse-like click |
| `fill <locator> <text>` | Type into a text field (sets the value and fires `input`). Answers `value` and `redacted`; a secret field gets the text and answers `[REDACTED]` |
| `select <locator> <value>` | Choose an option by option value or visible label in a native `<select>` dropdown (sets via `HTMLSelectElement.prototype`, fires `input` and `change`, enforces safety guards) |
| `drag <from> <to>` | HTML5 drag: `dragstart` on `from`, then `dragenter`, `dragover` and `drop` on `to`, then `dragend`, with one shared `DataTransfer`. Reports the drag's data `types` and whether `to` accepted the drop |
| `wait <locator> [ms]` | Wait until the locator matches |
| `set-root <dest\|share> <path\|--clear>` | Set the dest root or share root to an existing folder inside `$VERIFY_DIR` (or pass `share --clear` to clear the share root), calling the same Tauri command behind `Choose Folder` through the host path guard |
| `eval <js>` | Run an async function body in the page and print the return value |
| `snap <name>` | Save `<evidence>/<name>.png` |
| `quit [ms]` | Ask the debug app to exit through the normal quit path (`AppHandle::exit(0)` on the main thread) and wait until its process exits (default 20000 ms). Follow with `$S/up.sh --relaunch-app` to relaunch in the same session, or `$S/down.sh` to end the session |
| `close-window` | Close the main window the way its close button does: the window lifecycle hides it while music plays and destroys it otherwise. Answers once `status` shows the window left `open`, with the state it reached. Exit 1 with no window |
| `tray <open\|run-now\|pause\|resume\|quit>` | Run the handler of one tray menu item. `open` creates or shows the window and, when it was closed, waits for the new page's `page-client.js` to connect (20 s) before it answers, so the next page command finds a page. `run-now` answers the outcome. `pause` and `resume` are the one menu item: `pause` is refused while it reads Resume and the reverse, and the answer carries `paused=<bool>`. `quit` waits for the app to exit. Exit 1 with the refusal text, for example while the built-in engine is off |
| `sleep`, `wake` | Tell the running built-in engine the Mac is going to sleep or woke up. Exit 1 while the engine is off |
| `run-now` | Run `soulsync run-now --data-dir <the session's data folder>` and print its `exitCode`, `stdout`, and `stderr`. `drive.mjs` exits with the same status |
| `engine-log [--lines n] [--grep regex]` | Last lines (default 50) of `<data folder>/logs/engine.log`. Exit 1 when the engine has not created it. Refuses a symlinked log or logs folder |
| `status` | Session and page connection. `app` is the debug hook's status: `verify_root_limit`, `window` (`open`, `hidden` or `closed`), `last_route` (where `tray open` brings a closed window back), `playback` (the page's latest report to Rust: `playing`, `paused`, `stopped` or `ended`), `paused` (the sync engine's pause), `dock` (`regular` or `accessory`), `background_launch` (this process started with `--background`), `login_item` (`adapter` is always `recording_fake`, and `status`), `webkit` (the pids of the window's WebContent, GPU and Networking processes) and `native_window` (`fullscreen` and the content `width` and `height` in points, or null with no window) |

Locators. A locator must match exactly one visible element, or the command fails and lists the candidates.

- `label=Mute` matches `aria-label`, `title`, an associated `<label>` (`for=` or wrapping) on a form control, or `placeholder` on an unlabelled input or textarea, ignoring case. `label~=Play` matches a substring.
- `text=Table` matches visible text exactly, with whitespace collapsed. `text~=Float` matches a substring.
- `role=dialog` matches an ARIA role (such as `dialog`, `alert`, `switch`, `status`) or common HTML role (`table`, `row`, `button`, `link`). `role~=...` matches a substring.
- `section=FLAC` matches a visible `<section>` whose heading (`h2`, `h3`, `h4`) or `aria-label` matches. `section~=...` matches a substring.
- `row=1` matches the 0-based row `1` in the active table (dialog table first, then grouped or main table, matching `rows` order). `row~=Archangel` matches any active row whose visible text contains `Archangel`.
- `css=<selector>` takes any CSS selector.
- For radios and checkboxes, use the `label=` locator `outline` prints, such as `label=Wantlist — albums you want`. The `css=input[name=...][value=...]` form is only for a control with no label and no id.
- Chain steps with ` >> ` to search inside the previous match. Add ` >> nth=N` to pick the Nth match, counting from 0.

Handles in today's app:

- Sidebar navigation: `label=All Playlists`, `label=Sources`, `label=Downloads`, `label=Activity`, `label=Settings`.
- Sidebar playlist: `css=aside >> text=<playlist name>`. Plain `text=Float` also matches the crate card on `/listen`.
- Crate card on `/listen`: `css=main >> label=<playlist name>`. The card title carries a `title` attribute.
- Back to the grid: `label=All Playlists`.
- View switch: `css=[aria-label="Playlist view mode"] >> text=Stream` or `... >> text=Table`.
- Play a row in stream view: `label=Play <track title>`. Pause it with `label=Pause <track title>`.
- Play a row in table view: `css=main table >> text=<track title>`. A click anywhere on the row toggles play.
- Dock: `label=Play` or `label=Pause`, `label=Mute` or `label=Unmute`, `label=Next track`, `label=Previous track`, `label=Stop playback`.
- Playlist filter field: `label=Filter tracks in crate...`. Format pills: `text~=FLAC (`, `text~=MP3 (`.
- Drag a track: from the title in stream view, `css=main >> text=<track title>`, onto a folder in the Finder pane, `css=aside[aria-label="Finder pane"] >> text=<folder name>`. See `features/track-moves.md`.
- Settings built-in engine switch: `label=Built-in engine (experimental)` (`role="switch"`, reported by `outline` with `checked`). Never turn it on with Soulseek credentials outside an approved live window.
- Sources page (`/sources`): `text=Add Source` (opens modal), source card link `role=link >> text=<source name>` (the card also prints the frozen folder name in a `<span>`), card controls `text=Edit`, `text=Delete`, and `label=Disable <source name>` or `label=Enable <source name>`.
- Source form modal (`SourceFormModal`): `role=dialog >> text=Text File List`, `label=Track (Artist - Title)`, `label=Album (Artist - Album)`, `label=Entries (one per line)` (also `#songs-textarea`), `label=Crate / Source Name` (also `#source-name`), submit buttons `role=dialog >> text=Add Source` or `role=dialog >> text=Save Changes`, close `label=Close modal`.
- Source form for remote sources: type cards `role=dialog >> text=YouTube Playlist`, `... >> text=Spotify Playlist`, `... >> text=Discogs Collection / Wantlist` (`text~=` also matches a card's hint). YouTube and Spotify have `label=Playlist URL` and `text=Fetch playlist name`, which calls the provider and fills `label=Crate / Source Name`; check its `value` in `outline`. Discogs has `label=Discogs Username`, `label=Collection — albums you own`, and `label=Wantlist — albums you want`.
- Settings provider accounts (`section=External source accounts`, shown only while the built-in engine is on): fields `label=Anthropic API key`, `label=Discogs personal access token`, `label=Spotify Client ID`, `label=Spotify Client Secret`; buttons `label=Save Anthropic API key`, `label=Clear Anthropic API key`, `label=Save Discogs token`, `label=Clear Discogs token`, `label=Save Spotify app credentials`, `label=Clear Spotify app credentials`, `text=Connect Spotify`, `text=Disconnect Spotify`; while a sign-in waits, `label=Spotify redirect URL`, `label=Finish Spotify sign-in`, `label=Cancel Spotify sign-in`. `read` shows the status badges in `main`.
- Discogs release row on Source Detail: `click "row=0"` or `click "row~=<title>"` opens its tracklist, and the same click closes it. `outline` does not list table rows. Read the tracklist with `rows`.
- Source detail page (`/sources/:id`): `label=Filter by status` (`select`), `label=Search title or artist...` (`fill`), `text=Filter`, `text=Sync source`, `text=Edit`, `text=Delete`, `text=All Sources`, and per-row search links `row=0 >> text=Search`, `row=1 >> text=Search`, or `row~=<title> >> text=Search`.
- Confirm modal (`ConfirmModal`): `role=dialog >> text=Delete Source`, `role=dialog >> text=Remove Song`, `role=dialog >> text=Cancel`.
- Daily schedule on Settings (built-in engine on): `label=Daily Pipeline Run Time`, `text=Save Schedule`.
- Activity: `text=Run Pipeline Now`, `text=Deliver Now`, `text=Refresh`.
- Downloads: `row=0 >> text=Retry`, `row=0 >> text=Remove`, `text=Refresh`, `text=Live events`, `label=Filter file, peer, source...`.
- A toast covers the buttons at the bottom right for 4 seconds: `label=Dismiss notification`.
- Manual search page (`/search/:songId`): `label=Override Soulseek search query (e.g. Artist Title FLAC)...`, `text=Search Soulseek`, `role=alert` (slskd unavailable error), `label=Sort search results` (`select`), `text=Back to Source`, per-row actions `row=0 >> text=Enqueue`, `row=0 >> text=Folder`, or `section=FLAC >> row=0 >> text=Enqueue`.
- Peer folder explorer modal: `role=dialog >> row=0 >> text=Download This File`, `role=dialog >> text~=Download Entire Album Folder`, `label=Close folder explorer`.

- Settings desktop card: `css=#hide-dock-icon-when-closed` or `label=Hide the Dock icon while the window is closed` (a checkbox, reported by `outline` with `checked`). The "Open at login" checkbox and the "Open System Settings" button are refused, see the safety rules.
- Onboarding (shown while there is no dest root and no recorded completion): `label=Soulseek username`, `label=Soulseek password`, `text=Save and log in`, `text=Continue`, `text=Skip`, `text=Finish`. See `features/onboarding.md`.

Always click `label=Mute` before you play anything. The user may be at the machine. Mute lives in the isolated session only.

## Menu bar app: window, tray and memory

The tray, the Dock and System Settings are native UI, so the debug hook calls the code behind them (`features/menu-bar-and-window.md` has the recipes):

```bash
node $S/drive.mjs close-window       # window: hidden while music plays, else closed
node $S/drive.mjs tray open          # window: open on last_route, new page connected
node $S/drive.mjs tray pause         # then: node $S/drive.mjs status  ->  app.paused
bash $S/webkit-procs.sh              # WebKit processes with RSS; WEBKIT_RSS_KIB is their sum
```

`webkit-procs.sh` takes the pids from `status` (`app.webkit`, which the webview itself reports, as WebKit's helpers are not children of the app) and keeps every pid it has seen in `$VERIFY_DIR/webkit-pids.json`, so it can still show a WebContent that outlived its window. WebContent and GPU exit about 60 s after a close, and the script prints `LINGERING:` for one that is alive more than 120 s after it first saw the window closed. The debug build's WebContent is about 40 MiB larger than the release build's, so memory limits are checked on the release build.

With the window closed there is no page, so `read`, `click` and the other page operations time out. `snap` answers `ERR no window`. Run `tray open` first.

## Supervised slskd loopback helpers

Two scripts read slskd's own transfer list on the running session's supervised helper, and cancel transfers that a click in this run enqueued. For transfers the pipeline enqueued, see Cleanup in `features/pipeline-downloads-activity.md`.

```bash
node $S/slskd-transfers.mjs [--include-removed]    # list downloads and states with enqueuedInRun flag
node $S/slskd-cancel-transfer.mjs <transfer-id>    # cancel and remove one transfer enqueued in this run
```

Safety rules enforced by both scripts (`slskd-client.mjs`):

- They accept no host, port, or API key on the command line.
- They read `state.env` from `$VERIFY_DIR`, query `get_engine_status` from the running test app, require `built_in_engine: true` and `slskd.state: "logged_in"`, and require `listen_port !== 50300` in `--test-data` mode.
- They read `<data-dir>/slskd/slskd.yml` (refusing symlinks), verify `web.ip_address === "127.0.0.1"`, verify `soulseek.listen_port` matches the running test app's `engineStatus.slskd.listen_port`, refuse `web.port === 5030` (slskd's default web port), and verify via `slskd.pid` and `lsof` that the supervised helper PID owns `127.0.0.1:<web.port>`.
- They read `slskd_api_key` in-process from mode-`0600` `<data-dir>/secrets.json` (refusing symlinks or looser permissions), send it only in the `X-API-Key` header with `redirect: "error"`, and never print, log, or echo it in stdout, stderr, or errors.
- `page-client.js` records every successful `enqueue_search_result` and `enqueue_peer_folder` call into `<evidence>/enqueued-transfers.jsonl` through `server.mjs`. `slskd-cancel-transfer.mjs` checks that ledger and refuses any transfer ID whose `(username, filename)` was not enqueued during this verification run. It retries `DELETE ...?remove=true` across slskd 0.26.2's cancel-then-remove race until the transfer disappears from `GET /api/v0/transfers/downloads?includeRemoved=false`, and succeeds idempotently if called again for the same cancelled ID.

## Evidence

Each run gets `evidence/<run-id>/`, or `$SOULSYNC_EVIDENCE_DIR/<run-id>/` when that variable is set. `up.sh` prints the folder.

- `drive-log.jsonl` has every command with its arguments and result, written by the server.
- `enqueued-transfers.jsonl` and `cancelled-transfers.jsonl` record non-secret transfer targets enqueued through the UI and cancelled through `slskd-cancel-transfer.mjs` during the run.
- `<name>.png` holds the screenshots. They are 2x Retina, 2760x1740 at the default window size.
- `isolation-environment.jsonl`: one line per launch with its pid, the four variables, the data folder and the socket computed for it.
- `isolation-log-lines.txt`: the override and socket lines from `app.log` and `second-instance.log`.
- `isolation-lsof.tsv`: every pid, process name and path that any `lsof` pass of the run saw.
- `isolation-failures.txt`: exists only when isolation failed.

Proof standards:

- Use the real user path. Click what a user clicks. Use `set-root` when a test needs to change library roots inside `$VERIFY_DIR` without a native macOS folder dialog. Use `eval` only to read state the screen cannot show, never to call app commands or store setters in place of the UI.
- Capture the action and the resulting state. Take a `snap` and run `rows` or `read` after each step that matters, not only at the end.
- Check side effects next to the screen. For the engine, read `engine-log`. For playback, `audio` must show `paused: false` and a `currentTime` that grows between two reads. For a future feature that writes files, inspect the files in `$SOULSYNC_VERIFY_DIR/library/`. For one that writes the cache DB, query `home/Library/Caches/com.soulsync.desktop/library_cache.db` before `down.sh` (which wipes it), or `<data-dir>/caches/library_cache.db` in `--test-data` mode.

## Cleanup

```bash
$S/down.sh                   # check isolation, stop our app and server, check no session slskd remains, wipe isolated HOME
$S/down.sh --purge-library   # also delete the test library
```

`down.sh` runs the isolation check while the app still runs, then kills only the PIDs in `state.env`, after it checks that each command line is ours, and runs the check once more. It waits up to 15 seconds after `kill -TERM` so SoulSync's `SIGTERM` handler can stop any supervised slskd helper and checkpoint `library.db-wal`. It confirms no session `slskd` process remains before wiping `$ISO_HOME`. In `--test-data` mode it leaves `$DATA_DIR` intact across runs. It never deletes evidence. A nonzero exit means either the isolation check failed or a session `slskd` remained running. Report that and do not hide it. Run `down.sh` after every failed attempt too.

## Extending for new features

- New screen readers go in `page-client.js` as one more entry in `ops`. `drive.mjs` forwards unknown ops with no arguments as they are. Add argument parsing in its `switch` when an op needs arguments.
- Planned op, not built yet: `press <key>` (dispatch `KeyboardEvent` on `document` for shortcuts). Prove it on the real feature before you rely on it.
- `drag` was proven on 2026-12-04 by moving a track between Finder pane folders (`features/track-moves.md`).
- `rows` returns table headers and every visible cell, and the stream-row text. New key, BPM or tag columns and badges show up there without changes.
- Add one file per feature in `features/`, and list it in `features/README.md`.
- A new native control (a tray item, a menu, a Dock behavior) gets a request in `dev_drive.rs` that calls the handler the control runs, a line in `status` for what it changes, and a refusal in `control-guard.mjs` when clicking it would change the owner's machine.
- If the app gains `data-testid` attributes, prefer `css=[data-testid=...]` over text.
- A new text input that holds a secret and is not `type="password"` goes into `CREDENTIAL_FIELD_IDS` in `page-ops.mjs`.
