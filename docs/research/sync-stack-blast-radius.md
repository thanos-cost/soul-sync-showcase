# Sync stack blast radius of desktop moves, renames and tag writes

Date: 2026-12-04. Repo state: `main` at `f0c607a`, no code changed. Method: the pstack `blast-radius` skill, arena step skipped.

## What the change does

The desktop app (`webapp/src-tauri`) starts changing files inside the library that the Python sync stack also manages. The sync stack code stays the same, and the app never opens `songs.db`.

1. A user moves or renames a delivered audio file under `DEST_DIR` with a same-volume rename. Bytes, mtime and inode stay the same.
2. A user renames a playlist folder under `DEST_DIR`, or makes a new empty folder there and moves tracks into it.
3. The app writes key and BPM tags into delivered files. It clones the file into `/Volumes/SSD/.soulsync-desktop-tmp/`, writes the tags into the clone and renames the clone over the original. Size, mtime and inode change.

The part the design does not spell out: `songs.db` records every delivered file by path (`songs.delivered_path`, `source_songs.delivered_path`) and every source by a frozen `folder_name`. After behaviors 1 and 2, those records point at paths that no longer exist, and nothing can correct them. After behavior 3, the recorded paths still hold a file, but its byte size no longer matches what the automator delivered.

## The one fact it is safe because of

The automator deletes or overwrites a file in `DEST_DIR` in exactly three kinds of place:

- its own `.soulsync.tmp.*` names, through the sweep at the start of every batch (`automator/delivery.py:366-399`, called at `603` and `950`) and its own temp cleanups (`delivery.py:146`, `322`, `359`, `446`, `461`, `469`, `907`, `922`, `930`);
- an `os.replace` onto a name that `exists()` reported free a moment earlier (`delivery.py:444-466` for tracks, `905-927` for albums);
- the recorded MP3 `delivered_path` after a FLAC upgrade, only when no other `source_songs` row still references it and the top folder is not `Unsorted` or `YYYY-MM` (`delivery.py:492-539`, called at `815-817`).

It finds files only by a recorded path or by name, compares them only by byte size, and never downloads again because a file is missing.

So a moved or renamed file has left every recorded path, and no sync stack code can delete it. A tag write matters in only two cases. One is a later delivery that collides with the retagged file by name. The other is a FLAC upgrade of a retagged MP3 that still sits at its recorded path.

How sure: step 4, run. The inventory of every `unlink`, `rmtree`, `os.remove`, `rmdir` and `os.replace` in `automator/` and `shared/` is at step 2. Every other delete call in that list works on `DOWNLOAD_DIR` staging (`delivery.py:160`, `808`, `1104`, `poller.py:1108`, `1120`) or on database backups (`shared/soulsync_core/db.py:123`, `132`). Scenarios F1a, F1b, F2a and F4b ran the real automator code against a temp `DEST_DIR` and a temp `songs.db`. They found the file bytes and inodes unchanged after two full passes of every path, and `songs.db` unchanged. Excerpt from F1a:

```
  [after user move + rename] files under vol/ and stage/:
      MUSIC/SoulseekSync/My Set/Burial - Archangel.flac  size=8196 ino=123880124
      MUSIC/SoulseekSync/Playlist A/Etched (club edit).flac  size=8197 ino=123880126
  -- running every automator path (x2) --
  run_delivery_batch -> 0
  run_album_delivery_batch -> 0
  reconcile(apply) -> checked=0 matched=0 missing=0 ambiguous=0
  cleanup_orphan_files(staging) -> 0
  get_upgradeable_mp3s -> []
  ...
  RESULT: files byte/inode identical, nothing re-created at old paths, songs.db unchanged
```

## Answers to F1 to F4

**F1, move or rename a delivered file.** No sync stack path deletes, overwrites, downloads again or copies the moved file, and nothing writes at its new location. The one exception is a race of a few microseconds, described in risk 4. `songs.db` stays exactly as it was: `status='delivered'` and the old `delivered_path` on both `songs` and `source_songs`. Later events act on that stale record:

- A new playlist membership for the song becomes `missing` and is never filled (F1b).
- A FLAC upgrade of a moved MP3 delivers the FLAC into the old folder and leaves the MP3 where the user put it (F1c).
- The manual `reconcile` CLI marks a legacy row with `delivered_path IS NULL` as `missing`. It changes only the database (F1d).

**F2, tag write.** No path treats the retagged file as changed, missing or a duplicate (F2a). The automator never reads mtime or inode. It calls `st_size` only at `delivery.py:128`, `139`, `445`, `460` and `839`. A retagged MP3 stays an upgrade candidate exactly as before, because `get_upgradeable_mp3s` reads only `songs.db` (`automator/state.py:619-638`). When that upgrade lands, the automator deletes the retagged MP3, and the new FLAC has no key or BPM (F2g). Size matching causes a `(2)` file under one exact condition. A later delivery writes a file with the same sanitized name into the same folder, its byte size equals the size before the retag, and the retag changed the size. Without the retag, the same delivery adopts the existing file. The events that cause such a delivery are listed under risk 2.

**F3, folder rename or new folder.** The next delivery or fan-out to that source creates the old `folder_name` again with `mkdir(parents=True, exist_ok=True)` (`delivery.py:432-433`, `888-889`). The user's renamed folder, new folders and empty folders are never touched (F3a). Fan-out of a song whose only copy sits in the renamed folder marks the new membership `missing` (F3a). A case-only rename such as `Playlist A` to `playlist a` keeps deliveries landing in the user's folder, because APFS on this SSD is case-insensitive (F3b). A rename that lands while a delivery is copying makes that batch fail. That leaves one `.soulsync.tmp.*` file in the renamed folder. The next batch sweeps it, then creates the old folder again and delivers (F3c).

**F4, temp folder location.** `/Volumes/SSD/.soulsync-desktop-tmp/` lies outside every bind mount of all three containers, outside slskd's share in both `slskd.yml` and `slskd.yml.example`, and outside both automator sweep roots. It is on the same volume as `DEST_DIR` and `SHARE_DIR`, with `st_dev` 16777244 for all three (F4a). The real sweep left a clone file and even a `.soulsync.tmp.*` file in that folder alone, and deleted a `.soulsync.tmp.*` file inside `DEST_DIR` (F4b).

## Risks

### 1. A FLAC upgrade deletes a retagged MP3 and the FLAC arrives without key or BPM

- How it breaks: the user tags an MP3 that is still at its recorded path. The upgrade loop picks the song from `songs.db` alone (`state.py:619-638`, `main.py:735`). Delivery writes the FLAC, then `_safe_delete_old_mp3s` deletes the retagged MP3 (`delivery.py:763-765`, `815-817`, `528-536`). The FLAC is a fresh Soulseek download with none of the app's tags. Its path ends in `.flac`, so its desktop track ID differs from the MP3's.
- Likelihood: medium over months. The map counts 152 MP3s in `DEST_DIR`. Each one is rechecked every 7 days (`main.py:716`). The automator logs in `data/logs/` hold 18 "Upgrade found" lines, nearly all from spring 2026.
- Cost: low to medium. The audio improves, but key and BPM must be detected or written again. A manual key correction is lost unless the app stores it apart from the file.
- Check: F2g.

```
  app_retag Burial - Archangel.mp3: size 6004->10117 ino 123880415->123880418
  upgrade candidates before retag=['yt1'] after retag=['yt1']
    log | Delivered track atomically: Burial - Archangel.flac -> Playlist A/Burial - Archangel.flac
    log | Upgrade cleanup: deleted old MP3 Playlist A/Burial - Archangel.mp3
  RESULT: the retagged MP3 is deleted; the new FLAC has no key/BPM tags
```

### 2. A `(2)` duplicate after a tag write that changed the size

- How it breaks: `deliver_track_to_folder` adopts an existing file of the same name only when `st_size` matches, and otherwise writes `name (2).ext` (`delivery.py:444-466`). Album adoption compares the set of file sizes and otherwise writes `Artist - Album (2)` (`delivery.py:905-925`). The events that put a same-name delivery into a folder holding a retagged file:
  - The user presses Retry in the dashboard (`dashboard/routes/api_downloads.py:239-282`), and the pipeline downloads the same Soulseek file again. F2i gives `(2)`, and its control F2h adopts. After F2i, `songs.delivered_path` points at the `(2)` copy.
  - A second song row in the same source resolves to the same file name, such as one track listed twice in a YouTube playlist. F2c gives `(2)`, and its control F2b adopts.
  - Fan-out reaches a source folder where the user had already moved and retagged a copy under the same name (F2e).
  - An album is delivered again into a folder where one track was retagged, after a crash or a Retry. F2f gives `Burial - Untrue (2)`, and its control adopts.
  - The automator crashes after `os.replace` and before its database commit, and the user retags the file before the next batch. This is the same code path as F2c. It was not run on its own.
- A write that keeps the size is adopted, even though mtime and inode changed (F2d). lofty ignores existing padding and always rewrites the file, according to `docs/research/file-metadata-and-moves.md:77`, so every lofty write changes the size.
- Likelihood: low. Each case needs a delivery event aimed at a folder that holds a retagged file of the same name.
- Cost: low. An extra file shows up in the playlist folder, in the desktop library and in slskd's share. Nothing is lost.

```
=== F2c: same file delivered again after a size-changing retag ===
  app_retag Burial - Archangel.flac: size 8196->12309 ino 123880300->123880303
    log | Delivered track atomically: Burial - Archangel.flac -> Playlist A/Burial - Archangel (2).flac
  Playlist A now holds: ['Burial - Archangel (2).flac', 'Burial - Archangel.flac']
=== F2d: same file delivered again after a retag that kept the size (tags in padding) ===
  app_retag Burial - Archangel.flac: size 8196->8196 ino 123880328->123880331
    log | Adopted existing matching track at <vol>/MUSIC/SoulseekSync/Playlist A/Burial - Archangel.flac
```

### 3. Records drift after a move or a folder rename

- How it breaks: `songs.db` keeps the old path, and `sources.folder_name` never changes (`dashboard/routes/api_sources.py:415`). The effects:
  - A FLAC upgrade of a moved MP3 lands in the frozen folder, so the same song exists twice (F1c, `delivery.py:746-780`).
  - Fan-out to a new playlist marks the membership `missing` and copies nothing (F1b and F3a, `delivery.py:642-658`). The dashboard shows it only under the `missing` filter (`api_sources.py:528`). Nothing retries it except a manual Retry.
  - The next delivery to a renamed source creates the old folder name again (F3a, `delivery.py:432-433`).
  - The dashboard Sources page "Play" computes the track ID from the stale `delivered_path` (`api_sources.py:574-583`) and fails to find the track. This one was cited, not run.
- Likelihood: certain for every move out of a source folder and every rename of a source folder.
- Cost: low to medium. Duplicate tracks appear, old folders come back, and new playlist memberships are skipped without a visible error. No audio is lost.

```
=== F1c: user moves a delivered MP3, then the FLAC upgrade arrives ===
  [after upgrade] files under vol/ and stage/:
      MUSIC/SoulseekSync/My Set/Burial - Archangel.mp3  size=6004 ino=123880176
      MUSIC/SoulseekSync/Playlist A/Burial - Archangel.flac  size=9004 ino=123880182
```

### 4. A user move into the exact name the automator is placing gets overwritten

- How it breaks: `deliver_track_to_folder` checks `final_path.exists()` at `delivery.py:444` and calls `os.replace` at `466`. `os.replace` replaces silently. If the user's move lands at that exact name between the two calls, the automator overwrites the user's file. The test injects the move at that point.
- Likelihood: very low. The window is microseconds, and the user must pick the same name in the same folder at the same moment. A same-name file in a source folder is usually the same track anyway.
- Cost: one file lost. The app cannot close this window, because the sync stack code will not change. The reverse direction is the app's own job: moving with `renamex_np(RENAME_EXCL)`, as `file-metadata-and-moves.md:15-17` already recommends, keeps an app move from replacing a file the automator just delivered.
- Check: F1e.

### 5. The dashboard web player can glitch on a track retagged while it plays

- How it breaks: the dashboard streamer opens the file again on every Range request (`dashboard/library.py:527-531`) and ignores `If-Range`. After the rename, later ranges come from the new, longer file, with the audio shifted.
- Likelihood: low. The track must be playing in the browser while the desktop app retags it.
- Cost: low, a playback glitch or skip. This was walked through, not run.

## Cleared

- Downloading again on a missing file. Fan-out marks the membership `missing` and stops (`delivery.py:645-658`, F1b). A fresh download happens only after a user presses Retry.
- Reconcile. It is a manual CLI and is never scheduled. It reads only rows with `delivered_path IS NULL` (`delivery.py:1150-1155`) and writes only `songs.db` (F1d).
- Staging cleanup. `cleanup_orphan_files` walks only `DOWNLOAD_DIR` (`poller.py:1049-1112`, called at `scheduler.py:277`). The poller's recovery functions also look only at staging.
- Upgrade selection. It reads `songs.db` only, and a retag does not change the candidate list (F2g prints the same list before and after).
- mtime and inode. No automator code reads them (F2d).
- Fan-out after a retag. It copies the retagged file, tags included (F2a: size 12309 in both folders). A rename-over during that copy is also safe. The copy checks the size it read at `stat` against what it wrote (`delivery.py:128-143`). A swap between the `stat` and the `open` raises an error, and the batch tries again next time. A swap after the `open` copies the old bytes whole. This was walked through, not run.
- Empty folders. Nothing removes empty folders in `DEST_DIR`. `_cleanup_empty_parents` runs only inside staging (`delivery.py:809`, `1105`). F3a shows `Empty One` survives.
- Dashboard writes. The dashboard mounts `/dest` and `/share` read-only (`docker-compose.yml`, dashboard volumes). Its library cache keys on size and mtime, so a retag makes it read the tags again (`dashboard/library.py:973-974`). It skips dotfiles (`dashboard/library.py:926`).
- slskd. A move, rename or retag leaves its share index stale until it rescans, and peers asking for an old path fail. Nothing breaks locally. Whether slskd reports the old size to a peer for a retagged file is unverified, because slskd's source was not read.
- Sentinel. The change never touches `.soulsync-dest`, and the Finder pane keeps `DEST_DIR` itself fixed (`delivery.py:329-363`).

## What should change in the design

1. Keep the temp folder at `/Volumes/SSD/.soulsync-desktop-tmp/`. F4a and F4b prove it is outside everything the sync stack touches.
   - Do not use the earlier plan of a clone named `.soulsync-desktop.tmp.<uuid>` in the same folder (`file-metadata-and-moves.md:126`). The sweep leaves that name alone, but slskd's filters do not match it, so slskd would share it if a rescan ran mid-write (F4c).
   - Never put the folder inside `DOWNLOAD_DIR`. `cleanup_orphan_files` skips dot-named files but not files inside a dot-named folder, and it deleted the clone in F4c.
   - Never use the `.soulsync.tmp.` prefix under `DEST_DIR`, because the sweep deletes it (F4b).
   - The app must clean its own temp folder at start, because no sync stack path will. It should derive the folder from the target file's volume and compare `st_dev` before `clonefile`, since a rename across volumes fails.
2. Treat file tags on MP3s as temporary. A FLAC upgrade deletes the tagged MP3 (risk 1). Keep key and BPM, and any manual correction, in the app database, and apply them again or detect them again when a new file appears.
3. Optionally, keep the size the same for MP3, AIFF and WAV. The `id3` crate writes into existing padding when the tag fits (`file-metadata-and-moves.md:73`). F2d shows a write that keeps the size is adopted instead of duplicated. FLAC through lofty will still change size. Given risk 2's low likelihood, this is optional.
4. Warn before a move out of a source folder, or a rename of one. The app can learn source folder names from `GET /api/sources`, which returns `folder_name` (`api_sources.py:235`), without opening `songs.db`. When Docker is stopped, treat every top-level `DEST_DIR` folder as possibly owned by the sync stack.

## Before you merge

The cheapest check that catches the real problems is the scenario suite below. It runs in 0.5 s against the real automator, state, poller and dashboard code. F1c, F2c, F2g and F3a are the four tests that show the confirmed risks.

- Script: `/private/tmp/claude-501/-Volumes-SSD-dev-projects-soul-sync/6667183e-641b-4466-b3fb-8e2f0e431856/scratchpad/blast/test_blast_radius.py`. It sits outside the repo, and a reboot or scratchpad cleanup may remove it.
- Saved output: `/private/tmp/claude-501/-Volumes-SSD-dev-projects-soul-sync/6667183e-641b-4466-b3fb-8e2f0e431856/scratchpad/blast/output.txt`
- Run:

```
cd /private/tmp/claude-501/-Volumes-SSD-dev-projects-soul-sync/6667183e-641b-4466-b3fb-8e2f0e431856/scratchpad/blast
PYTHONDONTWRITEBYTECODE=1 /Volumes/SSD/dev/projects/soul-sync/.venv/bin/python -m pytest \
  -s -q -p no:cacheprovider -p no:logging --rootdir=. test_blast_radius.py
```

The suite builds a temp volume layout of `vol/MUSIC` as `SHARE_DIR`, `vol/MUSIC/SoulseekSync` as `DEST_DIR` and `vol/.soulsync-desktop-tmp` for the app. It uses the repo's `delivery.init_dest`, `state.init_db`, `state.add_source`, `state.add_songs` and `state.update_song_status`, plus the repo's dashboard test factory `tests/test_dashboard_api.py:_make_app` for the Retry route. The move uses `os.rename`. The retag uses `cp -c`, which calls `clonefile(2)`, then writes the clone and renames it over the original. It never opens `/Volumes/SSD/MUSIC` or any database in `data/`. F4a reads `.env` for the three folder variables, reads `docker-compose.yml` and both `slskd.yml` files, and runs `stat` on the three real folders.

If any of these scenarios should become permanent, the right home is `tests/test_delivery.py`, using its `delivery_env` fixture.

## Appendix: full output

Temp paths are shortened to `<vol>/`. The lines that report sentinel creation are removed.

```

=== F1a: move one delivered file, rename another, then run every path ===
    log | Delivery batch: 2 track(s) ready for delivery to <vol>/MUSIC/SoulseekSync
    log | Delivered track atomically: Burial - Archangel.flac -> Playlist A/Burial - Archangel.flac
    log | Delivered track atomically: Burial - Etched Headplate.flac -> Playlist A/Burial - Etched Headplate.flac
    log | Delivery batch: 2/2 track(s) delivered
  [after user move + rename] files under vol/ and stage/:
      MUSIC/SoulseekSync/My Set/Burial - Archangel.flac  size=8196 ino=123880750
      MUSIC/SoulseekSync/Playlist A/Etched (club edit).flac  size=8197 ino=123880752
  -- running every automator path (x2) --
    log | Delivery batch: no tracks ready for delivery
  run_delivery_batch -> 0
    log | Album delivery batch: no albums ready for delivery
  run_album_delivery_batch -> 0
  reconcile(apply) -> checked=0 matched=0 missing=0 ambiguous=0
  cleanup_orphan_files(staging) -> 0
  get_upgradeable_mp3s -> []
  -- running every automator path (x2) --
    log | Delivery batch: no tracks ready for delivery
  run_delivery_batch -> 0
    log | Album delivery batch: no albums ready for delivery
  run_album_delivery_batch -> 0
  reconcile(apply) -> checked=0 matched=0 missing=0 ambiguous=0
  cleanup_orphan_files(staging) -> 0
  get_upgradeable_mp3s -> []
  RESULT: files byte/inode identical, nothing re-created at old paths, songs.db unchanged
  songs.db yt1: songs={'status': 'delivered', 'selected_format': 'flac', 'delivered_path': 'Playlist A/Burial - Archangel.flac'}
      source_songs: {'folder_name': 'Playlist A', 'status': 'delivered', 'delivered_path': 'Playlist A/Burial - Archangel.flac'}
  songs.db yt2: songs={'status': 'delivered', 'selected_format': 'flac', 'delivered_path': 'Playlist A/Burial - Etched Headplate.flac'}
      source_songs: {'folder_name': 'Playlist A', 'status': 'delivered', 'delivered_path': 'Playlist A/Burial - Etched Headplate.flac'}

=== F1b: song joins a second playlist after the user moved its only copy ===
    log | Delivery batch: 1 track(s) ready for delivery to <vol>/MUSIC/SoulseekSync
    log | Delivered track atomically: Burial - Archangel.flac -> Playlist A/Burial - Archangel.flac
    log | Delivery batch: 1/1 track(s) delivered
    log | Delivery batch: 1 track(s) ready for delivery to <vol>/MUSIC/SoulseekSync
    log | Fan-out: recorded delivered copy missing on disk for Burial - Archangel — marking 1 membership(s) 'missing'
    log | Delivery batch: 0/1 track(s) delivered
  run_delivery_batch -> 0
  songs.db yt1: songs={'status': 'delivered', 'selected_format': 'flac', 'delivered_path': 'Playlist A/Burial - Archangel.flac'}
      source_songs: {'folder_name': 'Playlist A', 'status': 'delivered', 'delivered_path': 'Playlist A/Burial - Archangel.flac'}
      source_songs: {'folder_name': 'Playlist B', 'status': 'missing', 'delivered_path': None}
  RESULT: membership B -> 'missing'; no copy, no download, moved file untouched

=== F1c: user moves a delivered MP3, then the FLAC upgrade arrives ===
    log | Delivery batch: 1 track(s) ready for delivery to <vol>/MUSIC/SoulseekSync
    log | Delivered track atomically: Burial - Archangel.mp3 -> Playlist A/Burial - Archangel.mp3
    log | Delivery batch: 1/1 track(s) delivered
  upgrade candidates (DB only): ['yt1']
    log | Delivery batch: 1 track(s) ready for delivery to <vol>/MUSIC/SoulseekSync
    log | Delivered track atomically: Burial - Archangel.flac -> Playlist A/Burial - Archangel.flac
    log | Delivery batch: 1/1 track(s) delivered
  run_delivery_batch (upgrade) -> 1
  [after upgrade] files under vol/ and stage/:
      MUSIC/SoulseekSync/My Set/Burial - Archangel.mp3  size=6004 ino=123880802
      MUSIC/SoulseekSync/Playlist A/Burial - Archangel.flac  size=9004 ino=123880808
  songs.db yt1: songs={'status': 'delivered', 'selected_format': 'flac', 'delivered_path': 'Playlist A/Burial - Archangel.flac'}
      source_songs: {'folder_name': 'Playlist A', 'status': 'delivered', 'delivered_path': 'Playlist A/Burial - Archangel.flac'}
  RESULT: moved MP3 kept in My Set; FLAC delivered to the frozen folder 'Playlist A' -> same song twice

=== F1d: pre-v2 row (delivered_path NULL) whose file the user moved; manual reconcile ===
  reconcile(apply) details: [{'song_id': 'yt1', 'source_pk': 1, 'action': 'missing', 'delivered_path': None}]
  songs.db yt1: songs={'status': 'delivered', 'selected_format': 'flac', 'delivered_path': None}
      source_songs: {'folder_name': 'Playlist A', 'status': 'missing', 'delivered_path': None}
  RESULT: reconcile edits only songs.db (membership -> 'missing'); the file is not touched

=== F1e: race. user moves a file to the exact name the automator is placing ===
    log | Delivery batch: 1 track(s) ready for delivery to <vol>/MUSIC/SoulseekSync
  (injected) user move landed at target between exists() and os.replace()
    log | Delivered track atomically: Burial - Archangel.flac -> Playlist A/Burial - Archangel.flac
    log | Delivery batch: 1/1 track(s) delivered
  [after race] files under vol/ and stage/:
      MUSIC/SoulseekSync/Playlist A/Burial - Archangel.flac  size=8196 ino=123880848
  RESULT: os.replace silently overwrote the user's file (window = microseconds)

=== F2a: retag a delivered FLAC, run every path, then fan out ===
    log | Delivery batch: 1 track(s) ready for delivery to <vol>/MUSIC/SoulseekSync
    log | Delivered track atomically: Burial - Archangel.flac -> Playlist A/Burial - Archangel.flac
    log | Delivery batch: 1/1 track(s) delivered
  app_retag Burial - Archangel.flac: size 8196->12309 ino 123880867->123880870
  -- running every automator path (x2) --
    log | Delivery batch: no tracks ready for delivery
  run_delivery_batch -> 0
    log | Album delivery batch: no albums ready for delivery
  run_album_delivery_batch -> 0
  reconcile(apply) -> checked=0 matched=0 missing=0 ambiguous=0
  cleanup_orphan_files(staging) -> 0
  get_upgradeable_mp3s -> []
  -- running every automator path (x2) --
    log | Delivery batch: no tracks ready for delivery
  run_delivery_batch -> 0
    log | Album delivery batch: no albums ready for delivery
  run_album_delivery_batch -> 0
  reconcile(apply) -> checked=0 matched=0 missing=0 ambiguous=0
  cleanup_orphan_files(staging) -> 0
  get_upgradeable_mp3s -> []
  RESULT: retagged file not treated as changed, missing, upgrade candidate or duplicate
    log | Delivery batch: 1 track(s) ready for delivery to <vol>/MUSIC/SoulseekSync
    log | Delivered track atomically: Burial - Archangel.flac -> Playlist B/Burial - Archangel.flac
    log | Delivery batch: 1/1 track(s) delivered
  fan-out copy in Playlist B carries the tags: size=12309 == 12309

=== F2b control: same file delivered again into the same folder, no retag ===
    log | Delivery batch: 1 track(s) ready for delivery to <vol>/MUSIC/SoulseekSync
    log | Delivered track atomically: Burial - Archangel.flac -> Playlist A/Burial - Archangel.flac
    log | Delivery batch: 1/1 track(s) delivered
    log | Delivery batch: 1 track(s) ready for delivery to <vol>/MUSIC/SoulseekSync
    log | Adopted existing matching track at <vol>/MUSIC/SoulseekSync/Playlist A/Burial - Archangel.flac
    log | Delivery batch: 1/1 track(s) delivered
  Playlist A now holds: ['Burial - Archangel.flac']
  yt1_dupe delivered_path: Playlist A/Burial - Archangel.flac
  RESULT: adopted (same size), no duplicate

=== F2c: same file delivered again after a size-changing retag ===
    log | Delivery batch: 1 track(s) ready for delivery to <vol>/MUSIC/SoulseekSync
    log | Delivered track atomically: Burial - Archangel.flac -> Playlist A/Burial - Archangel.flac
    log | Delivery batch: 1/1 track(s) delivered
  app_retag Burial - Archangel.flac: size 8196->12309 ino 123880926->123880929
    log | Delivery batch: 1 track(s) ready for delivery to <vol>/MUSIC/SoulseekSync
    log | Delivered track atomically: Burial - Archangel.flac -> Playlist A/Burial - Archangel (2).flac
    log | Delivery batch: 1/1 track(s) delivered
  Playlist A now holds: ['Burial - Archangel (2).flac', 'Burial - Archangel.flac']
  yt1_dupe delivered_path: Playlist A/Burial - Archangel (2).flac
  RESULT: size mismatch -> '(2)' duplicate

=== F2d: same file delivered again after a retag that kept the size (tags in padding) ===
    log | Delivery batch: 1 track(s) ready for delivery to <vol>/MUSIC/SoulseekSync
    log | Delivered track atomically: Burial - Archangel.flac -> Playlist A/Burial - Archangel.flac
    log | Delivery batch: 1/1 track(s) delivered
  app_retag Burial - Archangel.flac: size 8196->8196 ino 123880954->123880957
    log | Delivery batch: 1 track(s) ready for delivery to <vol>/MUSIC/SoulseekSync
    log | Adopted existing matching track at <vol>/MUSIC/SoulseekSync/Playlist A/Burial - Archangel.flac
    log | Delivery batch: 1/1 track(s) delivered
  Playlist A now holds: ['Burial - Archangel.flac']
  yt1_dupe delivered_path: Playlist A/Burial - Archangel.flac
  RESULT: adopted. mtime and inode changed but the automator compares only st_size

=== F2e: user moved+retagged a copy into a source folder before fan-out reached it ===
    log | Delivery batch: 1 track(s) ready for delivery to <vol>/MUSIC/SoulseekSync
    log | Delivered track atomically: Burial - Archangel.flac -> Playlist A/Burial - Archangel.flac
    log | Delivered track atomically: Burial - Archangel.flac -> Playlist C/Burial - Archangel.flac
    log | Delivery batch: 1/1 track(s) delivered
  app_retag Burial - Archangel.flac: size 8196->12309 ino 123880984->123880990
    log | Delivery batch: 1 track(s) ready for delivery to <vol>/MUSIC/SoulseekSync
    log | Delivered track atomically: Burial - Archangel.flac -> Playlist B/Burial - Archangel (2).flac
    log | Delivery batch: 1/1 track(s) delivered
  Playlist B now holds: ['Burial - Archangel (2).flac', 'Burial - Archangel.flac']
  songs.db yt1: songs={'status': 'delivered', 'selected_format': 'flac', 'delivered_path': 'Playlist A/Burial - Archangel.flac'}
      source_songs: {'folder_name': 'Playlist A', 'status': 'delivered', 'delivered_path': 'Playlist A/Burial - Archangel.flac'}
      source_songs: {'folder_name': 'Playlist C', 'status': 'delivered', 'delivered_path': 'Playlist C/Burial - Archangel.flac'}
      source_songs: {'folder_name': 'Playlist B', 'status': 'delivered', 'delivered_path': 'Playlist B/Burial - Archangel (2).flac'}
  RESULT: fan-out copied the untagged Playlist C copy next to the user's retagged one -> '(2)'

=== F2f: album folder re-delivered (crash or retry) after one track was retagged ===
    log | Delivered album atomically: Untrue_FLAC -> Albums/Burial - Untrue (2 files)
    log | Adopted existing matching album folder at <vol>/MUSIC/SoulseekSync/Albums/Burial - Untrue
  first=Albums/Burial - Untrue control(no retag)=Albums/Burial - Untrue
  app_retag 01 - Archangel.flac: size 8196->12309 ino 123881014->123881019
    log | Delivered album atomically: Untrue_FLAC -> Albums/Burial - Untrue (2) (2 files)
  after retag=Albums/Burial - Untrue (2)
  RESULT: album adoption compares the size set; one retag -> 'Burial - Untrue (2)' folder

=== F2g: user retags a delivered MP3, then the FLAC upgrade arrives ===
    log | Delivery batch: 1 track(s) ready for delivery to <vol>/MUSIC/SoulseekSync
    log | Delivered track atomically: Burial - Archangel.mp3 -> Playlist A/Burial - Archangel.mp3
    log | Delivery batch: 1/1 track(s) delivered
  app_retag Burial - Archangel.mp3: size 6004->10117 ino 123881041->123881044
  upgrade candidates before retag=['yt1'] after retag=['yt1']
    log | Delivery batch: 1 track(s) ready for delivery to <vol>/MUSIC/SoulseekSync
    log | Delivered track atomically: Burial - Archangel.flac -> Playlist A/Burial - Archangel.flac
    log | Upgrade cleanup: deleted old MP3 Playlist A/Burial - Archangel.mp3
    log | Delivery batch: 1/1 track(s) delivered
  [after upgrade] files under vol/ and stage/:
      MUSIC/SoulseekSync/Playlist A/Burial - Archangel.flac  size=9004 ino=123881049
  songs.db yt1: songs={'status': 'delivered', 'selected_format': 'flac', 'delivered_path': 'Playlist A/Burial - Archangel.flac'}
      source_songs: {'folder_name': 'Playlist A', 'status': 'delivered', 'delivered_path': 'Playlist A/Burial - Archangel.flac'}
  RESULT: the retagged MP3 is deleted; the new FLAC has no key/BPM tags

=== F2h control: dashboard Retry + identical re-download, no retag ===
    log | Delivery batch: 1 track(s) ready for delivery to <vol>/MUSIC/SoulseekSync
    log | Delivered track atomically: Burial - Archangel.flac -> Playlist A/Burial - Archangel.flac
    log | Delivery batch: 1/1 track(s) delivered
  POST /api/downloads/yt1/retry -> 200; songs.db now: {'songs': {'status': 'new', 'selected_format': None, 'delivered_path': 'Playlist A/Burial - Archangel.flac'}, 'source_songs': [{'folder_name': 'Playlist A', 'status': 'pending', 'delivered_path': None}]}
    log | Delivery batch: 1 track(s) ready for delivery to <vol>/MUSIC/SoulseekSync
    log | Adopted existing matching track at <vol>/MUSIC/SoulseekSync/Playlist A/Burial - Archangel.flac
    log | Delivery batch: 1/1 track(s) delivered
  Playlist A now holds: ['Burial - Archangel.flac']
  songs.db yt1: songs={'status': 'delivered', 'selected_format': 'flac', 'delivered_path': 'Playlist A/Burial - Archangel.flac'}
      source_songs: {'folder_name': 'Playlist A', 'status': 'delivered', 'delivered_path': 'Playlist A/Burial - Archangel.flac'}

=== F2i: dashboard Retry + identical re-download after a size-changing retag ===
    log | Delivery batch: 1 track(s) ready for delivery to <vol>/MUSIC/SoulseekSync
    log | Delivered track atomically: Burial - Archangel.flac -> Playlist A/Burial - Archangel.flac
    log | Delivery batch: 1/1 track(s) delivered
  app_retag Burial - Archangel.flac: size 8196->12309 ino 123881098->123881101
  POST /api/downloads/yt1/retry -> 200; songs.db now: {'songs': {'status': 'new', 'selected_format': None, 'delivered_path': 'Playlist A/Burial - Archangel.flac'}, 'source_songs': [{'folder_name': 'Playlist A', 'status': 'pending', 'delivered_path': None}]}
    log | Delivery batch: 1 track(s) ready for delivery to <vol>/MUSIC/SoulseekSync
    log | Delivered track atomically: Burial - Archangel.flac -> Playlist A/Burial - Archangel (2).flac
    log | Delivery batch: 1/1 track(s) delivered
  Playlist A now holds: ['Burial - Archangel (2).flac', 'Burial - Archangel.flac']
  songs.db yt1: songs={'status': 'delivered', 'selected_format': 'flac', 'delivered_path': 'Playlist A/Burial - Archangel (2).flac'}
      source_songs: {'folder_name': 'Playlist A', 'status': 'delivered', 'delivered_path': 'Playlist A/Burial - Archangel (2).flac'}

=== F3a: user renames source folder 'Playlist A' -> 'Warmup', makes 'Crate New' + an empty folder ===
    log | Delivery batch: 1 track(s) ready for delivery to <vol>/MUSIC/SoulseekSync
    log | Delivered track atomically: Burial - Archangel.flac -> Playlist A/Burial - Archangel.flac
    log | Delivery batch: 1/1 track(s) delivered
  dirs before next delivery: ['Crate New', 'Empty One', 'Warmup']
  -- running every automator path (next delivery to the same source) --
    log | Delivery batch: 1 track(s) ready for delivery to <vol>/MUSIC/SoulseekSync
    log | Delivered track atomically: Burial - Near Dark.flac -> Playlist A/Burial - Near Dark.flac
    log | Delivery batch: 1/1 track(s) delivered
  run_delivery_batch -> 1
    log | Album delivery batch: no albums ready for delivery
  run_album_delivery_batch -> 0
  reconcile(apply) -> checked=0 matched=0 missing=0 ambiguous=0
  cleanup_orphan_files(staging) -> 0
  get_upgradeable_mp3s -> []
  dirs after: ['Crate New', 'Empty One', 'Playlist A', 'Warmup']
  songs.db yt1: songs={'status': 'delivered', 'selected_format': 'flac', 'delivered_path': 'Playlist A/Burial - Archangel.flac'}
      source_songs: {'folder_name': 'Playlist A', 'status': 'delivered', 'delivered_path': 'Playlist A/Burial - Archangel.flac'}
  songs.db yt2: songs={'status': 'delivered', 'selected_format': 'flac', 'delivered_path': 'Playlist A/Burial - Near Dark.flac'}
      source_songs: {'folder_name': 'Playlist A', 'status': 'delivered', 'delivered_path': 'Playlist A/Burial - Near Dark.flac'}
  RESULT: old folder name re-created by mkdir; user folders (incl. empty) untouched
    log | Delivery batch: 1 track(s) ready for delivery to <vol>/MUSIC/SoulseekSync
    log | Fan-out: recorded delivered copy missing on disk for Burial - Archangel — marking 1 membership(s) 'missing'
    log | Delivery batch: 0/1 track(s) delivered
  fan-out of yt1 to Playlist B -> missing

=== F3b: case-only rename 'Playlist A' -> 'playlist a' on case-insensitive APFS ===
    log | Delivery batch: 1 track(s) ready for delivery to <vol>/MUSIC/SoulseekSync
    log | Delivered track atomically: Burial - Archangel.flac -> Playlist A/Burial - Archangel.flac
    log | Delivery batch: 1/1 track(s) delivered
    log | Delivery batch: 1 track(s) ready for delivery to <vol>/MUSIC/SoulseekSync
    log | Delivered track atomically: Burial - Near Dark.flac -> Playlist A/Burial - Near Dark.flac
    log | Delivery batch: 1/1 track(s) delivered
  top-level dirs: ['.soulsync-dest', 'playlist a']
  yt2 delivered_path: Playlist A/Burial - Near Dark.flac

=== F3c: user renames the target folder while a delivery is mid-copy ===
    log | Delivery batch: 1 track(s) ready for delivery to <vol>/MUSIC/SoulseekSync
  (injected) user renamed 'Playlist A' -> 'Warmup' after the temp copy
    log | Delivery failed for Burial - Archangel ([Errno 2] No such file or directory: '<vol>/MUSIC/SoulseekSync/Playlist A/.soulsync.tmp.1acf72c83a7245ac9e3169cf00406af4' -> '<vol>/MUSIC/SoulseekSync/Playlist A/Burial - Archangel.flac') — staging and existing files untouched
    log | Delivery batch: 0/1 track(s) delivered
  batch 1 -> 0; Warmup holds: ['.soulsync.tmp.1acf72c83a7245ac9e3169cf00406af4', 'older.flac']
  songs.status after batch 1: downloaded
    log | Swept stale temp file: <vol>/MUSIC/SoulseekSync/Warmup/.soulsync.tmp.1acf72c83a7245ac9e3169cf00406af4
    log | Delivery batch: 1 track(s) ready for delivery to <vol>/MUSIC/SoulseekSync
    log | Delivered track atomically: Burial - Archangel.flac -> Playlist A/Burial - Archangel.flac
    log | Delivery batch: 1/1 track(s) delivered
  batch 2 -> 1; Warmup holds: ['older.flac']
  dirs: ['Playlist A', 'Warmup']
  RESULT: batch 1 fails, leaves .soulsync.tmp.* in the user's folder; batch 2 sweeps it and re-creates 'Playlist A'
.
=== F4a: /Volumes/SSD/.soulsync-desktop-tmp vs every bind mount, share and sweep root ===
  outside  slskd:/app                                                             /Volumes/SSD/dev/projects/soul-sync/data/slskd
  outside  slskd:/downloads                                                       ~/Music/SoulseekStage
  outside  slskd:/share (ro)                                                      /Volumes/SSD/MUSIC
  outside  automator:/downloads                                                   ~/Music/SoulseekStage
  outside  automator:/data                                                        /Volumes/SSD/dev/projects/soul-sync/data
  outside  automator:/dest                                                        /Volumes/SSD/MUSIC/SoulseekSync
  outside  automator:/config/sources.yaml (ro)                                    /Volumes/SSD/dev/projects/soul-sync/sources.yaml
  outside  automator:/data/textfiles (ro)                                         /Volumes/SSD/dev/projects/soul-sync/data/textfiles
  outside  dashboard:/data                                                        /Volumes/SSD/dev/projects/soul-sync/data
  outside  dashboard:/dest (ro)                                                   /Volumes/SSD/MUSIC/SoulseekSync
  outside  dashboard:/share (ro)                                                  /Volumes/SSD/MUSIC
  outside  dashboard:/host_music (ro)                                             ~/Music
  outside  dashboard:/config/.env                                                 /Volumes/SSD/dev/projects/soul-sync/.env
  outside  automator sweep_stale_temps + reconcile walk (DEST_DIR)                /Volumes/SSD/MUSIC/SoulseekSync
  outside  automator cleanup_orphan_files + StagingIndex (DOWNLOAD_DIR)           ~/Music/SoulseekStage
  outside  slskd share (live slskd.yml /share -> SHARE_DIR)                       /Volumes/SSD/MUSIC
  outside  slskd share (example slskd.yml /share -> SHARE_DIR)                    /Volumes/SSD/MUSIC
  st_dev (read-only stat): {'/Volumes/SSD': 16777244, '/Volumes/SSD/MUSIC': 16777244, '/Volumes/SSD/MUSIC/SoulseekSync': 16777244}
  RESULT: planned folder is outside every mount, share and sweep root, and on the same volume as DEST

=== F4b: real sweep_stale_temps + delivery batch vs temp files in and out of DEST ===
    log | Swept stale temp file: <vol>/MUSIC/SoulseekSync/Playlist A/.soulsync.tmp.desktop-write
    log | Delivery batch: no tracks ready for delivery
  run_delivery_batch -> 0
  kept    .soulsync-desktop-tmp/retag-abc.flac
  kept    .soulsync-desktop-tmp/.soulsync.tmp.inprogress
  DELETED MUSIC/SoulseekSync/Playlist A/.soulsync.tmp.desktop-write
  kept    MUSIC/SoulseekSync/Playlist A/.soulsync-desktop.tmp.x

=== F4c: what would happen if the temp folder were placed inside SHARE_DIR or DOWNLOAD_DIR ===
  slskd SHARED   /share/.soulsync-desktop-tmp/retag-abc.flac
  slskd filtered /share/SoulseekSync/Playlist A/.soulsync.tmp.abc
  slskd SHARED   /share/SoulseekSync/Playlist A/.soulsync-desktop.tmp.x
    log | Cleanup: deleted 1 orphan file(s) from staging
  cleanup_orphan_files on DOWNLOAD_DIR -> deleted 1; clone exists=False
  RESULT: inside DOWNLOAD_DIR the clone is deleted (dot-folder does not protect files); inside SHARE_DIR it is shared
.
20 passed in 0.54s
```
