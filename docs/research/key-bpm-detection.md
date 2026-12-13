# Key and BPM detection for the desktop app

Research date: 2026-12-04. Scope: which open-source library detects musical key and BPM most accurately on electronic and DJ music, and how to run it inside the Rust Tauri backend (`webapp/src-tauri`) on Apple Silicon with no extra installs. Tag writing is covered by a separate note.

## Recommendation

**Key: libKeyFinder 2.2.8**, the Mixxx-maintained fork of Ibrahim Sha'ath's library, licensed GPL-3.0-or-later. It is the most accurate key detector that is GPL-compatible and cheap to embed. On the GiantSteps Key dataset of 604 EDM excerpts, the KeyFinder app built on it scored 60.5% exact keys and a MIREX weighted score of 69.2, against 68.0% and 74.6 for Mixed In Key 8 in the same study ([Faraldo 2018, Table 4.12](https://zenodo.org/records/1154586)). On Faraldo's corrected labels the gap is 68.7% against 75.7% (Table 6.5).

**BPM: Hendrik Schreiber's tempo-cnn, "fcn" model**, AGPL-3.0 for both code and trained weights. It has the best published GiantSteps Tempo result among open models with a GPL-family license: 89.9% of tracks within 4% of the true BPM, and 98.0% when half or double tempo also counts ([tempo_eval report](https://tempoeval.github.io/tempo_eval_report/giantsteps_tempo.html), v2 labels). Rekordbox and Traktor reached 74.5% and 77.0% on the older v1 labels, where tempo-cnn fcn scores 79.8% ([Knees et al. 2015, Table 4](https://archives.ismir.net/ismir2015/paper/000246.pdf)). It was not prototyped here. Until it is ported, the pure-Rust crate [stratum-dsp 2.2](https://github.com/HLLMR-VENTURES/stratum-dsp), MIT or Apache-2.0, works as a one-line stand-in at 71.9% and 85.9% by its own benchmark.

**Integration.** Vendor the libKeyFinder and FFTW 3.3.10 source tarballs. In `build.rs`, the `cmake` crate builds FFTW as a static library and the `cc` crate compiles the 15 libKeyFinder `.cpp` files plus a small C ABI shim. Rust calls the shim through `extern "C"`. The PCM comes from the symphonia 0.5 decoder the app already uses in `waveform.rs`. For tempo-cnn, convert the Keras model to ONNX once on a developer machine, check the `.onnx` file into the repo, and run it with the pure-Rust `tract-onnx` crate. The mel-spectrogram front end gets written in Rust.

**License.** libKeyFinder is GPL-3.0-or-later, FFTW is GPL-2.0-or-later, and tempo-cnn is AGPL-3.0. GPLv3 section 13 allows combining GPLv3 and AGPLv3 code, and the combined app must then meet AGPL-3.0's terms if it is distributed or offered to others over a network. The owner approved GPL and AGPL for this private repo. One option needs a separate decision. The Korzeniowski CNN in madmom is about 7 points more accurate than libKeyFinder for key, but its trained weights are CC BY-NC-SA 4.0 ([madmom LICENSE](https://github.com/CPJKU/madmom/blob/main/LICENSE)). That license is non-commercial and outside the GPL/AGPL approval.

**Prototype result.** A throwaway Rust crate decoded two tracks from the library with symphonia and streamed mono PCM into libKeyFinder, built from source by cargo. The clean build of FFTW, libKeyFinder and symphonia took 29 s. The binary links only `/usr/lib/libc++` and `libSystem`, so nothing extra ships in the app bundle. On an Apple M1, one thread:

| Track | Format, length | Decode | libKeyFinder | Result | Existing tag |
|---|---|---|---|---|---|
| Gerd, Black Moon Voyage | MP3, 7:14 | 0.37 to 0.40 s | 0.55 to 0.58 s | E♭ minor, 2A | `7m` Open Key = E♭ minor, 2A. Match |
| Folamour, Ono Waterfall | FLAC, 4:42 | 0.20 to 0.21 s | 0.36 to 0.37 s | D minor, 7A | `11m` Open Key = G minor, 6A. Fifth apart |

Key analysis costs about 1 s per full track including decode. The library holds about 1,655 audio files, so a first full pass takes about 28 minutes on one worker. Four workers on the M1's four performance cores should take roughly 7 to 10 minutes, an estimate that was not measured. The source of the existing tags is unknown, so the Folamour row says the two disagree, not which one is right.

## How it fits together

- **One decode, several consumers.** Analysis runs as a background worker pool, the same producer and consumer pattern `waveform.rs` uses. Each job decodes a file once with symphonia and feeds the mono samples to both the key and the BPM analyzer. Think of an assembly line where one conveyor carries each track past two inspection stations.
- **Streaming, not whole-file buffering.** libKeyFinder has a progressive API (`progressiveChromagram`, then `finalChromagram` and `keyOfChromagram`). The prototype feeds it one second of audio at a time, so memory stays flat even for a two-hour mix. Mixxx uses the same API in [analyzerkeyfinder.cpp](https://github.com/mixxxdj/mixxx/blob/main/src/analyzer/plugins/analyzerkeyfinder.cpp).
- **FFI shim.** A foreign function interface (FFI) shim is a small C++ file with plain C functions that Rust can call: `kf_new`, `kf_feed`, `kf_finish`, `kf_free`. It hides C++ classes and exceptions from Rust. The shim is the only unsafe boundary.
- **Cache-aside.** Results go into a SQLite table next to `waveform_cache` and `track_meta_cache`, keyed the same way: `root_key, rel_path, size_bytes, mtime_ns`. The worker checks the cache before it analyzes and fills it after. See risk 5 for why tag writing breaks this key.

## What the app has today

- Decoder: pure-Rust symphonia 0.5 with features `flac, mp3, aiff, wav, isomp4, alac, ogg, vorbis, pcm, aac, opt-simd` (`webapp/src-tauri/Cargo.toml`). `waveform.rs` decodes to interleaved `f32` through `SampleBuffer<f32>` and averages channels to mono. libKeyFinder takes any channel count and sample rate as `double` samples and downmixes and resamples internally. The same decoded `f32` PCM feeds it directly.
- Formats the library lists (`audio_format_for_ext` in `library.rs`): flac, mp3, aiff/aif, wav, m4a, alac, aac, ogg, opus. Symphonia 0.5 has no Opus or HE-AAC decoder ([Symphonia codec table](https://github.com/pdeljanov/Symphonia)). Those files cannot be analyzed, and they already fail waveform decoding. The music folder has one `.opus` file.
- Existing key tags in the library use Open Key notation (`1m`, `7m`, `10d`), and a few use Camelot (`9A`) or note names (`B m`). Several files carry `TBPM`. One FLAC has `BPM=220` where stratum-dsp measured 110, which looks like a double-tempo error by whatever tool wrote it.

## Key detection compared

Dataset: GiantSteps Key, 604 two-minute Beatport EDM excerpts ([Knees et al. 2015](https://archives.ismir.net/ismir2015/paper/000246.pdf)). "Exact" is the share of tracks with exactly the right key. "Weighted" is the MIREX score: 1 for exact, 0.5 for a fifth, 0.3 for the relative key, 0.2 for the parallel key. Rows come from different evaluators, so treat gaps under about 3 points as ties.

| System | License | Rust integration | Exact % | Weighted | Source |
|---|---|---|---|---|---|
| Korzeniowski CNN, madmom (MIREX FK1) | code BSD, weights CC BY-NC-SA 4.0 | port spectrogram and CNN to Rust, Python only today | 67.4 (2017), 67.9 (2018) | 74.1, 74.6 | [MIREX 2017](https://www.music-ir.org/mirex/wiki/2017:Audio_Key_Detection_Results), [MIREX 2018](https://www.music-ir.org/mirex/wiki/2018:Audio_Key_Detection_Results) |
| JXC2, Jiang, Xia and Carlton | code availability not checked | unknown | 69.0 | 75.8 | [MIREX 2019](https://www.music-ir.org/mirex/wiki/2019:Audio_Key_Detection_Results) |
| S-KEY, Deezer, self-supervised | license not stated in paper | PyTorch only | not reported | 72.1, with madmom at 71.0 in the same run | [Kong et al. 2025, Table II](https://arxiv.org/abs/2501.12907) |
| Bernardes and Davies (MIREX BD2) | not checked | unknown | 65.4 | 71.8 | [MIREX 2017](https://www.music-ir.org/mirex/wiki/2017:Audio_Key_Detection_Results) |
| Faraldo edma profile (MIREX 2016 FJH3), in Essentia | AGPL-3.0 | build Essentia (waf, Eigen) plus C++ shim | 62.1 | 68.3, old scoring | [Faraldo 2018, Table 4.5](https://zenodo.org/records/1154586) |
| **KeyFinder 2.x app = libKeyFinder 2.2** | GPL-3.0+ | 15 C++ files plus FFTW, prototyped | **60.5** | **69.2** | [Faraldo 2018, Table 4.12](https://zenodo.org/records/1154586) |
| Key-CNN DeepSquare, Schreiber | AGPL-3.0 | ONNX via tract | 58.5 | not reported | [Schreiber and Müller 2019, Table 4](https://arxiv.org/abs/1903.10839) |
| stratum-dsp 2.2 | MIT or Apache-2.0 | one Cargo line, pure Rust | 56.3 | 65.3 | [stratum-dsp README](https://github.com/HLLMR-VENTURES/stratum-dsp), self-reported |
| KeyFinder 1.x, default settings | GPL | superseded | 45.4 | 59.3 | [Knees et al. 2015, Table 5](https://archives.ismir.net/ismir2015/paper/000246.pdf) |
| Queen Mary key detector (MIREX CN1), Mixxx default | GPL | Vamp plugin or qm-dsp | 39.7 | 50.5 | [MIREX 2017](https://www.music-ir.org/mirex/wiki/2017:Audio_Key_Detection_Results) |
| Essentia key extractor, 2015 defaults | AGPL-3.0 | as above | 30.5 | 44.9 | [Knees et al. 2015, Table 5](https://archives.ismir.net/ismir2015/paper/000246.pdf) |
| Rekordbox 3.2.2 (commercial) | closed | none | 71.9 | 79.6 | [Knees et al. 2015, Table 5](https://archives.ismir.net/ismir2015/paper/000246.pdf) |
| Mixed In Key 7 (commercial) | closed | none | 67.2 | 74.6 | [Knees et al. 2015, Table 5](https://archives.ismir.net/ismir2015/paper/000246.pdf) |
| Mixed In Key 8 (commercial) | closed | none | 68.0 | 74.6 | [Faraldo 2018, Table 4.12](https://zenodo.org/records/1154586) |
| Traktor 2.11 (commercial) | closed | none | 62.5 | 70.4 | [Faraldo 2018, Table 4.12](https://zenodo.org/records/1154586) |

Notes on the key numbers:

- Faraldo's thesis also built GiantSteps+, a re-annotated version of the dataset. With single major or minor labels (Table 6.5, "BS"), exact scores are Mixed In Key 75.7%, Faraldo's own BGATE method 70.0%, Traktor 69.6%, KeyFinder 68.7%, Queen Mary 43.6% and Essentia 37.3%.
- On GiantSteps+, Faraldo's BGATE method ties libKeyFinder: 70.0% against 68.7%. Essentia ships the `bgate` profile and makes it the default of `Key` and `KeyExtractor` ([key.cpp](https://github.com/MTG/essentia/blob/master/src/algorithms/tonal/key.cpp)). The extractor's other defaults are 4096-sample frames and 12 HPCP bins, which differ from the settings Faraldo evaluated. Essentia's published accuracy therefore does not carry over to a default build. That and the heavier build put Essentia behind libKeyFinder at equal accuracy.
- The KeyFinder app 2.x links libKeyFinder 2.2.1 ([is_KeyFinder.pro](https://github.com/ibsh/is_KeyFinder/blob/master/is_KeyFinder.pro)). Mixxx took over the library at 2.2.3 and has changed build files and tests since, with no algorithm changes listed ([CHANGELOG](https://github.com/mixxxdj/libkeyfinder/blob/main/CHANGELOG.md)). The 2.x numbers apply to 2.2.8.
- KeyFinder errors on GiantSteps Key: 11.2% fifth, 6.7% relative, 5.7% parallel, 16.0% other (Faraldo Table 4.12). Fifth and relative errors land on a neighbouring Camelot code, which still mixes well.
- MIREX 2015 and 2016 scores used a fifth rule that the 2017 results page calls a bug, so the 68.3 weighted score for edma is not directly comparable. Faraldo's thesis counts fifths in both directions (Section 4.2.2), the same as MIREX since 2017.
- Mixxx lists Queen Mary first in its key analyzers, which makes it the default, and KeyFinder second ([analyzerkey.cpp](https://github.com/mixxxdj/mixxx/blob/main/src/analyzer/analyzerkey.cpp)).
- The existing `libkeyfinder-sys` crate finds a system libKeyFinder through pkg-config ([build.rs](https://github.com/evanpurkhiser/libkeyfinder-sys/blob/main/build.rs)). That links Homebrew dylibs at run time, so it fails the "no extra installs" rule. Vendoring the source avoids that.

## BPM detection compared

Dataset: GiantSteps Tempo, 664 two-minute EDM excerpts. "v1" is the original label set from Knees et al. 2015. "v2" is Schreiber's crowdsourced correction with 661 tracks, which fixes many wrong v1 labels. Accuracy1 counts an estimate within 4% of the label. Accuracy2 also accepts 2x, 3x, ½ and ⅓ of the label, so Accuracy2 minus Accuracy1 is the half-or-double error rate.

| System | License | Acc1 v1 | Acc2 v1 | Acc1 v2 | Acc2 v2 | Source |
|---|---|---|---|---|---|---|
| **tempo-cnn fcn**, Schreiber 2018 | AGPL-3.0, code and weights | 79.8 | 90.7 | **89.9** | 98.0 | [tempo_eval](https://tempoeval.github.io/tempo_eval_report/giantsteps_tempo.html) |
| Sun et al. 2021, multi-scale network | not checked | 80.4 | 91.0 | 89.1 | 98.5 | tempo_eval |
| Böck et al. 2020 | not checked | 76.5 | 89.2 | 87.4 | 97.0 | tempo_eval |
| tempo-cnn cnn, Schreiber 2018 | AGPL-3.0 | 76.4 | 89.3 | 86.4 | 97.6 | tempo_eval |
| DeepTemp, Schreiber 2019 | AGPL-3.0 | | | 88.7 | | [Schreiber and Müller 2019, Table 4](https://arxiv.org/abs/1903.10839) |
| stratum-dsp 2.2 | MIT or Apache-2.0 | 63.4 | 78.8 | 71.9 | 85.9 | [stratum-dsp README](https://github.com/HLLMR-VENTURES/stratum-dsp), self-reported |
| madmom TempoDetector, Böck 2015 | code BSD, weights CC BY-NC-SA 4.0 | 58.0 | 86.3 | 63.8 | 94.1 | tempo_eval |
| Percival and Tzanetakis 2014, Marsyas; Essentia has a port | AGPL-3.0 in Essentia | 51.5 | 88.6 | 57.0 | 96.1 | tempo_eval |
| Queen Mary tempo tracker, Davies 2009 | GPL | 26.7 | 46.4 | 35.4 | 53.3 | tempo_eval |
| Traktor 2, range 88 to 175 (commercial) | closed | 77.0 | 88.7 | | | [Knees et al. 2015, Table 4](https://archives.ismir.net/ismir2015/paper/000246.pdf) |
| Rekordbox (commercial) | closed | 74.5 | 89.2 | | | Knees et al. 2015, Table 4 |

Notes on the BPM numbers:

- tempo-cnn was trained on LMD Tempo, MTG Tempo and Extended Ballroom. GiantSteps Tempo was a test set only ([Schreiber and Müller 2018, Section 2](https://ismir2018.ismir.net/doc/pdfs/141_Paper.pdf)). MTG Tempo is EDM from a different GiantSteps track list. The tempo_eval site is run by tempo-cnn's author, but it uses public labels and code.
- No published GiantSteps result was found for Essentia's RhythmExtractor2013, aubio or Mixxx's beat analyzer.
- Restricting the output range matters for drum and bass. Knees et al. report the Böck 2015 tracker at 56.3% Accuracy1 with a 50 to 240 BPM range and 76.5% with 95 to 190.
- Prototype check with stratum-dsp on the same two tracks: 125.00 BPM where the tag says 125, and 110.00 BPM where the tag says 220. It took 1.8 to 3.7 s per full track for BPM and 0.9 to 1.9 s for key on the M1. Its key matched the existing tag on both tracks, while libKeyFinder matched one. Two tracks say nothing about accuracy. The benchmarks above do.

## Build notes for macOS arm64

### libKeyFinder and FFTW

What the prototype did, at `/private/tmp/claude-501/-Volumes-SSD-dev-projects-soul-sync/6667183e-641b-4466-b3fb-8e2f0e431856/scratchpad/proto-key/`:

1. Download `libkeyfinder-2.2.8.tar.gz` from GitHub (sha256 `a54fc6c5ff435bb4b447f175bc97f9081fb5abf0edd5d125e6f5215c8fff4d11`) and `fftw-3.3.10.tar.gz` from fftw.org (sha256 `56c932549852cddcfafdab3820b0200c7742675be92179e59e6215b340e26467`). Unpack under a `vendor/` folder.
2. `build.rs` builds FFTW with `cmake::Config` and these defines: `BUILD_SHARED_LIBS=OFF`, `BUILD_TESTS=OFF`, `ENABLE_THREADS=OFF`, `ENABLE_FLOAT=OFF`, `DISABLE_FORTRAN=ON`, `CMAKE_OSX_DEPLOYMENT_TARGET=11.0`. libKeyFinder calls the double-precision `fftw_*` functions, so FFTW must be built without `ENABLE_FLOAT`. Link with `cargo:rustc-link-lib=static=fftw3`.
3. `build.rs` compiles the 15 files in `libkeyfinder-2.2.8/src` plus `kf_shim.cpp` with `cc::Build::new().cpp(true).std("c++11").opt_level(3)`. This skips libKeyFinder's CMake file, which needs `find_package(FFTW3)`. `cc` links `libc++` on macOS by itself.
4. The shim wraps `KeyFinder::KeyFinder` and `KeyFinder::Workspace` in one heap object, catches all C++ exceptions, and returns libKeyFinder's `key_t` as an `int`: 0 to 23 for keys and 24 for silence.

For the app:

- Keep `tauri_build::build()` in `webapp/src-tauri/build.rs` and add the native build next to it.
- Set `.opt_level(3)` on the `cc` build. `[profile.dev.package."*"] opt-level = 3` in Cargo.toml speeds up dependencies only, and `build.rs` C++ code belongs to the app crate, so debug builds would otherwise analyze slowly.
- Build-time tools: `cmake`, already at `/opt/homebrew/bin/cmake`, and the Xcode command line tools. Nothing is needed at run time.
- Thread safety: FFTW's planner is not thread-safe. libKeyFinder guards plan creation with a static mutex in `fftadapter.cpp`, so several analysis workers can run at once. Any other FFTW use in the app would need the same lock.
- Optional: replacing `fftadapter.cpp` with Apple Accelerate's vDSP FFT would drop FFTW and the CMake step. It would not change the license, since libKeyFinder is GPL itself.
- libKeyFinder returns no confidence value. A confidence score in the UI would need a patch to `keyclassifier.cpp` to expose the correlation scores.

### tempo-cnn

Steps, not prototyped:

1. One-time, on a developer machine: load `tempocnn/models/fcn.h5` (1.3 MB) and convert it to ONNX with `tf2onnx`. The Keras 2 format may need TensorFlow with `tf_keras` installed. Check the `.onnx` file into the repo.
2. Rust front end, matching `tempocnn/feature.py`: resample to 11,025 Hz, for example with `rubato`. Then take a 1024-point STFT with hop 512, magnitudes with power 1, and 40 mel bands from 20 to 5000 Hz in librosa's default Slaney scale. Cut 256-frame windows with hop 128 and divide each window by its maximum. The fcn model uses `max_normalizer` in `classifier.py`.
3. Run each window through `tract-onnx`, average the 256-class softmax outputs, and take the argmax. Class i means 30 + i BPM. Quadratic interpolation around the peak gives fractional BPM, as `quad_interpol_argmax` does in `classifier.py`.
4. Check a few dozen tracks against the Python `tempo` command before trusting the port.

### Essentia, if ever needed

Essentia builds with waf, a Python build tool. `python3 waf configure --build-static --lightweight= --fft=ACCELERATE` builds a static library whose only required dependency is header-only Eigen 3 ([src/wscript](https://github.com/MTG/essentia/blob/master/src/wscript)). Homebrew `eigen` would be needed at build time only. Driving waf from `build.rs` is possible but slower and more fragile than the `cc` route.

## Camelot wheel

Code-to-key pairs are from Mixed In Key's own Camelot page ([mixedinkey.com/camelot-wheel](https://mixedinkey.com/camelot-wheel/)): "A represents minor keys, and B represents major keys", minor keys sit on the inner ring, and numbers wrap from 12 back to 1. Neighbouring codes, such as 8A, 7A, 9A and 8B, mix well. Sharp and flat names of the same pitch are the same key in equal temperament, so a parser should accept both.

| Camelot | Key | Other spellings to accept | Open Key |
|---|---|---|---|
| 1A | A♭ minor | G♯ minor | 6m |
| 2A | E♭ minor | D♯ minor | 7m |
| 3A | B♭ minor | A♯ minor | 8m |
| 4A | F minor | E♯ minor, rare | 9m |
| 5A | C minor | B♯ minor, rare | 10m |
| 6A | G minor | | 11m |
| 7A | D minor | | 12m |
| 8A | A minor | | 1m |
| 9A | E minor | F♭ minor, rare | 2m |
| 10A | B minor | C♭ minor, rare | 3m |
| 11A | F♯ minor | G♭ minor | 4m |
| 12A | D♭ minor | C♯ minor | 5m |
| 1B | B major | C♭ major | 6d |
| 2B | F♯ major | G♭ major | 7d |
| 3B | D♭ major | C♯ major | 8d |
| 4B | A♭ major | G♯ major | 9d |
| 5B | E♭ major | D♯ major | 10d |
| 6B | B♭ major | A♯ major | 11d |
| 7B | F major | E♯ major, rare | 12d |
| 8B | C major | B♯ major, rare | 1d |
| 9B | G major | | 2d |
| 10B | D major | | 3d |
| 11B | A major | | 4d |
| 12B | E major | F♭ major, rare | 5d |

- Mixed In Key's table writes 1A, 2A, 3A, 12A, 2B and 3B with both spellings. The other enharmonic spellings follow from equal temperament.
- Open Key is the notation in most of this library's existing tags. "d" means major and "m" means minor, per the [Traktor manual](https://www.native-instruments.com/ni-tech-manuals/traktor-pro-manual/en/global-concepts) and [beaTunes](https://www.beatunes.com/en/open-key-notation.html). The offset, Open Key 1 = Camelot 8, comes from third-party charts, not the official pages. The formula is Open = ((Camelot + 4) mod 12) + 1. One prototype track agrees: tag `7m`, detected E♭ minor.
- libKeyFinder's `key_t` order from `constants.h`, as Camelot: A 11B, Am 8A, B♭ 6B, B♭m 3A, B 1B, Bm 10A, C 8B, Cm 5A, D♭ 3B, D♭m 12A, D 10B, Dm 7A, E♭ 5B, E♭m 2A, E 12B, Em 9A, F 7B, Fm 4A, G♭ 2B, G♭m 11A, G 9B, Gm 6A, A♭ 4B, A♭m 1A, then 24 = silence. Mixxx spells D♭m, G♭m and A♭m as C♯m, F♯m and G♯m.

## Risks

1. **Accuracy ceiling for key.** libKeyFinder trails Mixed In Key by about 7 points of exact keys on both GiantSteps label sets. Most of its errors land on a Camelot neighbour, but 16% land elsewhere. The CNN that closes the gap needs a license decision on its CC BY-NC-SA weights and a port to Rust.
2. **Benchmarks are 2-minute Beatport EDM previews.** This library is mostly disco, house and balearic edits, many with live drums that drift in tempo. Accuracy on it may differ in either direction. A useful check is to compare detected keys against the existing Open Key tags on a few hundred tracks before shipping.
3. **tempo-cnn is not prototyped.** Unverified points: the Keras to ONNX conversion, `tract` support for every layer in the model, and how closely a Rust mel spectrogram matches librosa. Until those are checked, stratum-dsp is the safe fallback. All three were checked on 2026-12-04 and the port replaced stratum-dsp; see `tempo-cnn-gate.md`.
4. **License spread.** With GPL-3.0 and AGPL-3.0 code inside, the app must meet AGPL-3.0's terms if it is ever distributed or served to other people. madmom weights are non-commercial.
5. **Tag writing invalidates every cache.** `waveform_cache`, `track_meta_cache` and any analysis cache keyed by `size_bytes` and `mtime_ns` see a new file after a tag write. Without care this re-runs analysis and waveform decoding for every tagged file, and it could loop. The tag writer must update the cache keys after it writes, or the analysis cache needs a key that survives tag edits, such as a hash of the audio stream.
6. **Undecodable formats.** Opus and HE-AAC files get no key or BPM until symphonia supports them. Today that is one file.
7. **Young dependency.** stratum-dsp was first published on 2025-12-19, has 22 GitHub stars, and its accuracy figures are self-reported. Pin an exact version if it is used.
8. **Build cost.** FFTW adds a CMake step to clean builds. The whole prototype, including symphonia, built from clean in 29 s on the M1.
