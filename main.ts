// A two-phase Rubik's Cube solver, written from scratch for make.fun's
// "Build the best Rubik's Cube solver" bounty.
//
// One run answers ten instances: /input/<id>/cube.txt holds a 54-letter
// facelet string (Kociemba order U,R,F,D,L,B) and the answer goes to
// /output/<id>/solution.txt as a move string in the half-turn metric.
//
// Method: Kociemba's two-phase algorithm. Phase 1 drives the cube into the
// subgroup G1 = <U,D,R2,L2,F2,B2> (corner twist 0, edge flip 0, slice edges
// in the slice); phase 2 solves inside G1. Both phases use IDA* with
// pruning tables built at startup. Phase 1 solutions are enumerated in
// increasing length and each is finished with an optimal phase 2, keeping
// the shortest total; the inverse cube is tried as well. All budgets are
// counted in search nodes, never by the clock, so two runs of the program
// write identical bytes.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Cube model. Faces are numbered U=0,R=1,F=2,D=3,L=4,B=5. A move is
// face*3+power with power 0 = clockwise quarter, 1 = half, 2 = counter-
// clockwise quarter, as seen looking at the face from outside.
// ---------------------------------------------------------------------------

const FACE_LETTERS = 'URFDLB';
const MOVE_SUFFIX = ['', '2', "'"];

// Facelets of the 8 corner positions (URF,UFL,ULB,UBR,DFR,DLF,DBL,DRB),
// each listed starting with its U/D facelet.
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
// Facelets of the 12 edge positions (UR,UF,UL,UB,DR,DF,DL,DB,FR,FL,BL,BR),
// each listed starting with its reference facelet (U/D for the UD edges,
// F/B for the slice edges).
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
// Colours of each cubie in the same slot order as its home position.
const CORNER_COLOR = [
  [0, 1, 2], [0, 2, 4], [0, 4, 5], [0, 5, 1],
  [3, 2, 1], [3, 4, 2], [3, 5, 4], [3, 1, 5],
];
const EDGE_COLOR = [
  [0, 1], [0, 2], [0, 4], [0, 5], [3, 1], [3, 2],
  [3, 4], [3, 5], [2, 1], [2, 4], [5, 4], [5, 1],
];

// Geometry of the 54 facelets: position (x,y,z) and outward normal, with
// x toward R, y toward U, z toward F. Faces are read row by row from
// outside, F at the bottom of U's picture and at the top of D's.
function faceletGeometry(i) {
  const face = (i / 9) | 0;
  const row = ((i % 9) / 3) | 0;
  const col = i % 3;
  switch (face) {
    case 0: return [col - 1, 1, row - 1, 0, 1, 0];        // U
    case 1: return [1, 1 - row, 1 - col, 1, 0, 0];        // R
    case 2: return [col - 1, 1 - row, 1, 0, 0, 1];        // F
    case 3: return [col - 1, -1, 1 - row, 0, -1, 0];      // D
    case 4: return [-1, 1 - row, col - 1, -1, 0, 0];      // L
    default: return [1 - col, 1 - row, -1, 0, 0, -1];     // B
  }
}

function faceletIndex(x, y, z, nx, ny, nz) {
  let face, row, col;
  if (ny === 1) { face = 0; row = z + 1; col = x + 1; }
  else if (nx === 1) { face = 1; row = 1 - y; col = 1 - z; }
  else if (nz === 1) { face = 2; row = 1 - y; col = x + 1; }
  else if (ny === -1) { face = 3; row = 1 - z; col = x + 1; }
  else if (nx === -1) { face = 4; row = 1 - y; col = z + 1; }
  else { face = 5; row = 1 - y; col = 1 - x; }
  return face * 9 + row * 3 + col;
}

// Clockwise quarter turns seen from outside each face, as rotations of
// (x,y,z), plus the layer each turn moves (axis index and its value).
const TURN_ROTATION = [
  (x, y, z) => [-z, y, x],   // U
  (x, y, z) => [x, z, -y],   // R
  (x, y, z) => [y, -x, z],   // F
  (x, y, z) => [z, y, -x],   // D
  (x, y, z) => [x, -z, y],   // L
  (x, y, z) => [-y, x, z],   // B
];
const TURN_LAYER = [[1, 1], [0, 1], [2, 1], [1, -1], [0, -1], [2, -1]];

// Facelet permutation of each face's clockwise quarter turn:
// destOfSrc[i] is where the sticker at facelet i lands.
const FACELET_PERM = [];
for (let f = 0; f < 6; f++) {
  const perm = new Int8Array(54);
  const rot = TURN_ROTATION[f];
  const axis = TURN_LAYER[f][0];
  const layerValue = TURN_LAYER[f][1];
  for (let i = 0; i < 54; i++) {
    const g = faceletGeometry(i);
    if (g[axis] !== layerValue) { perm[i] = i; continue; }
    const p = rot(g[0], g[1], g[2]);
    const n = rot(g[3], g[4], g[5]);
    perm[i] = faceletIndex(p[0], p[1], p[2], n[0], n[1], n[2]);
  }
  FACELET_PERM.push(perm);
}

function solvedFacelets() {
  const out = new Int8Array(54);
  for (let i = 0; i < 54; i++) out[i] = (i / 9) | 0;
  return out;
}

function applyFaceletPerm(facelets, perm) {
  const out = new Int8Array(54);
  for (let i = 0; i < 54; i++) out[perm[i]] = facelets[i];
  return out;
}

// Cubie state: cp/co for the 8 corners, ep/eo for the 12 edges, all plain
// arrays. faceletsToCubie returns null when the colours name no real cube.
function faceletsToCubie(facelets) {
  const cp = new Array(8), co = new Array(8);
  const ep = new Array(12), eo = new Array(12);
  const seenCorner = new Array(8).fill(false);
  for (let i = 0; i < 8; i++) {
    const slots = CORNER_FACELET[i];
    let ori = 0;
    while (ori < 3 && facelets[slots[ori]] !== 0 && facelets[slots[ori]] !== 3) ori++;
    if (ori === 3) return null;
    const c0 = facelets[slots[ori]];
    const c1 = facelets[slots[(ori + 1) % 3]];
    const c2 = facelets[slots[(ori + 2) % 3]];
    let j = -1;
    for (let k = 0; k < 8; k++) {
      const cc = CORNER_COLOR[k];
      if (cc[0] === c0 && cc[1] === c1 && cc[2] === c2) { j = k; break; }
    }
    if (j < 0 || seenCorner[j]) return null;
    seenCorner[j] = true;
    cp[i] = j;
    co[i] = ori;
  }
  const seenEdge = new Array(12).fill(false);
  for (let i = 0; i < 12; i++) {
    const a = facelets[EDGE_FACELET[i][0]];
    const b = facelets[EDGE_FACELET[i][1]];
    let j = -1, o = 0;
    for (let k = 0; k < 12; k++) {
      if (EDGE_COLOR[k][0] === a && EDGE_COLOR[k][1] === b) { j = k; o = 0; break; }
      if (EDGE_COLOR[k][0] === b && EDGE_COLOR[k][1] === a) { j = k; o = 1; break; }
    }
    if (j < 0 || seenEdge[j]) return null;
    seenEdge[j] = true;
    ep[i] = j;
    eo[i] = o;
  }
  return { cp, co, ep, eo };
}

function cubieToFacelets(cubie) {
  const out = solvedFacelets();
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) {
      out[CORNER_FACELET[i][(n + cubie.co[i]) % 3]] = CORNER_COLOR[cubie.cp[i]][n];
    }
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) {
      out[EDGE_FACELET[i][(n + cubie.eo[i]) % 2]] = EDGE_COLOR[cubie.ep[i]][n];
    }
  }
  return out;
}

function isSolvedCubie(cubie) {
  for (let i = 0; i < 8; i++) if (cubie.cp[i] !== i || cubie.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (cubie.ep[i] !== i || cubie.eo[i] !== 0) return false;
  return true;
}

// The 18 moves as cubie permutations, derived by turning the solved cube's
// facelets and reading the cubies back.
const MOVE_CP = [], MOVE_CO = [], MOVE_EP = [], MOVE_EO = [];
for (let m = 0; m < 18; m++) {
  const face = (m / 3) | 0;
  const power = m % 3;
  let facelets = solvedFacelets();
  for (let k = 0; k <= power; k++) facelets = applyFaceletPerm(facelets, FACELET_PERM[face]);
  const cubie = faceletsToCubie(facelets);
  MOVE_CP.push(Int8Array.from(cubie.cp));
  MOVE_CO.push(Int8Array.from(cubie.co));
  MOVE_EP.push(Int8Array.from(cubie.ep));
  MOVE_EO.push(Int8Array.from(cubie.eo));
}

function applyMoveToCubie(cubie, m) {
  const mcp = MOVE_CP[m], mco = MOVE_CO[m], mep = MOVE_EP[m], meo = MOVE_EO[m];
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let to = 0; to < 8; to++) {
    const from = mcp[to];
    cp[to] = cubie.cp[from];
    co[to] = (cubie.co[from] + mco[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    const from = mep[to];
    ep[to] = cubie.ep[from];
    eo[to] = (cubie.eo[from] + meo[to]) % 2;
  }
  return { cp, co, ep, eo };
}

function applyMovesToCubie(cubie, moves) {
  let cur = cubie;
  for (const m of moves) cur = applyMoveToCubie(cur, m);
  return cur;
}

function inverseCubie(cubie) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    cp[cubie.cp[i]] = i;
    co[cubie.cp[i]] = (3 - cubie.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    ep[cubie.ep[i]] = i;
    eo[cubie.ep[i]] = cubie.eo[i];
  }
  return { cp, co, ep, eo };
}

function inverseMove(m) {
  const face = (m / 3) | 0;
  const power = m % 3;
  return face * 3 + (2 - power);
}

// ---------------------------------------------------------------------------
// Coordinates. Phase 1: twist (3^7), flip (2^11), slice (C(12,4)).
// Phase 2: corner permutation (8!), UD-edge permutation (8!), slice-edge
// permutation (4!).
// ---------------------------------------------------------------------------

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const BINOM = [];
for (let n = 0; n <= 12; n++) {
  BINOM.push(new Array(13).fill(0));
  BINOM[n][0] = 1;
  for (let k = 1; k <= n; k++) BINOM[n][k] = BINOM[n - 1][k - 1] + BINOM[n - 1][k];
}

function getTwist(co) {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + co[i];
  return t;
}

function setTwist(twist, co) {
  let sum = 0;
  for (let i = 6; i >= 0; i--) {
    co[i] = twist % 3;
    sum += co[i];
    twist = (twist / 3) | 0;
  }
  co[7] = (3 - (sum % 3)) % 3;
}

function getFlip(eo) {
  let f = 0;
  for (let i = 0; i < 11; i++) f |= eo[i] << i;
  return f;
}

function setFlip(flip, eo) {
  let sum = 0;
  for (let i = 0; i < 11; i++) {
    eo[i] = (flip >> i) & 1;
    sum += eo[i];
  }
  eo[11] = sum & 1;
}

// Combination rank of the four positions holding slice edges (ids 8..11).
function getSlice(ep) {
  let rank = 0;
  let j = 0;
  for (let i = 0; i < 12; i++) {
    if (ep[i] >= 8) {
      rank += BINOM[i][j + 1];
      j++;
    }
  }
  return rank;
}

function setSlice(rank, ep) {
  const positions = [];
  let r = rank;
  for (let j = 3; j >= 0; j--) {
    let p = j;
    while (BINOM[p + 1][j + 1] <= r) p++;
    positions.push(p);
    r -= BINOM[p][j + 1];
  }
  positions.reverse();
  let sliceId = 8;
  let udId = 0;
  let next = 0;
  for (let i = 0; i < 12; i++) {
    if (next < 4 && positions[next] === i) {
      ep[i] = sliceId++;
      next++;
    } else {
      ep[i] = udId++;
    }
  }
}

const SLICE_GOAL = getSlice([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);

function permRank(perm, n) {
  let rank = 0;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (perm[j] < perm[i]) smaller++;
    rank += smaller * FACT[n - 1 - i];
  }
  return rank;
}

function permUnrank(rank, n, base, out, offset) {
  const available = [];
  for (let i = 0; i < n; i++) available.push(base + i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const idx = (rank / f) | 0;
    rank -= idx * f;
    out[offset + i] = available[idx];
    available.splice(idx, 1);
  }
}

function getCornerPerm(cp) {
  return permRank(cp, 8);
}

function getUDEdgePerm(ep) {
  return permRank(ep.slice(0, 8), 8);
}

function getSlicePerm(ep) {
  const rel = [ep[8] - 8, ep[9] - 8, ep[10] - 8, ep[11] - 8];
  return permRank(rel, 4);
}

// ---------------------------------------------------------------------------
// Coordinate move tables, generated by decoding a coordinate, applying the
// cubie move, and encoding again. Phase 2 uses only its ten moves.
// ---------------------------------------------------------------------------

const PHASE2_MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16]; // U,U2,U',D,D2,D',R2,F2,L2,B2

function buildTwistMove() {
  const table = new Int16Array(2187 * 18);
  const co = new Array(8).fill(0);
  const next = new Array(8).fill(0);
  for (let t = 0; t < 2187; t++) {
    setTwist(t, co);
    for (let m = 0; m < 18; m++) {
      const mcp = MOVE_CP[m], mco = MOVE_CO[m];
      for (let to = 0; to < 8; to++) next[to] = (co[mcp[to]] + mco[to]) % 3;
      table[t * 18 + m] = getTwist(next);
    }
  }
  return table;
}

function buildFlipMove() {
  const table = new Int16Array(2048 * 18);
  const eo = new Array(12).fill(0);
  const next = new Array(12).fill(0);
  for (let f = 0; f < 2048; f++) {
    setFlip(f, eo);
    for (let m = 0; m < 18; m++) {
      const mep = MOVE_EP[m], meo = MOVE_EO[m];
      for (let to = 0; to < 12; to++) next[to] = (eo[mep[to]] + meo[to]) % 2;
      table[f * 18 + m] = getFlip(next);
    }
  }
  return table;
}

function buildSliceMove() {
  const table = new Int16Array(495 * 18);
  const ep = new Array(12).fill(0);
  const next = new Array(12).fill(0);
  for (let s = 0; s < 495; s++) {
    setSlice(s, ep);
    for (let m = 0; m < 18; m++) {
      const mep = MOVE_EP[m];
      for (let to = 0; to < 12; to++) next[to] = ep[mep[to]];
      table[s * 18 + m] = getSlice(next);
    }
  }
  return table;
}

function buildCornerMove() {
  const table = new Int32Array(40320 * 10);
  const cp = new Array(8).fill(0);
  const next = new Array(8).fill(0);
  for (let c = 0; c < 40320; c++) {
    permUnrank(c, 8, 0, cp, 0);
    for (let k = 0; k < 10; k++) {
      const mcp = MOVE_CP[PHASE2_MOVES[k]];
      for (let to = 0; to < 8; to++) next[to] = cp[mcp[to]];
      table[c * 10 + k] = getCornerPerm(next);
    }
  }
  return table;
}

function buildUDEdgeMove() {
  const table = new Int32Array(40320 * 10);
  const ep = new Array(12).fill(0);
  const next = new Array(12).fill(0);
  for (let e = 0; e < 40320; e++) {
    permUnrank(e, 8, 0, ep, 0);
    ep[8] = 8; ep[9] = 9; ep[10] = 10; ep[11] = 11;
    for (let k = 0; k < 10; k++) {
      const mep = MOVE_EP[PHASE2_MOVES[k]];
      for (let to = 0; to < 12; to++) next[to] = ep[mep[to]];
      table[e * 10 + k] = getUDEdgePerm(next);
    }
  }
  return table;
}

function buildSlicePermMove() {
  const table = new Int16Array(24 * 10);
  const ep = new Array(12).fill(0);
  const next = new Array(12).fill(0);
  for (let s = 0; s < 24; s++) {
    for (let i = 0; i < 8; i++) ep[i] = i;
    permUnrank(s, 4, 8, ep, 8);
    for (let k = 0; k < 10; k++) {
      const mep = MOVE_EP[PHASE2_MOVES[k]];
      for (let to = 0; to < 12; to++) next[to] = ep[mep[to]];
      table[s * 10 + k] = getSlicePerm(next);
    }
  }
  return table;
}

const TWIST_MOVE = buildTwistMove();
const FLIP_MOVE = buildFlipMove();
const SLICE_MOVE = buildSliceMove();
const CORNER_MOVE = buildCornerMove();
const UDEDGE_MOVE = buildUDEdgeMove();
const SLICEPERM_MOVE = buildSlicePermMove();

// ---------------------------------------------------------------------------
// Pruning tables by breadth-first search over pairs of coordinates.
// ---------------------------------------------------------------------------

function buildPruning(sizeA, sizeB, moveA, moveB, moveCount, goalA, goalB) {
  const dist = new Int8Array(sizeA * sizeB).fill(-1);
  const queue = new Int32Array(sizeA * sizeB);
  let head = 0, tail = 0;
  const start = goalA * sizeB + goalB;
  dist[start] = 0;
  queue[tail++] = start;
  while (head < tail) {
    const cur = queue[head++];
    const d = dist[cur];
    const a = (cur / sizeB) | 0;
    const b = cur - a * sizeB;
    const aBase = a * moveCount;
    const bBase = b * moveCount;
    for (let m = 0; m < moveCount; m++) {
      const nxt = moveA[aBase + m] * sizeB + moveB[bBase + m];
      if (dist[nxt] === -1) {
        dist[nxt] = d + 1;
        queue[tail++] = nxt;
      }
    }
  }
  return dist;
}

const PRUNE_TWIST_SLICE = buildPruning(2187, 495, TWIST_MOVE, SLICE_MOVE, 18, 0, SLICE_GOAL);
const PRUNE_FLIP_SLICE = buildPruning(2048, 495, FLIP_MOVE, SLICE_MOVE, 18, 0, SLICE_GOAL);
const PRUNE_CORNER_SLICE = buildPruning(40320, 24, CORNER_MOVE, SLICEPERM_MOVE, 10, 0, 0);
const PRUNE_UDEDGE_SLICE = buildPruning(40320, 24, UDEDGE_MOVE, SLICEPERM_MOVE, 10, 0, 0);

// ---------------------------------------------------------------------------
// Search. IDA* in both phases; phase 1 solutions are enumerated in
// increasing length and finished with an optimal phase 2. Budgets count
// search nodes so results are identical on every run.
// ---------------------------------------------------------------------------

const FACE_AXIS = [0, 1, 2, 0, 1, 2]; // U/D, R/L, F/B

let nodesUsed = 0;
let nodeBudget = 0;
let searchAborted = false;

function phase2Bound(cp, ude, sp) {
  const a = PRUNE_CORNER_SLICE[cp * 24 + sp];
  const b = PRUNE_UDEDGE_SLICE[ude * 24 + sp];
  return a > b ? a : b;
}

function phase2Search(cp, ude, sp, depth, prevFace, path) {
  if (searchAborted) return false;
  if (++nodesUsed > nodeBudget) { searchAborted = true; return false; }
  if (depth === 0) return cp === 0 && ude === 0 && sp === 0;
  if (phase2Bound(cp, ude, sp) > depth) return false;
  for (let k = 0; k < 10; k++) {
    const m = PHASE2_MOVES[k];
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    if (prevFace >= 0 && FACE_AXIS[face] === FACE_AXIS[prevFace] && face < prevFace) continue;
    path.push(m);
    const found = phase2Search(
      CORNER_MOVE[cp * 10 + k], UDEDGE_MOVE[ude * 10 + k], SLICEPERM_MOVE[sp * 10 + k],
      depth - 1, face, path,
    );
    if (found) return true;
    path.pop();
    if (searchAborted) return false;
  }
  return false;
}

function solvePhase2(cp, ude, sp, maxDepth) {
  const lb = phase2Bound(cp, ude, sp);
  for (let d = lb; d <= maxDepth; d++) {
    const path = [];
    if (phase2Search(cp, ude, sp, d, -1, path)) return path;
    if (searchAborted) return null;
  }
  return null;
}

function phase1Bound(twist, flip, slice) {
  const a = PRUNE_TWIST_SLICE[twist * 495 + slice];
  const b = PRUNE_FLIP_SLICE[flip * 495 + slice];
  return a > b ? a : b;
}

function phase1Search(twist, flip, slice, depth, prevFace, path, onSolution) {
  if (searchAborted) return;
  if (++nodesUsed > nodeBudget) { searchAborted = true; return; }
  if (depth === 0) {
    if (twist === 0 && flip === 0 && slice === SLICE_GOAL) onSolution(path);
    return;
  }
  if (phase1Bound(twist, flip, slice) > depth) return;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    if (prevFace >= 0 && FACE_AXIS[face] === FACE_AXIS[prevFace] && face < prevFace) continue;
    path.push(m);
    phase1Search(
      TWIST_MOVE[twist * 18 + m], FLIP_MOVE[flip * 18 + m], SLICE_MOVE[slice * 18 + m],
      depth - 1, face, path, onSolution,
    );
    path.pop();
    if (searchAborted) return;
  }
}

// Shortest two-phase solution found within the node budget that beats
// boundLen, or null. Passing the best length so far focuses the search on
// improvements only.
function solveTwoPhase(cubie, budget, boundLen = Infinity, maxPhase1Depth = 12) {
  nodesUsed = 0;
  nodeBudget = budget;
  searchAborted = false;
  let best = null;
  let bestLen = boundLen;
  const twist = getTwist(cubie.co);
  const flip = getFlip(cubie.eo);
  const slice = getSlice(cubie.ep);
  const lb = phase1Bound(twist, flip, slice);
  for (let d = lb; d <= maxPhase1Depth; d++) {
    if (d >= bestLen) break;
    const path = [];
    phase1Search(twist, flip, slice, d, -1, path, (p1) => {
      const g1 = applyMovesToCubie(cubie, p1);
      const cp = getCornerPerm(g1.cp);
      const ude = getUDEdgePerm(g1.ep);
      const sp = getSlicePerm(g1.ep);
      const maxP2 = bestLen === Infinity ? 20 : bestLen - p1.length - 1;
      if (maxP2 < 0) return;
      const p2 = solvePhase2(cp, ude, sp, maxP2);
      if (p2 !== null) {
        const total = p1.length + p2.length;
        if (total < bestLen) {
          bestLen = total;
          best = p1.concat(p2);
        }
      }
    });
    if (searchAborted) break;
  }
  return best;
}

// Merge neighbouring turns of the same face (can only shorten).
function simplifyMoves(moves) {
  let cur = moves.slice();
  for (let pass = 0; pass < 3; pass++) {
    const out = [];
    let changed = false;
    for (const m of cur) {
      const face = (m / 3) | 0;
      if (out.length > 0 && ((out[out.length - 1] / 3) | 0) === face) {
        const prev = out.pop();
        const quarters = ((prev % 3) + 1 + (m % 3) + 1) % 4;
        changed = true;
        if (quarters !== 0) out.push(face * 3 + quarters - 1);
      } else {
        out.push(m);
      }
    }
    cur = out;
    if (!changed) break;
  }
  return cur;
}

// ---------------------------------------------------------------------------
// Whole-cube rotations. Solving a rotated cube runs the two phases against
// a different choice of axis, which often gives a shorter total; the
// solution's faces are mapped back afterwards. The inverse cube is tried
// for the same reason.
// ---------------------------------------------------------------------------

const FACE_NORMALS = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];

function buildRotations() {
  const rotations = [];
  const perms = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
  const permSign = [1, -1, -1, 1, 1, -1];
  for (let pi = 0; pi < 6; pi++) {
    const perm = perms[pi];
    for (let mask = 0; mask < 8; mask++) {
      const signs = [(mask & 1) ? -1 : 1, (mask & 2) ? -1 : 1, (mask & 4) ? -1 : 1];
      if (permSign[pi] * signs[0] * signs[1] * signs[2] !== 1) continue; // proper rotations only
      const rotate = (v) => [signs[0] * v[perm[0]], signs[1] * v[perm[1]], signs[2] * v[perm[2]]];
      const faceletPerm = new Int8Array(54);
      for (let i = 0; i < 54; i++) {
        const g = faceletGeometry(i);
        const p = rotate([g[0], g[1], g[2]]);
        const n = rotate([g[3], g[4], g[5]]);
        faceletPerm[i] = faceletIndex(p[0], p[1], p[2], n[0], n[1], n[2]);
      }
      const faceMap = new Array(6);
      for (let f = 0; f < 6; f++) {
        const n = rotate(FACE_NORMALS[f]);
        for (let g = 0; g < 6; g++) {
          if (FACE_NORMALS[g][0] === n[0] && FACE_NORMALS[g][1] === n[1] && FACE_NORMALS[g][2] === n[2]) {
            faceMap[f] = g;
          }
        }
      }
      const inverseFaceMap = new Array(6);
      for (let f = 0; f < 6; f++) inverseFaceMap[faceMap[f]] = f;
      const isIdentity = faceMap.every((v, i) => v === i);
      rotations.push({ faceletPerm, faceMap, inverseFaceMap, isIdentity });
    }
  }
  rotations.sort((a, b) => {
    const rank = (r) => (r.isIdentity ? 0 : r.faceMap[0] === 0 ? 2 : 1);
    return rank(a) - rank(b);
  });
  return rotations;
}

const ROTATIONS = buildRotations();

function rotateCubie(cubie, rotation) {
  // Conjugate by the rotation: stickers move and colours are relabelled,
  // so the centres stay fixed in the cubie model.
  const facelets = cubieToFacelets(cubie);
  const rotated = new Int8Array(54);
  for (let i = 0; i < 54; i++) rotated[rotation.faceletPerm[i]] = rotation.faceMap[facelets[i]];
  return faceletsToCubie(rotated);
}

function unrotateMoves(moves, rotation) {
  return moves.map((m) => rotation.inverseFaceMap[(m / 3) | 0] * 3 + (m % 3));
}

const BUDGET_AXIS_SHALLOW = 3000000;
const BUDGET_AXIS_DEEP = 10000000;
const BUDGET_DIVERSIFY = 2000000;
const BUDGET_PER_CUBE = 35000000;
const BUDGET_FALLBACK = 60000000;

function solveCube(cubie) {
  let best = null;
  let spent = 0;
  const consider = (candidate) => {
    if (candidate === null) return;
    const simplified = simplifyMoves(candidate);
    if (!isSolvedCubie(applyMovesToCubie(cubie, simplified))) return;
    if (best === null || simplified.length < best.length) best = simplified;
  };
  const attempt = (rotation, useInverse, budget, maxPhase1Depth) => {
    if (best !== null && best.length <= 14) return;
    if (spent >= BUDGET_PER_CUBE) return;
    const rotated = rotation.isIdentity ? cubie : rotateCubie(cubie, rotation);
    if (rotated === null) return;
    const target = useInverse ? inverseCubie(rotated) : rotated;
    const result = solveTwoPhase(target, budget, best === null ? Infinity : best.length, maxPhase1Depth);
    spent += nodesUsed;
    if (result === null) return;
    const converted = useInverse ? result.slice().reverse().map(inverseMove) : result;
    consider(unrotateMoves(converted, rotation));
  };
  // One rotation per choice of phase 1 axis (U mapped to U, F and R).
  const axisRotations = [0, 2, 1].map((uImage) => ROTATIONS.find((r) => r.faceMap[0] === uImage));
  // Pass A: complete phase 1 enumeration to depth 11 on every axis.
  const axisBest = axisRotations.map(() => Infinity);
  axisRotations.forEach((rotation, axisIndex) => {
    attempt(rotation, false, BUDGET_AXIS_SHALLOW, 11);
    attempt(rotation, true, BUDGET_AXIS_SHALLOW, 11);
    if (best !== null) axisBest[axisIndex] = best.length;
  });
  // Pass B: depth 12 on the axes, most promising first.
  const axisOrder = axisRotations
    .map((rotation, axisIndex) => [axisBest[axisIndex], axisIndex, rotation])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  for (const entry of axisOrder) {
    attempt(entry[2], false, BUDGET_AXIS_DEEP, 12);
    attempt(entry[2], true, BUDGET_AXIS_DEEP, 12);
  }
  // Pass C: the remaining orientations diversify the depth-12 search.
  for (const rotation of ROTATIONS) {
    if (axisRotations.includes(rotation)) continue;
    attempt(rotation, false, BUDGET_DIVERSIFY, 12);
    attempt(rotation, true, BUDGET_DIVERSIFY, 12);
  }
  if (best === null) best = solveTwoPhase(cubie, BUDGET_FALLBACK);
  if (best === null) return null;
  best = simplifyMoves(best);
  if (!isSolvedCubie(applyMovesToCubie(cubie, best))) return null;
  return best;
}

// ---------------------------------------------------------------------------
// Entry point: answer every instance, always writing a file.
// ---------------------------------------------------------------------------

function solveInstance(text) {
  const s = text.trim();
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  const facelets = new Int8Array(54);
  for (let i = 0; i < 54; i++) facelets[i] = FACE_LETTERS.indexOf(s[i]);
  const cubie = faceletsToCubie(facelets);
  if (cubie === null) return null;
  const back = cubieToFacelets(cubie);
  for (let i = 0; i < 54; i++) if (back[i] !== facelets[i]) return null;
  if (isSolvedCubie(cubie)) return [];
  return solveCube(cubie);
}

function moveString(moves) {
  if (moves === null || moves.length === 0) return '\n';
  return moves.map((m) => FACE_LETTERS[(m / 3) | 0] + MOVE_SUFFIX[m % 3]).join(' ') + '\n';
}

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const INSTANCE_IDS = ['i001', 'i002', 'i003', 'i004', 'i005', 'i006', 'i007', 'i008', 'i009', 'i010'];

for (const id of INSTANCE_IDS) {
  try {
    mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
    writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), '\n');
  } catch {
    // Keep going: a later instance may still be writable.
  }
}

for (const id of INSTANCE_IDS) {
  try {
    const text = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8');
    const solution = solveInstance(text);
    writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), moveString(solution));
  } catch {
    // The fallback file written above stays in place.
  }
}
