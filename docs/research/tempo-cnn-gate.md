# tempo-cnn port gate

Ticket T12 (#20) ported the fcn model of Hendrik Schreiber's tempo-cnn to Rust behind `estimate_bpm` and shipped it only if it passed three measured conditions. It passed all three, measured on 2026-12-04 on the owner's Apple M1. The app now detects BPM with tempo-cnn, analyzer ID `tempo-cnn-fcn-onnx-1`, instead of stratum-dsp 2.2.0.

| Condition | Needed | Measured | Result |
|---|---|---|---|
| 1. Rust BPM within 0.5 BPM of Python | at least 95% of tracks | 60 of 60 tracks, 100%. Largest difference 0.0426 BPM | pass |
| 2. Tracks off by a factor of 2 or 1/2 | none | none | pass |
| 3. Median time per track | no higher than stratum-dsp | 233.1 ms against 623.5 ms for stratum-dsp | pass |

tempo-cnn was faster than stratum-dsp on every track: 73 to 328 ms against 184 to 1,208 ms. On whole files the medians were 473.1 ms and 1,312.0 ms. A second full run gave the same BPMs on every track, and medians within 2 ms of the first run.

## What was compared

- **Python reference.** tempocnn 0.0.8 from PyPI with tensorflow 2.17.0 and librosa 0.11.0. `python_reference.py` runs the steps of `tempo -m fcn --interpolate` through the package's own functions, `read_features` and `TempoClassifier("fcn").estimate_tempo`, on each whole file. The `tempo` command gave the same values on two files checked by hand: 112.4797 and 83.5144. The Python integer column is what `tempo -m fcn` prints without `--interpolate`. The gate uses the interpolated value because the port interpolates, as the ticket asks.
- **Rust.** `examples/tempo_gate.rs` decodes each whole file with the app's decoder, `decode_mono_with_rate`, and runs `estimate_bpm` on it. Accuracy compares that whole-file BPM with Python, so both sides read the same audio.
- **Timing.** The example times the BPM estimate only, not the decode, in a release build on one thread. Both analyzers run on the window the app analyzes: 180 s from 60 s, or from 0 s in files under 4 minutes. stratum-dsp runs with the settings `estimate_bpm` had before, a tempo range of 70 to 180 BPM. One untimed call before the first track loads the ONNX model, which happens once per app run.
- **Reference set.** 53 tracks copied read-only from 22 folders of the library into a folder outside it: disco, house, balearic, breakbeat, soul, funk, jazz, rock, a soundtrack and a steel band. Formats: 27 MP3, 18 FLAC, 6 AIFF, 2 WAV. Plus 7 synthetic click tracks of 10 ms clicks, 60 s long, at 85, 100, 120, 128 and 174 BPM at 44.1 kHz and 124 and 140 BPM at 48 kHz.

## How the port matches tempo-cnn

- `estimate_bpm` resamples to 11,025 Hz, takes a centered 1,024-point STFT with zero padding, hop 512 and a periodic Hann window, and maps magnitudes to 40 Slaney mel bands from 20 to 5,000 Hz, as librosa's `melspectrogram` does for tempo-cnn. It cuts 256-frame windows with hop 128, zero-pads input shorter than one window, runs each window through `vendor/tempocnn-fcn.onnx` with tract-onnx 0.23.11, averages the softmax outputs and fits a parabola through the peak and its two neighbours. Class i is 30 + i BPM.
- Normalization differs from the wording in spec #5 and the ticket. `max_normalizer` in tempocnn 0.0.8 divides all windows of a file by one maximum, the largest mel value in any window, not each window by its own maximum. The port follows the Python code, since the gate compares against it.
- librosa resamples with soxr's high-quality setting. The port has its own Kaiser-windowed sinc resampler with 80 dB stopband attenuation and a passband up to 91.3% of the lower Nyquist frequency. Aliases fold only above 5,000 Hz at 11,025 Hz, outside the top mel band.
- Empty or silent input gives no BPM, as before. Python would return a BPM for silence.

## Findings outside the gate

- All 33 lossless files and click tracks matched Python within 0.0001 BPM. The 12 differences above 0.001 BPM are all on MP3 files, up to 0.0426 BPM. librosa reads MP3 through libsndfile and the app through symphonia, so the two decoders may give slightly different samples.
- On 3 tracks the app's 180 s window gives a tempo-cnn BPM more than 1 BPM away from the whole-file BPM: Beach "Chayell" gives 196.99 in the window against 98.97 for the whole file, Risco Connection "Good Times" 112.36 against 113.52, and James McKenzie "I've Got to Go" 123.89 against 120.94. The window comes from T7's design, not from the port. Analyzing the whole file would take about twice the time and hold 3.3 times the samples for a 10-minute track.
- On the app window, stratum-dsp and tempo-cnn disagree by a factor of 2 on 3 tracks: Beach "Chayell", Gil Scott-Heron "Home Is Where the Hatred Is" and Piero Umiliani "Mahè". The set has no ground-truth BPMs, so these say nothing about which analyzer is right.

## Reproduce

`python_reference.py` and `compare_gate.py` are in `tempo-cnn-gate/` next to this file.

1. Create a venv on the SSD with Python 3.11 and `pip install tempocnn==0.0.8`. Set `HOME` to a folder on the SSD while running it, because tempocnn caches its models under `~/.tempocnn`.
2. `python python_reference.py python.tsv python.npz FILE...`
3. In `webapp/src-tauri`: `cargo run --release --example tempo_gate -- FILE... > rust.tsv`
4. `python3 compare_gate.py python.tsv rust.tsv` prints the summary and the table below.

The expected values in the `estimate_bpm` tests come from the same Python steps on click tracks written as 32-bit float WAV files with soundfile:

```python
def click_track(bpm, rate, seconds):
    period = round(rate * 60 / bpm); click = rate // 100
    i = np.arange(rate * seconds)
    return np.where(i % period < click, 0.8, 0.0).astype(np.float32)
```

123.4 BPM at 48 kHz for 40 s gives 123.9790. 97 BPM at 44.1 kHz for 8 s, shorter than one 256-frame window, gives 96.9823.

## Measurements

Rust BPM is the whole-file result that the gate compares. The two app window columns and both times use the 180 s window. Times are milliseconds.

| # | Track | Length s | Python BPM | Python integer | Rust BPM | Difference | Rust BPM, app window | stratum-dsp BPM, app window | tempo-cnn ms | stratum-dsp ms |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | click 100 bpm 44100 hz.wav | 60 | 100.0010 | 100 | 100.0010 | +0.0000 | 100.00 | 100.00 | 74 | 184 |
| 2 | click 120 bpm 44100 hz.wav | 60 | 120.0002 | 120 | 120.0002 | +0.0000 | 120.00 | 120.00 | 74 | 188 |
| 3 | click 124 bpm 48000 hz.wav | 60 | 124.0003 | 124 | 124.0003 | +0.0000 | 124.00 | 124.00 | 79 | 199 |
| 4 | click 128 bpm 44100 hz.wav | 60 | 128.0000 | 128 | 128.0000 | +0.0000 | 128.00 | 128.00 | 73 | 186 |
| 5 | click 140 bpm 48000 hz.wav | 60 | 139.9996 | 140 | 139.9996 | +0.0000 | 140.00 | 140.00 | 78 | 199 |
| 6 | click 174 bpm 44100 hz.wav | 60 | 174.0000 | 174 | 174.0000 | +0.0000 | 174.00 | 174.00 | 74 | 411 |
| 7 | click 85 bpm 44100 hz.wav | 60 | 84.9979 | 85 | 84.9978 | -0.0001 | 85.00 | 85.00 | 74 | 185 |
| 8 | 01 Fasme - Spaceship.wav | 333 | 132.0034 | 132 | 132.0034 | +0.0000 | 132.00 | 132.00 | 230 | 627 |
| 9 | 02 Niles Cooper - Goodbye.mp3 | 406 | 123.0456 | 123 | 123.0539 | +0.0083 | 123.09 | 123.00 | 231 | 649 |
| 10 | 03 09 - Love And Happiness (Quartz Ddub All Over Mix).mp3 | 470 | 92.0054 | 92 | 92.0041 | -0.0013 | 92.00 | 92.00 | 231 | 616 |
| 11 | 04 Beach - Chayell.flac | 385 | 98.9743 | 99 | 98.9743 | +0.0000 | 196.99 | 98.45 | 235 | 717 |
| 12 | 05 Risco Connection - One More Time.mp3 | 498 | 112.4797 | 112 | 112.4797 | +0.0000 | 112.29 | 112.75 | 235 | 623 |
| 13 | 06 b2 – Mori-Ra – Magical.flac | 283 | 126.0022 | 126 | 126.0022 | +0.0000 | 126.00 | 126.00 | 232 | 641 |
| 14 | 07 01-computer_data-keinrussisch.mp3 | 363 | 130.0013 | 130 | 130.0009 | -0.0004 | 130.00 | 130.00 | 233 | 621 |
| 15 | 08 Rising Sun - Reality Used To Be A Friend Of Mine.mp3 | 317 | 124.9949 | 125 | 124.9977 | +0.0028 | 125.00 | 124.99 | 235 | 623 |
| 16 | 09 Das Komplex - Narkoleptyczni troche.mp3 | 392 | 121.0004 | 121 | 121.0004 | +0.0000 | 121.00 | 121.00 | 233 | 625 |
| 17 | 10 Lauer - Trainmann tensnake Franceman Remix.mp3 | 458 | 123.0118 | 123 | 123.0118 | +0.0000 | 123.02 | 123.00 | 244 | 653 |
| 18 | 11 Risco Connection - Good Times (one more time inst).mp3 | 496 | 113.5213 | 114 | 113.5213 | +0.0000 | 112.36 | 112.75 | 256 | 635 |
| 19 | 12 Toby Tobias - In Your Eyes (Tensnake Remix).mp3 | 411 | 118.0000 | 118 | 118.0000 | +0.0000 | 118.00 | 118.00 | 235 | 645 |
| 20 | 13 COEO - Like It Is.flac | 356 | 119.0122 | 119 | 119.0122 | +0.0000 | 119.01 | 119.00 | 234 | 621 |
| 21 | 14 Evil K'Neil - Get A Little.mp3 | 491 | 117.0016 | 117 | 117.0016 | +0.0000 | 117.00 | 116.93 | 235 | 648 |
| 22 | 15 Musique - Keep On Jumpin' (remix).mp3 | 423 | 132.8023 | 133 | 132.8171 | +0.0148 | 132.12 | 131.75 | 256 | 626 |
| 23 | 16 Secret Squirrels #14 - Side A.mp3 | 485 | 127.0040 | 127 | 127.0043 | +0.0003 | 127.00 | 126.86 | 247 | 730 |
| 24 | 17 Vincent Arthur & Dagomba - Travel With The Music (Forceman Micro-Edit).mp3 | 276 | 120.6665 | 121 | 120.6597 | -0.0068 | 120.66 | 120.39 | 242 | 630 |
| 25 | 18 04 - here to catch you.mp3 | 392 | 124.9965 | 125 | 124.9975 | +0.0010 | 125.00 | 125.00 | 236 | 623 |
| 26 | 19 Chez Damier - I Never Knew Love (Made In Detroit Mix).mp3 | 502 | 123.0839 | 123 | 123.0827 | -0.0012 | 123.08 | 123.25 | 234 | 627 |
| 27 | 20 Free ( Instrumental Bonus Version ).mp3 | 341 | 116.9855 | 117 | 116.9863 | +0.0008 | 116.99 | 116.70 | 288 | 638 |
| 28 | 21 Long Island Sounds - I Still Love You.aif | 434 | 120.0483 | 120 | 120.0483 | +0.0000 | 120.06 | 120.00 | 234 | 628 |
| 29 | 22 Omar-S  - Confess to U (Vocal).flac | 348 | 118.0242 | 118 | 118.0242 | +0.0000 | 118.02 | 118.42 | 232 | 621 |
| 30 | 23 Tell - Get Your Hands Off (keep it warm).wav | 360 | 120.9991 | 121 | 120.9991 | +0.0000 | 121.00 | 121.00 | 232 | 638 |
| 31 | 24 Lamar Thomas - Feel So Good Inside.flac | 256 | 126.8831 | 127 | 126.8831 | +0.0000 | 126.91 | 126.45 | 232 | 614 |
| 32 | 27 Roman Truth - Wonder Thang.mp3 | 394 | 123.0303 | 123 | 123.0208 | -0.0095 | 123.02 | 123.00 | 270 | 618 |
| 33 | 28 Antic - Disdain (Original Version) - 8A - 123.aif | 375 | 123.0170 | 123 | 123.0170 | +0.0000 | 123.02 | 123.00 | 242 | 621 |
| 34 | 29 Andhim - German Spring (Original Mix).mp3 | 433 | 124.9768 | 125 | 124.9791 | +0.0023 | 124.99 | 125.00 | 233 | 611 |
| 35 | 30 Joeski - Rude Boy.mp3 | 380 | 124.9990 | 125 | 124.9991 | +0.0001 | 125.00 | 125.00 | 233 | 624 |
| 36 | 31 HOLDTight - Afrodisiaaa.mp3 | 390 | 128.0002 | 128 | 128.0002 | +0.0000 | 128.00 | 128.00 | 243 | 661 |
| 37 | 32 Rose Laurens - American Love.flac | 251 | 111.9972 | 112 | 111.9972 | +0.0000 | 112.00 | 111.79 | 232 | 623 |
| 38 | 33 Mallin - Off My Mind (Extended Mix).flac | 365 | 122.0068 | 122 | 122.0068 | +0.0000 | 122.01 | 122.00 | 242 | 660 |
| 39 | 34 Red D - Red Basics 1 - Red D.mp3 | 468 | 124.9996 | 125 | 124.9995 | -0.0001 | 125.00 | 125.00 | 254 | 703 |
| 40 | 35 Gil Scott Heron - 07 - Home Is Where the Hatred Is.flac | 199 | 199.0107 | 199 | 199.0107 | +0.0000 | 199.01 | 99.40 | 291 | 1208 |
| 41 | 36 Nature Love - 05. Nature Love - Speak Softly (Original Mix)_639104478854063114.flac | 365 | 125.0015 | 125 | 125.0015 | +0.0000 | 125.00 | 125.10 | 233 | 632 |
| 42 | 37 Mawaru Penguindrum OST - 12 Private Girl (TV-Size).flac | 96 | 146.0491 | 146 | 146.0491 | +0.0000 | 146.05 | 146.00 | 120 | 312 |
| 43 | 39 James Mason - 13 - James Mason - Sweet Power Of Your Embrace.flac | 326 | 111.0840 | 111 | 111.0841 | +0.0001 | 111.09 | 111.27 | 241 | 635 |
| 44 | 40 Fasme - Brume (Original Mix).mp3 | 302 | 127.0493 | 127 | 127.0428 | -0.0065 | 127.04 | 127.00 | 232 | 661 |
| 45 | 41 Spaced Out Krew - 02 Spaced Out Krew - Extasz.flac | 332 | 121.9965 | 122 | 121.9965 | +0.0000 | 122.00 | 122.00 | 252 | 680 |
| 46 | 42 James McKenzie - 450 - James McKenzie - I've Got to Go.mp3 | 216 | 120.9385 | 121 | 120.9380 | -0.0005 | 123.89 | 122.31 | 250 | 618 |
| 47 | 43 The Cure - Just Like Heaven - Remastered 2006 - The Cure.flac | 212 | 150.0140 | 150 | 150.0139 | -0.0001 | 150.03 | 149.94 | 232 | 622 |
| 48 | 44 01 - Samba Imperiale (Original Mix).flac | 511 | 120.0123 | 120 | 120.0123 | +0.0000 | 120.01 | 120.00 | 232 | 616 |
| 49 | 45 07 - Messin' Around.mp3 | 573 | 127.8601 | 128 | 127.8519 | -0.0082 | 127.79 | 128.48 | 232 | 674 |
| 50 | 46 Bacao Rhythm & Steel Band - 11 - Les Fleurs.flac | 205 | 83.5144 | 84 | 83.5144 | +0.0000 | 83.51 | 83.45 | 328 | 623 |
| 51 | 47 Locussolus - Next To You (Marcy Rising Edit).aiff | 401 | 105.0455 | 105 | 105.0455 | +0.0000 | 105.06 | 105.00 | 232 | 622 |
| 52 | 48 St Germain - 07 Pont des Arts.aiff | 446 | 124.2967 | 124 | 124.2967 | +0.0000 | 124.50 | 124.44 | 231 | 622 |
| 53 | 49 Claudja Barry - Sweet Dynamite - 01 - Love For The Sake Of Love (A Tom Moulton Mix).aiff | 477 | 90.1402 | 90 | 90.1402 | +0.0000 | 90.16 | 90.39 | 232 | 615 |
| 54 | 50 Space Ghost - 06-space_ghost-girl_u_hypnotize_me-91fe1862.aiff | 175 | 105.0620 | 105 | 105.0620 | +0.0000 | 105.06 | 105.00 | 224 | 587 |
| 55 | 52 Soul Media - 01 Memory Lane.mp3 | 271 | 83.2418 | 83 | 83.2417 | -0.0001 | 83.23 | 83.28 | 233 | 621 |
| 56 | 53 Fred Wesley & The J.B.'s - 2-11 Fred Wesley and The J.B.’s - Everybody Got Soul.mp3 | 338 | 114.2655 | 114 | 114.2229 | -0.0426 | 114.14 | 114.46 | 234 | 624 |
| 57 | 54 Something For Kate - 2-08 The Killing Moon.flac | 266 | 122.1438 | 122 | 122.1438 | +0.0000 | 122.16 | 122.03 | 234 | 625 |
| 58 | 55 F.B.I. - 09 - I Dont't Know Why I Love you (Extended).flac | 249 | 96.0404 | 96 | 96.0404 | +0.0000 | 96.00 | 96.03 | 237 | 626 |
| 59 | 56 So Inagawa - 1-01 - So Inagawa - Elsewhere.flac | 572 | 124.9611 | 125 | 124.9611 | +0.0000 | 124.98 | 124.72 | 230 | 627 |
| 60 | 57 Piero Umiliani - Mahè.mp3 | 162 | 83.9965 | 84 | 83.9965 | +0.0000 | 84.00 | 167.57 | 209 | 549 |
