# File metadata, tag writing and file moves

Research date: 2026-12-04. Scope: how the desktop app writes detected key and BPM into audio files, and how it moves tracks and folders on the music SSD without losing anything, while a track plays. Key and BPM detection is in [key-bpm-detection.md](key-bpm-detection.md).

Every experiment ran on macOS 26.6.2 (build 25G83) with Rust 1.99.1. Tag writes used lofty 0.22.4, the version in `webapp/src-tauri/Cargo.lock`, and were repeated on lofty 0.25.5, the latest release. mutagen 1.48.1 was the independent tag reader, and symphonia 0.5 decoded audio for checks. `/Volumes/SSD` is APFS, case-insensitive, on USB, mounted `noowners`. All writes ran on copies, either in the session scratchpad or in a temp folder on the SSD outside `MUSIC` that was deleted afterward. Nothing under `/Volumes/SSD/MUSIC` was modified.

## Recommendations

**1. Write tags through lofty's format-specific types, into an APFS clone, then rename the clone over the original. Upgrade lofty to 0.25.5 first.** Use `MpegFile`, `AiffFile` and `WavFile` with their `Id3v2Tag`, `FlacFile` with its `VorbisComments`, and `Mp4File` with its `Ilst`. Do not use the generic `Tag` API and do not save a FLAC tag on its own. Write the key as Camelot text such as `8A` and the BPM as a rounded integer. Evidence:
- On 7 real files, the format-specific path changed only the key and BPM fields. Every other frame stayed identical, including Serato `GEOB`, Mixed In Key `GEOB` and Traktor `PRIV` frames. On the 6 files other than the Opus file, cover art bytes and audio payload bytes were identical, and decoded PCM hashes matched for MP3, FLAC, M4A, AIF and WAV. See [section 1](#what-the-experiments-showed).
- The generic `Tag` API deleted Mixed In Key's `KEY` field in a FLAC and upgraded an ID3v2.3 MP3 to v2.4. In an M4A it wrote a second, text-typed `tmpo` atom. On lofty 0.25.5 it also deleted the FLAC's Serato and Traktor fields. Saving only the FLAC tag deleted the cover.
- lofty 0.22.4 corrupted a faststart M4A that had no `udta` atom: chunk offsets pointed 163 bytes before the moved audio and decoding failed. lofty 0.25.5 wrote the same file correctly. This is [lofty issue 686](https://github.com/Serial-ATA/lofty-rs/issues/686), fixed in 0.25.2.
- lofty rewrites the whole file in place: truncate, then write everything back ([id3/v2/write/mod.rs](https://docs.rs/crate/lofty/0.22.4/source/src/id3/v2/write/mod.rs), [flac/write.rs](https://docs.rs/crate/lofty/0.22.4/source/src/flac/write.rs)). A crash mid-write leaves a damaged file. The clone path, `clonefile(CLONE_ACL)`, then lofty write, then `F_FULLFSYNC`, then `rename`, kept birth time, all extended attributes, Finder tags, ACL and mode. It took 0.35 s on a 100 MB WAV against 0.33 s in place.

**2. Move files and folders with `renamex_np(RENAME_EXCL)`. Copy across volumes only as a fallback, using `copyfile(COPYFILE_ALL)` plus a birth-time restore.** Both library roots, `MUSIC` and `MUSIC/SoulseekSync`, sit on one APFS volume, so every move inside the app is a rename. Evidence:
- A same-volume rename kept inode, birth time, modification time, all 7 extended attributes, Finder tags, the Finder comment, the resource fork, the ACL and the mode, all unchanged.
- `std::fs::rename` silently replaced an existing track with the same name. It also replaced an empty folder. `RENAME_EXCL` refused both with `EEXIST`, including a case-only clash such as `TRACK.mp3` against `track.mp3`.
- Across volumes, `rename` fails with `EXDEV`. `copyfile(COPYFILE_ALL)`, `std::fs::copy`, `cp -p` and `mv` kept the extended attributes, the ACL, the mode and the modification time. copyfile dropped only a stray `com.apple.decmpfs` attribute, and the content stayed equal. All of them lost the birth time. Restoring it with `FileTimesExt::set_created` made the copy match in everything except inode and ctime.

**3. Keep the stream URL working across a move. Update the in-memory library entry in the same locked step as the rename, keep the old track ID as an alias, and never rewrite tags on the track that is playing.** Evidence:
- The audio server looks up the path for a track ID on every HTTP range request and opens the file by path (`audio_server.rs` lines 192 to 217, tower-http [open_file.rs](https://docs.rs/crate/tower-http/0.6.11/source/src/services/fs/serve_dir/open_file.rs)). The track ID is a hash of the relative path (`track_id.rs` line 11), so a move changes it. After a move, the next range request for the old ID returns 404.
- An open file descriptor keeps reading the same bytes after a rename, and after a folder rename. Opening the old path fails with `ENOENT`. So a response already streaming survives, and the next request breaks.
- An in-place tag write changed the bytes under an open reader. A clone-and-rename write left the reader's bytes alone. New opens then saw a file 3,081 bytes longer, with the audio shifted. Either way the player would get mismatched ranges.

**4. Build the pane's drag and drop on pointer events, for example dnd-kit, and leave `dragDropEnabled` at its default.** `webapp/src-tauri/tauri.conf.json` does not set `dragDropEnabled`, so it defaults to `true`. With `true`, Tauri's handler claims every native drag on macOS, and WebKit never fires DOM `dragover` or `drop` events. Evidence: [wry drag_drop.rs](https://docs.rs/crate/wry/0.58.2/source/src/wkwebview/drag_drop.rs) and [tauri-runtime-wry lib.rs](https://docs.rs/crate/tauri-runtime-wry/2.13.0/source/src/lib.rs), plus macOS reports in [tauri#14373](https://github.com/tauri-apps/tauri/issues/14373) and [tauri#14055](https://github.com/tauri-apps/tauri/issues/14055). Pointer-event drag and drop does not use the native drag session. Keeping the default also keeps Tauri's drop events with absolute paths, which a later "drag from Finder into a playlist" feature needs. The other route works too: set `"dragDropEnabled": false` on the main window to use HTML5 drag and drop, and give up those path events. Neither route was run in the app. This finding rests on source code and issue reports.

**5. Watch the library roots with `notify-debouncer-full` on FSEvents, and treat each event as a hint to rescan the affected folder.** The debouncer pairs rename events by file ID on macOS ([docs](https://docs.rs/notify-debouncer-full/latest/notify_debouncer_full/)). The app must ignore events caused by its own moves.

## Top risks

1. lofty 0.22.4 corrupts some M4A files on write (reproduced). Upgrade before tag writing ships, and keep real-file regression tests for every format.
2. One wrong lofty call destroys data. The generic `Tag` API and FLAC tag-only saves are the traps. Wrap writing in one module that only uses the format-specific types.
3. Track IDs come from paths. A move changes the track ID, which breaks playback and orphans every cache keyed by `rel_path`: waveforms, metadata, and key and BPM results. Tag writes also change `size_bytes` and `mtime_ns`, which the caches use as keys.
4. More than 860 files already carry key tags from Mixed In Key, Traktor and Serato, in Camelot, Open Key and musical notation. Mixed In Key also keeps its own copy in `GEOB:Key` or the FLAC `KEY` field. Overwriting `TKEY` leaves those copies disagreeing. Whether to fill only empty fields or overwrite is an open decision for the owner.
5. 12 of 1,656 files fail lofty parsing and cannot be tag-written. One file named `.flac` is Ogg Opus. Detect format by content, skip files that fail, and keep their values in the database only.
6. Moving or renaming files inside `SoulseekSync` makes the sync stack's `delivered_path` rows stale. Its delivery step also deletes any `.soulsync.tmp.*` file it finds anywhere under that folder (`automator/delivery.py` line 365). App temp files need a different prefix.
7. Cross-volume copies lose birth time unless the app restores it.

## Terms

- **Inode.** The file's identity on disk. A rename keeps it, and a copy gets a new one.
- **Extended attribute, or xattr.** Named data attached to a file outside its bytes. Finder tags, Finder comments, label colors, resource forks and download quarantine flags live here.
- **Birth time.** The creation date that Finder shows.
- **APFS clone.** A copy made instantly by sharing data blocks until one side changes, through `clonefile(2)`.
- **NFC and NFD.** Two byte forms of the same accented text: "é" as one code point, or "e" followed by a combining accent.
- **Faststart M4A.** An MP4 file with its index, the `moov` atom, before the audio, so growing the index moves the audio.

## 1. Writing key and BPM tags

### Which field per format

| App extension | Container lofty writes | Key field | BPM field | lofty call that worked |
|---|---|---|---|---|
| mp3 | ID3v2 at file start | `TKEY` | `TBPM` | `MpegFile::read_from`, clone `id3v2()`, `insert(Frame::Text(TextInformationFrame::new(FrameId::Valid("TKEY"), …)))`, `set_id3v2`, `save_to` with `use_id3v23` set from `original_version()` |
| aiff, aif | ID3v2 in the `ID3 ` chunk | `TKEY` | `TBPM` | same, with `AiffFile` |
| wav | ID3v2 in the `ID3 ` chunk | `TKEY` | `TBPM` | same, with `WavFile`. RIFF INFO has no key field. |
| flac | Vorbis comment block | `INITIALKEY` | `BPM` | `FlacFile::read_from`, clone `vorbis_comments()`, `insert`, `set_vorbis_comments`, then `FlacFile::save_to`. Leave `KEY` alone. |
| m4a, alac | `ilst` | `----:com.apple.iTunes:initialkey`, UTF-8 | `tmpo`, 2-byte big-endian integer, data type 21 | `Mp4File::read_from`, clone `ilst()`, `replace_atom` for both, `set_ilst`, `save_to`. Write `tmpo` as `AtomData::Unknown { code: DataType::BeSignedInteger, data: bpm.to_be_bytes() }` with `bpm: u16`. |
| opus, ogg | Vorbis comments | `INITIALKEY` | `BPM` | `OpusFile` or `VorbisFile`, `vorbis_comments_mut().insert` |
| aac | ID3v2 | `TKEY` | `TBPM` | not tested, and the library has no `.aac` files |

Sources for the field names:
- The [ID3v2.4 frame list](https://github.com/id3/ID3v2.4/blob/516075e38ff648a6390e48aff490abed987d3199/id3v2.4.0-frames.txt) defines `TKEY` as at most 3 characters in musical notation such as `Dbm`, and `TBPM` as an integer.
- lofty's [key map](https://docs.rs/crate/lofty/0.22.4/source/src/tag/item.rs) maps Vorbis `INITIALKEY` and `KEY` to one key item. Its source comment says `INITIALKEY` is the field Rekordbox, Serato, Traktor and Mixxx use, and `KEY` is used by VirtualDJ and Denon Engine DJ.
- In the same file, `TBPM` and `tmpo` map to `IntegerBpm`. Vorbis `BPM` and `----:com.apple.iTunes:BPM` map to a separate `Bpm` item, so a generic write has to set both items.
- The mutagen survey below found these exact fields in the user's files.

### Crate choice

| Crate, latest version | Formats it writes | Notes |
|---|---|---|
| lofty 0.25.5 | All formats the app plays | Already a dependency at 0.22.4. Format-specific types expose every frame and atom. |
| id3 1.17.4 | ID3 in MP3, WAV and AIFF | `write_to_path` writes into existing padding when the tag fits ([docs](https://docs.rs/id3/latest/id3/struct.Tag.html)), so audio offsets stay put. No FLAC, MP4 or Ogg. |
| metaflac 0.2.8 | FLAC | Last release 2025-01-25. |
| mp4ameta 0.13.0 | MP4 | Last release 2025-05-29. |

Versions and release dates come from the crates.io API on 2026-12-04. lofty is the only crate that covers every format the app plays. Its one gap is padding: it ignores existing padding and rewrites the file every time ([issue 445](https://github.com/Serial-ATA/lofty-rs/issues/445), still open).

### What the experiments showed

The test files were copied read-only from the library:

| File | Tags before | Format-specific write, lofty 0.22.4 and 0.25.5 |
|---|---|---|
| MP3, ID3v2.3 | Open Key `TKEY`, Traktor `PRIV`, cover, Finder tag | Only `TKEY` and `TBPM` changed. Stayed v2.3. Cover and audio frames identical. |
| MP3, ID3v2.4 | Mixed In Key `TKEY 9A`, comment `9A - Energy 7`, `GEOB` Key, Energy, CuePoints and BeatGrid, Serato Markers | Only `TKEY` and `TBPM` changed. All 6 `GEOB` frames byte-identical. |
| AIF, ID3v2.4 | `TKEY`, `TBPM`, Traktor `PRIV` | Only `TKEY` and `TBPM` changed. `COMM` and `SSND` chunks identical. |
| AIFF, written by NCH Switch | `NAME` chunk with invalid UTF-8 | lofty refused to read it in default and relaxed mode. The file was not modified. |
| FLAC | Cover, `INITIALKEY 10m`, Mixed In Key base64 `KEY`, `ENERGY`, `CUEPOINTS`, `SERATO_MARKERS_V2`, `TRAKTOR4` | Only `INITIALKEY` and `BPM` changed. Cover and audio frames identical. |
| M4A, ALAC | Cover, `initialkey 8m`, `tmpo 128`, ReplayGain | Only `initialkey` and `tmpo` changed. `tmpo` stayed one 2-byte integer atom. `mdat` identical. |
| WAV | none | A new `ID3 ` chunk was added after `LIST`. `data` identical. |
| Opus | Qobuz tags | `INITIALKEY` and `BPM` added. `TRACKNUMBER` `01` became `1`. Audio not decode-checked, because symphonia has no Opus decoder. |

Decoded PCM hashes matched the originals for MP3, FLAC, M4A, AIF and WAV. A second and third write with shorter values left all files intact.

The traps:

| Call | Result |
|---|---|
| Generic `Tag`, FLAC, 0.22.4 | Deleted the Mixed In Key `KEY` field. Renamed `TOTALDISCS` and `TOTALTRACKS` to `DISCTOTAL` and `TRACKTOTAL`, and added `ENCODER`. |
| Generic `Tag`, FLAC, 0.25.5 | Also deleted `CUEPOINTS`, `ENERGY`, `ENERGYLEVEL`, `SERATO_MARKERS_V2`, `TRAKTOR4` and `ALBUM ARTIST`. [Issue 790](https://github.com/Serial-ATA/lofty-rs/issues/790) is fixed only in unreleased code. |
| Generic `Tag`, MP3 | Upgraded ID3v2.3 to v2.4, because the default `WriteOptions` writes v2.4. Changed the comment language from `eng` to `XXX`. |
| Generic `Tag`, M4A | Left the old integer `tmpo` of 128 and added a second `tmpo` atom holding the text `124`. Added `----:com.apple.iTunes:BPM`. |
| `VorbisComments::save_to_path` on a FLAC | Deleted the cover. `FlacFile` keeps pictures outside its tag ([flac/mod.rs](https://docs.rs/crate/lofty/0.22.4/source/src/flac/mod.rs)), and the writer drops every `PICTURE` block that is not in the tag being saved. |
| Any write, faststart M4A without `udta`, 0.22.4 | The first `stco` offset stayed at 106,246 while the audio moved to 106,409. Decoding failed. Fixed in 0.25.2. |

The prototype code compiled against lofty 0.25.5 without changes to the write path. Only the error type in a scan helper needed an edit.

A read-only lofty scan of the library: 1,644 of 1,656 audio files parse and 12 fail. The failures are 5 MP3s with bad timestamps, 2 MP3s detected as AAC, 1 MP3 with odd-length UTF-16, 2 AIFFs with invalid UTF-8, 1 FLAC and 1 WAV with a bad item size. One `.flac` file is Ogg Opus. The app maps it to `audio/flac` by extension today.

### Whole-file rewrite and crash safety

lofty 0.22.4 reads the file after the tag into memory, truncates the file, and writes everything back. That applies to ID3v2 at the file start, FLAC, WAV and AIFF chunks, MP4 and Ogg ([id3/v2/write/mod.rs](https://docs.rs/crate/lofty/0.22.4/source/src/id3/v2/write/mod.rs), [flac/write.rs](https://docs.rs/crate/lofty/0.22.4/source/src/flac/write.rs), [mp4/ilst/write.rs](https://docs.rs/crate/lofty/0.22.4/source/src/mp4/ilst/write.rs)). lofty 0.25.1 and 0.25.4 stream FLAC and ID3v2 writes through a buffer instead of loading the whole file ([CHANGELOG](https://github.com/Serial-ATA/lofty-rs/blob/main/CHANGELOG.md)). They still move every byte after the tag. Power loss or unplugging the SSD mid-write can leave a truncated file.

Experiment on the SSD. Each test file got two Finder tags, a Finder comment, a custom xattr, a resource fork, an ACL entry, birth time 2020-01-02, modification time 2021-01-02 and mode 640:

| Strategy | Inode | Birth time | xattrs and Finder tags | ACL | mtime |
|---|---|---|---|---|---|
| lofty in place | same | kept | kept | kept | now |
| `clonefile(src, tmp, 0)`, write tmp, rename | new | kept | kept | lost | now |
| `clonefile(src, tmp, CLONE_ACL)`, write tmp, `F_FULLFSYNC`, rename, fsync folder | new | kept | kept | kept | now |
| byte copy to a new file, the usual temp-file pattern | new | lost | lost | lost | now |

Recommended write sequence:
1. Probe the format by content with lofty `Probe::guess_file_type`. If parsing fails, skip the file.
2. Run `clonefile(path, ".soulsync-desktop.tmp.<uuid>", CLONE_ACL)` in the same folder. `clonefile(2)` copies extended attributes and timestamps. ACLs are copied only with `CLONE_ACL`, per `man 2 clonefile`. If it fails off APFS, fall back to `copyfile(COPYFILE_ALL)` and restore birth time.
3. Write the tags into the temp file with the format-specific lofty types.
4. Call `fcntl(F_FULLFSYNC)` on the temp file, `rename` it over the original, then `F_FULLFSYNC` the folder. `rename(2)` guarantees "an instance of new will always exist, even if the system should crash in the middle of the operation" (`man 2 rename`).
5. On startup, delete leftover `.soulsync-desktop.tmp.*` files.

Do not use the `.soulsync.tmp.` prefix: the sync stack's `sweep_stale_temps` deletes those files recursively under `SoulseekSync`. The scanner already skips dot files (`library.rs` line 234). One limit remains: if the user edits Finder tags during the 0.35 s window, the edit is lost.

The modification time changes on any tag write, because the bytes changed. The sibling note's cache keys use `size_bytes` and `mtime_ns`, so the writer should update those cache rows in the same step.

### What DJ software writes and reads

- **Mixed In Key.** Its Tag Options page lists "Only write the Key", "Write Key and Energy Level", "Write Key, Tempo, and Energy Level", "Update custom Initial Key", "Update Tempo tags". It also lists placement in the comment, the title or the artist, "Add a zero to single-digit Camelot numbers", "Write Energy Level in front of grouping", "Overwrite Label with Energy" and "Use Camelot Key notation in comment tags" ([add key and BPM tags](https://mixedinkey.com/workflows/add-key-and-bpm-tags/)). The vendor pages do not say which options are on by default. In this library, Mixed In Key's output looks like this:
  - In ID3 files: `TKEY 9A`, comment `9A - Energy 7`, `TXXX:EnergyLevel 7`, plus `GEOB:Key`, `GEOB:Energy`, `GEOB:CuePoints` and `GEOB:BeatGrid`.
  - In FLAC: a base64 JSON `KEY` field such as `{"key": "Cm", "source": "mixedinkey", "algorithm": 94}`, plus `ENERGY`, `ENERGYLEVEL` and `CUEPOINTS`.
- **Rekordbox.** Mixed In Key's Rekordbox guide says to enable "Update custom Initial Key tag", and that Rekordbox "Reload Tags refreshes key and comments" ([use Mixed In Key with Rekordbox](https://mixedinkey.com/workflows/use-mixed-in-key-with-rekordbox/)). The same guide recommends the zero-padding option "if you use Pioneer hardware and want Camelot Keys to sort in a cleaner order". Rekordbox displays keys as Classic, such as `Abm`, or Alphanumeric, such as `1A`, under Preferences > View > Key display format ([rekordbox FAQ](https://rekordbox.com/en/support/faq/operation-hint)).
- **Serato.** Displays every track's key as "Camelot, Open Key, Musical Key notation or Original Tag (what's already in your files)", and "Key is written to your track" ([Serato blog](https://serato.com/latest/blog/18396/learn-serato-key-detection-display)). The library has Serato `GEOB:Serato Markers_` frames on 64 files.
- **Traktor.** The Key column shows Traktor's own analysis, in Musical, Musical (all sharps) or Open Key notation. "Written to File Tags" offers Musical, Musical (all sharps), Open Key or Key Text ([Traktor preferences](https://docs.native-instruments.com/online-guides/traktor-pro-manual/en/preferences)). Camelot is not offered. In this library, 285 MP3 `TKEY` values use Open Key, such as `11m`, which matches Traktor's default.

### What is already in the library

A read-only mutagen survey covered all 1,656 audio files: 676 FLAC, 560 MP3, 349 AIFF, 32 WAV, 28 AIF, 10 M4A and 1 Opus.

| Field | Values found |
|---|---|
| MP3 `TKEY`, 363 files | most common: 285 Open Key, 41 Camelot, 26 musical, 3 zero-padded Camelot |
| AIFF and AIF `TKEY`, 363 files | 338 Camelot, 24 Open Key |
| FLAC `INITIALKEY`, 128 files | 80 Open Key, 31 Camelot, 17 musical |
| FLAC `KEY`, 23 files | Mixed In Key base64 JSON |
| M4A `initialkey`, 4 files | 3 Open Key, 1 musical |
| `TBPM`, 513 files | 509 integer, 4 decimal |
| Vorbis `BPM`, 201 files | 181 integer, 20 decimal |
| BPM equal to `0` | 69 fields |
| Comments starting with a Camelot key | 140 |

### Key value format

Write Camelot: number 1 to 12, then uppercase `A` for minor or `B` for major, with no zero padding, such as `8A` or `12B`. Write it to `TKEY`, `INITIALKEY` or `----:com.apple.iTunes:initialkey`.
- It is the notation the owner asked for.
- It matches what Mixed In Key's "Update custom Initial Key" writes, and the 338 AIFF files that already use it.
- Rekordbox and Serato parse it and re-display it in their chosen notation. Traktor shows it as text only and keeps its own analysis in the Key column.
- It fits the ID3v2.4 three-character limit. It breaks the spec's musical-notation rule, as Open Key and Mixed In Key values already do.

Store the key in the database as a normalized pair, number plus mode. Parse every notation found above when reading existing tags: Camelot, zero-padded Camelot, Open Key `1m` to `12d`, musical `Am`, `A minor`, `Amin` and `B m`, and Mixed In Key's base64 JSON. Write BPM as a rounded integer string in `TBPM` and Vorbis `BPM`, and as an integer in `tmpo`. Keep the decimal value in the database.

## 2. Moving files on macOS

### The volume

`diskutil info /Volumes/SSD` reports `File System Personality: APFS`, `Owners: Disabled`, `Protocol: USB`, and no case-sensitive flag. `mount` shows `apfs, local, nodev, nosuid, journaled, noowners`. With `noowners`, every file reports the current user as owner, so ownership is not something to preserve. The app's roots are `/Volumes/SSD/MUSIC/SoulseekSync`, called `dest`, and `/Volumes/SSD/MUSIC`, called `share` (`library.rs` lines 24 and 524 to 570). Both are on this one volume.

### Metadata a file carries, and what survives

| Item | Where it lives | Library count | Same-volume rename | `copyfile(COPYFILE_ALL)`, `std::fs::copy`, `cp -p` or `mv` across volumes | Byte copy |
|---|---|---|---|---|---|
| Bytes, embedded tags and cover | file data | all | kept | kept, content hash equal | kept |
| Finder tags | xattr `com.apple.metadata:_kMDItemUserTags`, binary plist | 105 | kept | kept | lost |
| Label color and Finder flags | xattr `com.apple.FinderInfo` | 172 | kept | kept | lost |
| Finder comment | xattr `com.apple.metadata:kMDItemFinderComment` | not counted | kept | kept | lost |
| Resource fork | xattr `com.apple.ResourceFork` | 0 | kept | kept | lost |
| Quarantine, provenance, last-used date, download source | xattrs `com.apple.quarantine`, `com.apple.provenance`, `com.apple.lastuseddate#PS`, `com.apple.metadata:kMDItemWhereFroms` | 260, 1,570, 362, 4 | kept | kept | lost |
| Docker file-sharing ownership | xattr `com.docker.grpcfuse.ownership` | 756 | kept | kept | lost |
| Stray `com.apple.decmpfs` without the compressed flag | xattr | 172 | kept | dropped by copyfile, content still equal | lost |
| Birth time | inode | all | kept | lost: it became the modification time | lost |
| Modification time | inode | all | kept | kept | lost |
| Permissions | inode | all | kept | kept | default |
| ACL | inode | 0 | kept | kept | lost |

The library counts come from a read-only `xattr` and `ls -le` scan of the audio files. The survival columns come from the experiment. Plain `cp` without `-p` kept xattrs but lost birth time, modification time and the ACL.

Other findings:
- With an ACL entry `everyone deny delete`, `rename` failed with `EACCES`. The app must show that error rather than retry.
- `copyfile(COPYFILE_ALL | COPYFILE_EXCL)` followed by `File::set_times` made a copy that matched the original in everything except inode, device and ctime. The times call sets created, modified and accessed from the source, using `std::os::macos::fs::FileTimesExt::set_created`.

### Rust options

- [`std::fs::rename`](https://doc.rust-lang.org/std/fs/fn.rename.html) calls `rename(2)`. It replaces an existing destination and fails across volumes. Do not use it for user moves.
- `libc::renamex_np(from, to, libc::RENAME_EXCL)` returns `EEXIST` instead of replacing. libc 0.2.191 binds it, and APFS supports it, as tested.
- `libc::copyfile(src, dst, null, COPYFILE_METADATA | COPYFILE_DATA | COPYFILE_EXCL)` covers the cross-volume case. libc has no `COPYFILE_ALL` constant. The man page defines it as `COPYFILE_METADATA | COPYFILE_DATA`. Add `COPYFILE_RECURSIVE` for folders.
- [`std::fs::copy`](https://doc.rust-lang.org/std/fs/fn.copy.html) "corresponds to `fclonefileat` and `fcopyfile`" on macOS. It kept xattrs in the test, but its docs only promise permission bits. Prefer an explicit `copyfile`.
- [`FileTimesExt::set_created`](https://doc.rust-lang.org/std/os/macos/fs/trait.FileTimesExt.html) restores birth time. The `filetime` crate sets only access and modification times.
- No extra crate is needed.

Cross-volume move sequence: copy to a dot-prefixed temp name in the destination folder, restore times, `F_FULLFSYNC`, `renamex_np(RENAME_EXCL)` into place, then delete the source.

### Folders, collisions and names

- **Folder rename or move.** One `rename` of the folder moves all its contents. Child files kept their inodes and metadata. The rename worked while a file inside was open, and that reader kept reading.
- **Collisions.** The file system decides, so call `RENAME_EXCL` and handle `EEXIST` instead of comparing strings first. APFS on this SSD is case-insensitive: moving `TRACK.mp3` into a folder that holds `track.mp3` returned `EEXIST`. A case-only rename of one file in place succeeded. Folder onto a non-empty folder: `ENOTEMPTY`. Folder onto an empty folder: `std::fs::rename` silently replaced it, and `RENAME_EXCL` refused. On `EEXIST`, ask the user, or offer a name such as `track (2).mp3`.
- **Unicode.** APFS here ignores normalization when matching names and stores them as given. Creating the NFD twin of an NFC name with `O_EXCL` returned `EEXIST`. Opening by the NFD name opened the NFC file. Directory listings returned each name in the form it was created with. Rust and Python string comparison treats the two forms as different. 7 of 2,007 names in the library are not NFC. The app already hashes NFC paths for IDs (`track_id.rs`, `library.rs` line 295). Keep NFC for database keys and IDs, build paths from the bytes read from disk, and normalize user-typed folder names to NFC before creating them.

## 3. Moving the file that is playing

What the code does today:
- The frontend sets the audio element's `src` to `/tracks/{track_id}/stream` (`libraryAdapter.ts` line 445, `audioEngine.ts` line 149).
- For each request, `stream_track` resolves the ID through `LibraryState::resolve_track_path`, checks `is_file()`, and hands the path to `ServeFile` (`audio_server.rs` lines 192 to 217).
- tower-http opens the path anew for every request ([open_file.rs](https://docs.rs/crate/tower-http/0.6.11/source/src/services/fs/serve_dir/open_file.rs), `File::open(&path)`).
- `track_id` is `sha256("{root_key}:{NFC(rel_path)}")[:16]` (`track_id.rs` line 11), assigned during the scan (`library.rs` line 1281).

What macOS does, from the experiment: an open file descriptor survives a rename of the file or of its folder. Reads continue, and seeking back returns the same bytes. Opening the old path returns `ENOENT`.

So after a move, a response that is already streaming finishes from its open descriptor. The next range request, for example on a seek, either finds the stale path and fails `is_file()`, or finds no entry after a rescan. Both return 404. How WebKit reacts to a mid-playback 404 was not tested.

Recommended design:
1. The move command takes the snapshot write lock, calls `renamex_np(RENAME_EXCL)`, and updates the entry in one step. That covers the path, relative path, new track ID and playlist membership. It also records an alias from the old track ID to the same entry. Range requests wait on the lock for microseconds, and the old URL then resolves to the new path. The bytes are identical, so earlier ranges stay valid.
2. The command emits an event with the old and new IDs. The player, queue and caches then re-key to the new ID. Drop the alias when the player moves on.
3. A cross-volume move copies first, updates the entry, and deletes the source last, so the source never goes missing mid-stream.
4. Tag writes skip the track that is playing and wait until it stops. Both write strategies change the file's length and shift the audio, from 205,609 to 208,690 bytes in the MP3 test, so later ranges would not match earlier ones. lofty ignores existing padding, so this cannot be avoided by fitting the tag in place.

## 4. Drag and drop in the Tauri webview

- `tauri.conf.json` sets no `dragDropEnabled` on the `main` window. The field defaults to `true` ([tauri-utils 2.11.0 config.rs](https://docs.rs/crate/tauri-utils/2.11.0/source/src/config.rs), `default = "default_true"`). The app locks Tauri 2.13.0 and wry 0.58.2.
- When it is `true`, tauri-runtime-wry 2.13.0 installs a drag-drop handler that forwards each event to Rust and returns `true` ([lib.rs](https://docs.rs/crate/tauri-runtime-wry/2.13.0/source/src/lib.rs), around line 5086).
- wry overrides the WKWebView's `draggingEntered:`, `draggingUpdated:`, `performDragOperation:` and `draggingExited:`. When the handler returns `true`, wry answers the drag itself and never calls WebKit's own implementation ([drag_drop.rs](https://docs.rs/crate/wry/0.58.2/source/src/wkwebview/drag_drop.rs)). WebKit therefore never dispatches DOM `dragenter`, `dragover` or `drop` events.
- With `dragDropEnabled: false`, wry installs `|_| false` as the handler ([wkwebview/mod.rs](https://docs.rs/crate/wry/0.58.2/source/src/wkwebview/mod.rs), around line 369). Every event then goes to WebKit, and HTML5 drag and drop works.
- The config doc says disabling it "is required to use HTML5 drag and drop on the frontend on Windows". Reports from macOS say the same applies there. In [tauri#14373](https://github.com/tauri-apps/tauri/issues/14373) a developer on macOS writes that leaving it `true` "disallows using drag and drop APIs", and a maintainer answers "you don't have a choice". [tauri#14055](https://github.com/tauri-apps/tauri/issues/14055), filed from macOS 15.6, reports DOM `drop` events stopping when it is `true`. [tauri#15421](https://github.com/tauri-apps/tauri/issues/15421) reports element-to-element drops not firing, and a maintainer points to the same setting.
- A side effect today: the `.txt` drop zone in `SourceFormModal.tsx`, around line 390, uses DOM `onDrop`. By this analysis it does not fire in the desktop app.
- Pointer-event drag and drop does not start a native drag session, so these handlers do not touch it. That is an inference from the code above, and it was not tested in the app.

## 5. Files moved outside the app

notify 9.0.0 uses FSEvents on macOS by default ([notify docs](https://docs.rs/notify/latest/notify/)). FSEvents reports a rename under the original path, and notify does not pair the two sides. notify-debouncer-full 0.8.0 "matches `Rename` `From`/`To` events" and "stitches rename events together" using file IDs on macOS. Two caveats from the notify docs apply: a limit on watched roots, and `std::fs::copy` on APFS reporting a metadata change on the source. Watch the two roots recursively, debounce for about a second, map events to folders, and rescan those folders. Record the app's own pending moves and skip the matching events. Stop watching when the SSD unmounts.

## Reproducing the experiments

The scripts live in the session scratchpad, which can be cleared:
- Rust prototype for lofty 0.22.4: `/private/tmp/claude-501/-Volumes-SSD-dev-projects-soul-sync/6667183e-641b-4466-b3fb-8e2f0e431856/scratchpad/proto-files/rs/src/main.rs`. Subcommands: `write-specific`, `write-generic`, `write-flac-tag-only`, `write-safe`, `pcmhash`, `copy`, `fdtest`, `scan`. A copy built against lofty 0.25.5 is in `proto-files/rs025` in the same folder.
- mutagen checker and differ: `/private/tmp/claude-501/-Volumes-SSD-dev-projects-soul-sync/6667183e-641b-4466-b3fb-8e2f0e431856/scratchpad/scripts/check.py` and `/private/tmp/claude-501/-Volumes-SSD-dev-projects-soul-sync/6667183e-641b-4466-b3fb-8e2f0e431856/scratchpad/scripts/diff.py`.
- macOS metadata setup and snapshot: `/private/tmp/claude-501/-Volumes-SSD-dev-projects-soul-sync/6667183e-641b-4466-b3fb-8e2f0e431856/scratchpad/scripts/meta.sh`. It refuses paths under `MUSIC`.
- Library surveys: `/private/tmp/claude-501/-Volumes-SSD-dev-projects-soul-sync/6667183e-641b-4466-b3fb-8e2f0e431856/scratchpad/scripts/survey_keys.py` and `/private/tmp/claude-501/-Volumes-SSD-dev-projects-soul-sync/6667183e-641b-4466-b3fb-8e2f0e431856/scratchpad/scripts/survey_fields.py`.

## Sources

- lofty 0.22.4 source: [tag/item.rs](https://docs.rs/crate/lofty/0.22.4/source/src/tag/item.rs), [id3/v2/write/mod.rs](https://docs.rs/crate/lofty/0.22.4/source/src/id3/v2/write/mod.rs), [flac/write.rs](https://docs.rs/crate/lofty/0.22.4/source/src/flac/write.rs), [flac/mod.rs](https://docs.rs/crate/lofty/0.22.4/source/src/flac/mod.rs), [mp4/ilst/mod.rs](https://docs.rs/crate/lofty/0.22.4/source/src/mp4/ilst/mod.rs), [mp4/ilst/write.rs](https://docs.rs/crate/lofty/0.22.4/source/src/mp4/ilst/write.rs)
- lofty [CHANGELOG](https://github.com/Serial-ATA/lofty-rs/blob/main/CHANGELOG.md) and issues [445](https://github.com/Serial-ATA/lofty-rs/issues/445), [686](https://github.com/Serial-ATA/lofty-rs/issues/686) and [790](https://github.com/Serial-ATA/lofty-rs/issues/790)
- [ID3v2.4.0 frames](https://github.com/id3/ID3v2.4/blob/516075e38ff648a6390e48aff490abed987d3199/id3v2.4.0-frames.txt), sections on `TBPM` and `TKEY`
- [id3 crate `Tag`](https://docs.rs/id3/latest/id3/struct.Tag.html)
- Mixed In Key: [add key and BPM tags](https://mixedinkey.com/workflows/add-key-and-bpm-tags/), [use Mixed In Key with Rekordbox](https://mixedinkey.com/workflows/use-mixed-in-key-with-rekordbox/)
- [rekordbox FAQ, operation hints](https://rekordbox.com/en/support/faq/operation-hint)
- [Serato, key detection and display](https://serato.com/latest/blog/18396/learn-serato-key-detection-display)
- [Traktor Pro manual, preferences](https://docs.native-instruments.com/online-guides/traktor-pro-manual/en/preferences)
- macOS 26.6.2 man pages: `rename(2)`, `clonefile(2)`, `copyfile(3)`, and the SDK header `sys/clonefile.h`, which defines `CLONE_ACL` as `0x0004`
- Rust std: [fs::rename](https://doc.rust-lang.org/std/fs/fn.rename.html), [fs::copy](https://doc.rust-lang.org/std/fs/fn.copy.html), [FileTimesExt](https://doc.rust-lang.org/std/os/macos/fs/trait.FileTimesExt.html)
- libc 0.2.191 `src/unix/bsd/apple/mod.rs`, for `renamex_np`, `RENAME_EXCL`, `clonefile`, `copyfile` and the `COPYFILE_*` flags
- tower-http 0.6.11 [serve_dir/open_file.rs](https://docs.rs/crate/tower-http/0.6.11/source/src/services/fs/serve_dir/open_file.rs)
- wry 0.58.2 [wkwebview/drag_drop.rs](https://docs.rs/crate/wry/0.58.2/source/src/wkwebview/drag_drop.rs) and [wkwebview/mod.rs](https://docs.rs/crate/wry/0.58.2/source/src/wkwebview/mod.rs), tauri-runtime-wry 2.13.0 [lib.rs](https://docs.rs/crate/tauri-runtime-wry/2.13.0/source/src/lib.rs), tauri-utils 2.11.0 [config.rs](https://docs.rs/crate/tauri-utils/2.11.0/source/src/config.rs)
- Tauri issues [14373](https://github.com/tauri-apps/tauri/issues/14373), [14055](https://github.com/tauri-apps/tauri/issues/14055) and [15421](https://github.com/tauri-apps/tauri/issues/15421)
- [notify](https://docs.rs/notify/latest/notify/) and [notify-debouncer-full](https://docs.rs/notify-debouncer-full/latest/notify_debouncer_full/)
