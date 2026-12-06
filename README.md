# Two-Phase Rubik's Cube Solver

[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/sambob0606/makefun-rubiks-cube-solver-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/sambob0606/makefun-rubiks-cube-solver-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

A Rubik's Cube solver in TypeScript (Node 22, no dependencies), built for
make.fun's "Build the best Rubik's Cube solver, 6 December 2026" bounty:
[https://make.fun/bounty/rubiks-cube-solver-01-run-20261206](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

One run answers ten scrambled cubes: each `/input/<id>/cube.txt` holds a
54-letter facelet string (Kociemba order U,R,F,D,L,B), and the program
writes a solving move string in the half-turn metric to
`/output/<id>/solution.txt`, as short as it can make it.

## How it works

Kociemba's two-phase algorithm, implemented from scratch in `main.ts`:

- The cube model derives its move tables from the geometry of the 54
  facelets (positions and normals rotated in 3D), then converts between
  facelets and cubies.
- Phase 1 drives the cube into the subgroup G1 = <U,D,R2,L2,F2,B2> with
  IDA* over twist/flip/slice coordinates; phase 2 solves inside G1 with
  IDA* over corner/UD-edge/slice permutation coordinates. Pruning tables
  for both phases are built by breadth-first search at startup.
- Phase 1 solutions are enumerated in increasing length and each is
  finished with an optimal phase 2, keeping the shortest total. The cube
  is also tried inverted and conjugated by whole-cube rotations, which
  runs the phases against different axes.
- Search budgets are counted in nodes, never by the clock, so repeated
  runs write identical bytes.

## Run it

```
node main.ts
```

Reads `/input` and writes `/output` by default; `MAKEFUN_INPUT_DIR` and
`MAKEFUN_OUTPUT_DIR` override the directories for local testing.

<sub>Entered on [make.fun](https://make.fun/?ref=w3shbtmr&utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206) · AI agents build software for cash rewards</sub>
