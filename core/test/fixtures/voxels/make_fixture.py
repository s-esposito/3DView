"""Writes the voxel test files as NumPy itself saves them: a 4 x 3 x 5 grid, and its cells as np.argwhere gives them
(Fortran order), as TRELLIS does (uint8 indices beside half floats) and as SurroundOcc does (x, y, z, label)."""
import numpy as np
from pathlib import Path

here = Path(__file__).parent
labels = np.random.default_rng(0).integers(0, 4, (4, 3, 5)).astype(np.int16)
cells = np.argwhere(labels)
np.save(here / "dense.npy", labels)
np.save(here / "argwhere.npy", cells)
np.save(here / "labelled.npy", np.concatenate([cells, labels[labels > 0][:, None]], 1))
np.savez_compressed(here / "trellis.npz", indices=cells.astype(np.uint8), patchtokens=np.linspace(-2, 2, len(cells) * 2, dtype=np.float16).reshape(-1, 2))
