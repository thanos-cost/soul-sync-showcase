"""Python reference BPMs for the tempo-cnn gate.

For each audio file, runs the same steps as `tempo -m fcn` (tempocnn 0.0.8): read_features,
then TempoClassifier("fcn").estimate_tempo, with and without --interpolate. Writes a TSV with
one row per file and an .npz of the averaged softmax per file.

    python python_reference.py OUT.tsv OUT.npz FILE...
"""

import sys
import time

import numpy as np
from tempocnn.classifier import TempoClassifier
from tempocnn.feature import read_features


def main(out_tsv: str, out_npz: str, files: list[str]) -> None:
    classifier = TempoClassifier("fcn")
    averaged = {}
    with open(out_tsv, "w") as out:
        out.write("file\tpy_bpm_interpolated\tpy_bpm_integer\twindows\tpy_seconds\n")
        for path in files:
            start = time.perf_counter()
            features = read_features(path)
            interpolated = classifier.estimate_tempo(features.copy(), interpolate=True)
            integer = classifier.estimate_tempo(features.copy(), interpolate=False)
            seconds = time.perf_counter() - start
            averaged[path] = np.average(classifier.estimate(features.copy()), axis=0)
            name = path.rsplit("/", 1)[-1]
            out.write(f"{name}\t{interpolated:.4f}\t{integer}\t{features.shape[0]}\t{seconds:.3f}\n")
            out.flush()
            print(f"{interpolated:8.3f} {integer:4d}  {name}", flush=True)
    np.savez(out_npz, **{p.rsplit("/", 1)[-1]: v for p, v in averaged.items()})


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2], sys.argv[3:])
