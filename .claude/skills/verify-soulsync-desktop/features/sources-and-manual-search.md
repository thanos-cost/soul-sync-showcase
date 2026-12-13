# Sources and manual search on the built-in engine

When the built-in engine switch is turned on in Settings, Sources (`/sources`), Source Detail (`/sources/:id`), and Manual Search (`/search/:songId`) run through the Tauri adapter against the app database and the supervised slskd helper. Users can create, edit, sync, filter, and delete text file sources, open manual search for any searchable song, inspect quality-ranked candidates or peer folders, and enqueue a file for slskd to download. Downloads and Activity run on the engine too. See `pipeline-downloads-activity.md`.

## Sub-features

- `engine-toggle` turns on the built-in engine switch in Settings and shows `Refused` (for example `other_slskd_running` while the owner's installed app runs its own slskd) or `Logged in` with a non-50300 listen port inside an approved live window.
- `textfile-source-crud` creates a `Text File List` source with `Artist - Title` lines, displays toast confirmation, opens the source detail page with ingested `New` rows, filters rows through the `Filter by status` dropdown, edits entries and runs `Sync source`, and deletes the source through `ConfirmModal`.
- `manual-search-and-enqueue` opens Manual Search from a specific song row without CSS selectors, shows an inline `role=alert` error when slskd is unavailable (never an offline banner), or shows quality-grouped peer candidates and transitions `Enqueue` to `Queued` inside a live window.
- `slskd-transfer-check-and-cleanup` inspects active downloads on the supervised slskd helper through `slskd-transfers.mjs` and cancels and removes only transfers enqueued in the active run through `slskd-cancel-transfer.mjs`.

## How to get to it (user POV)

- Choose `Settings` in the sidebar and flip the `Built-in engine` switch on.
- Choose `Sources` in the sidebar, choose `Add Source`, pick `Text File List`, enter `Artist - Title` lines and a source name, and submit `Add Source`.
- Choose the new source card to open its detail page, filter or sync its songs, and choose `Search` on one row to open Manual Search.
- On Manual Search, review ranked candidates grouped by quality tier (`FLAC`, `Lossless`, `MP3 320`, `MP3`, `Other`), choose `Folder` to inspect a peer's directory or `Enqueue` to queue a download, then return to the source to delete temporary test sources.

## Driving it with drive.mjs

Preconditions:

- Set `S="$(git rev-parse --show-toplevel)/.claude/skills/verify-soulsync-desktop/scripts"` and `export CARGO_TARGET_DIR=/Volumes/SSD/dev/cargo-targets/<ticket-folder>`.
- Outside a live window (no Soulseek credentials, the owner's installed app running): use a fresh scratch folder such as `$CARGO_TARGET_DIR/t84-scratch-data` via `$S/up.sh --test-data --data-dir "$SCRATCH_DATA"`. Never point at `/Volumes/SSD/dev/soulsync-testdata/` outside a live window.
- Inside an approved live window (ticket #85): confirm `/Volumes/SSD/dev/soulsync-testdata/secrets.json` is mode `0600` without printing it, and launch `$S/up.sh --test-data` (defaulting to `/Volumes/SSD/dev/soulsync-testdata`) only when your task names the window. Always run `$S/down.sh`, even after a failure.

### Step 1: Turn on the built-in engine and confirm engine status

```bash
node $S/drive.mjs click 'label=Settings'
node $S/drive.mjs wait 'label=Built-in engine (experimental)'
node $S/drive.mjs outline                    # check `checked` on the built-in engine switch
node $S/drive.mjs click 'label=Built-in engine (experimental)'   # skip if already checked: true
node $S/drive.mjs read
node $S/drive.mjs snap engine-status
```

- Scratch run (no credentials, the owner's installed app running): `read` shows `Refused` (`other_slskd_running`) and `pgrep -x slskd` shows only the owner's slskd, never one of the test app's.
- Live window (ticket #85): wait until `read` shows `Logged in` and a `Listen port` other than `50300` (check with `node $S/drive.mjs wait 'text=Logged in' 30000`).

### Step 2: Create a text file source and read its toast

```bash
node $S/drive.mjs click 'label=Sources'
node $S/drive.mjs wait 'text=Add Source'
node $S/drive.mjs click 'text=Add Source'
node $S/drive.mjs wait 'role=dialog'
node $S/drive.mjs click 'role=dialog >> text=Text File List'
node $S/drive.mjs fill 'label=Entries (one per line)' $'Radiohead - Creep\nBurial - Archangel'
node $S/drive.mjs fill 'label=Crate / Source Name' 'Phase 3 Live Check'
node $S/drive.mjs click 'role=dialog >> text=Add Source'
node $S/drive.mjs wait 'role=link >> text=Phase 3 Live Check'
node $S/drive.mjs read                       # check `toasts` for Added source and `main` for the card
node $S/drive.mjs snap sources-created
```

### Step 3: Open Source Detail, inspect rows, filter, edit, and sync

```bash
node $S/drive.mjs click 'role=link >> text=Phase 3 Live Check'
node $S/drive.mjs wait 'label=Filter by status'
node $S/drive.mjs rows                       # view: "table", rows with `New` status and `row=N >> text=Search`
node $S/drive.mjs snap source-detail-rows
node $S/drive.mjs select 'label=Filter by status' 'new'
node $S/drive.mjs rows
node $S/drive.mjs select 'label=Filter by status' ''
```

To verify editing and on-demand sync on the Tauri adapter:

```bash
node $S/drive.mjs click 'text=Edit'
node $S/drive.mjs wait 'role=dialog'
node $S/drive.mjs fill 'label=Entries (one per line)' $'Radiohead - Creep\nBurial - Archangel\nFour Tet - Baby'
node $S/drive.mjs click 'role=dialog >> text=Save Changes'
node $S/drive.mjs wait 'row~=Baby'
node $S/drive.mjs click 'text=Sync source'
node $S/drive.mjs read                       # check `toasts` for Synced confirmation
node $S/drive.mjs rows
```

### Step 4: Open Manual Search by row and inspect results

```bash
node $S/drive.mjs click 'row=1 >> text=Search'
node $S/drive.mjs wait 'text=Manual Soulseek Search'
```

- Scratch run (slskd unavailable):

```bash
node $S/drive.mjs wait 'role=alert'
node $S/drive.mjs read                       # inline slskd-unavailable message, not an offline banner
node $S/drive.mjs snap manual-search-unavailable
```

- Live window (ticket #85):

```bash
node $S/drive.mjs wait 'text=Enqueue' 45000
node $S/drive.mjs rows                       # view: "grouped-table" with quality groups and `row=N >> text=Enqueue`
node $S/drive.mjs snap manual-search-results
```

### Step 5: Enqueue a candidate and confirm slskd started the download (live window only)

```bash
node $S/drive.mjs click 'row=0 >> text=Enqueue'
node $S/drive.mjs wait 'row=0 >> role=button >> text=Queued' 15000
node $S/drive.mjs read                       # check `toasts` for enqueue confirmation
node $S/drive.mjs snap manual-search-queued
node $S/slskd-transfers.mjs                  # lists transfers on 127.0.0.1:<web.port> with enqueuedInRun: true
```

Confirm the returned JSON includes a transfer with `enqueuedInRun: true`, note its `id`, and confirm its state (such as `Queued, Locally`, `Queued, Remotely`, `Initializing`, `InProgress`, or `Completed, Succeeded`).

### Step 6: Cancel and remove the enqueued transfer and clean up downloads (live window only)

```bash
node $S/slskd-cancel-transfer.mjs "<transfer-id>"
node $S/slskd-transfers.mjs                  # confirm the cancelled transfer id is absent
rm -rf /Volumes/SSD/dev/soulsync-testdata/slskd/downloads/* /Volumes/SSD/dev/soulsync-testdata/slskd/incomplete/*
```

### Step 7: Delete the temporary test source and stop the session

```bash
node $S/drive.mjs click 'text=Back to Source'
node $S/drive.mjs wait 'text=Delete'
node $S/drive.mjs click 'text=Delete'
node $S/drive.mjs wait 'role=dialog'
node $S/drive.mjs click 'role=dialog >> text=Delete Source'
node $S/drive.mjs wait 'text=Add Source'
node $S/drive.mjs read                       # check `toasts` for Deleted source confirmation
node $S/drive.mjs snap sources-deleted
$S/down.sh
```

Inside a live window, confirm no slskd of the test app remains right after `$S/down.sh`.

## Gotchas

- Toast notifications auto-dismiss after 4 seconds (`toastStore.ts`), so run `drive.mjs read` right after clicking `Add Source`, `Save Changes`, `Sync source`, `Enqueue`, or `Delete Source`.
- On `SourcesPage` when `SourceFormModal` is open, both the page header and the modal footer contain a button labelled `Add Source`. Scope the submit button with `role=dialog >> text=Add Source` so no CSS selector is needed.
- On `SourcesPage`, each source card prints the source name in both the title link (`<a>`) and the frozen folder label (`<span>`). Open a source with `role=link >> text=<source name>`.
- On `SourceDetailPage`, `rows` reports songs in the table's active sort order (`Updated` descending by default), and `row=N` uses that same 0-based order. Use `row=1 >> text=Search` or `row~=Archangel >> text=Search` to target a specific row.
- On `ManualSearchPage`, peers without a free slot show a `Queued` badge in the Slot column before you click `Enqueue`. Wait for `row=0 >> role=button >> text=Queued` (not `row=0 >> text=Queued`) so you wait on the action button rather than the Slot badge.
- `slskd-transfers.mjs` and `slskd-cancel-transfer.mjs` query `get_engine_status` from the running test app, require `slskd.state: "logged_in"`, match `slskd.yml` `soulseek.listen_port` to the running engine status, refuse `web.port: 5030` (slskd's default web port), verify `slskd.pid` owns `web.port`, and read `slskd_api_key` in-process from mode-`0600` `secrets.json` without printing or logging it.
- `slskd-cancel-transfer.mjs` refuses any transfer whose `(username, filename)` was not recorded into `<evidence>/enqueued-transfers.jsonl` during the current run. Only transfers enqueued through the test app UI during the active session can be cancelled through it.
- Never pass Soulseek credentials, passwords, or API keys to `drive.mjs fill` or `drive.mjs eval`.
