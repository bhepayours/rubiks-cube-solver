// Rubik's Cube solver — a two-phase solver written from scratch for the
// make.fun "Build the best Rubik's Cube solver" bounty.
//
// The idea (Kociemba's two-phase method, re-derived here in my own code):
//   Phase 1 drives the cube into the subgroup G1 where every corner and
//   edge is oriented and the four middle-slice edges sit in the middle
//   slice. Phase 2 finishes the cube using only moves that keep it inside
//   G1 (quarter turns of U and D, half turns of R, L, F, B).
//   Both phases are depth-first searches (IDA*) guided by pruning tables
//   that are built at start-up by breadth-first search over small
//   coordinate projections of the cube. All budgets are counted in search
//   nodes, never in wall-clock time, so two runs always agree byte for byte.
//
// Input:  /input/<id>/cube.txt — 54 facelet letters, faces U R F D L B.
// Output: /output/<id>/solution.txt — moves separated by spaces, half-turn
//         metric (U, U2 and U' each count as one move).

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// ---------------------------------------------------------------------------
// Cube model: cubie form (corner/edge permutation + orientation).
// ---------------------------------------------------------------------------

const FACE_LETTERS = 'URFDLB';

// Facelet indices (0-based) of each corner position, in the order the
// position's own colour string lists them. Faces are laid out U, R, F, D,
// L, B with nine facelets each, read row by row from outside the cube.
const CORNER_SPOTS = [
  [8, 9, 20], // URF
  [6, 18, 38], // UFL
  [0, 36, 47], // ULB
  [2, 45, 11], // UBR
  [29, 26, 15], // DFR
  [27, 44, 24], // DLF
  [33, 53, 42], // DBL
  [35, 17, 51], // DRB
];
const EDGE_SPOTS = [
  [5, 10], // UR
  [7, 19], // UF
  [3, 37], // UL
  [1, 46], // UB
  [32, 16], // DR
  [28, 25], // DF
  [30, 43], // DL
  [34, 52], // DB
  [23, 12], // FR
  [21, 41], // FL
  [50, 39], // BL
  [48, 14], // BR
];
const CORNER_NAMES = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_NAMES = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// The six quarter turns, as cubie data. For each move the arrays say, for
// every destination slot, which source slot the cubie there came from, and
// how much its orientation changed. (This is the definition of the moves
// themselves, as the competition's cube spec states them.)
const QUARTER_TURNS = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

// Compose two moves: first `a`, then `b`. A cubie landing on slot `to`
// after `b` came from slot b.cp[to] before `b`, and before `a` it sat at
// a.cp[b.cp[to]]; orientations add the same way.
function composeMoves(a, b) {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let to = 0; to < 8; to++) {
    cp[to] = a.cp[b.cp[to]];
    co[to] = (a.co[b.cp[to]] + b.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    ep[to] = a.ep[b.ep[to]];
    eo[to] = (a.eo[b.ep[to]] + b.eo[to]) % 2;
  }
  return { cp, co, ep, eo };
}

// All 18 moves: face * 3 + power, power 0 a quarter turn, 1 a half turn,
// 2 a counter-clockwise quarter turn.
const MOVES = [];
for (let face = 0; face < 6; face++) {
  let acc = QUARTER_TURNS[face];
  MOVES.push(acc);
  acc = composeMoves(acc, QUARTER_TURNS[face]);
  MOVES.push(acc);
  acc = composeMoves(acc, QUARTER_TURNS[face]);
  MOVES.push(acc);
}
const MOVE_NAMES = [];
for (let m = 0; m < 18; m++) {
  MOVE_NAMES.push(FACE_LETTERS[(m / 3) | 0] + ['', '2', "'"][m % 3]);
}
// The ten moves phase 2 may use: U and D in any power, half turns of the
// other four faces.
const PHASE2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

// ---------------------------------------------------------------------------
// Small combinatorics helpers.
// ---------------------------------------------------------------------------

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const BINOM = [];
for (let n = 0; n <= 12; n++) {
  BINOM.push(new Array(13).fill(0));
  for (let k = 0; k <= 12; k++) {
    if (k === 0 || k === n) BINOM[n][k] = 1;
    else if (k > 0 && k < n) BINOM[n][k] = BINOM[n - 1][k - 1] + BINOM[n - 1][k];
  }
}
const choose = (n, k) => (n < 0 || k < 0 || k > n ? 0 : BINOM[n][k]);

// Lehmer code of a permutation of 0..n-1.
function permIndex(p) {
  const n = p.length;
  let idx = 0;
  for (let i = 0; i < n - 1; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) smaller++;
    idx = idx * (n - i) + smaller;
  }
  return idx;
}

// Inverse of permIndex: writes the permutation into `out`.
function permFromIndex(idx, n, out) {
  const rest = [];
  for (let i = 0; i < n; i++) rest.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const d = (idx / f) | 0;
    idx -= d * f;
    out[i] = rest.splice(d, 1)[0];
  }
}

// ---------------------------------------------------------------------------
// Reading a facelet string into cubie form.
// ---------------------------------------------------------------------------

function parseCube(text) {
  const s = text.trim();
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  for (let f = 0; f < 6; f++) if (s[9 * f + 4] !== FACE_LETTERS[f]) return null;
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  const seenC = new Set();
  const seenE = new Set();
  for (let i = 0; i < 8; i++) {
    const spots = CORNER_SPOTS[i];
    // The orientation is where the U/D coloured facelet sits.
    let ori = 0;
    while (ori < 3 && s[spots[ori]] !== 'U' && s[spots[ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const c0 = s[spots[ori]];
    const c1 = s[spots[(ori + 1) % 3]];
    const c2 = s[spots[(ori + 2) % 3]];
    const j = CORNER_NAMES.findIndex((name) => name[0] === c0 && name[1] === c1 && name[2] === c2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j;
    co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const spots = EDGE_SPOTS[i];
    const a = s[spots[0]];
    const b = s[spots[1]];
    let j = EDGE_NAMES.findIndex((name) => name[0] === a && name[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_NAMES.findIndex((name) => name[0] === b && name[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j;
    eo[i] = o;
  }
  return { cp, co, ep, eo };
}

// The reverse direction, used only by my own tests: cubie form back to a
// 54-letter facelet string.
function toFacelets(cube) {
  const out = new Array(54);
  for (let f = 0; f < 6; f++) out[9 * f + 4] = FACE_LETTERS[f];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) {
      out[CORNER_SPOTS[i][(n + cube.co[i]) % 3]] = CORNER_NAMES[cube.cp[i]][n];
    }
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) {
      out[EDGE_SPOTS[i][(n + cube.eo[i]) % 2]] = EDGE_NAMES[cube.ep[i]][n];
    }
  }
  return out.join('');
}

// ---------------------------------------------------------------------------
// Coordinates: small numbers that summarise a cube for the search.
// ---------------------------------------------------------------------------

const TWIST_N = 2187; // 3^7 corner orientations
const FLIP_N = 2048; // 2^11 edge orientations
const SLICE_N = 495; // ways to choose 4 of 12 slots for the middle edges
const CORNER_N = 40320; // 8! corner permutations
const EDGEUD_N = 40320; // 8! permutations of the U/D edges
const SLICEPERM_N = 24; // 4! permutations of the middle edges

function twistOf(co) {
  let idx = 0;
  for (let i = 6; i >= 0; i--) idx = idx * 3 + co[i];
  return idx;
}
function flipOf(eo) {
  let idx = 0;
  for (let i = 10; i >= 0; i--) idx = idx * 2 + eo[i];
  return idx;
}
// Which four of the twelve edge slots hold a middle-slice edge (8..11).
function sliceOf(ep) {
  const slots = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) slots.push(i);
  return choose(slots[0], 1) + choose(slots[1], 2) + choose(slots[2], 3) + choose(slots[3], 4);
}
function sliceSlots(idx) {
  const slots = [];
  for (let k = 4; k >= 1; k--) {
    let p = k - 1;
    while (choose(p + 1, k) <= idx) p++;
    slots.unshift(p);
    idx -= choose(p, k);
  }
  return slots;
}

// ---------------------------------------------------------------------------
// Move tables: how each coordinate changes under each of the 18 moves.
// Built once at start-up by decoding a coordinate, applying a move to the
// underlying cubies, and encoding the result again.
// ---------------------------------------------------------------------------

function buildMoveTables() {
  const twistMove = new Uint16Array(TWIST_N * 18);
  const flipMove = new Uint16Array(FLIP_N * 18);
  const sliceMove = new Uint16Array(SLICE_N * 18);
  const cornerMove = new Uint16Array(CORNER_N * 18);
  const edgeMove = new Uint16Array(EDGEUD_N * 18);
  const slicePermMove = new Uint16Array(SLICEPERM_N * 18);

  const co = new Array(8);
  const eo = new Array(12);
  const cp = new Array(8);
  const ep = new Array(12);
  const tmp = new Array(8);

  for (let t = 0; t < TWIST_N; t++) {
    let v = t;
    let sum = 0;
    for (let i = 0; i < 7; i++) {
      co[i] = v % 3;
      v = (v / 3) | 0;
      sum += co[i];
    }
    co[7] = (3 - (sum % 3)) % 3;
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      let idx = 0;
      for (let i = 6; i >= 0; i--) idx = idx * 3 + ((co[mv.cp[i]] + mv.co[i]) % 3);
      twistMove[t * 18 + m] = idx;
    }
  }

  for (let f = 0; f < FLIP_N; f++) {
    let v = f;
    let sum = 0;
    for (let i = 0; i < 11; i++) {
      eo[i] = v % 2;
      v = (v / 2) | 0;
      sum += eo[i];
    }
    eo[11] = sum % 2;
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      let idx = 0;
      for (let i = 10; i >= 0; i--) idx = idx * 2 + (eo[mv.ep[i]] ^ mv.eo[i]);
      flipMove[f * 18 + m] = idx;
    }
  }

  for (let s = 0; s < SLICE_N; s++) {
    const slots = sliceSlots(s);
    const inSlice = new Array(12).fill(false);
    for (const p of slots) inSlice[p] = true;
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      const after = [];
      for (let i = 0; i < 12; i++) if (inSlice[mv.ep[i]]) after.push(i);
      sliceMove[s * 18 + m] =
        choose(after[0], 1) + choose(after[1], 2) + choose(after[2], 3) + choose(after[3], 4);
    }
  }

  for (let c = 0; c < CORNER_N; c++) {
    permFromIndex(c, 8, cp);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      for (let i = 0; i < 8; i++) tmp[i] = cp[mv.cp[i]];
      cornerMove[c * 18 + m] = permIndex(tmp);
    }
  }

  // The U/D-edge and middle-edge tables only make sense for phase-2 moves,
  // which never move an edge between the two groups; other entries stay 0.
  const ep8 = new Array(8);
  const sp4 = new Array(4);
  for (let e = 0; e < EDGEUD_N; e++) {
    permFromIndex(e, 8, tmp);
    for (const m of PHASE2_MOVES) {
      const mv = MOVES[m];
      for (let i = 0; i < 8; i++) ep8[i] = tmp[mv.ep[i]];
      edgeMove[e * 18 + m] = permIndex(ep8);
    }
  }
  for (let s = 0; s < SLICEPERM_N; s++) {
    permFromIndex(s, 4, tmp);
    for (const m of PHASE2_MOVES) {
      const mv = MOVES[m];
      for (let i = 0; i < 4; i++) sp4[i] = tmp[mv.ep[8 + i] - 8];
      slicePermMove[s * 18 + m] = permIndex(sp4);
    }
  }

  return { twistMove, flipMove, sliceMove, cornerMove, edgeMove, slicePermMove };
}

// ---------------------------------------------------------------------------
// Pruning tables: breadth-first distances over pairs of coordinates.
// A table entry is a lower bound on the moves still needed, so the search
// may safely cut a branch as soon as depth + bound passes the depth limit.
// ---------------------------------------------------------------------------

function bfsPrune(moveA, moveB, nA, nB, moves, origin = 0) {
  const total = nA * nB;
  const dist = new Uint8Array(total).fill(255);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;
  dist[origin] = 0;
  queue[tail++] = origin;
  while (head < tail) {
    const state = queue[head++];
    const depth = dist[state] + 1;
    const a = (state / nB) | 0;
    const b = state % nB;
    const baseA = a * 18;
    const baseB = b * 18;
    for (const m of moves) {
      const next = moveA[baseA + m] * nB + moveB[baseB + m];
      if (dist[next] === 255) {
        dist[next] = depth;
        queue[tail++] = next;
      }
    }
  }
  return dist;
}

const ALL_MOVES = [];
for (let m = 0; m < 18; m++) ALL_MOVES.push(m);

function buildPruningTables(t) {
  // The solved cube holds its middle-slice edges in slots 8..11, whose
  // combination index is 494, not 0 — so phase-1 distances are measured
  // from there, and phase 1 is done when slice reaches that value.
  const sliceSolved = choose(8, 1) + choose(9, 2) + choose(10, 3) + choose(11, 4);
  return {
    sliceSolved,
    // Phase 1: orientation and slice, taken two at a time.
    twistSlice: bfsPrune(t.twistMove, t.sliceMove, TWIST_N, SLICE_N, ALL_MOVES, sliceSolved),
    flipSlice: bfsPrune(t.flipMove, t.sliceMove, FLIP_N, SLICE_N, ALL_MOVES, sliceSolved),
    // Phase 2: corner and edge permutations against the middle-slice order.
    cornerSlice: bfsPrune(t.cornerMove, t.slicePermMove, CORNER_N, SLICEPERM_N, PHASE2_MOVES),
    edgeSlice: bfsPrune(t.edgeMove, t.slicePermMove, EDGEUD_N, SLICEPERM_N, PHASE2_MOVES),
  };
}

// ---------------------------------------------------------------------------
// The search itself.
// ---------------------------------------------------------------------------

function makeSolver(tables, moves, attempts) {
  const { twistMove, flipMove, sliceMove, cornerMove, edgeMove, slicePermMove } = moves;
  const { twistSlice, flipSlice, cornerSlice, edgeSlice, sliceSolved } = tables;

  const path = new Int8Array(40);
  let nodeCount = 0;
  let nodeLimit = 0;
  let aborted = false;
  let solutionLen = -1;

  // Phase-2 coordinates of the cube reached after `len` phase-1 moves.
  function coordsAfterPhase1(cube, len) {
    const cp = cube.cp.slice();
    const ep = cube.ep.slice();
    for (let i = 0; i < len; i++) {
      const mv = MOVES[path[i]];
      const nextCp = new Array(8);
      const nextEp = new Array(12);
      for (let j = 0; j < 8; j++) nextCp[j] = cp[mv.cp[j]];
      for (let j = 0; j < 12; j++) nextEp[j] = ep[mv.ep[j]];
      for (let j = 0; j < 8; j++) cp[j] = nextCp[j];
      for (let j = 0; j < 12; j++) ep[j] = nextEp[j];
    }
    const slicePart = [ep[8] - 8, ep[9] - 8, ep[10] - 8, ep[11] - 8];
    return { cp: permIndex(cp), ep: permIndex(ep.slice(0, 8)), sp: permIndex(slicePart) };
  }

  function searchPhase2(base, depth, maxDepth, lastFace, cp, ep, sp) {
    if (aborted) return false;
    if (++nodeCount > nodeLimit) {
      aborted = true;
      return false;
    }
    if (cp === 0 && ep === 0 && sp === 0) {
      solutionLen = base + depth;
      return true;
    }
    if (depth === maxDepth) return false;
    const bound = Math.max(cornerSlice[cp * SLICEPERM_N + sp], edgeSlice[ep * SLICEPERM_N + sp]);
    if (depth + bound > maxDepth) return false;
    for (const m of PHASE2_MOVES) {
      const face = (m / 3) | 0;
      if (face === lastFace) continue;
      // Opposite faces commute, so only one of the two orders is ever
      // tried: the lower-numbered face first. Nothing reachable is lost.
      if (lastFace >= 0 && (face + 3) % 6 === lastFace && face < lastFace) continue;
      path[base + depth] = m;
      if (
        searchPhase2(
          base,
          depth + 1,
          maxDepth,
          face,
          cornerMove[cp * 18 + m],
          edgeMove[ep * 18 + m],
          slicePermMove[sp * 18 + m],
        )
      ) {
        return true;
      }
      if (aborted) return false;
    }
    return false;
  }

  function searchPhase1(cube, depth, maxDepth1, totalMax, lastFace, twist, flip, slice) {
    if (aborted) return false;
    if (++nodeCount > nodeLimit) {
      aborted = true;
      return false;
    }
    if (twist === 0 && flip === 0 && slice === sliceSolved) {
      const coords = coordsAfterPhase1(cube, depth);
      // Phase 2 must not repeat the face phase 1 just turned, for the
      // same reason the two phases never repeat a face of their own.
      if (searchPhase2(depth, 0, totalMax - depth, lastFace, coords.cp, coords.ep, coords.sp)) {
        return true;
      }
      // A longer phase 1 might still admit a shorter phase 2, so keep going.
    }
    if (depth === maxDepth1) return false;
    const bound = Math.max(twistSlice[twist * SLICE_N + slice], flipSlice[flip * SLICE_N + slice]);
    if (depth + bound > maxDepth1) return false;
    for (let m = 0; m < 18; m++) {
      const face = (m / 3) | 0;
      if (face === lastFace) continue;
      if (lastFace >= 0 && (face + 3) % 6 === lastFace && face < lastFace) continue;
      path[depth] = m;
      if (
        searchPhase1(
          cube,
          depth + 1,
          maxDepth1,
          totalMax,
          face,
          twistMove[twist * 18 + m],
          flipMove[flip * 18 + m],
          sliceMove[slice * 18 + m],
        )
      ) {
        return true;
      }
      if (aborted) return false;
    }
    return false;
  }

  // Try ever-longer total lengths; each try gets its own node budget, so
  // the work stays bounded and identical on every run.
  const ATTEMPTS = attempts ?? [
    [20, 16000000],
    [21, 6000000],
    [22, 4000000],
    [24, 5000000],
    [28, 10000000],
  ];
  // A cheap ladder for cubes attempted after the whole set has already
  // spent a lot of work: keeps the total run inside the wall budget even
  // on a harder set, at the cost of longer answers for the last cubes.
  const FALLBACK_ATTEMPTS = [
    [22, 1500000],
    [24, 3000000],
    [28, 6000000],
  ];
  // Node budgets are the only clock here: every count is fixed, so two
  // runs of the program always do the same work and write the same bytes.
  const GLOBAL_NODE_LIMIT = 220000000;
  let totalNodes = 0;

  const stats = { nodes: 0, attempts: 0, lastTotalMax: -1, aborted: false };

  function solve(cube) {
    stats.aborted = false;
    const ladder = totalNodes > GLOBAL_NODE_LIMIT ? FALLBACK_ATTEMPTS : ATTEMPTS;
    for (const [totalMax, budget] of ladder) {
      nodeCount = 0;
      nodeLimit = budget;
      aborted = false;
      solutionLen = -1;
      stats.attempts++;
      stats.lastTotalMax = totalMax;
      const maxDepth1 = Math.min(12, totalMax);
      if (
        searchPhase1(cube, 0, maxDepth1, totalMax, -1, twistOf(cube.co), flipOf(cube.eo), sliceOf(cube.ep))
      ) {
        stats.nodes += nodeCount;
        totalNodes += nodeCount;
        const moves = [];
        for (let i = 0; i < solutionLen; i++) moves.push(MOVE_NAMES[path[i]]);
        return moves.join(' ');
      }
      stats.nodes += nodeCount;
      totalNodes += nodeCount;
      stats.aborted = aborted;
    }
    return null;
  }

  return { solve, stats };
}

// ---------------------------------------------------------------------------
// Entry point: read every instance, solve it, write its answer.
// ---------------------------------------------------------------------------

export { parseCube, toFacelets, MOVES, MOVE_NAMES, buildMoveTables, buildPruningTables, makeSolver, composeMoves };

function main() {
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const moveTables = buildMoveTables();
  const tables = buildPruningTables(moveTables);
  const solver = makeSolver(tables, moveTables);
  for (const id of readdirSync(inputDir).sort()) {
    let answer = '';
    try {
      const text = readFileSync(join(inputDir, id, 'cube.txt'), 'utf8');
      const cube = parseCube(text);
      if (cube !== null) {
        const solution = solver.solve(cube);
        if (solution !== null) answer = solution;
      }
    } catch {
      answer = '';
    }
    mkdirSync(join(outputDir, id), { recursive: true });
    writeFileSync(join(outputDir, id, 'solution.txt'), answer + '\n');
  }
}

// Only run as a program, not when imported (my own tests import this file).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
