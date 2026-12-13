# yt-dlp deno spike for Phase 4

**Verdict: Branch B.** Flat playlist listing works without deno and touches no JavaScript runtime code path in yt-dlp. Single-video metadata returns a mixed result without deno, because yt-dlp 2026.12.06 still succeeds through its last remaining JS-less fallback client (`visionos`) while explicitly deprecating JS-less extraction and failing once that fallback is unavailable. Branch B is the safe choice for Phase 4. Phase 4 runs yt-dlp only for flat playlist listing, switches incomplete-title enrichment to YouTube's oEmbed endpoint (`author_name` as channel name and an empty description), and downloads no deno.

This spike ran on 2026-12-07 for ticket #89 and spec #87, matching `docs/plans/self-contained-app.md` section "yt-dlp helper". Measurements ran on an Apple M1 Mac running macOS 26.6.2, build 25G83, arm64. The throwaway spike script lives at `scripts/prototype-yt-dlp-deno-spike.sh` on branch `sc/p4-t89-prototype-yt-dlp-deno-spike`, commit `1aac404faff050a56dc974418890b4768a411df3`, which stays unmerged.

## Why Branch B is the safe choice

The measured results are unambiguous on Call 1 and mixed on Call 2.

1. **Call 1 needs no JavaScript runtime.** Running `--flat-playlist --dump-single-json` with zero JavaScript runtimes exited 0, printed zero stderr warnings even under `--verbose` without `--no-warnings`, and produced the same 11 playlist entries as the deno run. The entire 16,684-byte JSON output matched except for the `epoch` timestamp. Source inspection of `yt_dlp/extractor/youtube/_tab.py` at tag `2026.12.06` confirms `YoutubeTabIE` has zero references to `jsc`, `ejs`, `js_runtime`, or `deno`. Branch C is ruled out.
2. **Call 2 is mixed without deno and rides a deprecated fallback.** With the automator's exact flags including `--no-warnings`, `--skip-download --dump-single-json` exited 0 on all three public videos tested (`NxYEzbbpk-4`, VEVO music video `IB3lcPjvWLA`, and YouTube Music Topic track `DbCvuSGfR3Y`) and returned byte-for-byte identical `uploader` and `description` values compared to the deno run. Removing `--no-warnings` exposed a deprecation warning on every single-video call without deno:

```text
WARNING: [youtube] No supported JavaScript runtime could be found. Only deno is enabled by default; to use another runtime add  --js-runtimes RUNTIME[:PATH]  to your command/config. YouTube extraction without a JS runtime has been deprecated, and some formats may be missing. See  https://github.com/yt-dlp/yt-dlp/wiki/EJS  for details on installing one
```

3. **Source inspection shows why Call 2 works today and how it breaks.** In `yt_dlp/extractor/youtube/_video.py` at tag `2026.12.06`, lines 144 to 145 and 3021 to 3048, yt-dlp sets `_DEFAULT_CLIENTS = ('tv_samsung', 'visionos')` when a JavaScript runtime is available and `_DEFAULT_JSLESS_CLIENTS = ('visionos',)` when none is present. Without deno, yt-dlp skips `tv_samsung`, drops JS-challenged formats such as format `18` (52 formats instead of 53 on `NxYEzbbpk-4`, and 42 instead of 43 on `IB3lcPjvWLA`), and relies on `visionos` (`REQUIRE_JS_PLAYER: False`) as the sole remaining JS-less client. Previous JS-less clients (`android`, `ios`, and unauthenticated `web_safari` HLS) are already marked broken or PO-Token-gated in `_base.py` and `_video.py`. Line 3206 of `_video.py` also documents that `visionos` fails on made-for-kids videos.
4. **Simulated fallback loss fails Call 2 completely.** Forcing `--extractor-args youtube:player_client=tv_samsung` without deno reproduces what happens when `visionos` stops returning playable formats. Under the automator's Call 2 flags, yt-dlp failed `n` challenge solving, reported `WARNING: Only images are available for download`, raised `ERROR: Requested format is not available`, exited 1, and printed `null` (5 bytes) with zero metadata. Adding `--ignore-no-formats-error` recovered `uploader` and `description` from the watch webpage (`exit 0`, 3 storyboard formats), but `YoutubeDL.py` line 264 marks that option experimental. It still runs inside the deprecated JS-less extraction path while ticket #92 auto-updates yt-dlp weekly.
5. **Branch B removes the deprecated dependency with no deno download.** Picking Branch A would hide yt-dlp's deprecation warning behind `--no-warnings` and leave single-video enrichment exposed to any YouTube restriction on `visionos` or any weekly yt-dlp release that drops `_DEFAULT_JSLESS_CLIENTS`. Picking Branch B confines yt-dlp to flat playlist listing, avoids downloading and updating deno (78 MiB unpacked plus a second updater lifecycle), and moves incomplete-title enrichment to YouTube's public oEmbed endpoint (0.074s to 0.085s per call, zero subprocess spawn, shared with `SourceProbe`). The cost matches the trade-off already accepted in `docs/plans/self-contained-app.md` under "yt-dlp helper". oEmbed returns `author_name` and no description, so `TitleParser` receives an empty description, which renders as `(none)` in the prompt.

## Impact on tickets #90, #92, and #95

- **Architect (#90) and updater (#92).** Implement `YtDlpRunner::fetch_flat_playlist` only. Omit `fetch_video_metadata` from `YtDlpRunner` and omit all deno download, verification, and activation code from `YtDlpManager`.
- **Zip extraction crate (#90 and #92).** `yt-dlp_macos.zip` uses only `STORED` (method 0, 36 entries) and `DEFLATED` (method 8, 126 entries) compression, with zero symlinks and zero path-traversal entries. Rust's `zip` crate with `default-features = false, features = ["deflate"]` reuses `flate2` in `Cargo.lock` and handles every entry without pulling C or OpenSSL crates. Apply POSIX mode bits from each entry's `external_attr >> 16` (`0o755` on 107 files, `0o644` on 27 files, and `0o755` on 28 folders), and keep zip-slip and escaping-symlink rejection guards in place for future releases.
- **Active executable path (#92).** `yt-dlp_macos.zip` unpacks flat with no wrapper folder. Inside `<data folder>/yt-dlp/versions/<tag>/`, the yt-dlp executable sits at `yt-dlp_macos` beside `_internal/`. `ProcessYtDlpRunner` invokes `<data folder>/yt-dlp/active/yt-dlp_macos` with `--no-update` on every call.
- **Cold-start smoke-check timeout (#92).** First execution of a freshly unpacked `yt-dlp_macos` took 9.420s on this Apple M1, and earlier measurements in `docs/research/self-contained-desktop-app.md` reached 22.9s, while warm starts took 0.241s to 0.264s. Give the post-unpack `--version --no-update` smoke check at least a 60-second timeout so macOS first-run scanning does not fail installation.
- **Error-output handling (#92).** When `--ignore-errors --dump-single-json` fails on a missing or inaccessible playlist, yt-dlp exits 1 and writes `null\n` (5 bytes) to stdout. `ProcessYtDlpRunner` must check exit status and treat `null` or empty stdout as an error.
- **YouTube source enrichment (#95).** In `YoutubeSource`, query `GET https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=<video_id>&format=json` with `User-Agent: SoulSync/2.0`, pass `author_name` as `channel_name` and `""` as `description` to `TitleParser`, and expect Topic channels to carry a `" - Topic"` suffix in `author_name` (observed `"half·alive - Topic"` on `DbCvuSGfR3Y`). Flat playlist entries also include `entries[].channel` and `entries[].uploader` (11 of 11 entries on the tested playlist), while oEmbed provides the Branch B lookup specified in #89 and #95.

## Downloaded release facts and zip inspection

All downloads, checksum checks, unpacks, caches, and temporary files ran inside `$CARGO_TARGET_DIR/yt-dlp-spike/`. Nothing was written into the worktree, the app bundle, `$HOME`, or `~/Library/Application Support`.

### yt-dlp 2026.12.06 (`yt-dlp_macos.zip`)

| Property | Measured value |
|---|---|
| Release | `2026.12.06`, published `2026-12-06T01:09:05Z`, commit `7912b5ffb`, `https://github.com/yt-dlp/yt-dlp/releases/tag/2026.12.06` |
| Assets fetched | `yt-dlp_macos.zip` (`54,194,372` bytes) and `SHA2-256SUMS` (`1,595` bytes) |
| Verified SHA-256 | `c3cbf6c48e3bfcee55a645b4d801b3840641ba49e1223afc2c2db42e7d91f58a` (matched `SHA2-256SUMS` and GitHub Releases API `assets[].digest`) |
| `SHA2-256SUMS` line format | 64 lowercase hex characters, two ASCII spaces, and asset filename (`<sha256>  yt-dlp_macos.zip`) |
| Zip layout | 162 entries total, flat at root: `yt-dlp_macos` (1 file, `10,685,072` bytes, `0o100755`, universal `x86_64` and `arm64` Mach-O) and `_internal/` (161 entries: 28 folders at `0o40755`, 27 files at `0o100644`, 106 executables and libraries at `0o100755`, including 102 `.so` and `.dylib` files, Python 3.14.7, and bundled `yt_dlp_ejs-0.9.0`) |
| Symlinks and unsafe paths | 0 symlinks (PyInstaller's macOS zip dereferences framework symlinks into four copies of `_internal/Python` at `14,691,264` bytes each), 0 absolute paths, 0 `..` segments |
| Compression methods | 36 `STORED` (method 0) and 126 `DEFLATED` (method 8) |
| Size on disk | Compressed zip `52 MiB` (`52,928 KiB` via `du -sk`); unpacked folder `124 MiB` (`126,648 KiB` via `du -sk`, `129,401,173` logical bytes, 134 regular files, 0 symlinks, 29 folders including root). Retaining `active` and `previous` uses about `248 MiB`. |
| Quarantine and Gatekeeper | `xattr -l` showed only `com.apple.provenance` and no `com.apple.quarantine` on both the zip and the unpacked yt-dlp executable. Programmatic HTTP downloads via `curl` or `reqwest` do not attach `com.apple.quarantine`. Gatekeeper did not block script execution, and no `xattr -d` or `spctl` step was needed. |
| Code signature | `codesign -dv --verbose=4` reported `Signature=adhoc` (`flags=0x2(adhoc)`, `TeamIdentifier=not set`). `codesign --verify --verbose=2` passed (`valid on disk`, `satisfies its Designated Requirement`). |

Cold and warm start timing for `yt-dlp_macos --version --no-update`:

| Run | Condition | Exit code | Wall time | Stdout | Stderr |
|---|---|---|---|---|---|
| 1 | Cold (first run after unpack) | 0 | 9.420s | `2026.12.06` | Empty |
| 2 | Warm 1 | 0 | 0.241s | `2026.12.06` | Empty |
| 3 | Warm 2 | 0 | 0.264s | `2026.12.06` | Empty |
| 4 | Warm 3 | 0 | 0.250s | `2026.12.06` | Empty |

### deno v2.9.8 (measured for the spike, not bundled under Branch B)

| Property | Measured value |
|---|---|
| Release | `v2.9.8`, published `2026-10-21T15:28:53Z`, `https://github.com/denoland/deno/releases/tag/v2.9.8` |
| Asset and SHA-256 | `deno-aarch64-apple-darwin.zip` (`38,770,795` bytes, `37 MiB`), verified against `deno-aarch64-apple-darwin.zip.sha256sum` with SHA-256 `9f0bf660393da2eaff044cdc7444cb08c73f235849b61d224d825a194ce7c98e` |
| Zip layout and size | 1 flat entry `deno` (`DEFLATED`, mode `0o100755`, 0 symlinks, `81,512,928` bytes / `78 MiB` unpacked), thin `arm64` Mach-O signed with `Developer ID Application: Deno Land Inc. (2H4KBF436B)`, no `com.apple.quarantine` |
| Cold and warm timing (`deno --version`) | Cold `0.727s`, warm `0.012s` and `0.008s` |

## Controlled environment and repeatability

On the test host, `/usr/local/bin/node` existed on the default `PATH`, while `deno`, `bun`, `qjs`, and `quickjs` were absent. To keep every JavaScript runtime and user config invisible in the no-runtime condition, every invocation ran under a clean environment (`env -i` in shell and an explicit `env` dict in Python):

- `PATH=/usr/bin:/bin`, verified to contain no `deno`, `node`, `bun`, `qjs`, or `quickjs` executable
- `HOME=$CARGO_TARGET_DIR/yt-dlp-spike/fake-home`
- `XDG_CONFIG_HOME=$CARGO_TARGET_DIR/yt-dlp-spike/config`
- `XDG_CACHE_HOME=$CARGO_TARGET_DIR/yt-dlp-spike/cache`
- `TMPDIR=$CARGO_TARGET_DIR/yt-dlp-spike/tmp`
- `LANG=en_US.UTF-8`
- `--no-update` on every yt-dlp call, with no cookies and no account

The deno condition prepended `$CARGO_TARGET_DIR/yt-dlp-spike/deno` to `PATH` and set `DENO_DIR=$CARGO_TARGET_DIR/yt-dlp-spike/deno-cache`. Running `yt-dlp_macos --verbose --no-update` with no URL confirmed runtime visibility before any YouTube call:

- No-runtime condition printed `[debug] JS runtimes: none` and `[debug] exe versions: none`.
- Deno condition printed `[debug] JS runtimes: deno-2.9.8` and `[debug] exe versions: none`.

## Live YouTube and oEmbed measurements

The spike tested one public playlist from yt-dlp's `_tab.py` test suite, `https://www.youtube.com/playlist?list=PLzH6n4zXuckpfMu_4Ff8E7Z1behQks5ba` ("Data Analysis with Dr Mike Pound", Computerphile, 11 public videos), and its first video `NxYEzbbpk-4` (`https://www.youtube.com/watch?v=NxYEzbbpk-4`). Because Call 2 on `NxYEzbbpk-4` returned a mixed result (exit 0 with a deprecation warning), two public music videos from yt-dlp's `_video.py` test suite were also checked: VEVO music video `IB3lcPjvWLA` and YouTube Music auto-generated Topic track `DbCvuSGfR3Y`.

### Call matrix

| Call | Condition | Flags (all include `--no-update --socket-timeout 30`) | Exit | Wall time | Stderr summary | Extracted fields |
|---|---|---|---|---|---|---|
| Call 1 (flat playlist) | No JS runtime | `--flat-playlist --dump-single-json --no-warnings --ignore-errors` | 0 | 0.785s | Empty (0 B) | 11/11 `entries[].id`, `title`, `channel`, `uploader`, `duration` |
| Call 1 (flat playlist) | With `deno 2.9.8` | `--flat-playlist --dump-single-json --no-warnings --ignore-errors` | 0 | 0.725s | Empty (0 B) | 11/11 identical entries (JSON identical except `epoch`) |
| Call 1 diagnostic | No JS runtime | `--verbose --flat-playlist --dump-single-json --ignore-errors` | 0 | 0.815s | Zero warnings, zero `[jsc]` lines | Same 11 entries |
| Call 2 (`NxYEzbbpk-4`) | No JS runtime | `--skip-download --dump-single-json --no-warnings --ignore-errors` | 0 | 1.248s | Empty (0 B, warnings suppressed) | `uploader="Computerphile"`, 775-char `description`, 52 formats |
| Call 2 (`NxYEzbbpk-4`) | With `deno 2.9.8` | `--skip-download --dump-single-json --no-warnings --ignore-errors` | 0 | 2.286s | Empty (0 B, warnings suppressed) | Identical `uploader` and `description`, 53 formats (adds format `18`) |
| Call 2 diagnostic (`NxYEzbbpk-4`) | No JS runtime | `--verbose --skip-download --dump-single-json --ignore-errors` | 0 | 1.309s | `WARNING: [youtube] No supported JavaScript runtime could be found... deprecated`; used `visionos` only | Identical metadata |
| Call 2 diagnostic (`NxYEzbbpk-4`) | With `deno 2.9.8` | `--verbose --skip-download --dump-single-json --ignore-errors` | 0 | 2.138s | Ran `[jsc:deno]` solver v0.9.0 on `tv_samsung`; `WARNING: ffmpeg not found` | Identical metadata |
| Call 2 music check (`IB3lcPjvWLA`) | No JS runtime | `--skip-download --dump-single-json --ignore-errors` | 0 | 1.466s | Same JS runtime deprecation warning | `uploader="Afrojack"`, 489-char `description`, 42 formats |
| Call 2 music check (`IB3lcPjvWLA`) | With `deno 2.9.8` | `--skip-download --dump-single-json --ignore-errors` | 0 | 2.258s | `WARNING: ffmpeg not found` only | Identical `uploader` and `description`, 43 formats |
| Call 2 Topic track (`DbCvuSGfR3Y`) | No JS runtime | `--skip-download --dump-single-json --ignore-errors` | 0 | 1.123s | Same JS runtime deprecation warning | `title="Back Around"`, `uploader="half•alive"`, 721-char `description`, 42 formats |
| Call 2 fallback-loss test (`NxYEzbbpk-4`) | No JS runtime, `player_client=tv_samsung` | `--skip-download --dump-single-json --ignore-errors` | 1 | 1.256s | `n challenge solving failed`; `Only images are available`; `ERROR: Requested format is not available` | Stdout `null` (5 B), zero metadata |
| Call 2 fallback-loss + experimental flag | No JS runtime, `player_client=tv_samsung` | `--skip-download --dump-single-json --ignore-errors --ignore-no-formats-error` | 0 | 1.369s | Same `n challenge solving failed` and format warnings | `uploader="Computerphile"`, 775-char `description`, 3 storyboard formats |
| YouTube oEmbed (`NxYEzbbpk-4`) | HTTP GET (`User-Agent: SoulSync/2.0`) | `format=json` | HTTP 200 | 0.085s | None | 13 keys: `title`, `author_name="Computerphile"`, `author_url`, no `description` |
| YouTube oEmbed (`DbCvuSGfR3Y`) | HTTP GET (`User-Agent: SoulSync/2.0`) | `format=json` | HTTP 200 | 0.074s | None | 13 keys: `title="Back Around"`, `author_name="half·alive - Topic"`, `author_url`, no `description` |

## Scrubbed sample JSON shapes

Identifiers and text below preserve the exact keys and JSON value types returned by `yt-dlp 2026.12.06` and YouTube oEmbed, with values scrubbed for test fixtures.

### Call 1 flat playlist JSON (`--flat-playlist --dump-single-json`)

```json
{
  "_type": "playlist",
  "id": "PLexample000000000000000000000001",
  "title": "Example Public Playlist",
  "availability": "public",
  "channel": "Example Channel",
  "channel_id": "UCexample00000000000001",
  "channel_url": "https://www.youtube.com/channel/UCexample00000000000001",
  "uploader": "Example Channel",
  "uploader_id": "@examplechannel",
  "uploader_url": "https://www.youtube.com/@examplechannel",
  "playlist_count": 2,
  "webpage_url": "https://www.youtube.com/playlist?list=PLexample000000000000000000000001",
  "extractor": "youtube:tab",
  "extractor_key": "YoutubeTab",
  "entries": [
    {
      "_type": "url",
      "ie_key": "Youtube",
      "id": "vid00000001",
      "url": "https://www.youtube.com/watch?v=vid00000001",
      "title": "Example Artist - Example Track",
      "duration": 244,
      "view_count": 10000,
      "channel": "Example Channel",
      "channel_id": "UCexample00000000000001",
      "channel_url": "https://www.youtube.com/channel/UCexample00000000000001",
      "uploader": "Example Channel",
      "uploader_id": "@examplechannel",
      "uploader_url": "https://www.youtube.com/@examplechannel",
      "availability": null,
      "live_status": null,
      "timestamp": null,
      "creators": null
    },
    {
      "_type": "url",
      "ie_key": "Youtube",
      "id": "vid00000002",
      "url": "https://www.youtube.com/watch?v=vid00000002",
      "title": "[Private video]",
      "duration": null,
      "view_count": null,
      "channel": null,
      "channel_id": null,
      "channel_url": null,
      "uploader": null,
      "uploader_id": null,
      "uploader_url": null,
      "availability": null,
      "live_status": null,
      "timestamp": null,
      "creators": null
    }
  ]
}
```

When `--ignore-errors --dump-single-json` hits a missing playlist, yt-dlp exits 1 and writes `null` to stdout.

### Call 2 single-video metadata subset (`--skip-download --dump-single-json`, unused under Branch B)

```json
{
  "id": "vid00000001",
  "title": "Example Track",
  "uploader": "Example Artist",
  "uploader_id": "@exampleartist",
  "channel": "Example Artist",
  "channel_id": "UCexample00000000000001",
  "description": "Provided to YouTube by Example Label...",
  "duration": 244,
  "availability": "public",
  "webpage_url": "https://www.youtube.com/watch?v=vid00000001",
  "extractor": "youtube",
  "extractor_key": "Youtube"
}
```

### YouTube oEmbed (`GET https://www.youtube.com/oembed?url=...&format=json`, used under Branch B)

YouTube oEmbed returns these 13 keys and omits `description`:

```json
{
  "title": "Example Track",
  "author_name": "Example Artist - Topic",
  "author_url": "https://www.youtube.com/channel/UCexample00000000000001",
  "type": "video",
  "height": 150,
  "width": 200,
  "version": "1.0",
  "provider_name": "YouTube",
  "provider_url": "https://www.youtube.com/",
  "thumbnail_height": 360,
  "thumbnail_width": 480,
  "thumbnail_url": "https://i.ytimg.com/vi/vid00000001/hqdefault.jpg",
  "html": "<iframe width=\"200\" height=\"150\" src=\"https://www.youtube.com/embed/vid00000001?feature=oembed\" frameborder=\"0\" allow=\"accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share\" referrerpolicy=\"strict-origin-when-cross-origin\" allowfullscreen title=\"Example Track\"></iframe>"
}
```

## Primary sources inspected

- yt-dlp release `2026.12.06` (`yt-dlp_macos.zip` and `SHA2-256SUMS`): `https://github.com/yt-dlp/yt-dlp/releases/tag/2026.12.06`
- yt-dlp `YoutubeTabIE` source at tag `2026.12.06`: `https://github.com/yt-dlp/yt-dlp/blob/2026.12.06/yt_dlp/extractor/youtube/_tab.py`
- yt-dlp `YoutubeIE` source at tag `2026.12.06`: `https://github.com/yt-dlp/yt-dlp/blob/2026.12.06/yt_dlp/extractor/youtube/_video.py` (lines 144 to 145, 3018 to 3056, 3077 to 3093, 3205 to 3216, 4033 to 4168)
- yt-dlp InnerTube client table at tag `2026.12.06`: `https://github.com/yt-dlp/yt-dlp/blob/2026.12.06/yt_dlp/extractor/youtube/_base.py` (lines 313 to 405)
- yt-dlp `YoutubeDL` format-error handling at tag `2026.12.06`: `https://github.com/yt-dlp/yt-dlp/blob/2026.12.06/yt_dlp/YoutubeDL.py` (lines 262 to 264, 1188 to 1196, 3090 to 3097)
- yt-dlp External JS Scripts guide: `https://github.com/yt-dlp/yt-dlp/wiki/EJS`
- Deno release `v2.9.8` (`deno-aarch64-apple-darwin.zip` and `.sha256sum`): `https://github.com/denoland/deno/releases/tag/v2.9.8`
