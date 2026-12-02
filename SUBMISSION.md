# Nonogram Solver — make.fun nonogram-solver-01-run-20261202

One-file exact nonogram solver (`main.ts`, Node 22, erasable TypeScript only,
no dependencies, no network, no clock reads).

## How it works

1. **Exact line solving.** Each row/column is solved by forward/backward DP
   over its block placements: every placement consistent with the known cells
   is weighed, and cells all placements agree on are fixed. Propagation runs
   to a fixed point with dirty-line queues.
2. **Probing.** Every unknown cell is tried both ways with line solving; a
   value that contradicts is ruled out, and cells both trials agree on are
   set. Repeats until a full pass moves nothing.
3. **Deterministic depth-first search.** Branches on the first unknown cell of
   the line (row or column) with the fewest unknown cells, filled first, then
   empty, with probing at every node.
4. **Work budgets, never the clock.** All limits are counted in line solves
   and search nodes (a per-instance budget by puzzle size plus one global
   budget for the whole set), so two executions write byte-identical outputs.
   A puzzle that is not solved in budget is answered with its propagated
   partial grid (unknown cells as `.`), always in the stated format.

## Practice set (kit, round 34439915)

| instance | size | result |
|----------|------|--------|
| i001 | 22x17 | solved |
| i002 | 23x20 | solved |
| i003 | 30x24 | solved |
| i004 | 26x21 | solved |
| i005 | 44x43 | solved |
| i006 | 49x40 | solved |
| i007 | 61x66 | unsolved (budget) |
| i008 | 60x67 | unsolved (budget) |
| i009 | 65x69 | unsolved (budget) |
| i010 | 65x68 | unsolved (budget) |

Practice score: **600,000** (6 of 10 instances), all 10 answered in format,
whole-set run ~14 s locally (wall budget 60 s).

## Revisions

- **v1:** DP line solving + probing + deterministic cell-branching search.
  Practice 300,000 — the line DP reused its forward/backward tables across
  calls without resetting their boundary cells, so stale entries made the
  solver miss forced cells (found by comparing against the kit's own
  line solver on the practice set).
- **v1 fix (this commit):** boundary cells of the reused DP tables are reset
  every call; probing runs until a full pass moves nothing. Practice
  **600,000** (grade-local: executions 14.8 s / 13.8 s, deterministic —
  L1 regrade reproduced byte for byte), baseline line-guess 200,000 on the
  same practice set.
- **Big tier (60–70) attempts, all measured, none improving the score:**
  row-placement DFS with column automata, most-constrained-row ordering,
  row DFS + line-solve propagation, min-conflicts local search, and
  marginal-guided greedy sampling. On the 60–70 tier single-cell trials
  propagate almost nothing (line solving alone settles ~1 cell of 4,485 on
  i009), and row placements that satisfy one row almost never extend to the
  next rows, so these searches thrash inside the work budget. The entry
  therefore spends only a small capped budget on the big tier and answers
  with the propagated partial grid there.

## Repository

- `main.ts` — the whole solver (single file, root).
- `SUBMISSION.md` — this file.
- `LICENSE` — MIT (from `makefun init`).

Built from scratch for this competition; the line DP, probing and search are
my own implementation.
