# Plan: a self-contained SoulSync desktop app

Status: approved by the owner for implementation on 2026-12-06. Agreed with Gemini 4 Neon on 2026-12-05: round 3 scored draft 3 at 9 of 10 with no must-fix items. Revised on 2026-12-06 for personal use, see rounds 4 to 14 in the review log. Repo state when written: `main` at `485fed3`. The review log at the end maps each finding to its change. The implementation runbook is `docs/plans/self-contained-app-runbook.md`.

## Goal

The owner, on an Apple silicon Mac with nothing else installed, opens one `.dmg`, drags SoulSync to Applications, logs in to Soulseek, picks a music folder and adds a playlist. The app then finds, downloads and delivers tracks on its schedule with no Docker, no Python, no terminal and no `.env` file. It runs light in the menu bar while its window is closed.

The app is for the owner's personal use. Publishing it, as open source or otherwise, is not a goal: Soulseek's rules bar automated clients, and sharing or selling the tool sits in a legal gray zone. The appendix "If the owner publishes later" lists the work publishing would add.

## Decision this plan asks for

The sync stack today is three Docker containers: slskd, the Python automator and the Python dashboard API. The desktop app starts them through `docker_control.rs`. Three ways to remove Docker:

| Option | What ships inside SoulSync.app | Cost | What it leaves behind |
|---|---|---|---|
| A. Rust sync engine, recommended | The Tauri app with a new sync engine crate, plus the official slskd binary as a helper | Port of about 11,100 lines of Python: `automator/` with its sources (7,811), the dashboard's sync routes and services (2,024) and `shared/soulsync_core` without `track_id.py` (1,244). `slskd_client.py` and `migrate_sources.py` are not ported, which leaves about 10,700. About 100 sync pytest tests and 20 blast-radius scenarios to port. Adds an HTTP client crate, since the Rust side makes no outbound HTTP calls today. | One language, one process, one database. No HTTP API between UI and engine. |
| B. Python sidecar | The Tauri app, slskd, and one PyInstaller onedir bundle that merges automator and dashboard sync routes into one process | Smallest port: path and settings rework in Python. A pre-build script signs every Mach-O file in the bundle, since Tauri signs nothing under `bundle.resources`. | Two languages and three processes. Two databases, `songs.db` and the app database, which cannot share a transaction. A localhost HTTP API with its own Host, CSRF and token checks. Contributors need Python and PyInstaller on top of Rust, Node and cmake. A larger bundle. |
| C. Keep Docker, automate its install | Nothing new | None | Fails the goal. Docker Desktop needs its own install and license acceptance. |

Both A and B remove Docker, remove the cross-container SQLite corruption, and delete `dashboard/library.py`, ffmpeg and the browser runtime. Both need yt-dlp outside the app bundle, because a self-updating binary inside a signed bundle breaks its signature.

The plan follows option A, and Neon's round 1 review picked A as well. Reasons:

- The Rust side already owns the library, the app database, file moves, track IDs, the folder-name rules and analysis. After yt-dlp moves out, the remaining Python uses no library that Rust lacks: its other dependencies are HTTP APIs, SQLite and file copies.
- Delivery records keyed by file ID need the sync records and the library in one database. Option B cannot do that without calls between processes.
- Option B keeps the Flask API, its security layer, PyInstaller signing scripts and a five-tool contributor setup in an open-source repo for good.

The case for B: it reuses freshly hardened Python (SPEC.md Rev 3) and could produce a working `.dmg` in a few weeks instead of months. If the owner wants a public build quickly to test interest, B is the lower-risk first step, and A could follow later at the cost of throwing B's packaging away.

Option A's main risk is porting subtle pipeline behavior. The plan contains it with golden vectors generated from the Python code, ported scenario tests, a parallel run in which the Docker stack stays the owner's live system, and one cutover after parity.

## Scope

In scope:

- A sync engine in Rust that replaces the automator and the dashboard's sync routes.
- slskd as a supervised helper, configured by the app.
- yt-dlp as a helper the app downloads, verifies and updates outside the app bundle.
- One settings store in the app database, with secrets in a 0600 file in the data folder.
- First-run onboarding that replaces `.env`, `slskd.yml` and the terminal Spotify flow.
- Library folders chosen by the user, anywhere, including the boot volume.
- A one-time importer from `data/songs.db` for the owner's history.
- Background running from the menu bar, sleep and wake handling, open at login.
- An Apple silicon `.dmg` that the owner builds on their Mac with one script, ad-hoc signed.
- A local check script, `scripts/check.sh`, that runs every test suite. The reviewer runs it before each merge.
- Removing Docker, the Python services, the Flask API and the browser runtime after cutover.
- The architecture changes listed under "Architecture changes", each tied to a phase.

Out of scope:

- Windows, Linux and Intel Mac builds.
- Publishing: open-source release preparation, a Developer ID, notarization, and GitHub-hosted CI. The repo is private, and GitHub's macOS runners use the free monthly minutes about ten times faster than Linux runners.
- A cloud or VPS deployment. The engine crate stays free of Tauri types, so a headless build stays possible later.
- Changing library, analysis, fill-empty writer or player behavior, beyond the crate move and the temp folder fix in Phase 1.
- Redesigning the sync pages. They keep their look and change only their data source, plus a notice on pages the built-in engine does not serve yet.
- A review list for titles the parser cannot split. Unparsed titles keep today's fallback.
- The Postgres migration in BACKLOG.md. This plan removes its cause, and the item can close after cutover.

## Assumptions

1. macOS 13 or later, Apple silicon only.
2. The owner's Docker stack stays the live system until cutover. Development uses the owner's own Soulseek account, Spotify sign-in, keys and playlists, read from `.env` and `data/.spotify_cache`, with a separate data folder. Only one client may log in with one Soulseek account at a time, so the built-in engine and the Docker stack never run together. A live Soulseek test runs in a short window with the Docker stack stopped, and the stack starts again right after.
3. The Anthropic title parser becomes optional. Without a key, a heuristic parser strips common YouTube noise and splits `Artist - Title` and `Title by Artist`. A title it cannot split becomes `artist = ""` and `title = raw title`, which manual search already handles.
4. Spotify sources work for playlists the user owns or collaborates on. Since Spotify's February 2026 changes, new Development Mode apps get only metadata for other playlists (research doc, section 7). The UI and README state this.
5. A license matters only when the app goes to other people. If it ever does, it carries AGPL-3.0, because libKeyFinder is GPL-3.0-or-later and the shipped tempo-cnn model is AGPL-3.0 (`webapp/src-tauri/vendor/README.md:16`, ADR-0002). Publishing would first read tempo-cnn's license text to choose between "AGPL-3.0-only" and "AGPL-3.0-or-later".

## Target architecture

### Processes

```
SoulSync.app
├── Tauri process (Rust)
│   ├── UI host, IPC commands, tray, audio server   webapp/src-tauri
│   ├── Library, app database, analysis            crates/soulsync-core
│   └── Sync engine                                crates/soulsync-sync
│        ├── HTTP to slskd on 127.0.0.1:<random port>
│        └── runs yt-dlp per playlist fetch
├── slskd helper     Contents/Helpers/slskd/, signed by our build script
└── yt-dlp helper    Application Support, updated by the app
```

The Tauri process is the only writer of the app database. slskd keeps its own state in its own app directory.

### Crates

| Crate | Owns | Depends on |
|---|---|---|
| `crates/soulsync-core` | `AppDb`, library scan and index, analysis, waveforms, audio decode, fill-empty writer, file ops, track IDs, harmonic parsing, the observer trait and change types from `events.rs`, the settings table and the secret store port. Also `build.rs`, `native/`, `vendor/`, `tests/vendored_tarballs.rs` and `examples/tempo_gate.rs`, which build and check libKeyFinder and FFTW. | No Tauri |
| `crates/soulsync-sync` | The sync engine | `soulsync-core`, no Tauri |
| `webapp/src-tauri` | Commands, `TauriObserver` and event emitting, `audio_server.rs`, tray, window, helper supervisors, onboarding glue, `dev_drive.rs` | Both crates and Tauri |

The move in Phase 0 needs these changes beyond `git mv`:

- `events.rs` splits. `LibraryObserver`, `LibraryChange`, `ChangeReason`, `IdChange`, `CoalescingObserver` and `IgnoringObserver` go to core, because `library/mod.rs:25`, `library/mutate.rs:18`, `library/aliases.rs:7` and `library/fill_empty.rs:24` import them. Only the Tauri emitter stays in the shell.
- `audio_server.rs` stays in the shell, so axum, tower-http and the `tauri://localhost` CORS rule stay out of core.
- `[profile.dev.package."*"] opt-level = 3` moves from `webapp/src-tauri/Cargo.toml:75-76` to a new workspace `Cargo.toml` at the repo root, because Cargo ignores profiles outside the workspace root.
- The `OR REPLACE` ban at `lib.rs:175-190` scans every crate's `src`, not only `CARGO_MANIFEST_DIR/src`.
- `build.rs` splits. The libKeyFinder and FFTW build goes to core. `tauri_build::build()` stays in the shell.
- The Cargo `target/` folder moves to the repo root. `.gitignore`, `.dockerignore` and README follow.
- Fixture paths stay valid, because `crates/soulsync-core` sits two levels below the repo root, as `webapp/src-tauri` does.

### AppDb

- `AppDb` in core owns the database file, WAL mode, migrations and one writer connection behind a `Mutex<Connection>`, as `library_db.rs` has today. It exposes `transaction()`, so the sync crate writes its tables through the same seam as the library. No caller holds the lock across network calls or file copies: the engine gathers results first, then writes them in one short transaction.
- `AppDb` also opens a second connection, read-only, behind its own lock, and exposes it as `read()`. Commands that only read use it. WAL mode lets this connection read while the writer commits, so a library or sync page never waits behind an engine write. A read started after a commit sees that commit. `AppDb` opens the writer first, so migrations run before the reader exists, and gives the reader the same `busy_timeout`. `AppDb::open_in_memory()`, which unit tests use, opens one connection and `read()` returns it, because two connections to `:memory:` open two separate databases. Tests of the two-connection behavior use a temp database file.
- `library_db.rs` becomes the library's repository on top of `AppDb`, instead of the owner of a private connection.
- Migrations: each crate registers an ordered migration set under its own scope, `core` or `sync`. A `schema_migrations(scope, version, applied_at)` table records what ran, with primary key `(scope, version)`. On first open, `AppDb` creates it and records `('core', 1)` up to the current `PRAGMA user_version`. The code's schema version is 3 (`library_db.rs:258,343`), and the owner's database was at 2 on 2026-12-06. After that `user_version` is no longer read.
- The data folder override from Phase 0 moves both the Application Support folder and the Caches folder, which holds `library_cache.db` (`lib.rs:44-50`).

### Sync engine modules

Each module below is deep: a small interface over behavior the Python code spreads across files. Names follow GLOSSARY.md.

| Module | Interface | Replaces | Tested through |
|---|---|---|---|
| `songs` module: `SongStore` and `SongLifecycle` | One Rust module. `SongStore` holds all SQL on `songs`, `source_songs`, `album_files` and the delivery tables, including metadata updates such as `tracklist_json`, `last_upgrade_check`, `failed_peers_json` and `local_path`. Its status-changing functions are private to the module, so only `SongLifecycle` can call them, and the compiler enforces that. `SongLifecycle` has one function per transition, each checked against the allowed transitions. | SQL and status updates spread over `state.py`, `poller.py`, `delivery.py`, `api_downloads.py:251-280`, `api_search.py:94-120` | In-memory SQLite |
| `Sources` | `fetch(source) -> Vec<SourceEntry>` for text file, YouTube, Discogs and Spotify, and `sync_source(source)`, which fetches and ingests entries into songs and memberships. Creating or editing a source calls `sync_source`, and a "Sync source" command calls it on demand. Text file contents live in a `sources.content` column instead of loose files. | `automator/sources/*`, `youtube.py`, `data/textfiles/`, the ingest step of `main.py` | Recorded HTTP responses, a fake yt-dlp runner |
| `Pipeline` | One run: sync every enabled source, search and enqueue tracks and albums under the queue cap and retry cooldowns, run the upgrade loop with its circuit breaker, poll, deliver, and log the run in `pipeline_runs` | `automator/main.py` | Fake slskd, temp folders, in-memory SQLite |
| `TitleParser` | `parse(entry) -> Parsed` with the fallback in assumption 3 | `parser.py` | Golden vectors, a fake Anthropic client |
| `Slskd` port | Search, browse, enqueue, transfers, remove, server state. An unavailable slskd is an error, never an empty result. | `shared/soulsync_core/slskd_gateway.py`, `automator/slskd_client.py` | In-memory adapter, one recorded-response test of the HTTP adapter |
| `SearchStrategy` | `candidates(song) -> ranked files` and the album variant | `quality.py`, `selector.py`, `album_search.py`, `build_query_rounds` in `main.py` | Golden vectors generated from the Python code |
| `Transfers` | One poll step: completed, failed, stalled, alternative source | `poller.py` | Fake slskd, a temp staging folder, a fake clock |
| `Delivery` | Deliver a track or album, fan out to other source folders, apply an upgrade | `delivery.py` | Temp library folders, the blast-radius scenarios F1 to F4 |
| `Scheduler` | Run now, daily time, sleep and wake, one run at a time | `scheduler.py` and the settings-table trigger flags | Fake clock |
| `EngineSettings` | Typed settings on the core settings table. Secrets go through the core secret store port. | `.env`, the `settings` table, `sources.yaml`, `api_settings.py` | In-memory secret store |
| `EngineStatus` | One typed status: slskd state, current run, and errors such as `SlskdUnavailable`, `DestUnavailable` and `YtDlpMissing` | `/api/health`, Docker error paths, `OfflineBanner` | Unit tests on state changes |

### Delivery records keyed by file ID

The rules, which ADR-0005 records:

- A delivered track's record holds its file ID and the byte size it had when delivered. A move or folder rename keeps the record valid, so fan-out and upgrades find the file where it now is. This closes blast-radius risk 3.
- Delivery registers each placed file in the library's `files` table through a new `register_file` call, inside the same `AppDb` transaction that writes the delivery record. After the commit it asks for a rescan of the dest root, so the Listen view updates and analysis picks up the file. Today `files` rows come only from a scan (`library_db.rs:384-533`).
- A delivered album gets one row per audio file in a `delivered_album_files(song_id, source_pk, file_id, rel_in_album, delivered_size)` table, plus the album folder's path at delivery time. `rel_in_album` keeps disc subfolders such as `CD1/`. `delivered_size` may be empty, for imported files with no known size. The album's current place is the common folder of its audio files after removing `rel_in_album`. Non-audio files such as `cover.jpg`, `.cue` and `.log` (`delivery.py:830-840`) have no file ID. Album fan-out marks the membership `missing` when the audio files no longer resolve to one album folder under the dest root, other than the dest root itself or a source folder.
- `register_file` returns the live file ID when the path already has a live row, refreshing inode, size and mtime. When the path holds a vanished row, it parks that row first, as `library_db.rs:760-765` does, because `files.abs_path` is unique.
- Adoption: when a delivery finds a file of the same name in the target folder, it adopts that file if the sizes match, or if the file's file ID has a delivery record whose recorded size equals the incoming size. The second rule covers a file that a fill-empty write changed, so Retry, a duplicate playlist row, fan-out and album redelivery stop making `(2)` copies. Album adoption uses the same two rules for audio files and byte size alone for non-audio files. This closes blast-radius risk 2.
- Retry keeps the old delivery records, file ID and recorded size included, so the next delivery can adopt the file. Today Retry clears `delivered_path` (`api_downloads.py:274-275`). A record is replaced only by the next delivery. Fan-out, upgrades and Play act only on memberships whose status is `delivered`.
- Upgrade placement: when the MP3 still sits under the dest root and outside the legacy `Unsorted` and `YYYY-MM` folders, the FLAC goes where the MP3 is now and replaces it. Otherwise the FLAC goes to the source folder and the MP3 stays. The new file gets the MP3's custom tags, and analysis plus a fill-empty write are queued for it. This closes blast-radius risk 1.
- Final placement uses `renamex_np(RENAME_EXCL)` instead of `exists()` plus `os.replace`, which closes blast-radius risk 4.
- Source folder renames: for a top-level folder directly under the dest root, the Tauri command for a folder rename asks the engine first whether the new name is allowed. Subfolders and share root folders skip this check. The engine refuses a name that collides with the `folder_key` of any source, soft-deleted sources included, or with the reserved `Unsorted` and `YYYY-MM` folders. Then core renames the folder, and the engine updates the source's folder when it receives the change through the observer. `LibraryChange` gains a list of folder renames as `(root_key, old_rel_path, new_rel_path)`, because today it carries only folder IDs (`events.rs:33-46`).
- A startup reconcile repairs an update the observer missed. When a source's recorded folder is gone and its delivered files now share one top-level folder directly under the dest root, and that folder passes the same name checks, the source adopts it. Reconcile never adopts a subfolder or a folder outside the dest root.

### Frontend

- A `SyncApi` interface in `webapp/src/adapters/` with the same methods as today's `SyncApiClient`, so pages need no edits when the adapter changes. Adapters: today's HTTP client, and a Tauri adapter.
- During Phases 2 to 5, an experimental "Built-in engine" switch in Settings picks the adapter. Pages the built-in engine does not serve yet show a notice instead of failing.
- Phase 5 adds `sync:changed` and `downloads:progress` events and hooks that subscribe to them, replacing page polling, the way `library:changed` works.
- `DesktopShell` keeps pick folder and reveal in Finder. Docker commands leave it. `EngineStatus` replaces `OfflineBanner`'s Docker start.
- At cutover, the HTTP adapter and the browser runtime are deleted: `HttpLibraryAdapter`, the dual field names in `normalizeTrack`, the null branches for organizer and shell, and the Flask SPA route.

### Settings and secrets

- One settings table in the app database. Library roots, engine settings and UI settings are typed views on it.
- Secrets live behind a secret store port, in one JSON file with mode 0600 in the data folder: Soulseek username and password, slskd API key, Anthropic key, Discogs token, and the Spotify client ID, client secret and refresh token. The data folder override moves the file with everything else.
- Why a file and not the Keychain, for personal use: an ad-hoc signed app gets a new code signature on every rebuild, and macOS then asks for permission before the app may read its Keychain item. That prompt would stall the engine until the owner clicks, which an unattended run cannot do. Today the same secrets sit in `.env` with mode 0644, readable by every user on the Mac, so a 0600 file is an improvement. A Keychain adapter belongs to the publishing appendix.
- The app generates the slskd API key. The user never sees it.

### slskd helper

- The build script downloads the official osx-arm64 build of a pinned slskd version and checks them against pinned sha256 values, the same way `native/vendored.rs` checks the libKeyFinder tarballs.
- Layout: `Contents/Helpers/slskd/slskd`, with slskd's real `LICENSE` at `Contents/Resources/slskd/LICENSE` and a relative symlink at `Contents/Helpers/slskd/LICENSE` pointing to `../../Resources/slskd/LICENSE`. Putting a regular `LICENSE` file or plain-text notice file in `Contents/Helpers/slskd/` fails signing, because `codesign` treats `Contents/Helpers/` as nested code. Tauri's `externalBin` is not used, because it would put slskd in `Contents/MacOS` and sign it with the app's entitlements.
- Signing order: a pre-build script signs slskd with its own entitlements file, which holds the .NET JIT entitlements, before `tauri build` runs. `bundle.macOS.files` then copies the signed folder into the bundle, and Tauri signs the app around it. The main app keeps a hardened runtime without the JIT entitlements. Signing slskd after `tauri build` would break the app's seal.
- In `tauri dev` there is no bundle, so the supervisor finds slskd in the build script's download folder under `target/`, or at a path in an environment variable.
- Phase 2 checked this layout with `codesign --verify --deep --strict` in the issue #59 prototype and confirmed it passes. Because the app is for personal use and is not conveyed to anyone, slskd's term 2(d) does not apply yet, so the question to slskd's maintainers moves to the appendix "If the owner publishes later". `spctl --assess` and notarization need a Developer ID, so they belong to the publishing appendix too.
- Config: before each launch, the app writes `slskd.yml` with mode 0600 and no secrets. It sets the shares, the share filters for `.soulsync.tmp.`, `.soulsync-dest` and `.soulsync-desktop-tmp`, `remote_configuration: false`, HTTP only, and the listen address `127.0.0.1` on a random free port. slskd reads the YAML file over environment variables only for keys the file contains.
- Environment at spawn:
  - `SLSKD_APP_DIR=<data folder>/slskd`, so the data folder override covers slskd too.
  - `SLSKD_HEADLESS=true`.
  - `SLSKD_SLSK_USERNAME`, `SLSKD_SLSK_PASSWORD` and `SLSKD_API_KEY`, so no secret sits on disk.
  - `SLSKD_PASSWORD` set to a random value per launch, replacing slskd's default web login of `slskd` and `slskd`.
  - `DOTNET_BUNDLE_EXTRACT_BASE_DIR` inside the data folder, so .NET does not write to `$HOME/.net`.
  - `DOTNET_gcServer=0`, `DOTNET_gcConcurrent=1` and `DOTNET_GCConserveMemory=9`, the .NET garbage collector settings of slskd's own Docker image. The published binary turns server GC on, which keeps one heap per core, and the clean spawn environment would otherwise leave it on. The image's `DOTNET_GCHeapHardLimit` stays out, because growth past 2 GiB would crash slskd.
- Supervision: the supervisor spawns slskd with `std::process::Command` in its own process group, writes a pid file holding the pid and process start time, polls `GET /api/v0/application` for `server` and `connectionWatchdog` state, and restarts slskd with backoff after a crash. On launch it reaps a leftover slskd whose pid file matches by pid, start time and executable path, which a force-quit of SoulSync leaves behind. On quit it sends SIGTERM, cancels the engine's slskd calls, and kills slskd after 10 seconds.
- SoulSync handles SIGTERM itself. On macOS a Tauri app killed with SIGTERM exits at once, without running its exit handlers, which would leave slskd running in its own process group. The handler runs the normal quit path, which stops slskd as above, then exits. Agents stop the app with `kill -TERM`, so every "confirm `pgrep -x slskd` prints nothing" step depends on this handler.
- After reaping, the supervisor refuses to start slskd while any other slskd process runs on the Mac, and `EngineStatus` says why. Two SoulSync instances with different data folders then never log in to the owner's account at the same time.
- Mutual exclusion with Docker until cutover, in every mode: the built-in engine refuses to start slskd while the Docker stack's slskd runs, and the Docker controls refuse to start the stack while the built-in engine runs. Both use the owner's one Soulseek account, and two logins would keep disconnecting each other. Under the data folder override, the supervisor gives slskd a free Soulseek listen port other than 50300 (`docker-compose.yml:8`). Tests cover the exclusion with a fake Docker detector.
- One app instance per data folder: on launch the app binds a Unix socket at `/tmp/soulsync-<first 16 hex digits of the SHA-256 of the data folder path>.sock`. A second launch with the same data folder connects, sends its arguments and exits, so it never starts a second engine and a second slskd. A launch with a different data folder, such as the verify skill's, runs on its own. A socket nobody answers on is stale, and the app removes it and binds again. `tauri-plugin-single-instance` is not used: on macOS it uses one fixed socket path for the app identifier, so after cutover every verify skill launch would connect to the owner's live app and exit.
- Detecting Docker's slskd: `docker ps --filter name=^/slskd$`, which sees the container whatever compose project started it. `docker_control.rs` derives its compose folder from `CARGO_MANIFEST_DIR`, which in a worktree or the installed app is not the owner's checkout, so its `docker compose ps` would miss the running container. When Docker Desktop runs but `docker ps` fails, the engine fails closed and does not start slskd.
- Signing the app: no Developer ID is set, so `bundle.macOS.signingIdentity` is `"-"` and `tauri build` ad-hoc signs the bundle. Without it, Tauri skips signing and `codesign --verify --deep --strict` fails.

### yt-dlp helper

- The app manages the helper itself. It reads the latest release from GitHub, downloads `yt-dlp_macos.zip` and `SHA2-256SUMS`, checks the hash, unpacks into a versioned folder in Application Support, and switches an `active` link atomically. It installs the helper on first launch when none is present and logs `yt-dlp ready` to `engine.log`. It checks for a new release weekly and keeps the previous version for rollback. The onedir build cannot update itself with `-U` (research doc, section 4). It starts in about 0.6 seconds, against 21 to 28 seconds for the onefile build.
- The automator uses yt-dlp twice: flat playlist listing (`automator/youtube.py:47`) and full single-video metadata for incomplete titles (`fetch_video_metadata`, `youtube.py:82-107`, called from `sources/youtube.py:84`). Full video extraction is where YouTube may require yt-dlp-ejs and a JavaScript runtime.
- A Phase 4 spike runs both calls on the current yt-dlp with and without deno. If single-video metadata needs deno, enrichment switches to YouTube's oEmbed endpoint, which `POST /api/sources/probe` already uses for playlists. oEmbed gives the channel name and no description, so the parser loses the description as context. If flat listing itself needs deno, the app downloads deno with the same updater.

### Background running and sleep

- Closing the window keeps the app running in the menu bar with a tray menu: open, run now, pause, quit.
- Closing the window destroys its webview unless music is playing, which frees about 230 MB, the memory of WebKit's page and GPU processes measured on 2026-12-06. A paused track counts as not playing. While music plays, closing hides the window instead. When playback ends while the window is hidden, the app destroys the window. Opening from the tray creates a new window, which takes about a second, and restores the last route. The Up Next queue does not survive a destroyed window, because `playerStore.ts` keeps it in memory only. Rust does not know the playback state today, so the frontend reports play, pause and end to Rust. The route restores through `App.tsx`'s router, and a recreated window applies `dev_drive.rs`'s `keep_page_running` again in debug builds.
- The engine runs on its own tokio runtime, separate from the one Tauri uses for commands. That runtime sets each of its threads to the macOS utility quality-of-service class when the thread starts. macOS then gives the player, the UI and the audio server the CPU first. The utility class is used, not the background class, because the background class also throttles disk and network, which would slow downloads. A setting hides the Dock icon while the window is closed.
- An "Open at login" toggle registers the app with SMAppService through the `auto-launch` crate's SMAppService mode, or `objc2-service-management` directly. The UI handles the `requiresApproval` state by sending the user to System Settings. tauri-plugin-autostart is not used, because it writes a LaunchAgent plist or uses AppleScript (research doc, section 5).
- Stall timers count active time, not wall-clock time. Each poll tick adds the seconds since the previous tick to a download's stall counter, but only while the engine runs and slskd reports logged in, and never more than one poll interval per tick. The 24-hour track timeout and the 7-day album timeout (`poller.py:54-56`) compare against that counter. A sleep, a quit, a shutdown, a crash or a network outage therefore never marks downloads stalled. The Python code compares wall-clock timestamps (`poller.py:567-579,976-990`), which only works while the laptop never stops.
- The engine listens for macOS sleep and wake notifications. On sleep it pauses the scheduler. After wake it waits until slskd reports logged in on two checks a few seconds apart before any search, so a stale connection never marks songs `not_found`.

### Onboarding

A first-run window with four steps, each one changeable later in Settings:

1. Soulseek account: log in, or pick a new username, which the Soulseek server registers on its first login. The step states the network's sharing etiquette.
2. Library folder, anywhere. Optional share folder, defaulting to the library folder. Optional downloads folder, defaulting to Application Support.
3. Optional keys: Anthropic and Discogs. Spotify uses the authorization code flow the automator uses today: the user pastes their Spotify app's client ID and client secret, and connects in the browser through the loopback redirect `http://127.0.0.1:8888/callback` (`automator/sources/spotify.py:36`) with the scopes `playlist-read-private playlist-read-collaborative`. The engine refreshes the token with the client secret. The owner's existing refresh token is imported, so the owner never repeats the browser step. PKCE belongs to the publishing appendix.
4. A port forwarding note for sharing. Phase 7 checks whether slskd's API reports the listen port as reachable, and shows that state if it does.

### Library folders

- The library has a dest root, which the engine delivers into, and an optional share root. Both are explicit settings.
- Gone: the `/Volumes/SSD/MUSIC/SoulseekSync` default (`library/mod.rs:52`, `desktopShell.ts:72`, `SettingsPage.tsx:410,628`), the share root inferred from a `/Volumes/<vol>/<subdir>` layout (`mod.rs:340-355`), the "SSD Music" label (`mod.rs:512,517`), "SSD" in UI copy, and `LibraryRootConfig.ssd_mounted`, which becomes `dest_available`.
- Temp folder for fill-empty writes: `desktop_temp_dir` (`file_ops.rs:151-163`) returns `<mount>/.soulsync-desktop-tmp`. For a library on the boot volume the mount is `/System/Volumes/Data`, which is root-owned, so every write would fail. New rule: on the boot volume, use `<data folder>/tmp` when the data folder is on the boot volume too. By default it is, in Application Support, on the same APFS volume as `~/Music` and outside every library root. When the data folder override points at another volume, as the SSD test data folder does, use `$TMPDIR/soulsync-desktop-tmp`, which is on the boot volume. Keep `<mount>/.soulsync-desktop-tmp` for other volumes. `ensure_temp_dir` still checks that the folder and the file share a volume.
- The `.soulsync-dest` sentinel: delivery requires it on every dest root, as `delivery.py:329-344` does today. When the user picks a dest root without one, the app writes it and records its UUID. It never overwrites an existing sentinel, and adopts its UUID instead. The settings migration adopts it too: on 2026-12-06 `/Volumes/SSD/MUSIC/SoulseekSync/.soulsync-dest` existed. `dest_available` is true when the sentinel is present and its UUID matches the recorded one, so delivery pauses while a removable volume is missing. This generalizes `is_ssd_mounted`. Today only the `init-dest` CLI writes the sentinel (`delivery.py:265-326`).
- Migration of the owner's settings runs once in Phase 1, when the settings table is empty. It has three cases:
  - `config.json` exists: its `root_path` becomes the dest root. The file stores nothing else.
  - No `config.json`, but the app database already holds file records: the dest root becomes `/Volumes/SSD/MUSIC/SoulseekSync`, the default the app has used through `load_config`'s fallback (`library/mod.rs:1320-1326`). This is the owner's case: on 2026-12-06 their app folder held only `library.db`.
  - Neither, a fresh install: both roots stay unset, and onboarding asks for them.
  In the first two cases, migration runs `derive_safe_share_parent` (`library/mod.rs:340-354`) once to compute the share root, so the owner keeps `/Volumes/SSD/MUSIC` as the share root. Then Phase 1 removes the inference and `DEFAULT_ROOT_PATH`.

## Architecture changes beyond Docker

Each change names its phase. Changes with no phase to pay for them are left out.

1. Crate split into core, sync and shell, with the details under "Crates". Phase 0.
2. `AppDb` as the one database seam, and one settings store. Phases 0 and 1.
3. Boot-volume temp folder and explicit library roots. Phase 1.
4. Delivery records keyed by file ID, under the rules above. Phase 5. ADR-0005.
5. The `songs` module: `SongStore` holds all SQL on song tables, and module privacy lets only `SongLifecycle` change a status. A repo invariant test forbids SQL that names `songs`, `source_songs`, `album_files` or the delivery tables anywhere except `SongStore`, the sync crate's migrations and the Phase 6 importer. It sits next to the existing `OR REPLACE` ban. Phase 3.
6. Text file source contents in the database. Phase 3.
7. `SyncApi` seam in Phase 3, event hooks in Phase 5.
8. `EngineStatus` replaces `/api/health` and `OfflineBanner`'s Docker paths. Phase 2, extended through Phase 5.
9. One helper in `commands.rs` for the repeated `spawn_blocking` and `map_err` pattern, done while adding engine commands. Phase 3.
10. Delete duplicated code at cutover: `dashboard/library.py` (1,468 lines), `/api/library/*`, ffmpeg, `HttpLibraryAdapter`, `automator/slskd_client.py`, the unused `slskd-api` requirement, `docker_control.rs`, the Docker card. Phase 6.
11. A local check script, `scripts/check.sh`, in place of hosted CI. Phase 0.
12. `AppDb.read()`, a read-only connection for commands that only read. Phase 0.
13. Engine threads at the utility quality-of-service class, and a window that frees its memory on close. Phases 3 and 7.

Left as they are: `LibraryState` and the library modules, which are deep already. The analysis and fill-empty writer modules. `playerStore.ts`.

## Phases

Each phase is one pull request, except Phase 6, which is two. The app works after every phase, and the owner's Docker stack stays the live system until Phase 6.

### Phase 0: groundwork, size M

- Cargo workspace and the crate split under "Crates", with no behavior change. `AppDb` with migration registration, `transaction()` and `read()`, and `library_db.rs` moved onto it, with its read-only queries on `read()`.
- `scripts/check.sh` runs `cargo test --workspace`, `cargo clippy --workspace --all-targets -- -D warnings`, the frontend typecheck, `vitest run`, `pytest` until Phase 6 removes the Python, and the vendored tarball hash check. It exits non-zero on any failure and prints one summary line per suite. It runs `npm ci` in `webapp` when `node_modules` is missing, as in a fresh worktree. It finds pytest in the checkout's `.venv`, or else in the main checkout's `.venv` through `git rev-parse --git-common-dir`, and fails with a clear message when neither exists. It runs pytest with `PYTHONPATH` set to the checkout's own `shared/`, because the owner's venv installs `soulsync_core` in editable mode from the main checkout, which would otherwise test main's code.
- The verify skill works from any checkout: `SKILL.md` sets `S` from the checkout the agent is in, not the main checkout's path, and `lib.sh` defaults to the workspace `target/` at the repo root when `CARGO_TARGET_DIR` is unset. Runs still share port 5173 and one temp folder, so only one verify run happens at a time. The reviewer runs it on the PR branch before every merge and pastes the summary into the review.
- A golden vector script runs the Python `quality`, `selector` and `build_query_rounds` over synthetic inputs and writes JSON under `shared/fixtures/`. Later Rust tests assert the same outputs, as `track_id_vectors.json` and `sanitise_vectors.json` do today.
- A data folder override for development and the verify skill. It moves the Application Support and Caches folders, so test runs never touch the owner's `library.db` or caches. From Phase 1 it also moves the secret file.
- `CODING_STANDARDS.md` at the repo root, written from this plan's rules, so the reviewer's code-review skill can cite them: no SQL on song tables outside `SongStore`, no `OR REPLACE`, no database lock held across network calls or file copies, typed error enums on new public crate APIs, while code moved unchanged in Phase 0 keeps its `Result<T, String>`, no `unwrap` or `expect` outside tests and startup, external JSON parsed into typed structs at the adapter, and glossary names for modules and types.
- Fix the six clippy warnings that `cargo clippy --all-targets` reported on 2026-12-06: three redundant closures, two `sort_by_key` suggestions and one complex type. Then `scripts/check.sh` can fail on any clippy warning.
- Done when: `scripts/check.sh` passes in a fresh worktree on the owner's Mac, `cargo tree -p soulsync-core` and `cargo tree -p soulsync-sync` show no Tauri crate, and the verify skill passes on the moved code.

### Phase 1: settings, secrets and library folders, size M

- The settings table, typed views, and the secret store port with its file adapter. Migrate the library roots in the three cases under "Library folders", computing the share root once.
- Explicit dest root and share root, `dest_available`, the sentinel written by the app, the boot-volume temp folder rule, and removal of the `/Volumes/SSD` assumptions and labels.
- Done when: the verify skill's own test library, which `lib.sh` builds under `$TMPDIR` on the boot volume, gets fill-empty writes in the running app. The settings migration passes Rust tests for each of its three cases on synthetic temp fixtures, without a scan and without starting the analysis service. No agent ever opens the app with the owner's root or a copy of the owner's app data, because that root is the real library on `/Volumes/SSD/MUSIC` and fill-empty writes would change the owner's files. The fresh macOS user account check waits for Phase 7, where the owner creates the account.

### Phase 2: slskd helper, size M

- Pinned download with hash check, the `Contents/Helpers/slskd/` layout, our signing step with slskd's own entitlements, generated config, env secrets, the supervisor with pid-file reaping, and mutual exclusion with Docker.
- A test data mode for the verify skill. `up.sh` keeps `HOME` and `CFFIXED_USER_HOME` set to its isolated home, so WebKit and AppKit still write nothing under the owner's `~/Library`, and adds the data folder override pointing at the persistent test data folder. In that mode `doctor.sh` looks for `library_cache.db` in the override folder. The library root stays the skill's own test library. The secret file and the engine's records then survive between runs in the override folder.
- The experimental "Built-in engine" switch, `EngineStatus` showing slskd's state, and a minimal Soulseek username and password form in Settings. Onboarding replaces the form's first-run role in Phase 7.
- The single-instance guard, the Docker slskd detection, the SIGTERM handler and the other-slskd refusal, as "slskd helper" describes.
- Done when: under the data folder override, in a live window with the Docker stack stopped, the app logs in to the owner's Soulseek account with slskd on a listen port other than 50300, and the Docker stack is running again afterwards. While the Docker stack runs, the app refuses to start slskd and says why. A second launch focuses the first window and starts no second slskd. It restarts slskd after `kill -9` of slskd. After `kill -9` of SoulSync and a relaunch, exactly one slskd runs. No slskd is left after a normal quit or after `kill -TERM` of SoulSync. `codesign --verify --deep --strict` passes on the built app.

### Phase 3: engine core, sources CRUD, text file source and manual search, size L

- The engine's own tokio runtime, with its threads at the utility quality-of-service class, as "Background running and sleep" describes.
- Engine tables via `AppDb`. `SongStore`, `SongLifecycle` and its invariant test, the `Slskd` port over reqwest with rustls, `SearchStrategy` with golden vectors.
- Sources CRUD and the text file source, with contents in the database. `sync_source` ingests text file lines into songs and memberships on create, on edit and from the "Sync source" command. Phase 3 splits `Artist - Title` lines directly. Phase 4 adds `TitleParser` for other lines.
- Manual search: search, browse a peer, enqueue a file or a folder.
- `SyncApi` interface and Tauri adapter for these calls. The commands helper.
- Done when: golden vectors pass, and the verify skill, on the test data folder and in a live window with the Docker stack stopped, creates a text file source, sees its songs, opens manual search for one, and enqueues a file that slskd starts downloading.

### Phase 4: external sources and title parsing, size L

- The yt-dlp helper and its updater, the deno spike, YouTube. Discogs, porting the locked-item filter that `_is_item_unavailable` already implements (`automator/sources/discogs.py:30`). Spotify with the authorization code flow and token refresh, using the owner's client ID, client secret and refresh token copied into the test data folder's secret file. `TitleParser` with the Anthropic adapter and the heuristic fallback. Source probe and the Discogs tracklist cache.
- Spotify may return a new refresh token on a refresh. When it does, the engine stores it in its own secret file. Before cutover, the agent also writes it into `data/.spotify_cache`, after backing that file up, so the Docker automator keeps working.
- Done when: each source type passes on recorded fixtures, and in the running app on the test data folder, one of the owner's real sources of each type, read from `data/songs.db` without changing it, lists its tracks. A soft-deleted source's config may be used: on 2026-12-06 the only Discogs source, 14, was soft-deleted. For live title parsing, pick a small YouTube playlist such as source 17, "late night". The owner approved live calls to Anthropic on 2026-12-06, billed against their credit limit, so the title parser runs live on those sources. Automated tests still use the fake client.

### Phase 5: transfers, delivery, upgrades, scheduler and events, size L

- `Pipeline`, `Transfers` with active-time stall counters, `Delivery` under the file-ID rules, fan-out, upgrades, `Scheduler`, sleep and wake.
- Downloads and Activity pages on the built-in engine. Events and subscription hooks replace polling.
- Port the blast-radius scenarios F1 to F4 and the delivery tests as Rust tests, with the expected results changed where the file-ID rules fix a known risk.
- A debug-only command sends the engine the same sleep and wake events that macOS sends, so tests and the verify skill exercise that code path without sleeping the owner's Mac.
- The engine writes a log to `<data folder>/logs/engine.log`, rotated at 10 MB with three old files kept. Each pipeline run logs its start, its counts and its end, and every error logs its cause. An agent checking the real app after cutover reads this log and the database, because it cannot drive the real app's window.
- `soulsync run-now`: launching the app binary with this argument tells the running instance, through the single-instance socket, to start a pipeline run. With no running instance it prints an error and exits non-zero, and opens no window.
- Live runs before cutover use only a text file source of three tracks in the test data folder, with every other source disabled, so a test run never downloads a whole playlist onto the nearly full boot disk.
- Done when: in a live window with the Docker stack stopped, a full run on the owner's account delivers those tracks into the test library, survives an app restart mid-download and a simulated sleep and wake, and all ported scenarios pass. A real sleep is part of the owner's check in Phase 7.

### Phase 6: cutover, size M

Phase 6 lands as two pull requests, each with its own spec: 6a adds the importer and the switch, and 6b deletes the old stack. 6a also changes the verify skill's `down.sh`: after cutover the live app writes to the owner's app folder all the time, so the isolation check looks at the test process, its environment and `lsof -p`, instead of diffing that folder. The owner approved on 2026-12-06 that the agents run the cutover themselves while the owner is away. 6b merges only after the switched app has completed a full pipeline run with no errors in `engine.log`.

The importer:

- Refuses to run unless the Docker stack is stopped and the engine tables are empty. A "reset engine data" action clears test data first. Under the data folder override it skips the Docker check, so the read-only dry run in cutover step 2 works while the owner's stack keeps running. It never starts slskd, the analysis service or the fill-empty writer, and it only reads library files.
- Opens `songs.db` read-only and never changes it, so it stays as the backup.
- Runs from the command line with no window: `soulsync import --songs-db <path> --env <path> --spotify-cache <path>`. It prints its report and exits non-zero on any error.
- Rewrites container paths with the host paths in `.env`: `/downloads` to `DOWNLOAD_DIR`, `/dest` to `DEST_DIR`, `/share` to `SHARE_DIR`, and `/data` to the repo's `data/` folder. On 2026-12-06 `DEST_DIR` and `SHARE_DIR` matched the roots the settings migration computes. When they differ, the importer stops and reports both.
- Imports the secrets: `SLSK_USERNAME`, `SLSK_PASSWORD`, `SOULSEEK_SYNC_ANTHROPIC_KEY`, `DISCOGS_TOKEN`, `SPOTIFY_CLIENT_ID` and `SPOTIFY_CLIENT_SECRET` from `.env`, and the refresh token from `data/.spotify_cache`, into the secret file. `DOWNLOAD_DIR` becomes the downloads folder. The slskd API key is generated fresh.
- Copies text file contents from `data/textfiles/` into `sources.content`. A missing file gives an empty `content` and a warning in the report. On 2026-12-06 `data/textfiles/` held no file for the active source 12, "Theo".
- Turns on the built-in engine setting, so the installed app starts the engine without a click in Settings.
- Keeps every `sources.id` as it is, so memberships and song rows keep pointing at the right source. Imports `pipeline_runs` for the Activity history and the `scheduled_time` setting.
- Matches delivered tracks to file IDs through a scan, and album audio files into `delivered_album_files`. A delivery it cannot match, such as a file moved before cutover, stays `delivered` with no file ID and appears in the report.
- Recorded delivered size: for album files, the Soulseek size in `album_files.size`. An album audio file with no unique `album_files` match follows the track rule. For a track, its current size when the app database has no fill-empty write for the file. A file counts as written when its analysis row has `fill_empty_write = 'done'`, or a non-empty `written_key` or `written_bpm`, because a later analysis overwrites `fill_empty_write` and keeps the written values (`library_db.rs:857-894`). Otherwise the size is left empty, because about half the library already had key and BPM written into it and `songs.db` keeps no delivered size for tracks. With an empty size, adoption falls back to matching the current size, as today.
- Keeps the 53 orphan song rows of hard-deleted sources 6 and 11 (SPEC.md:130) as they are.
- Status changes, because the new slskd starts with an empty transfer list:
  - `queued`, `downloading` and `searching` become `new`, and their `album_files` rows are deleted.
  - `upgrade_queued`, and `upgraded` whose staged FLAC is gone, follow `_restore_failed_upgrade_status` (`poller.py:410-466`). With `date_delivered` set, the song returns to `delivered` with `selected_format = 'mp3'`, so the upgrade loop checks it again (`state.py:629-630`). Without it, the song becomes `downloaded` when its staged MP3 exists, and `new` otherwise.
  - `upgraded` stays when its staged FLAC still exists.
  - `downloaded` stays when its staged file still exists, with the path rewritten so delivery picks it up. Otherwise it becomes `new` with `local_path` cleared, and an album's `album_files` rows are deleted.
- Reports counts of sources, songs, memberships and deliveries, matched and unmatched.

The cutover, run by an agent after 6a merges.

How the agent launches an app here: it runs the bundle's binary from its own shell with `nohup <bundle>/Contents/MacOS/soulsync [--background] >/dev/null 2>&1 &`, never with `open`. `/Volumes/SSD` is an external volume, and macOS asks once per app identity before an app may read a removable volume. An ad-hoc signed build gets a new identity with every build, so a build started with `open` would wait on that prompt while the owner is away. A binary started from the agent's shell counts as T3 Code for that check, and T3 Code may already read and write `/Volumes/SSD`. When the owner later opens the app themselves, macOS asks them once.


1. Find the owner's running SoulSync, record its bundle path from `ps -o command= -p <pid>`, and stop it with `kill -TERM <pid>`. AppleScript quitting needs an Automation permission the agent lacks. On 2026-12-06 the app ran from `webapp/src-tauri/target/release/bundle/macos/SoulSync.app` in the owner's checkout, and `/Applications/SoulSync.app` did not exist. After it exits, back up the owner's app folder `~/Library/Application Support/com.soulsync.desktop/` with its `-wal` and `-shm` files, `.env`, `data/.spotify_cache`, and `data/songs.db` with `sqlite3 .backup`, into `/Volumes/SSD/dev/soulsync-backups/<date>/`. Check every copy by checksum. Then make one consolidated copy with `sqlite3 "<app folder>/library.db" ".backup <backup>/library-consolidated.db"`, because the old app has no SIGTERM handler and leaves recent changes in `library.db-wal`, 4.1 MB on 2026-12-06 against 745 KB in `library.db`. If the cutover does not continue right away, relaunch the old bundle from the shell as above.
2. Dry run: make a fresh throwaway override folder, put a copy of `library-consolidated.db` in it as `library.db`, and run the importer from the command line against a copy of `songs.db`. It reads the real library without writing to it. Compare the report with `songs.db`, then delete the throwaway folder. Never open it in the app's window.
3. Wait until `pipeline_stage` in `songs.db` is empty and `next_run_at`, stored in UTC, is more than an hour after `date -u`. Make sure the old SoulSync is not running. Stop the Docker stack with `docker compose stop`, run from the owner's checkout, which stops only this project's containers. Then back up `data/slskd/` and take a fresh `sqlite3 .backup` of `songs.db`, since Docker could write to both until it stopped.
4. Build the release app, install it to `/Applications/SoulSync.app`, and run its importer from the command line against the real files. Then launch it from the shell as above.
5. Wait until `engine.log` shows slskd logged in, `yt-dlp ready`, and the dest root available. If it shows a permission error on `/Volumes/SSD`, roll back and follow the runbook's fallback: Phase 7's code still lands, and the cutover, 6b and the Phase 7 install wait for the owner's return. The owner then repeats steps 1 and 3 to 6 into a fresh backup folder and opens the app normally in step 4, so macOS asks once for access to `/Volumes/SSD`. Then run `soulsync run-now`. Check with `engine.log` and read-only queries on `library.db` that the sources and songs match the report and one full pipeline run completed with no errors.
6. Rollback when step 4 or 5 fails:
   1. Stop the new app with `kill -TERM` and confirm `pgrep -x slskd` prints nothing.
   2. If the new app received a rotated Spotify refresh token, write it into `data/.spotify_cache` with mode 0600.
   3. Delete the owner's app folder and restore it from the backup, so no `-wal` file from the new app meets the restored `library.db`. Check the restore by checksum.
   4. Delete `/Applications/SoulSync.app`.
   5. Run `docker compose start` and confirm all three containers run.
   6. Relaunch the recorded old bundle from the shell as above, and report.
   `songs.db` was never written, so the Docker stack resumes where it stopped.

The Docker stack stays stopped after a successful cutover, and its containers and images stay in Docker Desktop for the owner to remove. Docker Desktop itself keeps running, because other projects use it.

6b then deletes `docker-compose.yml`, both Dockerfiles, `automator/`, `dashboard/`, `shared/soulsync_core/`, the Python tests, the golden vector script, the `pytest` step in `scripts/check.sh`, `docker_control.rs`, the HTTP adapters, the browser runtime, and the Docker guard in the verify skill's `page-client.js`. Keep `shared/fixtures/`, including the standalone audio generators in `shared/fixtures/tags/`. The golden JSON files stay as the Rust tests' reference. Update README, GLOSSARY ("Sync stack" becomes "Sync engine"), ADRs and BACKLOG.

Done when: the installed app runs the owner's library on the built-in engine, the report's counts match `songs.db`, a full pipeline run completed with no errors, and after 6b `git grep -il docker` lists only docs about history.

### Phase 7: menu bar app and installer, size S

- Tray, open at login, the Dock icon setting, the window that frees its memory on close, and the onboarding window.
- `--background`: launching with this flag starts the app with no window, only the tray. The login item uses it, and an agent uses it to measure the app with its window closed, because the agent cannot click a window's close button in a release build.
- `.dmg` bundle target for Apple silicon. `scripts/build-dmg.sh` builds and ad-hoc signs it on the owner's Mac. It sets `CI=true`, because Tauri's `.dmg` script otherwise drives Finder with AppleScript, which needs an Automation permission the agent lacks. A `.dmg` built locally has no quarantine flag, so it opens without a Gatekeeper prompt there. Copied to another Mac, it needs one "Open Anyway" click in System Settings.
- README: how to build the `.dmg` and how to install it.
- Done when, before merge: the `.dmg` builds, the onboarding window passes the verify skill on an empty test data folder, and the release build launched with `--background` on the test data folder keeps SoulSync and slskd together under 350 MB, measured with `ps`. The installed app is live on the owner's account by then, so this check runs in a post-cutover live window, as the runbook's "Live windows" describes.
- After the Phase 7 PR merges, an agent installs the `.dmg` build over `/Applications/SoulSync.app`: copy the Phase 6 bundle aside, stop the app with `kill -TERM`, confirm `pgrep -x slskd` prints nothing, install, launch from the shell with `--background` as Phase 6 describes, and wait for `engine.log` to show slskd logged in. On failure, put the Phase 6 bundle back and relaunch it.
- Left for the owner, who will test these on return: onboarding in a fresh macOS user account, one real sleep of the Mac during a run, and turning on "Open at login", which macOS may ask the owner to approve in System Settings.

## ADRs to write

- 0004: The sync engine runs inside the desktop app, with slskd as the only bundled helper process. Records option A over B and C.
- 0005: The app database holds the sync engine's records, and delivery records point at file IDs. This reopens the separation in ADR-0001's context and in GLOSSARY.md's "App database" entry, because one process now owns both.
- Update 0002: the tempo-cnn port shipped. If the app is ever published, it is AGPL-3.0.

## Risks

| Risk | Effect | Mitigation |
|---|---|---|
| The port misses a behavior the Python code handles | Wrong file chosen, duplicate deliveries, stuck songs | Golden vectors, ported scenarios, parallel run, importer report |
| Soulseek's rules bar "automated clients (robot/bot)" (slsknet.org/news/node/681) | The network could ban the account | Personal use carries the same risk as the Docker setup today. Defaults that share files and rate-limit searches, with slskd's full client features. Not legal advice. |
| YouTube changes break yt-dlp, or require a JavaScript runtime | YouTube sources stop updating | App-managed updates with rollback, the deno spike, the oEmbed fallback, a clear error in `EngineStatus` |
| Spotify's February 2026 limits | Followed playlists list no tracks for new apps | Stated in the UI and README |
| slskd's LICENSE placement fails codesign | No signed build with slskd | Settled by the Phase 2 prototype on issue #59. A regular `LICENSE` or notice file in `Contents/Helpers/slskd/` fails signing. Keeping `LICENSE` at `Contents/Resources/slskd/LICENSE` with a relative symlink at `Contents/Helpers/slskd/LICENSE` pointing to `../../Resources/slskd/LICENSE` passes `codesign --verify --deep --strict`. Asking slskd's maintainers about term 2(d) moves to the publishing appendix. |
| Two clients log in to the owner's one Soulseek account | They keep disconnecting each other | Mutual exclusion in every mode. Live tests stop the Docker stack for a short window and start it again. |
| Spotify rotates the refresh token during development | The Docker automator's token stops working | The agent writes the new token into `data/.spotify_cache` after a backup |
| The agent-run cutover fails | The owner comes back to a broken sync | Checked backups first, a dry run, and a rollback that restarts the Docker stack. `songs.db` is never written. |
| The window frees its memory on close | The Up Next queue is lost when a closed window is destroyed | Destroy only when nothing plays. Saving the queue is left out until the owner asks. |
| The public fork from before ADR-0002 | Pushing GPL or AGPL code to it would breach the licenses | Do not push to it |

## Owner decisions

Answered on 2026-12-05:

1. Option A, the Rust sync engine.
2. Keep the app running in the menu bar when the window closes, with an "Open at login" toggle.

Answered on 2026-12-06:

3. The app is for personal use and may never be published. The owner approved four changes: Phase 7 shrinks to the menu bar app and a local Apple silicon `.dmg`, a local check script replaces hosted CI, the window frees its memory on close unless music plays, and `AppDb.read()` plus utility-class engine threads keep the UI responsive. The Developer ID, the publishing route and the Soulseek publishing risk move to the appendix "If the owner publishes later".
4. Apple silicon Macs only.
5. Way of working: Claude Fable 5.2 at effort high runs the implementation session and only orchestrates and coordinates. Every subagent that writes code, researches or does any other task is Gemini 4 Neon at thought level xhigh. Claude Opus 5.5 at effort high reviews each phase's pull request after Neon delivers it, and a phase merges only when that review passes. This replaces the 2026-12-05 rule of an xhigh Opus review. The runbook is `docs/plans/self-contained-app-runbook.md`.

Defaults the owner accepted on 2026-12-06 by approving the plan:

6. Delete the browser runtime at cutover.
7. The upgrade placement rule: the FLAC replaces a moved MP3 where it now is, when it is under the dest root.

Answered on 2026-12-06, later the same day, so the owner can be away for the whole run:

8. Use the owner's own Soulseek account, Spotify sign-in, keys and current playlists. No test account.
9. Live calls from the app to its providers are approved for this run: Anthropic for title parsing, billed against the owner's credit limit, plus Spotify, Discogs, YouTube and Soulseek.
10. The agents run the cutover themselves, check it themselves, and need no owner sign-off at any step.
11. The fresh macOS user account check and the real sleep test are skipped. The owner tests them on return.
12. Secrets live in a 0600 file instead of the Keychain, because Keychain prompts after each rebuild would stall an unattended engine.

## Acceptance criteria for the whole plan

- The owner's library syncs on the built-in engine from the installed app, with an app restart and a simulated sleep in between. The owner checks a fresh macOS user account and a real sleep on return.
- The owner's library, custom tags, sources, song history and delivered files carry over, and the importer report matches `songs.db`.
- No code in the repo starts, configures or talks to Docker, and no Python ships in the app.
- `scripts/check.sh` passes in a fresh clone on the owner's Mac. Before Phase 6 removes the Python, a fresh worktree is enough, because a fresh clone has no venv.
- With the window closed and nothing playing, SoulSync and slskd together use under 350 MB in Activity Monitor. Today the Docker stack's three containers use 340 MB, plus Docker Desktop's own processes of about 400 MB and its Linux virtual machine.
- The player and the Finder pane respond as they do today while the engine runs a full pipeline.

## Appendix: if the owner publishes later

None of this is planned. It is the list of work publishing would add.

- A Keychain adapter behind the secret store port, one item holding the JSON object, so other users' secrets do not sit in a file. With a Developer ID the signature stays stable across updates, so the Keychain prompts stop.
- Spotify sign-in through PKCE, so a published app ships no client secret.
- A Developer ID, 99 USD a year, to sign and notarize, confirmed with `spctl --assess` and the notary service on the slskd layout. Without one, users click "Open Anyway" in System Settings, which macOS 15 and later require.
- An Intel `.dmg`: `build.rs` passes `CMAKE_OSX_ARCHITECTURES` and the cc target for FFTW and libKeyFinder, and the build adds slskd's osx-x64 download.
- LICENSE set to AGPL-3.0 in the form tempo-cnn allows, notices for slskd and yt-dlp, CONTRIBUTING with the build prerequisites (Xcode command line tools, cmake, Rust, Node), screenshots without personal playlists, and removal of `/Users/thanos` paths from tests and docs.
- Ask slskd's maintainers whether putting the real `LICENSE` at `Contents/Resources/slskd/LICENSE` with a relative symlink at `Contents/Helpers/slskd/LICENSE` pointing to `../../Resources/slskd/LICENSE` satisfies slskd's Additional Terms 2(d), or whether a copy at `Contents/Resources/slskd/LICENSE` alone suffices if notarization objects to the symlink. A regular `LICENSE` or notice file inside `Contents/Helpers/slskd/` fails `codesign`, and personal use conveys the app to nobody, so this question waits until publishing.
- Git history holds personal paths and screenshots. Choose a fresh repo with squashed history, or the current history after review.
- Hosted CI that builds and tests from a fresh clone, and builds the `.dmg` on tags.
- Accept Soulseek's automated-client rule risk for a public tool, which makes the tool visible to the network's operators.

## Appendix: facts this plan rests on

- The automator hard-codes `/data/songs.db` (`automator/state.py:29`) and defaults `/downloads` in about 12 places. Container paths are stored as data in `songs.local_path` and in text-file `sources.config_json`.
- The dashboard triggers the automator through flags in the `settings` table, which the scheduler polls every 10 seconds while it sleeps (`api_activity.py:59-94`, `scheduler.py:323-366`).
- The dashboard writes `/config/.env` in place and tells the user to run `docker compose up -d` after a change (`api_settings.py:27,308`).
- In the desktop app, every library feature goes to Rust and every sync feature goes over HTTP to Flask on `:5001` (`syncApi.ts:164-465`). Flask's `/api/library/*` serves only the browser runtime.
- Only `events.rs`, `lib.rs`, `commands.rs` and `dev_drive.rs` in `src-tauri/src` import Tauri.
- `webapp/src-tauri/Cargo.toml` has no HTTP client crate.
- `slskd-api==0.2.1` in `automator/requirements.txt` is never imported.
- tauri.conf.json has no bundle target besides `app`, no signing, no sidecars and no updater. The repo has no CI.
- slskd 0.26.2, dated 2026-10-23, ships self-contained osx-arm64 and osx-x64 builds of about 128 MB each (research doc, section 2).
- Tauri signs `externalBin` sidecars with the app's one entitlements file and never signs files under `bundle.resources` (research doc, section 1).
- `docker-compose.yml:44` sets the 60-second stop grace on the automator, not on slskd.

## Review log

Round 1, Gemini 4 Neon, score 6 of 10. All findings accepted after checking them against the code.

| ID | Finding | Change in draft 2 |
|---|---|---|
| N1 | Boot-volume libraries break fill-empty writes through `desktop_temp_dir` | Library folders: boot-volume temp folder rule, `dest_available`, sentinel written by the app. Phase 1 done criterion on `~/Music`. |
| N2 | `-U` does not work on the onedir build, and `fetch_video_metadata` does full extraction | yt-dlp helper: app-managed updater, spike covers both calls, oEmbed fallback |
| N3 | Albums have no file ID, risk 2 was not closed, the cross-crate transaction was impossible, upgrade placement was undefined | Delivery rules: album table, recorded delivered size for adoption, observer plus startup reconcile, upgrade placement rule, `AppDb` seam |
| N4 | Phase 3 had no way to create a song for manual search | Phase 3 adds sources CRUD and the text file source. Experimental switch with notices. |
| N5 | Test data would pollute the owner's `library.db`, and the importer missed five hazards | Data folder override in Phase 0. Importer requires empty engine tables and handles orphans, moved files, albums, text files and in-flight rows. |
| N6 | The crate split was not mechanical | Crates section lists the `events.rs` split, `audio_server.rs`, build files, profile, `OR REPLACE` test and `target/` |
| N7 | Keychain prompts per item, and secrets in `slskd.yml` | One Keychain item. Secrets as env at spawn, YAML without secrets, share filters, `DOTNET_BUNDLE_EXTRACT_BASE_DIR`. |
| N8 | Orphaned slskd, one-way exclusion, LICENSE and entitlements, universal build, grace period | Pid-file reaping, two-way exclusion, `Contents/Helpers/slskd/` signed with its own entitlements, per-arch `.dmg`, 10-second grace |
| N9 | Stall timers use wall-clock time, wake can report a stale login, SMAppService gap | Stall baseline shift, two-check settle, `auto-launch` or `objc2-service-management` with `requiresApproval` |
| N10 | Port size understated, no HTTP client in Rust, unfair "two writers" claim on option B | Corrected sizes and option B row |
| N11 | The review list was unscoped | Cut. Fallback in assumption 3. |
| N12 | Forbidding every `UPDATE songs` was too broad | `SongStore` for SQL, `SongLifecycle` for status, narrower invariant |
| N13 | Wrong dates and citations | Fixed. tempo-cnn license form checked in Phase 7. |

Neon's suggestions also adopted: resource hooks moved from Phase 3 to Phase 5 with the events, `AppDb`, text file contents in the database, and a typed `EngineStatus`.

Round 2, Gemini 4 Neon, score 8 of 10, no sign-off yet. N1, N2, N6, N7, N10, N11 and N13 resolved. The rest were partly resolved and continue below. All findings accepted after checking them against the code.

| ID | Finding | Change in draft 3 |
|---|---|---|
| R2-1 | The `SongStore` and `SongLifecycle` invariant contradicted itself | One `songs` module. Module privacy limits status changes to `SongLifecycle`. The invariant test covers SQL on song tables outside `SongStore`, migrations and the importer. |
| R2-2 | Per-crate migrations cannot share `PRAGMA user_version`, and write serialization was unspecified | `schema_migrations(scope, version, applied_at)` bootstrapped from `user_version`. One `Mutex<Connection>`, never held across I/O. |
| R2-3 | Phase 3 had no step that turns text file lines into songs | `sync_source` on create, edit and on demand. Phase 3 splits `Artist - Title` lines. |
| R2-4 | Retry cleared the records adoption needs, new deliveries had no file ID, `LibraryChange` carries no paths, album non-audio files | Retry keeps records, `register_file` in the delivery transaction, folder rename paths in `LibraryChange`, name checks including soft-deleted and reserved names, top-level-only reconcile, non-audio album files matched by size |
| R2-5 | The stall shift on wake missed quit, shutdown and crashes | Stall counters count active time only |
| R2-6 | The importer missed several statuses, `pipeline_runs` and `sources.id` | Full status table, ids kept, run history imported, delivered size seeded with care for files already written by fill-empty |
| R2-7 | slskd signing order, dev path, `spctl` without a Developer ID, env hardening, no credentials UI in Phase 2 | Pre-build signing and `bundle.macOS.files`, dev path, `spctl` in Phase 7, `SLSKD_APP_DIR`, `SLSKD_HEADLESS`, random `SLSKD_PASSWORD`, Settings form in Phase 2 |
| R2-8 | Sentinel rule unclear on the boot volume, hard-coded temp path, share root lost in migration | Sentinel on every dest root, written when absent and never overwritten. `<data folder>/tmp`. Override moves caches. Share root computed once in migration. |
| R2-9 | `automator/main.py` had no module | `Pipeline` module, in Phase 5 |
| R2-10 | Fixture generators would break at cutover, sum error, Discogs filter exists, build.rs split, sanitise vectors exist | All fixed |

Round 3, Gemini 4 Neon, score 9 of 10, signed off. R2-1 to R2-5 and R2-7 to R2-10 resolved, R2-6 partly. No must-fix items. Its implementation notes are folded in:

| ID | Note | Change in the agreed version |
|---|---|---|
| R3-1 | Restoring an upgrade must reset `selected_format` and check `date_delivered` | Importer follows `_restore_failed_upgrade_status`. A missing staged album clears its `album_files`. |
| R3-2 | The fill-empty check must also read `written_key` and `written_bpm` | Importer rule widened. Album files without a unique match follow the track rule. `delivered_size` may be empty. |
| R3-3 | Multi-disc albums have subfolders | `rel_in_album` column, album folder computed from it |
| R3-4 | `register_file` meets the unique `abs_path`, and the rename check applied to every folder | `register_file` returns live rows and parks vanished ones. The rename check covers only top-level dest folders. |

Round 4, 2026-12-06. The owner set the app to personal use and approved four changes: a smaller Phase 7, a local check script in place of hosted CI, a window that frees its memory on close, and `AppDb.read()` with utility-class engine threads. Gemini 4 Neon at thought level xhigh then reviewed the revised plan and the new runbook: score 7 of 10, no sign-off, seven must-fix findings. All were checked against the machine and accepted.

| ID | Finding | Change |
|---|---|---|
| R4-1 | pytest exists only in the owner's `.venv`, fresh worktrees have no `node_modules` | `scripts/check.sh` finds the main checkout's venv, sets `PYTHONPATH` to the checkout's own `shared/`, and runs `npm ci` when needed. The runbook's machine facts say the same. |
| R4-2 | Mutual exclusion blocked all live slskd work while the owner's Docker stack must keep running, and Phase 5 needed a real sleep | Exclusion applies to the owner's data folder only. Test mode under the override runs beside Docker on another listen port. A debug command simulates sleep and wake. A real sleep moves to the owner's Phase 7 check. |
| R4-3 | No git hook blocks pushes to `main`, and the docs were untracked | The runbook's start-up installs a `pre-push` hook and checks that the docs are on `origin/main` and that the orchestrator runs in a worktree |
| R4-4 | Phase 1 needed a fresh macOS user account | Phase 1 tests a boot-volume library under the override. The fresh account moves to Phase 7, an owner gate. |
| R4-5 | Brief and loop gaps | Implementers skip implement's code-review step, reviewers may start code-review's two sub-agents, everyone fetches before checkout, mergers run one at a time, Phase 6 has two specs |
| R4-6 | The verify skill builds the main checkout from any worktree, and parallel runs collide | Phase 0 makes the skill use the agent's own checkout and the workspace `target/`. One verify run at a time. |
| R4-7 | Phase 3 omitted the engine runtime, in-memory `read()` was undefined, stale CI wording | Phase 3 bullet added, `open_in_memory()` returns one connection for both, Phase 6 names the `scripts/check.sh` step |

Neon's optional notes also adopted: `signingIdentity` set to `"-"`, typed errors only on new crate APIs, the playback state report for the window rule, removal of the verify skill's Docker guard in 6b, and the `gh` 2.87.2 fallbacks in the runbook.

Round 5, 2026-12-06. Gemini 4 Neon at thought level xhigh re-checked the round 4 fixes: score 8 of 10, no sign-off. R4-2, R4-6 and R4-7 resolved, the rest partly. Five new must-fix findings, all checked and accepted:

| ID | Finding | Change |
|---|---|---|
| R5-1 | A named checkout of the integration branch in the orchestrator's worktree locks it, so mergers, fixers and reviewers cannot check it out | Everyone works on the integration branch from a detached HEAD at `origin/sc/p<N>-<slug>` and pushes with `HEAD:refs/heads/...`. Implementers branch from it. |
| R5-2 | The SSD test data folder put `<data folder>/tmp` on another volume than a boot-volume test library | On the boot volume the temp folder is `<data folder>/tmp` only when the data folder is on the boot volume, otherwise `$TMPDIR/soulsync-desktop-tmp` |
| R5-3 | The hook path doubled `.git`, and a dry run with nothing to push never reaches the hook | Hook at `$(git rev-parse --git-common-dir)/hooks/pre-push`, proved with one empty local commit before the dry run |
| R5-4 | Phase 0 asked for a fresh clone, which has no venv | Phase 0 says fresh worktree. The fresh clone criterion applies after Phase 6. |
| R5-5 | The verify skill hides the login keychain and wipes its home each run, so it could not use the test account | Under the override the secret store uses a 0600 file in the data folder, which also avoids a Keychain prompt per debug rebuild. Phase 2 adds a test data mode to `up.sh` and `doctor.sh`. |

Round 6, 2026-12-06. Gemini 4 Neon at thought level xhigh re-checked round 5: score 8 of 10, no sign-off. R5-2, R5-3, R5-4, R4-1 and R4-3 resolved. Five new must-fix findings, all checked and accepted:

| ID | Finding | Change |
|---|---|---|
| R6-1 | Opening the app with a copy of the owner's `config.json` would point it at the real library and run fill-empty writes on the owner's files | The migration is tested only by a Rust test on a temp copy, with no scan and no analysis. Phase 1's boot-volume check uses the verify skill's own library under `$TMPDIR`. |
| R6-2 | Test data mode dropped the verify skill's isolated `HOME`, so WebKit and AppKit would write to the owner's `~/Library` | Test data mode keeps `HOME` and `CFFIXED_USER_HOME` isolated and adds the override. `doctor.sh` checks the override folder in that mode. Phase 1 no longer needs it. |
| R6-3 | `gh` cannot infer the PR branch from a detached HEAD | The merger opens the draft PR with `--head sc/p<N>-<slug>`, and the orchestrator links it |
| R6-4 | Two runbook lines still checked out or pulled the integration branch | Both now fetch and detach |
| R6-5 | The importer's Docker check blocked the owner gate's dry run on a copy of `songs.db` | Under the override the importer skips the Docker check |

Round 7, 2026-12-06. Gemini 4 Neon at thought level xhigh re-checked round 6: score 9 of 10. Every earlier item resolved except one new must-fix finding, checked and accepted:

| ID | Finding | Change |
|---|---|---|
| R7-1 | The owner has no `config.json`: the app falls back to `DEFAULT_ROOT_PATH` without writing one. Migrating only from `config.json` would leave the owner with no roots. | Migration has three cases: `config.json`, an existing app database with the former default root, and a fresh install left for onboarding. Rust tests cover each with synthetic fixtures. |

Round 8, 2026-12-06. Gemini 4 Neon at thought level xhigh checked the R7-1 fix against `library/mod.rs` and the owner's app folder: score 10 of 10, signed off, no must-fix findings.

Round 9, 2026-12-06. The owner chose a fully unattended run: their own Soulseek account, keys, Spotify sign-in and playlists, approved live provider calls including Anthropic title parsing, an agent-run cutover with no sign-off, and the fresh account and real sleep checks left for their return. Changes: assumption 2, secrets in a 0600 file instead of the Keychain, mutual exclusion in every mode with live windows that stop and restart the Docker stack, the single-instance plugin, Spotify's authorization code flow with the imported refresh token, live runs limited to a three-track source, `engine.log` and `soulsync run-now`, the command-line importer that also imports `.env` secrets, the cutover steps with backups and rollback, and Phase 7's done line. The runbook replaced its owner gates with "Live windows" and "When to stop".

Round 10, 2026-12-06. Gemini 4 Neon at thought level xhigh checked the unattended run for safety: score 6 of 10, six must-fix findings, all checked against the machine and accepted.

| ID | Finding | Change |
|---|---|---|
| R10-1 | `tauri-plugin-single-instance` uses one fixed socket on macOS, so verify launches would join the live app after cutover, and `down.sh` would see the live app's writes as an isolation failure | Own guard: a socket in `/tmp` named by a hash of the data folder. `run-now` exits non-zero with no instance. 6a checks isolation on the test process instead. |
| R10-2 | `docker_control.rs` finds the compose folder from the build path, so a worktree build misses Docker's slskd, and a live window could restart Docker beside a running test slskd | Detection with `docker ps --filter name=^/slskd$`, failing closed. Closing a window stops the test app and checks `pgrep -x slskd` first. The orchestrator checks the stack after every live-window delegate. |
| R10-3 | The cutover would stall: a missing text file for source 12, a dry run that pollutes the test folder, no way to turn on the built-in engine, the existing sentinel ignored, `run-now` before slskd and yt-dlp are ready | Missing text files warn. The dry run uses a throwaway folder. The importer turns the engine on. Migration adopts the sentinel. yt-dlp installs on first launch. Step 5 waits for both in `engine.log`. |
| R10-4 | The old app runs from its build folder and `/Applications/SoulSync.app` does not exist, the backup copied slskd's live files, and the rollback could mix a new `-wal` with the restored database | Record the old bundle path, stop with `kill -TERM`, back up `data/slskd/` after Docker stops, and a six-part rollback that deletes before restoring |
| R10-5 | Tauri's `.dmg` script drives Finder, the window-closed memory check needs a click, and the install overwrote the live app before review | `CI=true`, a `--background` flag, and the install only after the Phase 7 merge, with backup and rollback |
| R10-6 | Three contradictions left from round 9 | Five review rounds in the loop, the importer's Docker skip only for its dry run, the file adapter in every mode |

Round 11, 2026-12-06. Gemini 4 Neon at thought level xhigh re-checked round 10: score 7 of 10. R10-4 and R10-6 resolved, the rest partly. Five must-fix findings, all accepted:

| ID | Finding | Change |
|---|---|---|
| R11-1 | The runbook still named the single-instance plugin | Runbook names the socket guard |
| R11-2 | Phase 7's memory check would start a second slskd on the owner's account beside the installed app | The check runs in a post-cutover live window that stops the installed app first. The supervisor refuses to start slskd while any other slskd runs. |
| R11-3 | SIGTERM ends a Tauri app on macOS without its exit handlers, so `kill -TERM` would leave slskd running | SoulSync handles SIGTERM through its normal quit path, tested in Phase 2 |
| R11-4 | An ad-hoc build started with `open` would wait on macOS's removable-volume prompt for `/Volumes/SSD` while the owner is away | Agents start app binaries from their shell with `nohup`, so the access counts as T3 Code's. A permission error in step 5 rolls back and leaves the cutover for the owner. |
| R11-5 | The old app leaves recent changes in `library.db-wal`, so a copy of `library.db` alone is incomplete | Step 1 makes a consolidated `sqlite3 .backup` copy, and the dry run uses it |

Round 12, 2026-12-06. Gemini 4 Neon at thought level xhigh re-checked round 11: score 8 of 10. R11-1, R11-3 and R11-5 resolved. Two must-fix findings, both accepted:

| ID | Finding | Change |
|---|---|---|
| R12-1 | The post-cutover window relaunched the installed app with `--background`, which the Phase 6 build does not know, and the check after it did not confirm a running process or a fresh login | The flag is added only once the Phase 7 build is installed. After every such delegate the orchestrator checks the process and a slskd login newer than the window, and repairs it through a Neon subagent. |
| R12-2 | A rollback on a `/Volumes/SSD` permission error had no defined next step in the runbook | A fallback: Docker and the old app run again, 6b waits, Phase 7's code lands without its install, and the final report lists the owner's remaining steps |

Round 13, 2026-12-06. Gemini 4 Neon at thought level xhigh re-checked round 12: score 9 of 10. Two must-fix findings, both accepted:

| ID | Finding | Change |
|---|---|---|
| R13-1 | The repair after a post-cutover window relaunched without stopping a stuck instance, which the single-instance guard would refuse, and it compared the login with the window's end | The repair stops the installed app first, relaunches, and waits for a login newer than the window's start |
| R13-2 | The owner's resume steps skipped a fresh backup and repeated the launch that hit the permission error | The owner repeats steps 1 and 3 to 6 into a fresh backup folder and opens the app normally, so macOS asks once |

Round 14, 2026-12-06. Gemini 4 Neon at thought level xhigh checked the round 13 fixes: score 10 of 10, signed off, no must-fix findings. The plan and runbook are ready for the unattended run.

Round 15, 2026-12-06, phase 0 review. Claude Opus 5.5 reviewed PR #44 and checked a read-only copy of the owner's app database. One factual correction and one should-fix finding, both accepted:

| ID | Finding | Change |
|---|---|---|
| R15-1 | On 2026-12-06 the owner's app database was at `PRAGMA user_version` 2, not 3, and `AppDb` did not write `user_version` after running migration 3, so a pre-PR build would rerun `ALTER TABLE tags ADD COLUMN colour` and fail with `duplicate column name: colour` | The AppDb section now states that the code's schema version is 3 and the owner's database was at 2 on 2026-12-06. `AppDb` bootstraps from whatever `user_version` it finds, runs the missing `core` migrations, and from this fix on writes the highest applied `core` version back to `user_version`. |

Round 16, 2026-12-06, phase 2 prototype. The throwaway bundle-signing prototype on issue #59 tested the planned slskd bundle layout against `tauri build` and `codesign --verify --deep --strict`:

| ID | Finding | Change |
|---|---|---|
| R16-1 | Putting a regular `LICENSE` file or a plain-text notice file inside `Contents/Helpers/slskd/` fails `tauri build` signing with `code object is not signed at all`, because Apple's `codesign` rules treat `Contents/Helpers/` as nested code | Put the real `LICENSE` at `Contents/Resources/slskd/LICENSE` and a relative symlink at `Contents/Helpers/slskd/LICENSE` pointing to `../../Resources/slskd/LICENSE`. That layout passes `codesign --verify --deep --strict`. Corrected the "slskd helper" bullets and the "Risks" row, recorded the layout and reason in ADR-0004, and moved the term 2(d) question to slskd's maintainers into the appendix "If the owner publishes later", because personal use conveys the app to nobody. |

Round 17, 2026-12-08, Phase 5 review round 3 on PR #135 (comment 7525612825). The orchestrator amended spec #101: orphan staging cleanup deletes files the engine recorded arriving and every song released, after 7 days, at most 20 per run, and keeps files no record of the engine names. ADR-0005 records the rule.

Round 18, 2026-12-11, cutover pass rule (decision: https://github.com/thanos-cost/soul-sync/issues/127#issuecomment-7626468097, applied in the successful attempt: https://github.com/thanos-cost/soul-sync/issues/127#issuecomment-7626725122). The orchestrator amended the Phase 6 pass condition: a pipeline run with `status=completed` passes when every `pipeline run error` line in `engine.log` is a source fetch failure that the old stack's `automator.log` shows with the same cause for the same source in the 7 days before the cutover. Any other error fails the run.

Round 19, 2026-12-12, 6b grep criterion (decision: https://github.com/thanos-cost/soul-sync/issues/128#issuecomment-7651871499, accepted in the Phase 6b review: https://github.com/thanos-cost/soul-sync/pull/155#issuecomment-7652509341). The orchestrator amended the 6b "Done when" line: besides docs about history, `git grep -il docker` may list a test whose only use of the word is to assert that no Docker text or control appears. `webapp/src/pages/SettingsPage.test.tsx` is that test, and spec #128's testing section asks for it.

Round 20, 2026-12-12, slskd memory in Phase 7 (check of #151 on `a571e0e`, PR #156). The built-in engine's slskd peaked near 615,000 KiB RSS, over the 350 MB line. The cause is the spawn environment: the staged slskd binary's runtime config enables .NET server GC, one heap per core, and slskd's Docker image, which the 340 MB Docker baseline measured, turns it off with `DOTNET_gcServer=0`. The clean spawn environment dropped that setting. The orchestrator added `DOTNET_gcServer=0`, `DOTNET_gcConcurrent=1` and `DOTNET_GCConserveMemory=9` to the "Environment at spawn" list, the image's settings without its heap hard limit. Evidence: `notes/p7-slskd-memory-diagnosis.md`. A no-login slskd under steady API load dropped from 615,360 KiB and 30 threads to 226,704 KiB and 23 threads.
