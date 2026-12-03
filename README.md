# Nonogram solver

[![make.fun](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/competitions/nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/choirunconslet-boop/nonogram-solver-01-run-20261202-entry/rank.svg)](https://make.fun/competitions/nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/choirunconslet-boop/nonogram-solver-01-run-20261202-entry/reward.svg)](https://make.fun/competitions/nonogram-solver-01-run-20261202)

Entry for the make.fun bounty **"Build the best nonogram solver"**
(`nonogram-solver-01-run-20261202`).

A single `main.ts` (Node 22, no dependencies) that answers all 10
instances of a set in one run, writing `/output/<id>/solution.txt` for
each. It combines three techniques:

- **Exact line solving** — a dynamic program over each row and column
  that forces every cell all placements of the line agree on, with the
  fillable cells computed in one O(k·n) pass per line.
- **Probing** — every unknown cell is tried filled and empty, each time
  re-solving only the lines the guess can touch (its own row and column,
  then whatever they move). A guess that contradicts rules out that
  value; when both survive, the cells the two trials agree on are forced.
  Probing alone nearly finishes the mid-size puzzles.
- **Depth-first branching** — one cell at a time, always the first
  unknown cell of the line with the fewest unknowns left.

The search is bounded by counted work (line solves), never by the wall
clock, and there is no randomness anywhere, so two executions write
identical bytes.

## Local verification (practice set)

Practice score **600,000 / 1,000,000** — 6 of 10 puzzles solved
(i001–i006), deterministic across two runs, whole set in ~11.5 s
(wall budget 60 s). The four 60–70 puzzles stay unsolved: line solving
settles almost nothing on them and single-cell probing learns almost
nothing either, so the solver caps the blind search there instead of
burning the set's budget.
