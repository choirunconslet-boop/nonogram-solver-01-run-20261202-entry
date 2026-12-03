// Nonogram solver, written for the make.fun nonogram-solver-01 bounty.
//
// Idea, in my own words: keep one grid of unknown / empty / filled cells.
// Again and again, solve every row and column on its own with an exact
// dynamic program: a cell that is filled in every placement of its line
// becomes filled, one that is empty in every placement becomes empty.
// Line solving alone barely moves on the big random puzzles (it settles
// ~2 of 4,026 cells on a 61x66), so the real work is probing: try one
// unknown cell filled, try it empty, each time re-solving only the lines
// the guess can touch (its own row and column, then whatever they move).
// A guess that contradicts rules out that value; when both guesses
// survive, every cell they agree on is forced. Probing alone nearly
// finishes the mid-size puzzles, and what is left falls to depth-first
// branching on one cell at a time, always the first unknown cell of the
// line with the fewest unknowns left.
//
// Determinism matters more than speed here: the grader runs the program
// twice and the two runs must write identical bytes. So the search is
// bounded by counted work (line solves), never by the wall clock, the
// probing order is fixed, and there is no randomness anywhere. When the
// work runs out, the puzzle is answered with its partial grid (unknowns
// written as '.'), which is a validly formatted answer even though it
// earns no points.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const INPUT = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Counted work budget for the whole set, in line solves. One line solve
// costs roughly k * n operations, so this bounds the run well inside the
// 60 s wall while leaving room for a harder final set.
let workLeft = 1000000;
let puzzleWorkLeft = 0;

function parsePuzzle(text) {
  const lines = text.trim().split('\n');
  const [w, h] = lines[0].trim().split(/\s+/).map(Number);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number));
  const rows = lines.slice(1, 1 + h).map(clue);
  const cols = lines.slice(1 + h, 1 + h + w).map(clue);
  return { w, h, rows, cols };
}

// Scratch buffers, allocated once per puzzle and reused by every line
// solve, so the hot loop allocates nothing.
function makeCtx(puz) {
  const nMax = Math.max(puz.w, puz.h);
  let kMax = 0;
  for (const c of puz.rows) kMax = Math.max(kMax, c.length);
  for (const c of puz.cols) kMax = Math.max(kMax, c.length);
  const stride = nMax + 2;
  return {
    stride,
    f: new Uint8Array((kMax + 1) * stride),
    g: new Uint8Array((kMax + 1) * stride),
    bad: new Uint16Array(nMax + 1),
    diff: new Int16Array(nMax + 1),
    line: new Int8Array(nMax),
    forced: new Int8Array(nMax),
    trialA: new Int8Array(puz.w * puz.h),
    trialB: new Int8Array(puz.w * puz.h),
    rowDirty: new Uint8Array(puz.h),
    colDirty: new Uint8Array(puz.w),
    maskR: new Uint8Array(puz.h),
    maskC: new Uint8Array(puz.w),
  };
}

// Exact line solve. cells: Int8Array length n, -1 unknown, 0 empty, 1 filled.
// Writes forced values into ctx.forced and returns it, or null on
// contradiction, or 'out' when the work budget is spent.
function lineForced(n, clues, cells, ctx) {
  if (workLeft <= 0 || puzzleWorkLeft <= 0) return 'out';
  workLeft--;
  puzzleWorkLeft--;
  const k = clues.length;
  const S = ctx.stride;
  const f = ctx.f;
  const g = ctx.g;
  const bad = ctx.bad;
  for (let i = 0; i < n; i++) bad[i + 1] = bad[i] + (cells[i] === 0 ? 1 : 0);
  const fillOk = (s, e) => bad[e] - bad[s] === 0;

  // f[b][i]: the first b blocks fit inside cells[0..i).
  f[0] = 1;
  for (let i = 1; i <= n; i++) f[i] = f[i - 1] && cells[i - 1] !== 1 ? 1 : 0;
  for (let b = 1; b <= k; b++) {
    const base = b * S;
    const prev = (b - 1) * S;
    const len = clues[b - 1];
    f[base] = 0;
    for (let i = 1; i <= n; i++) {
      let ok = 0;
      if (cells[i - 1] !== 1 && f[base + i - 1]) ok = 1;
      if (!ok && i >= len) {
        const s = i - len;
        if (fillOk(s, i)) {
          const before = s === 0 ? b === 1 : cells[s - 1] !== 1 && f[prev + s - 1];
          if (before) ok = 1;
        }
      }
      f[base + i] = ok;
    }
  }
  // g[b][i]: blocks b..k-1 fit inside cells[i..n).
  const gk = k * S;
  g[gk + n] = 1;
  for (let i = n - 1; i >= 0; i--) g[gk + i] = g[gk + i + 1] && cells[i] !== 1 ? 1 : 0;
  for (let b = k - 1; b >= 0; b--) {
    const base = b * S;
    const next = (b + 1) * S;
    const len = clues[b];
    g[base + n] = 0;
    for (let i = n - 1; i >= 0; i--) {
      let ok = 0;
      if (cells[i] !== 1 && g[base + i + 1]) ok = 1;
      if (!ok && i + len <= n && fillOk(i, i + len)) {
        const e = i + len;
        const after = e === n ? b + 1 === k : cells[e] !== 1 && g[next + e + 1];
        if (after) ok = 1;
      }
      g[base + i] = ok;
    }
  }
  if (!f[k * S + n]) return null;

  const out = ctx.forced;
  // canFill for every cell in one O(k*n) pass: for each block b and start
  // s that can occur in some placement, mark [s, s+len) in a difference
  // array, then prefix-sum it.
  const diff = ctx.diff;
  for (let i = 0; i <= n; i++) diff[i] = 0;
  for (let b = 0; b < k; b++) {
    const len = clues[b];
    const next = (b + 1) * S;
    for (let s = 0; s + len <= n; s++) {
      if (!fillOk(s, s + len)) continue;
      const before = s === 0 ? b === 0 : cells[s - 1] !== 1 && f[b * S + s - 1];
      if (!before) continue;
      const e = s + len;
      const after = e === n ? b + 1 === k : cells[e] !== 1 && g[next + e + 1];
      if (!after) continue;
      diff[s]++;
      diff[e]--;
    }
  }
  let cover = 0;
  for (let p = 0; p < n; p++) {
    cover += diff[p];
    let canEmpty = 0;
    if (cells[p] !== 1) {
      for (let b = 0; b <= k; b++) {
        if (f[b * S + p] && g[b * S + p + 1]) { canEmpty = 1; break; }
      }
    }
    const canFill = cover > 0 ? 1 : 0;
    if (canFill && !canEmpty) out[p] = 1;
    else if (canEmpty && !canFill) out[p] = 0;
    else if (!canFill && !canEmpty) return null;
    else out[p] = -1;
  }
  return out;
}

// Propagate line solving to a fixed point. rowMask/colMask seed the dirty
// sets (Uint8Array masks); null means every line starts dirty. Returns
// {status: 0 ok, 1 contradiction, 2 out of work, decided} where decided
// counts the cells this call settled.
function propagate(puz, grid, ctx, rowMask, colMask) {
  const { w, h, rows, cols } = puz;
  const rowDirty = ctx.rowDirty;
  const colDirty = ctx.colDirty;
  if (rowMask) rowDirty.set(rowMask);
  else rowDirty.fill(1);
  if (colMask) colDirty.set(colMask);
  else colDirty.fill(1);
  const line = ctx.line;
  let decided = 0;
  let changed = true;
  while (changed) {
    changed = false;
    for (let y = 0; y < h; y++) {
      if (!rowDirty[y]) continue;
      rowDirty[y] = 0;
      for (let x = 0; x < w; x++) line[x] = grid[y * w + x];
      const forced = lineForced(w, rows[y], line, ctx);
      if (forced === null) return { status: 1, decided };
      if (forced === 'out') return { status: 2, decided };
      for (let x = 0; x < w; x++) {
        if (forced[x] !== -1 && grid[y * w + x] === -1) {
          grid[y * w + x] = forced[x];
          colDirty[x] = 1;
          changed = true;
          decided++;
        }
      }
    }
    for (let x = 0; x < w; x++) {
      if (!colDirty[x]) continue;
      colDirty[x] = 0;
      for (let y = 0; y < h; y++) line[y] = grid[y * w + x];
      const forced = lineForced(h, cols[x], line, ctx);
      if (forced === null) return { status: 1, decided };
      if (forced === 'out') return { status: 2, decided };
      for (let y = 0; y < h; y++) {
        if (forced[y] !== -1 && grid[y * w + x] === -1) {
          grid[y * w + x] = forced[y];
          rowDirty[y] = 1;
          changed = true;
          decided++;
        }
      }
    }
  }
  return { status: 0, decided };
}

function gridSolved(grid) {
  for (let i = 0; i < grid.length; i++) if (grid[i] === -1) return false;
  return true;
}

// One probe trial: copy the grid, set one cell, re-solve only the lines
// the guess can touch (its row and column first, then whatever moves).
// Returns {status, decided} and leaves the trial grid in `into`.
function trial(puz, grid, ctx, cell, value, into) {
  into.set(grid);
  into[cell] = value;
  const y = (cell / puz.w) | 0;
  const x = cell % puz.w;
  const { maskR, maskC } = ctx;
  maskR.fill(0);
  maskC.fill(0);
  maskR[y] = 1;
  maskC[x] = 1;
  return propagate(puz, into, ctx, maskR, maskC);
}

// Probing: line solving, then every unknown cell tried filled and empty.
// A value that contradicts is ruled out (the other trial's whole grid is
// adopted, cascades included); when both survive, the cells they agree on
// are forced. Passes repeat until a full pass moves nothing, a pass
// barely moves (probing is powerless on this puzzle), or the work runs
// out. Returns 0 ok/stuck, 1 contradiction, 2 out of work, 3 solved.
function probe(puz, grid, ctx) {
  let r = propagate(puz, grid, ctx);
  if (r.status !== 0) return r.status === 1 ? 1 : 2;
  if (gridSolved(grid)) return 3;
  const { trialA, trialB } = ctx;
  for (;;) {
    let moved = 0;
    for (let cell = 0; cell < grid.length; cell++) {
      if (grid[cell] !== -1) continue;
      const a = trial(puz, grid, ctx, cell, 1, trialA);
      if (a.status === 2) return 2;
      if (a.status === 0 && gridSolved(trialA)) { grid.set(trialA); return 3; }
      const b = trial(puz, grid, ctx, cell, 0, trialB);
      if (b.status === 2) return 2;
      if (b.status === 0 && gridSolved(trialB)) { grid.set(trialB); return 3; }
      if (a.status === 1 && b.status === 1) return 1;
      if (a.status === 1) {
        // Filled contradicts: the empty trial's grid is the truth so far.
        grid.set(trialB);
        moved += 1 + b.decided;
        continue;
      }
      if (b.status === 1) {
        grid.set(trialA);
        moved += 1 + a.decided;
        continue;
      }
      // Both survive: force every cell the two trials agree on. The
      // scan is skipped when neither trial settled anything new.
      if (a.decided === 0 && b.decided === 0) continue;
      const { maskR, maskC } = ctx;
      maskR.fill(0);
      maskC.fill(0);
      for (let i = 0; i < grid.length; i++) {
        if (grid[i] === -1 && trialA[i] !== -1 && trialA[i] === trialB[i]) {
          grid[i] = trialA[i];
          moved++;
          maskR[(i / puz.w) | 0] = 1;
          maskC[i % puz.w] = 1;
        }
      }
      if (moved > 0) {
        // Re-solve only the lines the agreed cells touched.
        const rr = propagate(puz, grid, ctx, maskR, maskC);
        if (rr.status !== 0) return rr.status === 1 ? 1 : 2;
        moved += rr.decided;
        if (gridSolved(grid)) return 3;
      }
    }
    // A pass that settles almost nothing means probing cannot crack this
    // puzzle; stop burning work on it.
    if (moved === 0) return 0;
    const minMove = Math.max(4, (grid.length / 1000) | 0);
    if (moved < minMove) return 0;
  }
}

// The unknown cell to branch on: the first unknown cell of the line with
// the fewest unknown cells.
function branchCell(puz, grid) {
  const { w, h } = puz;
  let best = -1;
  let bestCount = Infinity;
  for (let y = 0; y < h; y++) {
    let n = 0;
    let first = -1;
    for (let x = 0; x < w; x++) {
      if (grid[y * w + x] === -1) {
        n++;
        if (first < 0) first = y * w + x;
      }
    }
    if (n > 0 && n < bestCount) {
      bestCount = n;
      best = first;
      if (n === 1) return best;
    }
  }
  for (let x = 0; x < w; x++) {
    let n = 0;
    let first = -1;
    for (let y = 0; y < h; y++) {
      if (grid[y * w + x] === -1) {
        n++;
        if (first < 0) first = y * w + x;
      }
    }
    if (n > 0 && n < bestCount) {
      bestCount = n;
      best = first;
      if (n === 1) return best;
    }
  }
  return best;
}

const MAX_DEPTH = 2000;

function search(puz, grid, ctx, depth) {
  const r = propagate(puz, grid, ctx);
  if (r.status !== 0) return false;
  if (gridSolved(grid)) return true;
  if (depth >= MAX_DEPTH) return false;
  const cell = branchCell(puz, grid);
  if (cell < 0) return true;
  const saved = Int8Array.from(grid);
  for (const v of [1, 0]) {
    grid.set(saved);
    grid[cell] = v;
    if (search(puz, grid, ctx, depth + 1)) return true;
    if (workLeft <= 0 || puzzleWorkLeft <= 0) {
      grid.set(saved);
      return false;
    }
  }
  grid.set(saved);
  return false;
}

function solveOne(puz) {
  const ctx = makeCtx(puz);
  const grid = new Int8Array(puz.w * puz.h).fill(-1);
  const pr = probe(puz, grid, ctx);
  if (pr !== 3) {
    // Second-thought guard, added after the first local grade: when
    // probing leaves most cells unknown, it has shown this puzzle is in
    // the probe-powerless regime, and blind depth-first search will not
    // finish it either — it just burns the set's work. Cap the search
    // so one hard puzzle cannot eat the budget the other puzzles need.
    // (On the practice set this cuts the four 60-70 puzzles from ~229k
    // wasted line solves each to 15k, with no solved puzzle affected:
    // every puzzle probing nearly finishes keeps its full share.)
    let unknown = 0;
    for (let i = 0; i < grid.length; i++) if (grid[i] === -1) unknown++;
    if (unknown * 2 > grid.length) puzzleWorkLeft = Math.min(puzzleWorkLeft, 15000);
    search(puz, grid, ctx, 0);
  }
  return grid;
}

const ids = readdirSync(INPUT).sort();
// Smallest puzzles first: they are cheap, and each keeps a fair share of
// the work budget for the big ones that follow.
const jobs = ids.map((id) => {
  const puz = parsePuzzle(readFileSync(join(INPUT, id, 'puzzle.txt'), 'utf8'));
  return { id, puz };
});
jobs.sort((a, b) => a.puz.w * a.puz.h - b.puz.w * b.puz.h);

for (let i = 0; i < jobs.length; i++) {
  const { id, puz } = jobs[i];
  // Equal share of what is left: an easy puzzle banks work for a hard one,
  // and no single puzzle can starve the rest.
  const remaining = jobs.length - i;
  puzzleWorkLeft = Math.max(1000, Math.floor(workLeft / remaining));
  const grid = solveOne(puz);
  const out = [];
  for (let y = 0; y < puz.h; y++) {
    let row = '';
    for (let x = 0; x < puz.w; x++) row += grid[y * puz.w + x] === 1 ? '#' : '.';
    out.push(row);
  }
  mkdirSync(join(OUTPUT, id), { recursive: true });
  writeFileSync(join(OUTPUT, id, 'solution.txt'), out.join('\n') + '\n');
}
