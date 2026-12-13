# Pipeline runs, Downloads and Activity on the built-in engine

With the built-in engine on, Activity starts pipeline runs and deliveries and lists the run history, Downloads lists slskd transfers and songs that need attention, and Settings holds the daily run time. Both pages update from engine events without a reload. `soulsync run-now` starts a run from a terminal, and `<data folder>/logs/engine.log` records what the engine did.

## Sub-features

- `daily-schedule` saves the daily run time from Settings, which Activity then shows.
- `activity` shows the current run, starts a run with `Run Pipeline Now`, delivers with `Deliver Now`, and lists finished runs.
- `downloads` lists transfers and Needs Attention songs, retries a song, and removes a song after a `Remove Song` confirmation.
- `run-now` starts a run in the running app from the command line.
- `sleep-wake` pauses and resumes the scheduler through the same path as the macOS sleep and wake notifications.
- `engine-log` shows the engine's log lines.

## How to get to it (user POV)

- Turn on `Built-in engine` in Settings. `Daily Pipeline Run Time` and `Save Schedule` appear below it.
- Choose `Activity` to start a run and read the history.
- Choose `Downloads` to watch transfers and to act on failed or stalled songs.

## Driving it with drive.mjs

Preconditions:

- Set `S="$(git rev-parse --show-toplevel)/.claude/skills/verify-soulsync-desktop/scripts"` and `export CARGO_TARGET_DIR=/Volumes/SSD/dev/cargo-targets/<ticket-folder>`.
- Outside a live window use a fresh scratch data folder with no credentials: `$S/up.sh --test-data --data-dir "$CARGO_TARGET_DIR/verify-scratch-data"`. Delete it afterwards.
- Turning the engine on downloads yt-dlp from GitHub into the data folder.

### Schedule, run and read

```bash
node $S/drive.mjs click 'label=Settings'
node $S/drive.mjs click 'label=Built-in engine (experimental)'     # skip when outline shows checked: true
node $S/drive.mjs wait 'label=Daily Pipeline Run Time'
node $S/drive.mjs fill 'label=Daily Pipeline Run Time' '04:15'
node $S/drive.mjs click 'text=Save Schedule'
node $S/drive.mjs read                          # toasts: Daily run set to 04:15

node $S/drive.mjs click 'label=Activity'
node $S/drive.mjs run-now                       # exit 0: "a pipeline run started"
node $S/drive.mjs rows                          # current, dailySchedule, lastRun, and the new run
node $S/drive.mjs click 'text=Deliver Now'
node $S/drive.mjs engine-log --grep 'pipeline run (started|counts|finished)|deliver now'
```

- `rows` on Activity returns `{view: "activity", current: {state, badge, detail}, nextRun, dailySchedule, lastRun, errors, headers, rows}`. Each run has `run` (`#1`), `status` and `cells` in header order. While a run is active, `current.state` is `Pipeline Running` and `current.detail` is the stage.
- To prove that a page updates from events, stay on it and call `rows` again. Do not click `Refresh` or leave the page.
- The `Run Pipeline Now` button starts a run from the page. Its log lines say `trigger=manual`, and those of `run-now` say `trigger=run-now`.
- `run-now` exits with the status of `soulsync run-now`: 0 for a run that started or was deferred, 1 when one is already running, the engine is off, or no app is running, 2 for a usage error. It prints `stdout` and `stderr`.
- To see that `run-now` opened no second app, `pgrep -f "^$CARGO_TARGET_DIR/debug/soulsync"` prints one PID.
- With no app at all, call the binary on a data folder that no app uses. It exits 1 and creates nothing:

```bash
HOME="$CARGO_TARGET_DIR" "$CARGO_TARGET_DIR/debug/soulsync" run-now --data-dir "$CARGO_TARGET_DIR/verify-no-app"
```

### Downloads

```bash
node $S/drive.mjs click 'label=Downloads'
node $S/drive.mjs rows
node $S/drive.mjs click 'row=0 >> text=Retry'
node $S/drive.mjs click 'label=Dismiss notification'
node $S/drive.mjs click 'row=0 >> text=Remove'
node $S/drive.mjs click 'role=dialog >> text=Remove Song'
```

- `rows` returns `{view: "downloads", notice, groups, rows}`. `groups` gives the headers of each table on screen. Each row has `index`, `group` (`transfers` or `needs-attention`), `status`, `songId`, `cells` and `actions`. `row=N` uses the same index.
- `songId` comes from the row's `Search` link. A queued or downloading transfer has no link, so its `songId` is `null` and it has no actions.
- `notice` is the `slskd is not configured` or `slskd is currently unreachable` banner. While it shows, an empty transfer table proves nothing.
- Without a login there are no transfers. To get Needs Attention rows in a scratch folder, add a text file source, `node $S/drive.mjs quit`, run `sqlite3 "$CARGO_TARGET_DIR/verify-scratch-data/library.db" "UPDATE songs SET status='stalled'"`, then `$S/up.sh --relaunch-app`. Never do this to another data folder.

### Sleep and wake

```bash
node $S/drive.mjs sleep
node $S/drive.mjs engine-log --grep 'power event|sleep:|wake:|resuming|pipeline run started'
node $S/drive.mjs wake
node $S/drive.mjs engine-log --grep 'power event|sleep:|wake:|resuming|pipeline run started'
```

- Sleep writes `power event event=Sleep origin="simulated"` and `sleep: pausing scheduled runs and transfer polling`.
- Wake writes `power event event=Wake origin="simulated"` and `wake: waiting for slskd to report logged in`.
- `slskd is logged in, resuming` follows only after two logged-in checks in a row, 5 seconds apart. The engine writes no line for each check. A scratch run has no login, so the line never appears there.
- Both commands exit 1 while the engine is off.

### engine.log

- `engine-log` prints `{path, matched, lines}`. It returns the last 50 lines, or the last `--lines <n>`. `--grep` takes a JavaScript regular expression, which has no `(?i)` flag. `matched` counts every match, so a larger number than the lines shown means older ones were cut.
- Readiness lines are `slskd logged in listen_port=N`, `yt-dlp ready` and `dest root available`.
- It reads only the current `engine.log`, not the rotated `engine.log.1` to `.3`.
- A persistent data folder keeps lines from earlier runs. Compare each line's UTC timestamp with the start of your run.

## Live window

Folders. Keep downloads and delivered files off the boot disk. Export this before every `up.sh`, `drive.mjs`, `doctor.sh`, `down.sh`, `slskd-transfers.mjs` and `slskd-cancel-transfer.mjs` call in the window:

```bash
export SOULSYNC_VERIFY_DIR="$CARGO_TARGET_DIR/verify"
$S/up.sh --test-data                      # first launch
$S/down.sh && $S/up.sh --test-data --no-build     # restart in the middle of a download
```

slskd then downloads under `/Volumes/SSD/dev/soulsync-testdata/slskd/` and delivery writes under `$SOULSYNC_VERIFY_DIR/library/<source folder>/`. Do not pass `--fresh-library` or `--purge-library` while the run's files matter.

Before you open the window, check that the data folder stores no share root from an earlier run, because `up.sh` refuses one outside the current verify folder. Run the check with the app quit:

```bash
sqlite3 "file:/Volumes/SSD/dev/soulsync-testdata/library.db?immutable=1" "SELECT key, value FROM settings WHERE key = 'library.share_root'"
```

`library.db` is a WAL database. When its `-shm` file is missing, `sqlite3 -readonly` fails with "unable to open database file", because a read-only connection cannot create the `-shm` file. `immutable=1` reads the main file without the WAL or the `-shm` file and writes nothing. It misses changes that are still in the WAL, which is empty once the app has quit.

Source rule before cutover. The only enabled source is one text file source with three well-seeded `Artist - Title` lines. Disable every other source with `label=Disable <source name>` before the first run. Click no `Search` and enqueue nothing by hand before that run. No Spotify, YouTube, Discogs or large playlist source runs in a window.

Cleanup before `down.sh`:

```bash
node $S/slskd-transfers.mjs      # must end with no transfers
node $S/drive.mjs eval 'return await window.__TAURI_INTERNALS__.invoke("delete_download", {songId: "<song id>"})'
```

- The engine removes a transfer from slskd after the download completes.
- A transfer that is still queued or downloading has no button on Downloads, and `slskd-cancel-transfer.mjs` refuses it because the engine enqueued it, not a click. Call `delete_download` for its song, as above. It cancels the transfer and deletes its partial file in `incomplete/`. A finished download stays in staging, and the pipeline's cleanup stage deletes it 7 days later. This is the one `eval` call that stands in for a button, and only for cleanup. Read the song IDs from the `songs` table.
- Then delete the delivered files under `$SOULSYNC_VERIFY_DIR/library/`.

## Gotchas

- A toast covers the buttons at the bottom right for 4 seconds, and `click` fails with `is covered by`. Click `label=Dismiss notification` or wait.
- The page headers and card labels come back in capitals, because `innerText` applies the CSS.
- A scheduled or catch-up run can start on its own, for example at launch when the daily time passed since the last run. Check the `trigger=` field of `pipeline run started` before you credit a run to `run-now`.
- With the engine off, Downloads and Activity call no engine command and show the "Built-in engine is off" banner with Open Listen and Open Settings.
- In a scratch run while the owner's installed app runs its own slskd, the engine refuses to start slskd (`other_slskd_running`) and a run ends with `Pipeline error`. That is expected.
