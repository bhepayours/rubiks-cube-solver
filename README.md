# Rubik's Cube Solver — make.fun bounty entry

A from-scratch two-phase Rubik's Cube solver in a single `main.ts`
(Node 22, no dependencies). It reads each scrambled cube from
`/input/<id>/cube.txt` (54 facelet letters, faces U R F D L B) and writes a
short solving move string to `/output/<id>/solution.txt`.

## How it works

Kociemba's two-phase method, re-implemented here in my own code:

- **Cube model** — cubie form (corner/edge permutation + orientation),
  parsed from the facelet string; the 18 moves are built by composing the
  six quarter turns.
- **Coordinates** — corner twist (3^7), edge flip (2^11), middle-slice
  edge choice (C(12,4) = 495), corner permutation (8!), U/D-edge
  permutation (8!), middle-slice permutation (4!). Move tables for every
  coordinate are built at start-up by decoding, applying a move, and
  re-encoding.
- **Pruning tables** — breadth-first distances over coordinate pairs:
  (twist, slice) and (flip, slice) for phase 1; (corner, slice-perm) and
  (edge, slice-perm) for phase 2. They lower-bound the moves still needed,
  so the search can cut a branch as soon as depth + bound passes the limit.
- **Search** — nested IDA*: phase 1 drives the cube into subgroup G1
  (oriented, slice edges home), phase 2 finishes it with U/D quarter turns
  and R/L/F/B half turns. Total lengths are tried in order 20, 21, 22, 24,
  28, each with its own fixed node budget; a global node cap switches later
  cubes to a cheap ladder so the whole set stays inside the 60 s wall.
  All budgets are counted in search nodes, never in wall-clock time, so two
  runs always write identical bytes.

## Results (practice set, kit scorer)

- Score **642,795** (10/10 answered); house baseline two-phase 1.0.0
  scores **585,405** on the same set.
- Solution lengths: 8× 20 moves, 2× 21 moves.
- Whole run: ~4.4 s on this machine (table build ~1.1 s + search).
- 20 fresh random 16–18-move scrambles: all solved, lengths 17–21,
  mean ~671 points per cube.

## Run locally

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

## Files

- `main.ts` — the whole solver and entry point.
- `LICENSE` — MIT.
