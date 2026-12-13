# Fill-empty writes

After analysis the app writes a detected key and detected BPM into a file's empty key and BPM fields, never over a value the file already has. For a file on the boot volume, the app clones the file into `<data folder>/tmp` when the data folder sits on the boot volume too, or into `$TMPDIR/soulsync-desktop-tmp` when the data folder override points at another volume. For a file on any other volume, the app clones the file into `<mount>/.soulsync-desktop-tmp`. It writes the clone and renames it over the file. The track's key and BPM badges then switch from "detected by analysis" to "from the file's key tag". The track that is playing is written only after another track streams.

## Sub-features

- `fill-write` writes key and BPM into untagged MP3, AIFF, WAV, FLAC and M4A files. Every other file tag, the cover, xattrs, Finder tags and birth time stay the same.
- `fill-keep` leaves a file that has key and BPM tags byte-for-byte unchanged.
- `fill-pin` holds the playing track's write until another track streams, then writes it within 30 s.

## How to get to it (user POV)

- Nothing to click. Analysis starts when the app opens, and writes follow each result.
- Hover a key or BPM badge to read its title. A detected value has a dotted ring and a value from the file has a solid ring.

## Driving it with drive.mjs

Preconditions:

- Run directly against the default `$TMPDIR/soulsync-verify/library` test library on the boot volume. No throwaway APFS disk image is needed.
- Under the boot-volume temp folder rule, the verify skill's default isolated `HOME` puts the data folder on the boot volume, so clones go into `home/Library/Application Support/com.soulsync.desktop/tmp`. When `SOULSYNC_DATA_DIR` points at another volume, boot-volume clones go into `$TMPDIR/soulsync-desktop-tmp`.
- Use the default test library that `up.sh` builds, or populate `$SOULSYNC_VERIFY_DIR/library` before calling `up.sh`. `up.sh` keeps an existing library, writes `.soulsync-dest` when absent, and leaves an existing dest sentinel unchanged.

For full format and pin coverage, copy tracks read-only into `$SOULSYNC_VERIFY_DIR/library`, add AIFF, WAV and ALAC conversions made with `afconvert`, and set a Finder tag, a custom xattr and an old birth time (`SetFile -d`) on every file. For the pin check, add a long track, such as a 21-minute WAV, in a playlist that sorts last, so it is still being analyzed when it starts playing. Snapshot every file's sha256, inode, birth time, xattrs and mutagen tag fields before launch.

- **Pin.** Right after `up.sh --no-build`, click `label=Mute`, open the long track's playlist and click `label=Play <title>`. While it plays, `eval` the `main [title]` attributes: they move from "Waiting for analysis" to "detected by analysis", and the file's sha256 and inode stay the same past a 30 s tick. Snap it.
- **Write.** Open the other playlists in table view. Badge titles read "from the file's key tag" and "from the file's BPM tag". Diff the snapshot: only key and BPM fields differ. Files that had both tags are byte-identical.
- **Pin moves.** Play any other track. Within about 30 s the long track's sha256 and inode change and its badges read "from the file's key tag".
- **Stored state.** Before `down.sh`, `home/Library/Application Support/com.soulsync.desktop/library.db` has `fill_empty_write = 'done'` with `written_key` and `written_bpm`. The cache rows in `home/Library/Caches/com.soulsync.desktop/library_cache.db` carry the new size. Open that cache without `-readonly`, which fails on its WAL setup.

## Gotchas

- Analysis and writes start at launch, so take the "before" snapshot before `up.sh`.
- A file that had no tags at all gains a new ID3v2.4 tag, so a diff shows a new tag version next to TKEY and TBPM.
- lofty rewrites ID3 text frames without a trailing NUL terminator. mutagen reads the same text, but raw frame bytes differ.
- `up.sh` wipes the isolated `HOME` on each launch and `down.sh` removes it on cleanup, so `<data folder>/tmp` inside the isolated `HOME` resets between runs.
