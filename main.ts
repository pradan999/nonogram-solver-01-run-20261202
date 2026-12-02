// Nonogram solver: exact DP line solving to a fixed point, probing, and
// deterministic depth-first search. Work budgets are counted in line solves
// and search nodes, never in wall-clock time, so two runs agree byte for byte.
//
// Usage (as the grader runs it): node main.ts  (reads /input, writes /output)
// Local run on the practice set:
//   MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

type Status = 'solved' | 'stuck' | 'contradiction';

interface Puzzle {
  width: number;
  height: number;
  rows: number[][];
  cols: number[][];
}

function parsePuzzle(text: string): Puzzle {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0]!.trim().split(/\s+/).map(Number);
  const clue = (l: string): number[] => (l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number));
  const rows = lines.slice(1, 1 + height).map(clue);
  const cols = lines.slice(1 + height, 1 + height + width).map(clue);
  return { width, height, rows, cols };
}

function gridText(p: Puzzle, grid: Int8Array): string {
  const out: string[] = [];
  for (let y = 0; y < p.height; y++) {
    let row = '';
    for (let x = 0; x < p.width; x++) row += grid[y * p.width + x] === FILLED ? '#' : '.';
    out.push(row);
  }
  return out.join('\n') + '\n';
}

class Solver {
  readonly W: number;
  readonly H: number;
  readonly rows: number[][];
  readonly cols: number[][];
  work = 0;
  nodes = 0;
  outOfBudget = false;
  readonly workBudget: number;
  readonly nodeBudget: number;
  readonly probeDepth: number;
  // Scratch reused by solveLine (single-threaded, never re-entrant).
  private fwd: Uint8Array;
  private bwd: Uint8Array;
  private emptyPref: Int32Array;
  private filledPref: Int32Array;
  private fillMark: Int32Array;
  private lineBuf: Int8Array;
  private lineOut: Int8Array;

  constructor(p: Puzzle, workBudget: number, nodeBudget: number, probeDepth: number) {
    this.W = p.width;
    this.H = p.height;
    this.rows = p.rows;
    this.cols = p.cols;
    this.workBudget = workBudget;
    this.nodeBudget = nodeBudget;
    this.probeDepth = probeDepth;
    const maxL = Math.max(p.width, p.height);
    let maxK = 0;
    for (const c of [...p.rows, ...p.cols]) if (c.length > maxK) maxK = c.length;
    const stride = maxL + 2;
    this.fwd = new Uint8Array((maxK + 1) * stride);
    this.bwd = new Uint8Array((maxK + 1) * stride);
    this.emptyPref = new Int32Array(maxL + 1);
    this.filledPref = new Int32Array(maxL + 1);
    this.fillMark = new Int32Array(maxL + 1);
    this.lineBuf = new Int8Array(maxL);
    this.lineOut = new Int8Array(maxL);
  }

  /**
   * One line solved exactly: every placement of `clue` consistent with the
   * known cells is weighed; cells every placement agrees on are written to
   * `out`. Returns false when no placement fits (a contradiction).
   */
  solveLine(line: Int8Array, clue: number[], out: Int8Array): boolean {
    const L = line.length;
    const k = clue.length;
    const W1 = L + 1;
    const W2 = L + 2;
    const fwd = this.fwd;
    const bwd = this.bwd;
    const emptyPref = this.emptyPref;
    const filledPref = this.filledPref;
    for (let i = 0; i < L; i++) {
      emptyPref[i + 1] = emptyPref[i] + (line[i] === EMPTY ? 1 : 0);
      filledPref[i + 1] = filledPref[i] + (line[i] === FILLED ? 1 : 0);
    }
    const noEmpty = (a: number, b: number): boolean => emptyPref[b] - emptyPref[a] === 0;
    const noFilled = (a: number, b: number): boolean => filledPref[b] - filledPref[a] === 0;
    // Boundary cells of the reused tables: no block fits in an empty prefix,
    // and no block fits in an empty suffix. (The tables are reused across
    // calls, so these must be set explicitly, never left stale.)
    for (let j = 1; j <= k; j++) fwd[j * W1] = 0;
    for (let j = 0; j < k; j++) bwd[j * W2 + L] = 0;
    // fwd[j * W1 + i]: blocks 0..j-1 fit in [0, i).
    for (let i = 0; i <= L; i++) fwd[i] = noFilled(0, i) ? 1 : 0;
    for (let j = 1; j <= k; j++) {
      const len = clue[j - 1]!;
      const base = j * W1;
      const prev = (j - 1) * W1;
      for (let i = 1; i <= L; i++) {
        let ok = fwd[base + i - 1] === 1 && line[i - 1] !== FILLED;
        const s = i - len;
        if (!ok && s >= 0 && noEmpty(s, i)) {
          if (j === 1) ok = fwd[s] === 1;
          else ok = s >= 1 && line[s - 1] !== FILLED && fwd[prev + s - 1] === 1;
        }
        fwd[base + i] = ok ? 1 : 0;
      }
    }
    if (fwd[k * W1 + L] !== 1) return false;
    // bwd[j * W2 + i]: blocks j..k-1 fit in [i, L).
    for (let i = 0; i <= L; i++) bwd[k * W2 + i] = noFilled(i, L) ? 1 : 0;
    for (let j = k - 1; j >= 0; j--) {
      const len = clue[j]!;
      const base = j * W2;
      const next = (j + 1) * W2;
      for (let i = L - 1; i >= 0; i--) {
        let ok = line[i] !== FILLED && bwd[base + i + 1] === 1;
        const e = i + len;
        if (!ok && e <= L && noEmpty(i, e)) {
          if (j === k - 1) ok = bwd[k * W2 + e] === 1;
          else ok = e < L && line[e] !== FILLED && bwd[next + e + 1] === 1;
        }
        bwd[base + i] = ok ? 1 : 0;
      }
    }
    // A cell can be empty when some split of the blocks leaves it unused.
    // A cell can be filled when some block covers it in a fitting placement:
    // mark every fitting placement of every block with a difference array.
    const fillMark = this.fillMark;
    for (let i = 0; i <= L; i++) fillMark[i] = 0;
    for (let j = 0; j < k; j++) {
      const len = clue[j]!;
      for (let s = 0; s + len <= L; s++) {
        if (!noEmpty(s, s + len)) continue;
        const left = j === 0 ? fwd[s] === 1 : s >= 1 && line[s - 1] !== FILLED && fwd[j * W1 + s - 1] === 1;
        if (!left) continue;
        const e = s + len;
        const right =
          j === k - 1 ? bwd[k * W2 + e] === 1 : e < L && line[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1;
        if (!right) continue;
        fillMark[s]++;
        fillMark[e]--;
      }
    }
    let run = 0;
    for (let c = 0; c < L; c++) {
      run += fillMark[c];
      // A filled cell is covered by the fitting placement fwd[k][L] guarantees.
      if (line[c] === FILLED) {
        out[c] = FILLED;
        continue;
      }
      const canFill = run > 0;
      let canEmpty = false;
      for (let j = 0; j <= k; j++) {
        if (fwd[j * W1 + c] === 1 && bwd[j * W2 + c + 1] === 1) {
          canEmpty = true;
          break;
        }
      }
      if (!canFill && !canEmpty) return false;
      out[c] = canFill && canEmpty ? UNKNOWN : canFill ? FILLED : EMPTY;
    }
    return true;
  }

  /** Whether a fully known line matches its clue exactly. */
  lineMatches(line: Int8Array, clue: number[]): boolean {
    let bi = 0;
    let run = 0;
    for (let i = 0; i <= line.length; i++) {
      if (i < line.length && line[i] === FILLED) {
        run++;
      } else if (run > 0) {
        if (bi >= clue.length || clue[bi] !== run) return false;
        bi++;
        run = 0;
      }
    }
    return bi === clue.length;
  }

  /** Whether a grid with no unknown cell satisfies every clue. */
  verify(grid: Int8Array): boolean {
    const { W, H } = this;
    for (let y = 0; y < H; y++) {
      if (!this.lineMatches(grid.subarray(y * W, (y + 1) * W), this.rows[y]!)) return false;
    }
    for (let x = 0; x < W; x++) {
      for (let y = 0; y < H; y++) this.lineBuf[y] = grid[y * W + x]!;
      if (!this.lineMatches(this.lineBuf.subarray(0, H), this.cols[x]!)) return false;
    }
    return true;
  }

  /**
   * Line solving to a fixed point on `grid` (changed in place), starting from
   * the dirty lines given. Stops early with 'stuck' when the work budget runs
   * out; the deductions made so far stay valid.
   */
  propagate(grid: Int8Array, dirtyRowsIn: Uint8Array, dirtyColsIn: Uint8Array): Status {
    const { W, H } = this;
    const rowDirty = dirtyRowsIn;
    const colDirty = dirtyColsIn;
    const rowStack: number[] = [];
    const colStack: number[] = [];
    for (let y = 0; y < H; y++) if (rowDirty[y]) rowStack.push(y);
    for (let x = 0; x < W; x++) if (colDirty[x]) colStack.push(x);
    while (rowStack.length > 0 || colStack.length > 0) {
      while (rowStack.length > 0) {
        const y = rowStack.pop()!;
        rowDirty[y] = 0;
        let unknown = 0;
        for (let x = 0; x < W; x++) {
          this.lineBuf[x] = grid[y * W + x]!;
          if (this.lineBuf[x] === UNKNOWN) unknown++;
        }
        if (unknown === 0) {
          if (!this.lineMatches(this.lineBuf.subarray(0, W), this.rows[y]!)) return 'contradiction';
          continue;
        }
        if (this.work >= this.workBudget) {
          this.outOfBudget = true;
          return 'stuck';
        }
        this.work++;
        if (!this.solveLine(this.lineBuf.subarray(0, W), this.rows[y]!, this.lineOut)) return 'contradiction';
        for (let x = 0; x < W; x++) {
          if (this.lineOut[x] !== this.lineBuf[x]) {
            grid[y * W + x] = this.lineOut[x]!;
            if (!colDirty[x]) {
              colDirty[x] = 1;
              colStack.push(x);
            }
          }
        }
      }
      while (colStack.length > 0) {
        const x = colStack.pop()!;
        colDirty[x] = 0;
        let unknown = 0;
        for (let y = 0; y < H; y++) {
          this.lineBuf[y] = grid[y * W + x]!;
          if (this.lineBuf[y] === UNKNOWN) unknown++;
        }
        if (unknown === 0) {
          if (!this.lineMatches(this.lineBuf.subarray(0, H), this.cols[x]!)) return 'contradiction';
          continue;
        }
        if (this.work >= this.workBudget) {
          this.outOfBudget = true;
          return 'stuck';
        }
        this.work++;
        if (!this.solveLine(this.lineBuf.subarray(0, H), this.cols[x]!, this.lineOut)) return 'contradiction';
        for (let y = 0; y < H; y++) {
          if (this.lineOut[y] !== this.lineBuf[y]) {
            grid[y * W + x] = this.lineOut[y]!;
            if (!rowDirty[y]) {
              rowDirty[y] = 1;
              rowStack.push(y);
            }
          }
        }
      }
    }
    for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
    return this.verify(grid) ? 'solved' : 'contradiction';
  }

  private allDirty(): [Uint8Array, Uint8Array] {
    return [new Uint8Array(this.H).fill(1), new Uint8Array(this.W).fill(1)];
  }

  private singleDirty(cell: number): [Uint8Array, Uint8Array] {
    const dr = new Uint8Array(this.H);
    const dc = new Uint8Array(this.W);
    dr[(cell / this.W) | 0] = 1;
    dc[cell % this.W] = 1;
    return [dr, dc];
  }

  /**
   * Probing on `grid` (changed in place): every unknown cell is tried both
   * ways with line solving; a value that contradicts is ruled out, and cells
   * both trials agree on are set. Repeats until a full pass moves nothing.
   */
  probe(grid: Int8Array): Status {
    const { W, H } = this;
    for (;;) {
      let moved = false;
      for (let cell = 0; cell < grid.length; cell++) {
        if (grid[cell] !== UNKNOWN) continue;
        if (this.work >= this.workBudget) {
          this.outOfBudget = true;
          return 'stuck';
        }
        const [dr1, dc1] = this.singleDirty(cell);
        const g1 = grid.slice();
        g1[cell] = FILLED;
        const s1 = this.propagate(g1, dr1, dc1);
        if (s1 === 'solved') {
          grid.set(g1);
          return 'solved';
        }
        const [dr2, dc2] = this.singleDirty(cell);
        const g2 = grid.slice();
        g2[cell] = EMPTY;
        const s2 = this.propagate(g2, dr2, dc2);
        if (s2 === 'solved' && s1 === 'contradiction') {
          grid.set(g2);
          return 'solved';
        }
        if (s1 === 'contradiction' && s2 === 'contradiction') return 'contradiction';
        if (s1 === 'contradiction') {
          grid.set(g2);
          moved = true;
        } else if (s2 === 'contradiction') {
          grid.set(g1);
          moved = true;
        } else {
          let changed = false;
          const dr = new Uint8Array(H);
          const dc = new Uint8Array(W);
          for (let i = 0; i < grid.length; i++) {
            if (grid[i] === UNKNOWN && g1[i] !== UNKNOWN && g1[i] === g2[i]) {
              grid[i] = g1[i]!;
              dr[(i / W) | 0] = 1;
              dc[i % W] = 1;
              changed = true;
            }
          }
          if (changed) {
            moved = true;
            const s = this.propagate(grid, dr, dc);
            if (s !== 'stuck') return s;
          }
        }
        if (this.outOfBudget) return 'stuck';
      }
      if (!moved) return 'stuck';
    }
    return 'stuck';
  }

  /** The unknown cell to branch on: first unknown of the line with the fewest unknowns. */
  branchCell(grid: Int8Array): number {
    const { W, H } = this;
    let best = -1;
    let bestCount = Infinity;
    for (let y = 0; y < H; y++) {
      let n = 0;
      let first = -1;
      for (let x = 0; x < W; x++) {
        if (grid[y * W + x] === UNKNOWN) {
          n++;
          if (first < 0) first = y * W + x;
        }
      }
      if (n > 0 && n < bestCount) {
        bestCount = n;
        best = first;
      }
    }
    for (let x = 0; x < W; x++) {
      let n = 0;
      let first = -1;
      for (let y = 0; y < H; y++) {
        if (grid[y * W + x] === UNKNOWN) {
          n++;
          if (first < 0) first = y * W + x;
        }
      }
      if (n > 0 && n < bestCount) {
        bestCount = n;
        best = first;
      }
    }
    return best;
  }

  /** Depth-first search for one solution; null when none is found in budget. */
  search(grid: Int8Array, depth: number, changedCell: number): Int8Array | null {
    if (this.outOfBudget) return null;
    if (++this.nodes > this.nodeBudget) {
      this.outOfBudget = true;
      return null;
    }
    // The grid is at a fixed point except for the changed cell's lines.
    const [dr, dc] = changedCell < 0 ? this.allDirty() : this.singleDirty(changedCell);
    const status = this.propagate(grid, dr, dc);
    if (status === 'solved') return grid;
    if (status === 'contradiction' || this.outOfBudget) return null;
    if (depth <= this.probeDepth) {
      const ps = this.probe(grid);
      if (ps === 'solved') return grid;
      if (ps === 'contradiction' || this.outOfBudget) return null;
    }
    const cell = this.branchCell(grid);
    if (cell < 0) return null;
    for (const v of [FILLED, EMPTY]) {
      const g = grid.slice();
      g[cell] = v;
      const r = this.search(g, depth + 1, cell);
      if (r) return r;
      if (this.outOfBudget) return null;
    }
    return null;
  }

  /** Solve one puzzle; the returned grid may be partial (unknowns as '.'). */
  solve(): Int8Array {
    const grid = new Int8Array(this.W * this.H);
    const [dr, dc] = this.allDirty();
    const status = this.propagate(grid, dr, dc);
    if (status === 'solved') return grid;
    if (status === 'contradiction') return grid;
    const found = this.search(grid, 0, -1);
    return found ?? grid;
  }
}

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
// One work budget for the whole set, counted in line solves, so the run
// stays well inside the 60 s wall however hard the set is: small and medium
// puzzles get room to finish, the big tier gets a small budget each (it is
// the hardest tier and currently unsolved), and once the global budget is
// spent the rest get a minimal one.
let spent = 0;
const GLOBAL_BUDGET = 220000;
for (const id of readdirSync(I).sort()) {
  const puzzle = parsePuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
  const cells = puzzle.width * puzzle.height;
  const perInstance = cells <= 1000 ? 120000 : cells <= 2500 ? 150000 : 45000;
  const remaining = GLOBAL_BUDGET - spent;
  const workBudget = Math.max(3000, Math.min(perInstance, remaining));
  const solver = new Solver(puzzle, workBudget, 50000, 100);
  const grid = solver.solve();
  spent += solver.work;
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), gridText(puzzle, grid));
}
