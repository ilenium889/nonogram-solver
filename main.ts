// Nonogram solver for make.fun nonogram-solver-01-run-20261202.
// Original implementation: exact DP line solving to a fixed point, probing
// (each unknown cell tried both ways, contradictions and common deductions
// learned), then depth-first search branching on whole line placements (the
// line with the fewest consistent placements), with a work-count budget
// (line solves) so two runs on the same set write identical bytes. No clock
// is read. Reads /input/<id>/puzzle.txt, writes /output/<id>/solution.txt.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNK = 0;
const FIL = 1;
const EMP = 2;

const INPUT = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Work budget: counted in line solves + placements enumerated. The whole set
// shares one pool; each instance draws from it in proportion to its size and
// unused budget rolls forward. Pure work counts keep runs deterministic.
// The pool is sized so the whole run stays well inside the 60 s wall.
let workPool = 400000;
let workUsed = 0;

function parsePuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].split(' ').map(Number);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(' ').map(Number));
  return {
    width,
    height,
    rows: lines.slice(1, 1 + height).map(clue),
    cols: lines.slice(1 + height, 1 + height + width).map(clue),
  };
}

// ---- exact line solving by forward/backward DP ---------------------------
// cells: Int8Array length L of UNK/FIL/EMP; clue: array of block lengths.
// out: Int8Array length L, filled with the cells every consistent placement
// agrees on (UNK where placements disagree). Returns false on contradiction.
function solveLine(cells, clue, out) {
  const L = cells.length;
  const k = clue.length;
  workUsed++;
  // Prefix counts so "no FILLED / no EMPTY in [a, b)" is O(1).
  const preF = new Int32Array(L + 1);
  const preE = new Int32Array(L + 1);
  for (let i = 0; i < L; i++) {
    preF[i + 1] = preF[i] + (cells[i] === FIL ? 1 : 0);
    preE[i + 1] = preE[i] + (cells[i] === EMP ? 1 : 0);
  }
  const noF = (a, b) => preF[b] - preF[a] === 0;
  const noE = (a, b) => preE[b] - preE[a] === 0;
  // fwd[j * (L + 1) + i]: blocks 0..j-1 fit inside cells [0, i).
  const W1 = L + 1;
  const fwd = new Uint8Array((k + 1) * W1);
  for (let i = 0; i <= L; i++) fwd[i] = noF(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const base = j * W1;
    const prev = (j - 1) * W1;
    for (let i = 1; i <= L; i++) {
      let ok = 0;
      if (cells[i - 1] !== FIL && fwd[base + i - 1]) ok = 1;
      const s = i - len;
      if (!ok && s >= 0 && noE(s, i)) {
        if (j === 1) ok = fwd[s] ? 1 : 0;
        else if (s >= 1 && cells[s - 1] !== FIL && fwd[prev + s - 1]) ok = 1;
      }
      fwd[base + i] = ok;
    }
  }
  if (!fwd[k * W1 + L]) return false;
  // bwd[j * (L + 2) + i]: blocks j..k-1 fit inside cells [i, L).
  const W2 = L + 2;
  const bwd = new Uint8Array((k + 1) * W2);
  for (let i = 0; i <= L; i++) bwd[k * W2 + i] = noF(i, L) ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    const base = j * W2;
    const next = (j + 1) * W2;
    for (let i = L - 1; i >= 0; i--) {
      let ok = 0;
      if (cells[i] !== FIL && bwd[base + i + 1]) ok = 1;
      const e = i + len;
      if (!ok && e <= L && noE(i, e)) {
        if (j === k - 1) ok = bwd[k * W2 + e] ? 1 : 0;
        else if (e < L && cells[e] !== FIL && bwd[next + e + 1]) ok = 1;
      }
      bwd[base + i] = ok;
    }
  }
  const canEmpty = new Uint8Array(L);
  for (let c = 0; c < L; c++) {
    if (cells[c] === FIL) continue;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * W1 + c] && bwd[j * W2 + c + 1]) { canEmpty[c] = 1; break; }
    }
  }
  const canFill = new Uint8Array(L);
  for (let j = 0; j < k; j++) {
    const len = clue[j];
    for (let s = 0; s + len <= L; s++) {
      if (!noE(s, s + len)) continue;
      const left = j === 0
        ? (fwd[s] ? 1 : 0)
        : (s >= 1 && cells[s - 1] !== FIL && fwd[j * W1 + s - 1] ? 1 : 0);
      if (!left) continue;
      const e = s + len;
      const right = j === k - 1
        ? (bwd[k * W2 + e] ? 1 : 0)
        : (e < L && cells[e] !== FIL && bwd[(j + 1) * W2 + e + 1] ? 1 : 0);
      if (!right) continue;
      for (let c = s; c < e; c++) canFill[c] = 1;
    }
  }
  for (let c = 0; c < L; c++) {
    if (cells[c] !== UNK) { out[c] = cells[c]; continue; }
    const f = canFill[c] === 1;
    const e = canEmpty[c] === 1;
    if (!f && !e) return false;
    out[c] = f && e ? UNK : f ? FIL : EMP;
  }
  return true;
}

// ---- placement enumeration for one line ----------------------------------
// Returns { list: Int8Array[] (each a full FIL/EMP line), capped: boolean }.
// Stops after `cap` placements; capped means more exist.
function enumPlacements(cells, clue, cap) {
  const L = cells.length;
  const k = clue.length;
  const list = [];
  const cur = new Int8Array(L).fill(EMP);
  let done = false;
  const rec = (j, pos) => {
    if (done) return;
    if (j === k) {
      for (let c = pos; c < L; c++) if (cells[c] === FIL) return;
      workUsed++;
      list.push(cur.slice());
      if (list.length >= cap) done = true;
      return;
    }
    const len = clue[j];
    let minTail = 0;
    for (let t = j + 1; t < k; t++) minTail += clue[t] + 1;
    const last = L - len - minTail;
    for (let s = pos; s <= last; s++) {
      if (done) return;
      let ok = true;
      for (let c = pos; c < s; c++) if (cells[c] === FIL) { ok = false; break; }
      if (!ok) break;
      for (let c = s; c < s + len; c++) if (cells[c] === EMP) { ok = false; break; }
      if (!ok) continue;
      if (j < k - 1 && cells[s + len] === FIL) continue;
      for (let c = s; c < s + len; c++) cur[c] = FIL;
      rec(j + 1, s + len + 1);
      for (let c = s; c < s + len; c++) cur[c] = EMP;
    }
  };
  rec(0, 0);
  return { list, capped: done };
}

// ---- puzzle solver --------------------------------------------------------
function solvePuzzle(puzzle, budget) {
  const { width: W, height: H, rows, cols } = puzzle;
  const N = W * H;
  const startWork = workUsed;
  const rowBuf = new Int8Array(Math.max(W, H));
  const rowOut = new Int8Array(Math.max(W, H));
  const colBuf = new Int8Array(Math.max(W, H));
  const colOut = new Int8Array(Math.max(W, H));
  const overBudget = () => workUsed - startWork > budget;

  function lineClueOf(line) {
    const out = [];
    let run = 0;
    for (let i = 0; i < line.length; i++) {
      if (line[i] === FIL) run++;
      else if (run > 0) { out.push(run); run = 0; }
    }
    if (run > 0) out.push(run);
    return out;
  }
  function sameClue(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }
  // A full grid is solved only if every line matches its clue.
  function verifyFull(grid) {
    for (let y = 0; y < H; y++) {
      if (!sameClue(lineClueOf(grid.subarray(y * W, (y + 1) * W)), rows[y])) return false;
    }
    const col = new Int8Array(H);
    for (let x = 0; x < W; x++) {
      for (let y = 0; y < H; y++) col[y] = grid[y * W + x];
      if (!sameClue(lineClueOf(col), cols[x])) return false;
    }
    return true;
  }

  // Propagate line solving to a fixed point. Returns 'solved' | 'stuck' |
  // 'contradiction' | 'timeout'.
  function propagate(grid, rowDirty, colDirty) {
    for (;;) {
      let moved = false;
      for (let y = 0; y < H; y++) {
        if (!rowDirty[y]) continue;
        rowDirty[y] = 0;
        let unk = 0;
        for (let x = 0; x < W; x++) {
          rowBuf[x] = grid[y * W + x];
          if (rowBuf[x] === UNK) unk++;
        }
        if (unk === 0) continue;
        if (overBudget()) return 'timeout';
        if (!solveLine(rowBuf.subarray(0, W), rows[y], rowOut)) return 'contradiction';
        for (let x = 0; x < W; x++) {
          if (rowOut[x] !== rowBuf[x]) {
            grid[y * W + x] = rowOut[x];
            colDirty[x] = 1;
            moved = true;
          }
        }
      }
      for (let x = 0; x < W; x++) {
        if (!colDirty[x]) continue;
        colDirty[x] = 0;
        let unk = 0;
        for (let y = 0; y < H; y++) {
          colBuf[y] = grid[y * W + x];
          if (colBuf[y] === UNK) unk++;
        }
        if (unk === 0) continue;
        if (overBudget()) return 'timeout';
        if (!solveLine(colBuf.subarray(0, H), cols[x], colOut)) return 'contradiction';
        for (let y = 0; y < H; y++) {
          if (colOut[y] !== colBuf[y]) {
            grid[y * W + x] = colOut[y];
            rowDirty[y] = 1;
            moved = true;
          }
        }
      }
      if (!moved) break;
    }
    for (let i = 0; i < N; i++) if (grid[i] === UNK) return 'stuck';
    return verifyFull(grid) ? 'solved' : 'contradiction';
  }

  // Probing on `grid` (changed in place): every unknown cell tried both
  // ways with propagation; a contradicting value is ruled out, and cells
  // both trials agree on are set. Repeats until a full pass moves nothing.
  function probe(grid) {
    for (;;) {
      let moved = false;
      for (let cell = 0; cell < N; cell++) {
        if (grid[cell] !== UNK) continue;
        if (overBudget()) return 'timeout';
        const y = (cell / W) | 0;
        const x = cell % W;
        const trial = (value) => {
          const g = grid.slice();
          g[cell] = value;
          const rd = new Uint8Array(H);
          const cd = new Uint8Array(W);
          rd[y] = 1;
          cd[x] = 1;
          return { grid: g, status: propagate(g, rd, cd) };
        };
        const a = trial(FIL);
        if (a.status === 'solved') { grid.set(a.grid); return 'solved'; }
        if (a.status === 'timeout') return 'timeout';
        const b = trial(EMP);
        if (b.status === 'solved') { grid.set(b.grid); return 'solved'; }
        if (b.status === 'timeout') return 'timeout';
        if (a.status === 'contradiction' && b.status === 'contradiction') return 'contradiction';
        if (a.status === 'contradiction') { grid.set(b.grid); moved = true; continue; }
        if (b.status === 'contradiction') { grid.set(a.grid); moved = true; continue; }
        // Both trials stuck: keep what they agree on.
        const rd = new Uint8Array(H);
        const cd = new Uint8Array(W);
        let changed = false;
        for (let i = 0; i < N; i++) {
          if (grid[i] === UNK && a.grid[i] !== UNK && a.grid[i] === b.grid[i]) {
            grid[i] = a.grid[i];
            rd[(i / W) | 0] = 1;
            cd[i % W] = 1;
            changed = true;
          }
        }
        if (changed) {
          moved = true;
          const s = propagate(grid, rd, cd);
          if (s === 'solved') return 'solved';
          if (s === 'contradiction') return 'contradiction';
          if (s === 'timeout') return 'timeout';
        }
      }
      if (!moved) return 'stuck';
    }
  }

  // The branch line: the row/column with the fewest consistent placements
  // (more than one). Null when every line has more than PLACEMENT_CAP.
  const PLACEMENT_CAP = 64;
  function chooseLine(grid) {
    let best = null;
    let bestCount = Infinity;
    const tryLine = (isRow, idx, cells, clue) => {
      const { list, capped } = enumPlacements(cells, clue, PLACEMENT_CAP);
      if (capped || list.length <= 1) return;
      if (list.length < bestCount) {
        bestCount = list.length;
        best = { isRow, idx, list };
      }
    };
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) rowBuf[x] = grid[y * W + x];
      tryLine(true, y, rowBuf.subarray(0, W), rows[y]);
      if (bestCount <= 2) return best;
    }
    for (let x = 0; x < W; x++) {
      for (let y = 0; y < H; y++) colBuf[y] = grid[y * W + x];
      tryLine(false, x, colBuf.subarray(0, H), cols[x]);
      if (bestCount <= 2) return best;
    }
    return best;
  }

  // First unknown cell of the line with the fewest unknowns (cell fallback).
  function branchCell(grid) {
    let best = -1;
    let bestCount = Infinity;
    for (let y = 0; y < H; y++) {
      let n = 0;
      let first = -1;
      for (let x = 0; x < W; x++) if (grid[y * W + x] === UNK) { n++; if (first < 0) first = y * W + x; }
      if (n > 0 && n < bestCount) { bestCount = n; best = first; }
    }
    for (let x = 0; x < W; x++) {
      let n = 0;
      let first = -1;
      for (let y = 0; y < H; y++) if (grid[y * W + x] === UNK) { n++; if (first < 0) first = y * W + x; }
      if (n > 0 && n < bestCount) { bestCount = n; best = first; }
    }
    return best;
  }

  // Probing collapses the small/medium tiers (40-50 a side) but decides
  // ~1 cell on the big tier (60-70 a side) at ~40k work a pass, so it runs
  // only on puzzles up to 2500 cells.
  const doProbe = N <= 2500;
  let timedOut = false;
  const verbose = !!process.env.MAKEFUN_VERBOSE;
  const countUnk = (g) => { let n = 0; for (let i = 0; i < N; i++) if (g[i] === UNK) n++; return n; };
  function dfs(grid, depth) {
    const rowDirty = new Uint8Array(H).fill(1);
    const colDirty = new Uint8Array(W).fill(1);
    let status = propagate(grid, rowDirty, colDirty);
    if (depth === 0 && verbose) console.error(`  root propagate: ${status} unk=${countUnk(grid)} work=${workUsed - startWork}`);
    if (status === 'solved') return grid;
    if (status === 'contradiction') return null;
    if (status === 'timeout') { timedOut = true; return null; }
    if (doProbe) {
      status = probe(grid);
      if (depth === 0 && verbose) console.error(`  root probe: ${status} unk=${countUnk(grid)} work=${workUsed - startWork}`);
      if (status === 'solved') return grid;
      if (status === 'contradiction') return null;
      if (status === 'timeout') { timedOut = true; return null; }
    }
    if (overBudget()) { timedOut = true; return null; }
    const branch = chooseLine(grid);
    if (verbose && depth <= 1) console.error(`  depth ${depth}: branch ${branch ? (branch.isRow ? 'row' : 'col') + ' ' + branch.idx + ' x' + branch.list.length : 'cell'} unk=${countUnk(grid)} work=${workUsed - startWork}`);
    if (branch) {
      for (const placement of branch.list) {
        const g = grid.slice();
        if (branch.isRow) {
          for (let x = 0; x < W; x++) g[branch.idx * W + x] = placement[x];
        } else {
          for (let y = 0; y < H; y++) g[y * W + branch.idx] = placement[y];
        }
        const r = dfs(g, depth + 1);
        if (r) return r;
        if (timedOut) return null;
      }
      return null;
    }
    const cell = branchCell(grid);
    for (const v of [FIL, EMP]) {
      const g = grid.slice();
      g[cell] = v;
      const r = dfs(g, depth + 1);
      if (r) return r;
      if (timedOut) return null;
    }
    return null;
  }

  const grid = new Int8Array(N);
  const solved = dfs(grid, 0);
  return { grid: solved ?? grid, solved: solved !== null, timedOut };
}

function gridText(puzzle, grid) {
  const { width: W, height: H } = puzzle;
  const lines = [];
  for (let y = 0; y < H; y++) {
    let s = '';
    for (let x = 0; x < W; x++) s += grid[y * W + x] === FIL ? '#' : '.';
    lines.push(s);
  }
  return lines.join('\n') + '\n';
}

// ---- driver: one run over the whole set -----------------------------------
const ids = readdirSync(INPUT).sort();
const sizes = ids.map((id) => {
  const p = parsePuzzle(readFileSync(join(INPUT, id, 'puzzle.txt'), 'utf8'));
  return p.width * p.height;
});
for (let i = 0; i < ids.length; i++) {
  const id = ids[i];
  const puzzle = parsePuzzle(readFileSync(join(INPUT, id, 'puzzle.txt'), 'utf8'));
  // Budget for this instance. Probing (the small/medium tiers' workhorse)
  // costs roughly 60 line solves a cell, so the probe tier gets 60 x cells
  // (capped); the big tier cannot probe usefully, so it gets a small cap and
  // must not eat the pool.
  const cells = sizes[i];
  const budget = cells <= 2500
    ? Math.min(Math.max(60000, 60 * cells), 200000, workPool - workUsed)
    : Math.min(20000, workPool - workUsed);
  const { grid, solved, timedOut } = solvePuzzle(puzzle, budget);
  mkdirSync(join(OUTPUT, id), { recursive: true });
  writeFileSync(join(OUTPUT, id, 'solution.txt'), gridText(puzzle, grid));
  if (process.env.MAKEFUN_VERBOSE) {
    console.error(`${id} ${puzzle.width}x${puzzle.height} solved=${solved} timedOut=${timedOut} work=${workUsed}`);
  }
}
