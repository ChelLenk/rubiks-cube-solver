# Rubik's Cube Solver — make.fun entry

A from-scratch Kociemba two-phase solver in a single self-contained
`main.ts` (Node 22, erasable TypeScript, no dependencies, no network,
no wall-clock reads, fully deterministic — the search is budgeted by
node count, never by time).

## How it works

- **Cube model:** cubie coordinates (corner/edge permutation and
  orientation). The 18 quarter-turn moves are built by composing the
  six quarter turns.
- **Coordinates & pruning tables** (built once at startup by BFS from
  the solved state): twist (3^7), flip (2^11), slice (C(12,4)),
  corner permutation (8!), U/D-edge permutation (8!), slice
  permutation (4!), plus the combined tables twist×flip and
  corner-perm×slice-perm.
- **Search:** iterative deepening on the phase-1 depth (0→12). At
  every state in the phase-1 subgroup, a phase-2 IDA\* finds the
  shortest completion, and the best total across all subgroup states
  is kept. Phase-2 moves are only U/D (any power) and half turns of
  R/L/F/B. Moves are ordered by the phase-1 bound they leave, so the
  search reaches the subgroup soonest.
- **Four attempts per cube:** two orientations (identity and a 90°
  roll about the x-axis) × {cube, inverse cube}. Solving the inverse
  cube and inverting the answer solves the original with the same
  length, but the two-phase search walks a different tree, so it is a
  genuinely different attempt. The best solution across attempts wins.
- **Budget:** a fixed 15,000,000 nodes per cube, split evenly over the
  attempts still to try; the search stops early once a solution of
  18 moves or fewer is found. Solutions are self-checked by replaying
  them before being written.

## Results (kit practice set)

| | score | moves (i001–i010) | runtime (local) |
|---|---|---|---|
| house baseline (two-phase 1.0.0) | 585,405 | 20–22 | ~2.6 s |
| this entry | **692,488** | 19, 20, 21, 19, 19, 20, 20, 19, 20, 16 (avg 19.3) | ~15 s |

Two extra practice-style sets drawn with the kit generator scored
695,880 and 636,381 (all cubes solved), so the solver generalises
rather than overfitting the practice set. Two runs of the practice
set produce byte-identical outputs (determinism check).

## Running it locally

The kit lives at `kits/rubiks/rubiks-cube-solver-01-run-20261206-kit/`
(not included in this repo). With the kit path in `$KIT`:

```sh
# Solve the practice set
MAKEFUN_INPUT_DIR=$KIT/practice/input MAKEFUN_OUTPUT_DIR=out \
  node main.ts

# Score it
MAKEFUN_OUTPUT_DIR=out MAKEFUN_REFERENCE_DIR=$KIT/practice/reference \
  MAKEFUN_SCORES_DIR=scores node $KIT/program/scorer/score.ts
```

`main.ts` reads `$MAKEFUN_INPUT_DIR/<id>/cube.txt` (a 54-letter
facelet string, Kociemba order U,R,F,D,L,B) and writes
`$MAKEFUN_OUTPUT_DIR/<id>/solution.txt` (space-separated moves in
Singmaster notation), creating directories as needed. Defaults:
`/input` and `/output`.

## Files

- `main.ts` — the whole solver.
- `LICENSE` — MIT.
- `.makefun/owner.json` — claim wallet.
