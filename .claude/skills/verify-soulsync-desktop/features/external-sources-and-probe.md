# External sources and probe

With the built-in engine on, the Add Source form creates YouTube, Spotify, and Discogs sources, `Fetch playlist name` reads a playlist's title from the provider, `Sync source` lists the tracks, and a Discogs release row expands into its tracklist. Settings shows which provider keys are saved and never shows a saved value. A remote source is saved with no tracks and syncs only when the user clicks `Sync source`.

## Sub-features

- `provider-accounts` saves and clears the Anthropic key, the Discogs token, and the Spotify app credentials, and shows a status badge for each.
- `remote-source-forms` picks a source type, fills its fields, and picks the Discogs list type.
- `probe` fills `Crate / Source Name` from a YouTube or Spotify playlist URL.
- `sync-without-credentials` shows the missing credential in a toast and keeps the saved source.
- `discogs-tracklist` expands a release row into its tracks, or into the reason it could not load them.

## How to get to it (user POV)

- Choose `Settings`, turn on `Built-in engine`, and scroll to `External source accounts`.
- Choose `Sources`, then `Add Source`, and pick `YouTube Playlist`, `Spotify Playlist`, or `Discogs Collection / Wantlist`.
- Open a source and choose `Sync source`. On a Discogs source, click a release row.

## Driving it with drive.mjs

Preconditions. Pick one data folder, and pass `--data-dir` in both cases.

- No provider requests: a fresh scratch folder under `$CARGO_TARGET_DIR`, no secrets, made-up values only. Delete it after `down.sh`.
- Live provider requests: `/Volumes/SSD/dev/soulsync-testdata-p4`, which holds provider secrets only. Only a task that names this folder may create or seed it, with `cargo run -p soulsync-sync --example seed_provider_secrets -- --require-no-soulseek ...`. Before launch, check that it has no Soulseek credentials. The command prints key names only and must print `[]`:

```bash
python3 -c 'import json,sys; k=json.load(open(sys.argv[1])); print([n for n in ("slsk_username","slsk_password") if n in k])' /Volumes/SSD/dev/soulsync-testdata-p4/secrets.json
```

Never use `/Volumes/SSD/dev/soulsync-testdata/` for this feature. It holds the owner's Soulseek credentials.

A run that needs no working slskd can skip the helper download by pointing `SOULSYNC_SLSKD_BIN` at a stub script that exits 1:

```bash
printf '#!/bin/sh\nexit 1\n' > "$CARGO_TARGET_DIR/slskd-stub"; chmod +x "$CARGO_TARGET_DIR/slskd-stub"
SOULSYNC_SLSKD_BIN="$CARGO_TARGET_DIR/slskd-stub" $S/up.sh --test-data --data-dir "$SCRATCH_DATA"
```

### Step 1: Turn on the engine and read the account badges

```bash
node $S/drive.mjs click 'label=Settings'
node $S/drive.mjs wait 'label=Built-in engine (experimental)'
node $S/drive.mjs click 'label=Built-in engine (experimental)'   # skip when outline shows checked: true
node $S/drive.mjs wait 'section=External source accounts'
node $S/drive.mjs read
node $S/drive.mjs snap provider-accounts
pgrep -x slskd                                                    # prints nothing
```

On a scratch folder `main` shows `Not set, using heuristic fallback` for Anthropic, `Not set` for Discogs, and `Account: Not connected` for Spotify. While the owner's installed app runs its own slskd, the engine status is `Refused`. Turning the engine on downloads yt-dlp from GitHub Releases into `<data-dir>/yt-dlp/`. `app.log` says `yt-dlp ready` when it is done.

To check saving on a scratch folder, use a made-up value and clear it before you go on:

```bash
node $S/drive.mjs fill 'label=Discogs personal access token' 'made-up-token'
node $S/drive.mjs click 'label=Save Discogs token'
node $S/drive.mjs read                       # badge `Configured`, toast `Discogs token saved`
node $S/drive.mjs click 'label=Clear Discogs token'
```

### Step 2: Create a Discogs source and a YouTube source

```bash
node $S/drive.mjs click 'label=Sources'
node $S/drive.mjs wait 'text=Add Source'
node $S/drive.mjs click 'text=Add Source'
node $S/drive.mjs wait 'role=dialog'
node $S/drive.mjs click 'role=dialog >> text=Discogs Collection / Wantlist'
node $S/drive.mjs click 'label=Wantlist — albums you want'
node $S/drive.mjs outline                    # `checked: true` on the Wantlist radio
node $S/drive.mjs fill 'label=Discogs Username' 'madeup_collector'
node $S/drive.mjs fill 'label=Crate / Source Name' 'Verify Discogs'
node $S/drive.mjs click 'role=dialog >> text=Add Source'
node $S/drive.mjs wait 'role=link >> text=Verify Discogs'
node $S/drive.mjs click 'text=Add Source'
node $S/drive.mjs wait 'role=dialog'
node $S/drive.mjs click 'role=dialog >> text=YouTube Playlist'
node $S/drive.mjs fill 'label=Playlist URL' 'https://www.youtube.com/playlist?list=<id>'
node $S/drive.mjs fill 'label=Crate / Source Name' 'Verify YouTube'
node $S/drive.mjs click 'role=dialog >> text=Add Source'
node $S/drive.mjs wait 'role=link >> text=Verify YouTube'
node $S/drive.mjs read
```

With nothing saved, the Spotify card shows `Spotify is not configured. Save your Client ID and Client Secret and connect Spotify in Settings.` and the Discogs card shows `Discogs is not configured. Save a personal access token in Settings.`

### Step 3: Probe a playlist name (live runs only)

Do this in the YouTube or Spotify form, in place of filling the name yourself:

```bash
node $S/drive.mjs click 'text=Fetch playlist name'
node $S/drive.mjs read                       # toast with the fetched name
node $S/drive.mjs outline                    # `value` of `label=Crate / Source Name`
```

### Step 4: Sync without a credential

```bash
node $S/drive.mjs click 'role=link >> text=Verify Discogs'
node $S/drive.mjs wait 'text=Sync source'
node $S/drive.mjs click 'text=Sync source'
node $S/drive.mjs read
```

The toast says `Discogs credentials missing: Discogs personal access token is not configured in Settings`. `main` still shows the source and `Click "Sync source" to ingest tracks from this source.`

### Step 5: Read a Discogs tracklist

A live run syncs a real Discogs source first. A scratch run has no releases, so quit the app, add two made-up releases to the scratch database, and relaunch. The first has a cached tracklist. The second has none, so it shows the missing token message. Neither calls Discogs. The relaunch contacts GitHub Releases again, to check the newest yt-dlp version or to restart a download that the quit stopped. Run this SQL on a throwaway scratch folder only.

```bash
node $S/drive.mjs quit
sqlite3 "$SCRATCH_DATA/library.db" <<'SQL'
INSERT INTO songs (source_id, source_type, search_mode, raw_title, artist, title, status, date_added, source_table_id, tracklist_json) VALUES
 ('dc:900000001','discogs','album','Made Up - Cached','Made Up','Cached Release','new','2026-01-02T00:00:00Z',(SELECT id FROM sources WHERE type='discogs'),'[{"position":"A1","title":"First Track","duration":"3:01"}]'),
 ('dc:900000002','discogs','album','Made Up - Uncached','Made Up','Uncached Release','new','2026-01-01T00:00:00Z',(SELECT id FROM sources WHERE type='discogs'),NULL);
INSERT INTO source_songs (song_id, source_pk, status, date_added)
 SELECT source_id, source_table_id, 'pending', date_added FROM songs WHERE source_id LIKE 'dc:9000000%';
SQL
$S/up.sh --relaunch-app
```

```bash
node $S/drive.mjs click 'label=Sources'
node $S/drive.mjs wait 'role=link >> text=Verify Discogs'
node $S/drive.mjs click 'role=link >> text=Verify Discogs'
node $S/drive.mjs wait 'row~=Cached Release'
node $S/drive.mjs click 'row=0'
node $S/drive.mjs wait 'text=First Track'
node $S/drive.mjs rows                       # rows[0].expansion has headers and one track
node $S/drive.mjs click 'row~=Uncached Release'
node $S/drive.mjs wait 'text~=is not configured'
node $S/drive.mjs rows                       # rows[1].expansion.message names the missing token
node $S/drive.mjs snap discogs-tracklist
```

### Step 6: Delete the temporary sources

Delete each source from its page, then stop the session:

```bash
for name in 'Verify Discogs' 'Verify YouTube'; do
  node $S/drive.mjs click 'label=Sources'
  node $S/drive.mjs wait "role=link >> text=$name"
  node $S/drive.mjs click "role=link >> text=$name"
  node $S/drive.mjs wait 'text=Delete'
  node $S/drive.mjs click 'text=Delete'
  node $S/drive.mjs wait 'role=dialog'
  node $S/drive.mjs click 'role=dialog >> text=Delete Source'
  node $S/drive.mjs wait 'text=Add Source'
done
$S/down.sh
```

## Gotchas

- `Fetch playlist name` and `Sync source` send real requests. A YouTube probe or sync needs no secret, so a scratch folder does not stop it.
- A saved made-up token still sends a request on `Sync source` or on a tracklist expansion. Clear it first.
- `Connect Spotify` opens the owner's real browser. Do not click it unless your task says to sign in.
- Never put a real redirect address into `Spotify redirect URL`. It holds a single-use code.
- A password field reads `[REDACTED]` in `outline` even when it is empty. Use the badge to tell whether a value was saved.
- Sync error toasts stay 12 seconds. Other toasts stay 4 seconds.
- Only one Discogs release is expanded at a time. If `expansion.message` is `Fetching Discogs tracklist...`, run `rows` again.
- `click` checks the whole row text against the safety guard, so it refuses a release whose title has a word such as `Eject`.
