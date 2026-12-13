"""Join the Python reference and the Rust gate run, check the three gate conditions and
print the Markdown measurement table.

    python3 compare_gate.py python_reference.tsv rust_gate.tsv
"""

import csv
import statistics
import sys


def read(path):
    with open(path, newline="") as f:
        return {row["file"]: row for row in csv.DictReader(f, delimiter="\t")}


def octave_error(a, b):
    """True when a is within 4% of twice or half of b."""
    return any(abs(a / b - r) <= 0.04 * r for r in (2.0, 0.5))


def main(py_path, rust_path):
    py, rust = read(py_path), read(rust_path)
    names = [n for n in py if n in rust]
    missing = sorted(set(py) ^ set(rust))
    rows = []
    for name in names:
        p, r = py[name], rust[name]
        ref = float(p["py_bpm_interpolated"])
        cnn = float(r["cnn_full_bpm"])
        rows.append(
            dict(
                name=name,
                ref=ref,
                ref_int=int(p["py_bpm_integer"]),
                cnn=cnn,
                diff=cnn - ref,
                octave=octave_error(cnn, ref),
                cnn_win=float(r["cnn_window_bpm"]),
                st_win=r["stratum_window_bpm"],
                cnn_ms=float(r["cnn_window_ms"]),
                st_ms=float(r["stratum_window_ms"]),
                cnn_full_ms=float(r["cnn_full_ms"]),
                st_full_ms=float(r["stratum_full_ms"]),
                seconds=float(r["seconds"]),
            )
        )
    n = len(rows)
    within = sum(abs(r["diff"]) <= 0.5 for r in rows)
    octaves = [r["name"] for r in rows if r["octave"]]
    med = {k: statistics.median(r[k] for r in rows) for k in ("cnn_ms", "st_ms", "cnn_full_ms", "st_full_ms")}
    worst = max(rows, key=lambda r: abs(r["diff"]))

    print(f"Tracks: {n} ({sum(r['name'].startswith('click') for r in rows)} click tracks). Missing from one side: {missing or 'none'}.")
    print(f"1. Within 0.5 BPM of Python: {within} of {n}, {100 * within / n:.1f}% (needs 95%). Largest difference {worst['diff']:+.4f} BPM on {worst['name']}.")
    print(f"2. Off by a factor of 2 or 1/2: {len(octaves)} {octaves or ''}")
    print(f"3. Median ms per track, app window: tempo-cnn {med['cnn_ms']:.1f}, stratum-dsp {med['st_ms']:.1f}. Whole file: tempo-cnn {med['cnn_full_ms']:.1f}, stratum-dsp {med['st_full_ms']:.1f}.")
    print()
    print("| # | Track | Length s | Python BPM | Python integer | Rust BPM | Difference | Rust BPM, app window | stratum-dsp BPM, app window | tempo-cnn ms | stratum-dsp ms |")
    print("|---|---|---|---|---|---|---|---|---|---|---|")
    for i, r in enumerate(rows, 1):
        name = r["name"].replace("|", "/")
        st = r["st_win"] if r["st_win"] == "none" else f"{float(r['st_win']):.2f}"
        print(
            f"| {i} | {name} | {r['seconds']:.0f} | {r['ref']:.4f} | {r['ref_int']} | {r['cnn']:.4f} | {r['diff']:+.4f} | "
            f"{r['cnn_win']:.2f} | {st} | {r['cnn_ms']:.0f} | {r['st_ms']:.0f} |"
        )


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
