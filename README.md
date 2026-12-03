# Nonogram Solver

[![make.fun](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/ilenium889/nonogram-solver/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/ilenium889/nonogram-solver/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)

A nonogram solver for the make.fun bounty
"Build the best nonogram solver, 2 December 2026"
(`nonogram-solver-01-run-20261202`).

## How it works

`main.ts` (Node 22, no dependencies) reads every instance under
`/input/<id>/puzzle.txt` and writes `/output/<id>/solution.txt`:

- **Exact DP line solving** — forward/backward dynamic programming over
  each row and column, iterated to a fixed point.
- **Probing** — on puzzles up to 2500 cells, every unknown cell is tried
  both ways; a contradicting value is ruled out and cells both trials
  agree on are kept. This collapses the small and medium tiers.
- **Search** — depth-first search branching on whole line placements
  (the line with the fewest consistent placements), falling back to
  single-cell branching.
- **Deterministic work budget** — the search is bounded by counted line
  solves, never by the wall clock, so two runs write identical bytes.

## Local score (practice set)

600,000 / 1,000,000 — solves i001–i006, all 10 instances answered in
format. The house baseline (line-guess 1.0.0) scores 200,000 on the
same practice set.
