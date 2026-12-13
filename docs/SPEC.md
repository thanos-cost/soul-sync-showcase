# SoulSync v2 — Architecture & Engineering Specification (Rev 3)

**Baseline commit:** `4271bb1` (`main`)  
**Date:** 2026-12-02  
**Status:** Revised after Opus 5.5 Round 1 (B1–B9, I1–I12) and Round 2 (R2-B1–R2-B4 + all implementation cautions).

---

## 1. Goals & Phased Delivery Plan

1. **Webapp + Native macOS Tauri v2 Desktop App**: Modern React + TypeScript + Vite SPA (`webapp/`) served by the backend API AND wrapped in a native macOS **Tauri v2** desktop app (`webapp/src-tauri/`).
2. **SSD Destination & Playlist Subfolder Delivery**: Move `DEST_DIR` to `/Volumes/SSD/MUSIC/SoulseekSync` and `SHARE_DIR` to `/Volumes/SSD/MUSIC`. Every downloaded track and album lands in a frozen, APFS-safe playlist subfolder (`DEST_DIR/<folder_name>/...`) with multi-playlist fan-out, SSD boot-race protection, and reconciliation for existing delivered files.
3. **Full Local Media Player (SoundCloud-Style Playlist Experience)**: Browse SSD playlist folders and play, pause, stop, scrub on real decoded waveforms, queue, shuffle, repeat, and scroll smoothly through songs streaming directly from local files — working natively in Tauri (even offline when Docker is stopped) and in the browser webapp.
4. **Polished UI/UX**: Obsidian dark studio aesthetic blending **SoundCloud** (interactive waveform scrubbing, fluid stream playback) and **Bandcamp / DJ crate-digging** (crate mosaics, lossless/sample-rate badges, Stream vs Crate Table toggle, keyboard shortcuts).
5. **Architecture, Reliability & Performance Overhaul**: Eliminate cross-container drift via a narrow shared core package, fix SQLite concurrency & migration ownership, and resolve all proven pipeline, polling, delivery, upgrade, and security bugs.

### Implementation Phases (Strictly Ordered, Each Independently Tested & Committed)
- **Phase 1 — Shared Core, DB Migration, Dashboard DB/Commit Alignment & Automator Fixes**:
  - `shared/soulsync_core` (`db`, `slskd_gateway`, `quality`, `track_id`) + `shared/fixtures/` golden vectors.
  - One-time offline WAL->DELETE journal migration (`migrate-journal`) + backup CLI.
  - Schema v2 (`sources.folder_name`, `sources.folder_key`, `songs.delivered_path`, `songs.last_upgrade_check`, `source_songs`).
  - **Simultaneous dashboard DB patch (R2-B1)**: migrate `dashboard/db.py` to `soulsync_core.db.open_db(busy_timeout_ms=5000)`, wrap ALL 12 dashboard `db.commit()` sites in `transaction()`, assign unique `(folder_name, folder_key)` on source creation, add Compose `additional_contexts` for both `automator` and `dashboard`.
  - Audit & migrate ALL `.commit()` sites across the entire repo (29 in `state.py` + 2 `poller.py` + 2 `scheduler.py` + 1 `migrate_sources.py` + 12 `dashboard`) to `transaction(conn)` — enforced by a repo-wide lint test forbidding raw `.commit()` and `OR REPLACE` outside `soulsync_core/db.py`!
  - Fix every Section 5 pipeline/poller/upgrade/album-search/source-adapter bug (including emitting known IDs for multi-playlist `source_songs` membership).
- **Phase 2 — SSD Config, Hardened Delivery & Reconcile**:
  - Update `.env` (`DEST_DIR=/Volumes/SSD/MUSIC/SoulseekSync`, `SHARE_DIR=/Volumes/SSD/MUSIC`) & `.env.example`.
  - Update `docker-compose.yml` so **every bind mount in every service** uses long syntax with `bind: { create_host_path: false }` (verified by an automated test on `docker-compose.yml`).
  - Add `.soulsync.tmp.` and `.soulsync-dest` to slskd share filters (`data/slskd/slskd.yml.example` and live `data/slskd/slskd.yml`).
  - Host `init-dest` command to write `.soulsync-dest` UUID sentinel on `/Volumes/SSD/MUSIC/SoulseekSync`.
  - APFS-safe 5-step atomic delivery, album delivery + crash adoption, multi-playlist fan-out (tracks & albums), safe FLAC upgrade ordering, and `reconcile [--dry-run]` command.
- **Phase 3 — Hardened JSON REST API & Audio Range Streamer (`dashboard/`)**:
  - Host-header DNS-rebinding defense, strict `tauri://localhost` CORS (plus dev-only `http://localhost:5173`), `OPTIONS` preflight skipping CSRF with `Access-Control-Allow-Headers`, mutating CSRF check, `POST` manual search, `<path:song_id>` stable keys, Waitress (`threads=16`), hand-written RFC 7233 Byte-Range streamer (2 MiB open-ended cap, `200`, `206`, `bytes=0-1`, suffix ranges, `HEAD`, `416`, explicit MIME types).
  - `dashboard/library.py` backed by isolated `data/library_cache.db` (single-writer WAL), excluding `SoulseekSync` from the `share` root scan to avoid duplicate tracks, cache-miss single-folder scan for Sources->Play, bounded 2-worker `ffmpeg` PCM waveform generator, and safe in-place `.env` writer with lock + `/data/.env.bak`.
- **Phase 4 — React Webapp & SoundCloud/Bandcamp Media Player (`webapp/`)**:
  - Full dashboard parity + SoundCloud Playlist Crate Browser, Stream & Table views, Canvas waveform scrubber, Queue drawer, `canPlayType` probing for AIFF/ALAC, `LibraryAdapter` + optional `DesktopShell` seams, Vite proxy with `changeOrigin: true`.
  - Multi-stage `dashboard/Dockerfile` building `webapp/dist` and serving SPA at `/`.
- **Phase 5 — Native macOS Tauri v2 App (`webapp/src-tauri/`)**:
  - Embedded Axum + `tower-http` `ServeFile` loopback Range server (Host check + ephemeral session token built at play time), `lofty` + `symphonia` (`flac`, `mp3`, `aiff`, `wav`, `isomp4`, `alac`, `ogg`, `pcm`, `aac`) with `[profile.dev.package."*"] opt-level = 3`, 2-thread on-demand waveform decode pool + local cache, `capabilities/default.json` granting `core:default` only (native folder dialog and Finder reveal are invoked solely through validated Rust commands, never exposing unscoped plugin permissions directly to the webview), `Info.plist` with `NSRemovableVolumesUsageDescription`, verified `cargo test` and macOS `.app` build.

---

## 2. Deep Module Architecture & Seams (`codebase-design`)

### 2.1 Narrow Shared Package (`shared/soulsync_core/`)
Contains **only** modules imported by BOTH `automator` and `dashboard`. Packaged with `shared/pyproject.toml`, installed via `pip install /opt/soulsync_core` in Docker builds and `pip install -e shared` locally.

| Module | Interface | Deep Implementation |
|---|---|---|
| `soulsync_core.db` | `open_db(path, busy_timeout_ms, expected_journal_mode="delete")`, `transaction(conn)`, `migrate_schema(conn)`, `check_schema_version(conn)`, `backup_db(src, dst)`, `utc_now()`, `EXPECTED_SCHEMA_VERSION = 2` | `isolation_level=None` + `PRAGMA foreign_keys=ON` set *before* any `BEGIN`; asserts `PRAGMA journal_mode` equals expected mode (fails loudly if mismatch); `BEGIN IMMEDIATE` context manager; `user_version` migrations (`0/1 -> 2`) owned solely by `automator` (pre-migration SQLite Backup API snapshot, pure DB backfill with zero filesystem reads, post-migration `PRAGMA foreign_key_check`); standardized UTC ISO-8601 (`YYYY-MM-DDTHH:MM:SSZ`). CLI: `python -m soulsync_core.db backup` and `python -m soulsync_core.db migrate-journal`. |
| `soulsync_core.slskd_gateway` | `SlskdGateway(host, api_key)` (`is_ready`, `search`, `browse`, `get_downloads`, `enqueue`, `remove_download`, `delete_search`, `cleanup_owned_searches`), `SlskdUnavailableError`, `classify_transfer_state(state)`, `join_slskd_path(directory, filename)` | Strict timeouts on every call (incl. `BROWSE_TIMEOUT_S=45`), raises `SlskdUnavailableError` on DNS/network/409/5xx/`not isLoggedIn` (never confused with `[]`), accurate compound transfer state classifier (`"Completed, TimedOut"` -> `"failed"`), backslash-safe path joining (`dir.rstrip("\\") + "\\" + fname`), tracks automator-owned search IDs so cleanup never aborts manual searches. |
| `soulsync_core.quality` | `AUDIO_EXTENSIONS`, `format_tier(ext, bitrate)`, `extract_extension(filename, ext)`, `rank_candidates(files, artist, title)` | Unified quality tiers (`0: FLAC`, `1: other lossless`, `2: MP3 320`, `3: MP3`, `4: other audio`), 1 MB–200 MB size bounds, word-boundary matching, ranking by tier/free slot/upload speed. |
| `soulsync_core.track_id` | `compute_track_id(root_key, rel_posix_path)`, `compute_folder_id(root_key, folder_rel_path)`, `sanitise_segment(name, max_bytes=255)`, `folder_key(name)` | Cross-language deterministic IDs: `sha256(f"{root_key}:{NFC(rel_posix_path)}".encode("utf-8")).hexdigest()[:16]` (playlists use `f"pl:{root_key}:{NFC(folder_rel_path)}"`). Verified against `shared/fixtures/track_id_vectors.json` by BOTH `pytest` and `cargo test`. APFS-safe NFC sanitization (`<= 255` UTF-8 bytes preserving extension, strips leading `.` & trailing `.`/spaces, neutralizes `..` & control chars). `folder_key(name) = unicodedata.normalize("NFC", name).casefold()`. |

### 2.2 Service-Specific Modules (NOT in `shared/`)
- **`automator/delivery.py`**: SSD sentinel verification, stale `.soulsync.tmp.*` sweep, 5-step atomic track delivery + collision adoption + parent-dir `fsync`, verified album delivery + crash adoption, multi-playlist fan-out (tracks & albums), safe FLAC upgrade ordering, and `reconcile` / `init-dest` CLI.
- **`dashboard/library.py`**: Multi-root read-only library scanner (`dest` = `/dest`, `share` = `/share` excluding `SoulseekSync` subdir so delivered tracks are never duplicated across roots), `mutagen` metadata & embedded artwork extraction, isolated `data/library_cache.db` (single-writer WAL), cache-miss single-folder lookup for Sources->Play, bounded 2-worker `ffmpeg` PCM waveform generator, and hand-written RFC 7233 Byte-Range streamer.

### 2.3 Frontend Seams (`webapp/src/adapters/`)
1. **`LibraryAdapter` (Required in all runtimes)**:
   - `listRoots()`, `listPlaylists(rootKey?)`, `getPlaylist(playlistId)`, `searchTracks(query, rootKey?)`, `rescan(rootKey?)`, `getStreamUrl(trackId)` (built on demand at play time, never persisted), `getArtworkUrl(trackId)`, `getWaveform(trackId)`.
   - Adapters: `HttpLibraryAdapter` (Flask `/api/library/*`) and `TauriLibraryAdapter` (Tauri IPC + embedded Rust Axum loopback server).
2. **`DesktopShell` (Optional — present ONLY in Tauri runtime)**:
   - `pickFolder()`, `revealInFinder(target)`, `setLibraryRoot(path)`, `getLibraryRootConfig()`, `getBackendUrl()`, `setBackendUrl(url)`.
3. **`SyncApiClient`**:
   - Typed REST client to `/api/*` (relative URLs in browser & `tauri dev` via Vite proxy; configurable `http://127.0.0.1:5001` in packaged Tauri `.app`). Uses `<path:song_id>` (`songs.source_id`) everywhere.

---

## 3. Docker Packaging, SQLite Integrity & Schema Semantics

### 3.1 Docker Compose Named Contexts & Uniform Long-Syntax Binds (R2-B3)
- **Named contexts**:
  ```yaml
  automator:
    build:
      context: ./automator
      additional_contexts:
        shared: ./shared
  dashboard:
    build:
      context: ./dashboard
      additional_contexts:
        shared: ./shared
        webapp: ./webapp
  ```
  `webapp/.dockerignore` excludes `node_modules`, `dist`, `src-tauri/target`, `.DS_Store`. `.env` and `data/` are outside all build contexts.
- **Every bind mount in every service (`slskd`, `automator`, `dashboard`) uses long syntax with `bind: { create_host_path: false }`**:
  - `slskd`: `./data/slskd -> /app`, `${DOWNLOAD_DIR} -> /downloads`, `${SHARE_DIR} -> /share (ro)`.
  - `automator`: `${DOWNLOAD_DIR} -> /downloads`, `./data -> /data`, `${DEST_DIR} -> /dest`, `./sources.yaml -> /config/sources.yaml (ro)`, `./data/textfiles -> /data/textfiles (ro)`.
  - `dashboard`: `./data -> /data`, `${DEST_DIR} -> /dest (ro)`, `${SHARE_DIR} -> /share (ro)`, `${HOME}/Music -> /host_music (ro)`, `./.env -> /config/.env`.
  - **Automated config test**: verifies `docker-compose.yml` contains zero short-syntax volume strings and every `type: bind` sets `create_host_path: false`.
  - **Operational note**: if Docker Desktop starts before `/Volumes/SSD` mounts, containers fail cleanly instead of creating a `/Volumes/SSD` stub on the internal disk; once the SSD is mounted, run `docker compose up -d`. Always run `docker compose down` before ejecting `/Volumes/SSD`.
- **Shutdown, Healthchecks & Env**:
  - `automator`: `stop_grace_period: 60s` (> `BROWSE_TIMEOUT_S=45`), handles `SIGTERM`/`SIGINT`, Python healthcheck checking `user_version == 2` with `start_period: 30s`.
  - `dashboard`: `depends_on: { automator: { condition: service_healthy }, slskd: { condition: service_started } }`, runs `waitress-serve --listen=0.0.0.0:5000 --threads=16 app:app`, Python `urllib` healthcheck on `http://127.0.0.1:5000/api/health`.
  - Env passes `HOST_DEST_DIR=${DEST_DIR}`, `HOST_SHARE_DIR=${SHARE_DIR}`, `HOST_DOWNLOAD_DIR=${DOWNLOAD_DIR}`, `HOST_MUSIC_DIR=${HOME}/Music`, `TZ=${TZ:-Europe/Athens}`.
  - Container log rotation (`max-size: "10m"`, `max-file: "3"`) on all services.

### 3.2 SQLite Concurrency, Transaction Discipline & Migration Ownership
- **Hard Invariant**: No macOS host process opens `data/songs.db` while Docker containers are running; the Tauri app NEVER opens `songs.db`. Host backups/reconcile run inside the container (`docker compose exec automator python -m soulsync_core.db backup`, `docker compose exec automator python -m delivery reconcile`) when the stack is up, or offline when stopped.
- **One-Time Offline WAL -> DELETE Conversion**: With the stack stopped, `python -m soulsync_core.db migrate-journal data/songs.db` backs up via SQLite Backup API (preserving live `-wal` contents, never copying `songs.db` alone or using `VACUUM INTO`), runs `PRAGMA wal_checkpoint(TRUNCATE)`, sets `PRAGMA journal_mode=DELETE` (asserting `"delete"`), and runs `PRAGMA integrity_check` (asserting `"ok"`).
- **Runtime Connection Discipline**:
  - `open_db()` sets `isolation_level=None`, `PRAGMA foreign_keys=ON` (before any `BEGIN`), `PRAGMA synchronous=FULL`, `PRAGMA busy_timeout=<ms>` (`30000` automator, `5000` dashboard), and asserts `PRAGMA journal_mode == "delete"`.
  - **Zero raw `.commit()` calls outside `soulsync_core/db.py`** (all 46 existing sites migrated to `with transaction(conn):` issuing `BEGIN IMMEDIATE`); enforced by an automated repo lint test that also forbids `OR REPLACE` (protecting against `ON DELETE CASCADE` wipeouts).
  - Never leave unconsumed `SELECT` cursors open across network I/O (always `fetchall()` before slskd calls, never hold transactions across network I/O).
  - **Migration ownership**: ONLY `automator` runs `migrate_schema(conn)` on startup (v0/v1 -> v2, pure SQL with zero filesystem reads). `dashboard` checks `user_version == EXPECTED_SCHEMA_VERSION` dynamically on requests until it passes (caching `True` once verified) and returns `503 Service Unavailable` until ready.
- **Isolated Library Cache DB**: `data/library_cache.db` (opened exclusively by `dashboard`, safe WAL) stores scanned metadata & waveform peaks keyed by `(root_key, rel_path, size, mtime_ns)`.

### 3.3 Schema Semantics (`user_version = 2`, R2-B4)
- `v1` = baseline legacy schema created by `init_db` (fresh DBs jump cleanly v0 -> v1 -> v2; live v0 DB upgrades v0 -> v2 idempotently).
- `sources`:
  - `folder_name TEXT NOT NULL` — frozen at source creation via `sanitise_segment(name)` (deduped with `-2`, `-3`, ... on collision). Soft-deleted sources keep their `folder_name` and `folder_key` reserved permanently.
  - `folder_key TEXT NOT NULL UNIQUE` — `folder_key(folder_name)` = `NFC(folder_name).casefold()` (full Unicode APFS case-insensitivity, not ASCII-only `COLLATE NOCASE`).
  - Migration backfill is **pure** (no filesystem reads): derives `folder_name` from `sanitise_segment(sources.name)` + dedup suffix if needed.
- `songs`:
  - `delivered_path TEXT` — **cached convenience mirror** of the first delivered `source_songs.delivered_path`, written inside the same transaction.
  - `last_upgrade_check TEXT` — UTC ISO timestamp enforcing 7-day FLAC upgrade cooldown.
- `source_songs` (**authoritative membership & delivery-path table**):
  ```sql
  CREATE TABLE IF NOT EXISTS source_songs (
      song_id TEXT NOT NULL REFERENCES songs(source_id) ON DELETE CASCADE,
      source_pk INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending'
          CHECK (status IN ('pending', 'delivered', 'failed', 'missing')),
      date_added TEXT NOT NULL,
      delivered_path TEXT,
      PRIMARY KEY (song_id, source_pk)
  );
  ```
  - Only FK is `song_id REFERENCES songs(source_id) ON DELETE CASCADE` (no FK to `sources` because of 53 historical orphan rows referencing hard-deleted sources 6 and 11).
  - Backfill excludes the 53 orphan rows (logging exact count) and maps `songs.status` -> `source_songs.status`:
    - `songs.status = 'delivered'` OR (`songs.status IN ('upgrade_queued', 'upgraded')` AND `songs.date_delivered IS NOT NULL`) -> `'delivered'`
    - `songs.status = 'removed'` -> `'failed'`
    - All other statuses (`new`, `searching`, `queued`, `downloading`, `downloaded`, `not_found`, `no_match`, `stalled`, `stalled_waiting`, `upgrade_queued`/`upgraded` without `date_delivered`) -> `'pending'`
  - Post-migration runs `PRAGMA foreign_key_check` and asserts zero violations.
- **Indexes**: `idx_songs_source_type_table`, `idx_songs_mode_status`, `idx_songs_selected_filename`, `idx_source_songs_source_pk`, `idx_source_songs_status`, `idx_sources_folder_key (UNIQUE)`.

---

## 4. SSD Delivery, Multi-Playlist Membership & Reconciliation

1. **Multi-Playlist Membership Ingestion (R2-B2)**:
   - All source adapters (`YouTubeAdapter`, `SpotifyAdapter`, `DiscogsAdapter`, `TextFileAdapter`) **always emit every fetched item's `source_id`**, skipping ONLY expensive parsing / Claude Haiku / metadata enrichment for items already in `known_ids`.
   - `add_songs()` runs `INSERT OR IGNORE INTO songs(...)` AND `INSERT OR IGNORE INTO source_songs(song_id, source_pk, status, date_added)` for EVERY fetched item — so a song appearing in Playlist B gets a `'pending'` membership row for B immediately.
   - Regression test (R2-B2): a song already in Playlist A that appears in Playlist B must create a `'pending'` `source_songs` row for B without re-invoking title parsing, and fan-out delivers it to Playlist B's folder.
2. **SSD Destination Sentinel (`.soulsync-dest`) & Slskd Filters**:
   - Host setup command `python -m delivery init-dest /Volumes/SSD/MUSIC/SoulseekSync` writes `.soulsync-dest` (`{"volume_uuid": "...", "created_at": "..."}`); delivery code NEVER creates it.
   - Delivery checks `.soulsync-dest` at the start of every batch and sweeps any stale `.soulsync.tmp.*` files left by crashes.
   - Add `\.soulsync\.tmp\.` and `\.soulsync-dest` to slskd `shares.filters` (`slskd.yml.example` and live `slskd.yml`).
3. **APFS-Safe Naming & 5-Step Atomic Delivery**:
   - `sanitise_segment()` enforces NFC normalization, strips leading `.` and trailing `.`/spaces, neutralizes `..` & control chars, and enforces `<= 255` UTF-8 bytes preserving extension.
   - **Track delivery order**: (1) copy staging -> `.soulsync.tmp.<uuid>` in `DEST_DIR/<folder_name>/` + verify size -> (2) `os.fsync(tmp_fd)` -> (3) collision check (adopt existing if size matches, else unique suffix) + `os.replace()` + `os.fsync(parent_dir_fd)` -> (4) commit `source_songs.status='delivered'`, `source_songs.delivered_path`, and mirror `songs.delivered_path` in one `transaction()` -> (5) delete staging file & empty parent dirs.
   - **Album delivery + crash adoption**: guard `staging_folder != staging_root` and `staging_folder.is_relative_to(staging_root)`; copy into `.soulsync.tmp.<uuid>` dir verifying every file's size -> if target album folder already exists with identical file set & sizes, adopt it cleanly (preventing `ENOTEMPTY`), else `os.replace` + `fsync` parent dir -> commit `delivered_path` (`<folder_name>/<artist> - <album>`) -> delete `staging_folder`.
4. **Multi-Playlist Fan-Out (Tracks & Albums) & FLAC Upgrade Ordering**:
   - Pending/retry queries filter active sources via `EXISTS (SELECT 1 FROM source_songs ss JOIN sources s ON ss.source_pk = s.id WHERE ss.song_id = songs.source_id AND s.enabled = 1 AND s.deleted_at IS NULL)`.
   - Fan-out: for any `songs.status = 'delivered'` with a `'pending'` active membership in `source_songs`, locate ANY existing `source_songs.delivered_path` for that `song_id` that exists on disk. If found, atomically copy the file (track) or verified directory (album) into the pending playlist's `<folder_name>/` and mark that membership `'delivered'` with its `delivered_path`. If NO copy exists on disk, mark the pending membership `'missing'` (never silently re-downloading).
   - **FLAC Upgrade Ordering**: deliver verified FLAC to EVERY active membership first (committing each new `delivered_path` and rewriting `songs.delivered_path` mirror to the new FLAC path), and ONLY AFTER all active memberships hold verified FLAC files delete each membership's *previous* recorded & verified MP3 `delivered_path`. Never touch or upgrade soft-deleted/disabled playlists.
5. **Reconcile Tool (`docker compose exec automator python -m delivery reconcile [--dry-run]`)**:
   - Matches existing `'delivered'` memberships (and `'pending'` memberships whose `songs.status = 'delivered'`) with `delivered_path IS NULL` against files on disk under `DEST_DIR` (searching `<folder_name>/`, `2026-02/`, `2026-03/`, `Unsorted/`).
   - Sets `source_songs.delivered_path` (and mirrors `songs.delivered_path`) ONLY on a unique match; marks unmatched delivered rows `source_songs.status = 'missing'`. Leaves legacy month folders untouched as playable crates.
   - Never deletes or touches existing iCloud files; documents `brctl download` + `rsync -av --ignore-existing` for optional manual consolidation.

---

## 5. Automator Reliability & Performance Fixes

All fixes backed by dedicated regression tests (`$diagnosing-bugs` + `$tdd`):
1. `album_search.py` full remote path via `join_slskd_path(directory["name"], f["filename"])`.
2. `album_search.py` audio-only filter (with filename extension fallback) + `MAX_ALBUM_AUDIO_FILES = 60` cap.
3. `get_songs_for_delivery()` restricted to track mode (`search_mode = 'track' OR search_mode IS NULL`).
4. Album `artist` resolution in `delivery.py` uses `songs.artist` first; `TextFileAdapter` album mode stores clean `artist` and `title` (album name only).
5. `SlskdGateway` raises `SlskdUnavailableError` on DNS/network/409/5xx/`not isLoggedIn`; loops trip circuit breaker without burning `search_attempts` or marking `not_found`.
6. Active-source `EXISTS` predicate on all pending/retry/upgrade queries.
7. All 4 MP3->FLAC upgrade fixes: query `status IN ('downloaded', 'delivered')` with 7-day `last_upgrade_check` cooldown + `QUEUE_CAP` + circuit breaker; include `'upgrade_queued'` in stall/recovery; include `'upgraded'` in `KEEP_STATUSES`; safe old-MP3 deletion via verified `source_songs.delivered_path`.
8. Clear `stall_check_bytes`/`stall_check_time` in `reset_album_files()`; guard `staging_folder != staging_root`.
9. Filter YouTube `[Private video]` / `[Deleted video]`; guard empty `core_title`; emit known IDs without re-invoking Claude Haiku in `TextFileAdapter`; filter unavailable/locked Discogs items.
10. Single-pass `StagingIndex` per poll cycle; single `get_downloads()` fetch per cycle; enforce `BROWSE_TIMEOUT_S=45`; `RotatingFileHandler` (5 MB × 5); fix `count_active_downloads()`; fix `UnboundLocalError` in `main.py`; remove destructive `os.remove(DB_PATH)` `__main__` from `state.py`; fix stale `selector.py` assertions; graceful `SIGTERM`/`SIGINT` shutdown.

---

## 6. Hardened Backend JSON API & Audio Streamer (`dashboard/`)

- **Security**:
  - Host-header allowlist middleware (`127.0.0.1:5001`, `localhost:5001`, `127.0.0.1:5000`, `localhost:5000`; configurable dev/test host).
  - CORS allowlist: `tauri://localhost` only in production (+ `http://localhost:5173` / `http://127.0.0.1:5173` ONLY when `SOULSYNC_DEV_MODE=1`).
  - `OPTIONS` preflight skips CSRF and returns `Access-Control-Allow-Methods` and `Access-Control-Allow-Headers: Content-Type, X-Requested-With`.
  - Mutating requests validate `Origin` (if present) AND require `Content-Type: application/json` or `X-Requested-With: SoulSync`.
  - Manual search is `POST /api/search/<path:song_id>`.
  - Consistent `<path:song_id>` keys across `/api/songs/<path:song_id>/tracklist`, `/api/search/<path:song_id>`, `/api/search/<path:song_id>/enqueue`, `/api/search/<path:song_id>/folder`, `/api/search/<path:song_id>/enqueue-folder`, `/api/downloads/<path:song_id>/retry`, `/api/downloads/<path:song_id>` (`DELETE`).
  - Safe in-place `.env` writer with thread lock + `/data/.env.bak` + control-char/newline rejection + `restart_required` response.
  - Safe `/api/settings/browse` resolving `os.path.realpath()` first and asserting `Path.is_relative_to("/host_music")`.
  - Ephemeral secret key fallback (`os.urandom(32)`).
- **Audio Streaming & Waveforms (`dashboard/library.py`)**:
  - Hand-written Range streamer on Waitress (`threads=16`): explicit MIME types (`audio/flac`, `audio/mpeg`, `audio/aiff`, `audio/mp4`, `audio/wav`, `audio/ogg`, `audio/opus`), handles no-Range (`200`), `bytes=0-1` Safari/WKWebView probe, bounded/suffix ranges, `HEAD`, `416`, and caps open-ended `bytes=N-` responses at **2 MiB**.
  - `GET /api/sources/<id>/songs` links delivered tracks via `library_track_id = compute_track_id("dest", delivered_path)` and delivered albums via `library_playlist_id = compute_folder_id("dest", delivered_path)`. On track-ID cache miss after restart, `library.py` scans the single relevant folder on demand before returning 404.
  - Real 160-bar mono max-abs normalized waveforms (rounded to 2 decimals) via bounded 2-worker `ffmpeg` executor cached in `data/library_cache.db` (WAL); returns `200` when cached, `202 {"status": "pending"}` while decoding, `503 {"status": "unavailable"}` if `ffmpeg` absent.
  - Excludes `SoulseekSync` when scanning `/share` so delivered tracks are never duplicated across `dest` and `share`.

---

## 7. Webapp UI/UX (`webapp/`) & Native macOS Tauri v2 App (`webapp/src-tauri/`)

- **Webapp (`webapp/`)**: React 19 + TypeScript + Vite 6 (proxy with `changeOrigin: true` for `/api`) + Tailwind CSS v4 (bundled locally, zero CDN) + Zustand + Lucide Icons + Vitest.
  - Obsidian Crate Studio dark theme (`#0C0C0E` / `#121216` / `#18181E`, SoundCloud `#FF5500` active waveform/playhead, Bandcamp `#2DD4BF` lossless/collector badges, `tabular-nums`).
  - `AudioEngine` probes `audio.canPlayType(mime)` (marking AIFF/ALAC unplayable in Chrome/Firefox and skipping cleanly, playing natively in Safari/Tauri WKWebView), builds stream URLs at play time only, integrates `navigator.mediaSession`.
  - Full views: **Listen** (Crate Grid + SoundCloud Stream View with per-track 160-bar Canvas waveform + Compact Crate Table + Root switcher + `⌘K` search), **Persistent Media Dock** (Play/Pause, explicit **Stop**, Prev/Next, Shuffle, Repeat, interactive waveform scrubber with hover timestamp, Volume/Mute, Up Next Queue drawer, keyboard shortcuts), **Sources**, **Manual Search**, **Downloads**, **Activity**, **Settings**.
- **Tauri v2 macOS App (`webapp/src-tauri/`)**:
  - `capabilities/default.json` intentionally grants `core:default` only: native folder dialog and Finder reveal are invoked solely through validated Rust commands, never exposing unscoped `dialog` or `opener` plugin permissions directly to the webview.
  - Embedded Axum + `tower-http` `ServeFile` loopback server (`127.0.0.1:0`, random 32-byte hex `?token=...`, strict `Host: 127.0.0.1:<port>` check, explicit MIME types).
  - `lofty` + `symphonia` (`flac`, `mp3`, `aiff`, `wav`, `isomp4`, `alac`, `ogg`, `pcm`, `aac`) with `[profile.dev.package."*"] opt-level = 3`, 2-thread on-demand waveform decode pool + app-cache persistence.
  - `tauri.conf.json`: macOS `tauri://localhost` origin, explicit CSP (`media-src` & `img-src` `http://127.0.0.1:*`, `connect-src 'self' ipc: http://ipc.localhost http://127.0.0.1:5001 http://localhost:5001 http://127.0.0.1:*`), `titleBarStyle: "Overlay"`, `hiddenTitle: true`, `Info.plist` with `NSRemovableVolumesUsageDescription`.
  - Native SSD mount verification (`st_dev` check against `/`).

---

## 8. Verification & TDD Seams

1. Cross-language golden fixtures (`shared/fixtures/track_id_vectors.json` and `waveform_golden.wav`) verified identically by `pytest` and `cargo test`.
2. Repo-wide lint test forbidding raw `.commit()` and `OR REPLACE` outside `soulsync_core/db.py`, plus `docker-compose.yml` bind-mount check (`create_host_path: false`).
3. Two-process SQLite `DELETE`-mode `BEGIN IMMEDIATE` concurrency test + `PRAGMA integrity_check` + `PRAGMA foreign_key_check`.
4. Full test suites: `pytest`, `vitest` + `tsc --noEmit` + `vite build`, `cargo test` + `npm run tauri build`.
5. Live smoke verification against `/Volumes/SSD/MUSIC/SoulseekSync` (real 80 MB FLAC & AIFF Range requests, playlists, metadata, waveforms) + two-axis `$code-review` + Opus 5.5 (`effort: high`) review loop until explicit agreement.
