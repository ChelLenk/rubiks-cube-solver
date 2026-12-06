// Rubik's Cube solver — Kociemba two-phase search, written from scratch.
//
// Approach: the cube is held in cubie coordinates (corner/edge permutation and
// orientation). A first phase (any of the 18 face turns) drives the cube into the
// subgroup where all corners/edges are oriented and the four UD-slice edges sit in
// the slice; a second phase (only U/D quarter turns and R/L/F/B half turns) then
// solves it. Both phases are depth-first searches with pruning tables computed
// once at startup by breadth-first search from the solved state, and the search
// deepens the total length until it finds a solution, keeping the shortest one
// found inside a fixed node budget. The node budget — never the wall clock —
// bounds the work, so two runs on the same input answer byte for byte alike.
//
// Input:  $MAKEFUN_INPUT_DIR/<id>/cube.txt, a 54-letter facelet string in
// Kociemba order (faces U, R, F, D, L, B). Output: $MAKEFUN_OUTPUT_DIR/<id>/
// solution.txt, moves separated by spaces (U, U2, U' ...). Node 22, no
// dependencies, no network, no clock reads, fully deterministic.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ------------------------------------------------------------------ cube model
// Faces U=0, R=1, F=2, D=3, L=4, B=5. A move is face*3 + power, power 0 a
// clockwise quarter turn, 1 a half turn, 2 a counter-clockwise quarter turn.
// Corner positions URF=0, UFL=1, ULB=2, UBR=3, DFR=4, DLF=5, DBL=6, DRB=7;
// edge positions UR=0, UF=1, UL=2, UB=3, DR=4, DF=5, DL=6, DB=7, FR=8, FL=9,
// BL=10, BR=11. cp[i]/ep[i] is the cubie at position i; co[i]/eo[i] its twist.
// Applying a move m: newCp[to] = cp[m.cp[to]], newCo[to] = (co[m.cp[to]] +
// m.co[to]) % 3, and likewise for edges mod 2. The six quarter turns below are
// the competition's move definitions; the 18 moves are built by composing them.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
] as const;

type Turn = { cp: number[]; co: number[]; ep: number[]; eo: number[] };
// Compose two turns: apply a, then b.
function compose(a: Turn, b: Turn): Turn {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let to = 0; to < 8; to++) { const f = b.cp[to]; cp[to] = a.cp[f]; co[to] = (a.co[f] + b.co[to]) % 3; }
  for (let to = 0; to < 12; to++) { const f = b.ep[to]; ep[to] = a.ep[f]; eo[to] = (a.eo[f] + b.eo[to]) % 2; }
  return { cp, co, ep, eo };
}
const ID: Turn = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
// MOVES[m] for m = face*3+power. MOVE_FACE[m] = face, MOVE_POW[m] = power.
export const MOVES: Turn[] = [];
for (let f = 0; f < 6; f++) {
  const q = BASIC[f] as unknown as Turn;
  MOVES.push(q, compose(q, q), compose(compose(q, q), q));
}
export const MOVE_FACE = MOVES.map((_, m) => (m / 3) | 0);
export const MOVE_POW = MOVES.map((_, m) => m % 3);
export const MOVE_NAME = MOVES.map((_, m) => 'URFDLB'[(m / 3) | 0] + ['', '2', "'"][m % 3]);

// Facelet layout (Kociemba order): face f occupies indices 9f..9f+8, rows top to
// bottom as the face is seen from outside, U up for the side faces, F at the
// bottom of U and at the top of D. Corner/edge facelets per position:
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// Parse a 54-letter facelet string into cubie arrays, or null when invalid.
export function fromFacelets(s: string): { cp: number[]; co: number[]; ep: number[]; eo: number[] } | null {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== 'URFDLB'[i]) return null;
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  const seenC = new Set<number>(), seenE = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const c1 = s[CORNER_FACELET[i][(ori + 1) % 3]], c2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === c1 && cc[2] === c2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j); cp[i] = j; co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j); ep[i] = j; eo[i] = o;
  }
  return { cp, co, ep, eo };
}

// Apply a move to cubie arrays in place.
export function applyMove(c: { cp: number[]; co: number[]; ep: number[]; eo: number[] }, m: number): void {
  const t = MOVES[m];
  const ncp = new Array(8), nco = new Array(8), nep = new Array(12), neo = new Array(12);
  for (let to = 0; to < 8; to++) { const f = t.cp[to]; ncp[to] = c.cp[f]; nco[to] = (c.co[f] + t.co[to]) % 3; }
  for (let to = 0; to < 12; to++) { const f = t.ep[to]; nep[to] = c.ep[f]; neo[to] = (c.eo[f] + t.eo[to]) % 2; }
  c.cp = ncp; c.co = nco; c.ep = nep; c.eo = neo;
}
export function isSolved(c: { cp: number[]; co: number[]; ep: number[]; eo: number[] }): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// ------------------------------------------------------------------ coordinates
// twist: corner orientation, 3^7 = 2187 (co[7] follows from the twist sum).
// flip:  edge orientation, 2^11 = 2048 (eo[11] follows from the flip parity).
// slice: which 4 of the 12 edge slots hold the UD-slice edges FR/FL/BL/BR,
//   encoded combinadically, C(12,4) = 495.
// cperm: corner permutation, 8! = 40320. eperm: permutation of the 8 U/D edges,
//   8! = 40320 (valid once the cube is in the phase-1 subgroup). sperm: order
//   of the 4 slice edges inside the slice, 4! = 24.
const N_TWIST = 2187, N_FLIP = 2048, N_SLICE = 495, N_CPERM = 40320, N_EPERM = 40320, N_SPERM = 24;
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const CNK: number[][] = [];
for (let n = 0; n <= 12; n++) {
  CNK.push([]);
  for (let k = 0; k <= 12; k++) CNK[n].push(k === 0 ? 1 : n < k ? 0 : (k > n - k ? CNK[n][n - k] : (CNK[n - 1][k - 1] + CNK[n - 1][k])));
}
const POW3 = [1, 3, 9, 27, 81, 243, 729];

export function encTwist(co: number[]): number { let t = 0; for (let i = 0; i < 7; i++) t += co[i] * POW3[i]; return t; }
export function decTwist(t: number, co: number[]): void {
  let s = 0;
  for (let i = 0; i < 7; i++) { co[i] = (t / POW3[i]) % 3 | 0; s += co[i]; }
  co[7] = (3 - (s % 3)) % 3;
}
export function encFlip(eo: number[]): number { let f = 0; for (let i = 0; i < 11; i++) f |= eo[i] << i; return f; }
export function decFlip(f: number, eo: number[]): void {
  let s = 0;
  for (let i = 0; i < 11; i++) { eo[i] = (f >> i) & 1; s += eo[i]; }
  eo[11] = s & 1;
}
export function encSlice(ep: number[]): number {
  // Combinadic index of the four slice-edge slots, complemented so the solved
  // cube (slice edges home at slots 8..11) is 0.
  let idx = 0, k = 0;
  for (let j = 0; j < 12; j++) if (ep[j] >= 8) { idx += CNK[j][k + 1]; k++; }
  return N_SLICE - 1 - idx;
}
export function decSlice(idx: number, ep: number[]): void {
  // Place the slice edges (8..11) at the decoded slots, other edges in order.
  const slots: number[] = [];
  let rem = N_SLICE - 1 - idx;
  for (let j = 3; j >= 0; j--) {
    let s = j; // smallest slot with C(s, j+1) <= rem is at least j
    while (s + 1 <= 11 && CNK[s + 1][j + 1] <= rem) s++;
    slots[j] = s; rem -= CNK[s][j + 1];
  }
  const others = [0, 1, 2, 3, 4, 5, 6, 7];
  let oi = 0, si = 0;
  for (let j = 0; j < 12; j++) {
    if (si < 4 && slots[si] === j) { ep[j] = 8 + si; si++; }
    else ep[j] = others[oi++];
  }
}
function encPerm(p: number[], n: number): number {
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    idx += c * FACT[n - 1 - i];
  }
  return idx;
}
function decPerm(idx: number, n: number, p: number[]): void {
  const pool: number[] = [];
  for (let i = 0; i < n; i++) pool.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = (idx / f) | 0; idx -= q * f;
    p[i] = pool.splice(q, 1)[0];
  }
}
export const encCPerm = (cp: number[]): number => encPerm(cp, 8);
export const decCPerm = (idx: number, cp: number[]): void => decPerm(idx, 8, cp);
export const encEPerm = (ep: number[]): number => encPerm(ep, 8);
export const decEPerm = (idx: number, ep: number[]): void => {
  decPerm(idx, 8, ep);
  ep[8] = 8; ep[9] = 9; ep[10] = 10; ep[11] = 11;
};
export const encSPerm = (ep: number[]): number => {
  // Lehmer code of ep[8..11] with 8 subtracted.
  let idx = 0;
  for (let i = 8; i < 12; i++) {
    let c = 0;
    for (let j = i + 1; j < 12; j++) if (ep[j] < ep[i]) c++;
    idx += c * FACT[11 - i];
  }
  return idx;
};
export const decSPerm = (idx: number, ep: number[]): void => {
  const p = new Array(4); decPerm(idx, 4, p);
  for (let i = 0; i < 8; i++) ep[i] = i;
  for (let i = 0; i < 4; i++) ep[8 + i] = 8 + p[i];
};

// ------------------------------------------------------------------ move tables
// coordMove[coord * 18 + move]: the coordinate after the move. Built once by
// decoding the coordinate into one cubie array, applying the move to that
// array alone (a coordinate's image needs only its own array), encoding again.
// Scratch arrays are reused so building the tables allocates almost nothing.
function buildMoveTable(size: number, n: number, decode: (idx: number, a: number[]) => void, encode: (a: number[]) => number, apply: (a: number[], m: number, out: number[]) => void): Uint16Array {
  const tab = new Uint16Array(size * 18);
  const a = new Array(n), out = new Array(n);
  for (let idx = 0; idx < size; idx++) {
    decode(idx, a);
    for (let m = 0; m < 18; m++) { apply(a, m, out); tab[idx * 18 + m] = encode(out); }
  }
  return tab;
}
// A move's effect on one array: out[to] = a[m.cp[to]] (+ m.co[to] mod 3 for
// corners), out[to] = a[m.ep[to]] (+ m.eo[to] mod 2 for edges).
const applyCp = (a: number[], m: number, out: number[]): void => { const t = MOVES[m]; for (let to = 0; to < 8; to++) out[to] = a[t.cp[to]]; };
const applyCo = (a: number[], m: number, out: number[]): void => { const t = MOVES[m]; for (let to = 0; to < 8; to++) out[to] = (a[t.cp[to]] + t.co[to]) % 3; };
const applyEp = (a: number[], m: number, out: number[]): void => { const t = MOVES[m]; for (let to = 0; to < 12; to++) out[to] = a[t.ep[to]]; };
const applyEo = (a: number[], m: number, out: number[]): void => { const t = MOVES[m]; for (let to = 0; to < 12; to++) out[to] = (a[t.ep[to]] + t.eo[to]) % 2; };
let twistMove: Uint16Array, flipMove: Uint16Array, sliceMove: Uint16Array;
let cpermMove: Uint16Array, epermMove: Uint16Array, spermMove: Uint16Array;
export function buildTables(): void {
  twistMove = buildMoveTable(N_TWIST, 8, (i, a) => decTwist(i, a), (a) => encTwist(a), applyCo);
  flipMove = buildMoveTable(N_FLIP, 12, (i, a) => decFlip(i, a), (a) => encFlip(a), applyEo);
  sliceMove = buildMoveTable(N_SLICE, 12, (i, a) => decSlice(i, a), (a) => encSlice(a), applyEp);
  cpermMove = buildMoveTable(N_CPERM, 8, (i, a) => decCPerm(i, a), (a) => encCPerm(a), applyCp);
  epermMove = buildMoveTable(N_EPERM, 12, (i, a) => decEPerm(i, a), (a) => encEPerm(a), applyEp);
  spermMove = buildMoveTable(N_SPERM, 12, (i, a) => decSPerm(i, a), (a) => encSPerm(a), applyEp);
}

// ------------------------------------------------------------------ pruning tables
// Breadth-first distances from the solved coordinate. Phase-1 tables use all
// 18 moves; phase-2 tables only the 10 subgroup moves (U/D any power, R/L/F/B
// half turns). twistFlip combines twist and flip into one table (2187*2048)
// for a much tighter phase-1 bound; cpSp combines corner perm and slice perm
// (40320*24) for a tighter phase-2 bound.
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16]; // U U2 U' D D2 D' R2 L2 F2 B2
function bfs(size: number, move: (idx: number, m: number) => number, moves: number[]): Uint8Array {
  const dist = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  dist[0] = 0; queue[tail++] = 0;
  while (head < tail) {
    const cur = queue[head++], d = dist[cur] + 1;
    for (const m of moves) {
      const n = move(cur, m);
      if (dist[n] === 255) { dist[n] = d; queue[tail++] = n; }
    }
  }
  return dist;
}
const ALL_MOVES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];
let twistPrun: Uint8Array, flipPrun: Uint8Array, slicePrun: Uint8Array;
let cpermPrun: Uint8Array, epermPrun: Uint8Array, spermPrun: Uint8Array;
let twistFlipPrun: Uint8Array, cpSpPrun: Uint8Array;
export function buildPruning(): void {
  twistPrun = bfs(N_TWIST, (i, m) => twistMove[i * 18 + m], ALL_MOVES);
  flipPrun = bfs(N_FLIP, (i, m) => flipMove[i * 18 + m], ALL_MOVES);
  slicePrun = bfs(N_SLICE, (i, m) => sliceMove[i * 18 + m], ALL_MOVES);
  cpermPrun = bfs(N_CPERM, (i, m) => cpermMove[i * 18 + m], P2_MOVES);
  epermPrun = bfs(N_EPERM, (i, m) => epermMove[i * 18 + m], P2_MOVES);
  spermPrun = bfs(N_SPERM, (i, m) => spermMove[i * 18 + m], P2_MOVES);
  // Combined twist+flip table: index tw*2048+fl. A dedicated BFS: 2048 is a
  // power of two, so the index splits with a shift and a mask instead of a
  // division and a remainder on every one of the 80M steps.
  {
    const N = N_TWIST * N_FLIP;
    const dist = new Uint8Array(N).fill(255);
    const queue = new Int32Array(N);
    let head = 0, tail = 0;
    dist[0] = 0; queue[tail++] = 0;
    while (head < tail) {
      const cur = queue[head++];
      const tw = cur >> 11, fl = cur & 2047;
      const d = dist[cur] + 1;
      const twBase = tw * 18, flBase = fl * 18;
      for (let m = 0; m < 18; m++) {
        const n = (twistMove[twBase + m] << 11) | flipMove[flBase + m];
        if (dist[n] === 255) { dist[n] = d; queue[tail++] = n; }
      }
    }
    twistFlipPrun = dist;
  }
  // Combined corner-perm + slice-perm table: index cp*24+sp.
  cpSpPrun = bfs(N_CPERM * N_SPERM, (i, m) => {
    const cp = (i / N_SPERM) | 0, sp = i % N_SPERM;
    return cpermMove[cp * 18 + m] * N_SPERM + spermMove[sp * 18 + m];
  }, P2_MOVES);
}

// ------------------------------------------------------------------ two-phase search
// Search state: the cube's twist, flip, slice and corner-permutation
// coordinates. Phase 1 walks the 18 moves until twist, flip and slice are all
// zero (the subgroup); phase 2 walks the 10 subgroup moves until the
// permutations are solved.
//
// The search is one depth-first walk of the phase-1 tree (to depth 12), and at
// every subgroup state it runs a phase-2 search for the shortest completion
// there, keeping the best total across states. It never proves a shorter total
// impossible at the outer level — that proof is what eats nodes. The node
// budget, never the clock, bounds the work, so two runs on the same input
// answer byte for byte alike. A single phase-2 attempt is capped separately:
// a subgroup state whose shortest completion is costly to prove must be
// abandoned, not proved.
//
// Move pruning inside a phase: never repeat a face, and never follow a move
// with its opposite face in the "wrong" order (U after D is kept, D after U is
// dropped — the two orders reach the same cube, so one canonical order covers
// every state). With face indices U=0,R=1,F=2,D=3,L=4,B=5, opposite faces
// differ by 3, so "opposite and larger" is the dropped direction.
const OPP = (a: number, b: number): boolean => (a + 3) % 6 === b;
const SKIP = (face: number, prev: number): boolean =>
  prev < 0 ? false : face === prev || (OPP(face, prev) && face > prev);

let nodeCount = 0;
let nodeLimit = 0;
let searchAborted = false;
let lastNodesUsed = 0;
let p2Stack: number[] = [];
let p1Stack: number[] = [];
let bestLen = 0;
let bestMoves: number[] | null = null;
// A single phase-2 attempt may not eat the whole budget: a subgroup state with
// no short completion must be abandoned, not proved impossible.
let p2Cap = 0;
let p2Nodes = 0;
let p2Capped = false;
let dbgP1Nodes = 0;
let dbgSubgroupNodes = 0;
let dbgP2Calls = 0;
let dbgP2NodesTotal = 0;
// Per-depth move ordering buffers for phase 1: orderBuf[depth*18 + k] is the
// k-th move to try at that depth, sorted by the phase-1 bound it leaves.
const orderBuf = new Int32Array(13 * 18);
const boundBuf = new Int32Array(13 * 18);

// Phase 2, one depth-first pass at exactly maxDepth: the first completion of
// that length, or null. (Called repeatedly by the iterative deepening below.)
function phase2Pass(cp: number, ep: number, sp: number, depth: number, prevFace: number): boolean {
  nodeCount++; p2Nodes++;
  if (nodeCount > nodeLimit) { searchAborted = true; return false; }
  if (p2Nodes > p2Cap) { p2Capped = true; return false; }
  if (cp === 0 && ep === 0 && sp === 0) return true;
  if (depth === 0) return false;
  if (Math.max(cpSpPrun[cp * N_SPERM + sp], epermPrun[ep]) > depth) return false;
  for (let k = 0; k < P2_MOVES.length; k++) {
    const m = P2_MOVES[k], face = MOVE_FACE[m];
    if (SKIP(face, prevFace)) continue;
    const ncp = cpermMove[cp * 18 + m], nep = epermMove[ep * 18 + m], nsp = spermMove[sp * 18 + m];
    p2Stack.push(m);
    if (phase2Pass(ncp, nep, nsp, depth - 1, face)) return true;
    p2Stack.pop();
    if (searchAborted || p2Capped) return false;
  }
  return false;
}

// Phase 2, iterative deepening from its pruning lower bound: the shortest
// completion of length at most maxDepth, or null when none fits (or the
// per-attempt cap is hit).
function phase2Shortest(cp: number, ep: number, sp: number, maxDepth: number, prevFace: number): number[] | null {
  const lo = Math.max(cpSpPrun[cp * N_SPERM + sp], epermPrun[ep]);
  if (lo > maxDepth) return null;
  for (let d = lo; d <= maxDepth; d++) {
    p2Stack = [];
    if (phase2Pass(cp, ep, sp, d, prevFace)) return p2Stack.slice();
    if (searchAborted || p2Capped) return null;
  }
  return null;
}

// The edge permutation of the cube at the root of this search, so a phase-1
// subgroup state can recover its edge coordinates by replaying the phase-1
// moves. (The U/D-edge and slice-edge coordinates are only defined inside the
// subgroup, so phase 1 cannot track them through general moves; it tracks
// twist, flip, slice and corner permutation, which are defined everywhere.)
let rootEp: number[] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const replayEp = new Array(12);
const replayTmp = new Array(12);
function subgroupEdgeCoords(): [number, number] {
  for (let i = 0; i < 12; i++) replayEp[i] = rootEp[i];
  for (const m of p1Stack) {
    const t = MOVES[m];
    for (let to = 0; to < 12; to++) replayTmp[to] = replayEp[t.ep[to]];
    for (let to = 0; to < 12; to++) replayEp[to] = replayTmp[to];
  }
  return [encEPerm(replayEp), encSPerm(replayEp)];
}

// Phase 1: depth-first to depth maxP1. At every subgroup state, try to
// complete the cube in fewer moves than the best total so far. firstTotal is
// the total length the first solution may have (22); afterwards it is
// bestLen - 1.
function phase1(tw: number, fl: number, sl: number, cp: number, depth: number, prevFace: number, firstTotal: number, maxP1: number): void {
  nodeCount++; dbgP1Nodes++;
  if (nodeCount > nodeLimit) { searchAborted = true; return; }
  if (tw === 0 && fl === 0 && sl === 0) {
    dbgSubgroupNodes++;
    const cap = bestMoves === null ? firstTotal - depth : bestLen - 1 - depth;
    if (cap >= 0) {
      p2Nodes = 0; p2Capped = false;
      // Once a solution exists, only cheap phase-2 proofs are worth it: a
      // subgroup state whose shortest completion is costly to prove will not
      // beat the best total by enough to matter.
      p2Cap = bestMoves === null ? 100000 : 3000;
      const [ep, sp] = subgroupEdgeCoords();
      const before = nodeCount;
      const completion = phase2Shortest(cp, ep, sp, Math.min(cap, 18), prevFace);
      dbgP2Calls++;
      dbgP2NodesTotal += nodeCount - before;
      if (completion !== null) {
        const total = p1Stack.length + completion.length;
        if (bestMoves === null || total < bestLen) {
          bestLen = total;
          bestMoves = p1Stack.concat(completion);
        }
      }
      if (searchAborted) return;
    }
  }
  if (depth === maxP1) return;
  const bound = Math.max(twistFlipPrun[tw * N_FLIP + fl], slicePrun[sl]);
  if (bound > maxP1 - depth) return;
  // Even reaching the subgroup takes `bound` more moves: a state that cannot
  // beat the best total is dead wood.
  if (bestMoves !== null && depth + bound >= bestLen) return;
  // Try first the moves that leave the smallest phase-1 bound: they reach
  // the subgroup soonest, so short totals are found before the budget is spent
  // on deep, unpromising branches. Insertion sort over at most 18 moves.
  const base = depth * 18;
  let n = 0;
  for (let m = 0; m < 18; m++) {
    const face = MOVE_FACE[m];
    if (SKIP(face, prevFace)) continue;
    const ntw = twistMove[tw * 18 + m], nfl = flipMove[fl * 18 + m], nsl = sliceMove[sl * 18 + m];
    const b = Math.max(twistFlipPrun[ntw * N_FLIP + nfl], slicePrun[nsl]);
    let k = n++;
    while (k > 0 && boundBuf[base + k - 1] > b) {
      boundBuf[base + k] = boundBuf[base + k - 1];
      orderBuf[base + k] = orderBuf[base + k - 1];
      k--;
    }
    boundBuf[base + k] = b;
    orderBuf[base + k] = m;
  }
  for (let k = 0; k < n; k++) {
    const m = orderBuf[base + k];
    const face = MOVE_FACE[m];
    p1Stack.push(m);
    phase1(
      twistMove[tw * 18 + m], flipMove[fl * 18 + m], sliceMove[sl * 18 + m],
      cpermMove[cp * 18 + m],
      depth + 1, face, firstTotal, maxP1,
    );
    p1Stack.pop();
    if (searchAborted) return;
  }
}

// Solve one cube inside a node budget. Returns the shortest move list found,
// or null when the budget ran out before any solution was found. The phase-1
// depth is deepened one move at a time, so shallow subgroup states — and short
// totals — are found before deep ones; the node budget is shared by all depths.
export function solveCoords(cube: { cp: number[]; co: number[]; ep: number[]; eo: number[] }, budget: number, firstTotal: number): number[] | null {
  const [tw, fl, sl, cp] = [encTwist(cube.co), encFlip(cube.eo), encSlice(cube.ep), encCPerm(cube.cp)];
  rootEp = cube.ep;
  nodeCount = 0; nodeLimit = budget; searchAborted = false;
  bestLen = 0; bestMoves = null;
  p2Cap = 100000; // generous until the first solution; tightened per call below
  dbgP1Nodes = 0; dbgSubgroupNodes = 0; dbgP2Calls = 0; dbgP2NodesTotal = 0;
  for (let maxP1 = 0; maxP1 <= 12; maxP1++) {
    p1Stack = [];
    phase1(tw, fl, sl, cp, 0, -1, firstTotal, maxP1);
    if (searchAborted) break;
    // A 22-move first solution is already in hand and deeper phase 1 only
    // helps if it can still beat the best: the prune inside phase1 decides.
  }
  lastNodesUsed = nodeCount;
  return bestMoves;
}

export function coordsOf(c: { cp: number[]; co: number[]; ep: number[]; eo: number[] }): [number, number, number, number, number, number] {
  return [encTwist(c.co), encFlip(c.eo), encSlice(c.ep), encCPerm(c.cp), encEPerm(c.ep), encSPerm(c.ep)];
}

// ------------------------------------------------------------------ whole-cube rotations
// Rotating the cube puts another axis on U/D, which the two-phase search treats
// differently, so the best of a few orientations is usually a move shorter.
// A rotation is a 3x3 signed permutation matrix M on facelet positions; the
// rotated cube is the facelet string permuted by M and then relabelled by the
// face permutation sigma (face f's material moves to face sigma(f)), so the
// centres come back right. A move on face g of the rotated cube is a move on
// face origFace[g] of the original cube, same power.
const FACE_NORMAL = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
function faceletPos(f: number, r: number, c: number): [number, number, number] {
  switch (f) {
    case 0: return [c - 1, 1, r - 1];      // U: F at the bottom
    case 1: return [1, 1 - r, 1 - c];      // R: F on the left
    case 2: return [c - 1, 1 - r, 1];      // F
    case 3: return [c - 1, -1, 1 - r];     // D: F at the top
    case 4: return [-1, 1 - r, c - 1];     // L: B on the left
    default: return [1 - c, 1 - r, -1];    // B: R on the left
  }
}
const matVec = (M: number[][], v: number[]): [number, number, number] => [
  M[0][0] * v[0] + M[0][1] * v[1] + M[0][2] * v[2],
  M[1][0] * v[0] + M[1][1] * v[1] + M[1][2] * v[2],
  M[2][0] * v[0] + M[2][1] * v[1] + M[2][2] * v[2],
];
type Rotation = { pi: number[]; sigmaFace: number[]; origFace: number[] };
function makeRotation(M: number[][]): Rotation {
  // Inverse of a rotation matrix is its transpose.
  const Mi = [[M[0][0], M[1][0], M[2][0]], [M[0][1], M[1][1], M[2][1]], [M[0][2], M[1][2], M[2][2]]];
  const key = (p: number[], n: number[]): string => p.join(',') + '|' + n.join(',');
  const keyToIdx = new Map<string, number>();
  const posOf: number[][] = [], nrmOf: number[][] = [];
  for (let f = 0; f < 6; f++) for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    const idx = f * 9 + r * 3 + c;
    posOf[idx] = faceletPos(f, r, c); nrmOf[idx] = FACE_NORMAL[f];
    keyToIdx.set(key(posOf[idx], nrmOf[idx]), idx);
  }
  const pi = new Array(54);
  for (let i = 0; i < 54; i++) {
    const idx = keyToIdx.get(key(matVec(Mi, posOf[i]), matVec(Mi, nrmOf[i])));
    if (idx === undefined) throw new Error('rotation does not map facelets');
    pi[i] = idx;
  }
  const sigmaFace = new Array(6), origFace = new Array(6);
  for (let f = 0; f < 6; f++) {
    const n = matVec(M, FACE_NORMAL[f]);
    const g = FACE_NORMAL.findIndex((nn) => nn[0] === n[0] && nn[1] === n[1] && nn[2] === n[2]);
    sigmaFace[f] = g; origFace[g] = f;
  }
  return { pi, sigmaFace, origFace };
}
const FACES = 'URFDLB';
export function rotateFacelets(s: string, rot: Rotation): string {
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[i] = FACES[rot.sigmaFace[FACES.indexOf(s[rot.pi[i]])]];
  return out.join('');
}
// Identity plus the 90-degree roll about the x-axis that puts the F/B axis
// on U/D. (The inverse roll would put B on U; the same two axes.)
export const ROTATIONS: (Rotation | null)[] = [
  null,
  makeRotation([[1, 0, 0], [0, 0, -1], [0, 1, 0]]),  // +90 about x: U->F, F->D
];

// ------------------------------------------------------------------ solving one cube
// Tuning (fixed constants, not the clock): the node budget is the whole search
// budget for one cube, shared by its orientations.
const NODES_PER_CUBE = 15000000;
const FIRST_TOTAL = 22; // the first solution may be this long; the search then improves it
const STOP_LEN = 18; // stop trying orientations once the best is this short

export // The inverse cube: solving it and inverting the answer solves the original
// with the same length. Its two-phase search walks a different tree, so it is
// a genuinely different attempt at the same cube.
function invertCube(c: { cp: number[]; co: number[]; ep: number[]; eo: number[] }): { cp: number[]; co: number[]; ep: number[]; eo: number[] } {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[c.cp[i]] = i; co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[c.ep[i]] = i; eo[c.ep[i]] = c.eo[i]; }
  return { cp, co, ep, eo };
}
// Map a solution for a rotated and/or inverted cube back to the original: undo
// the rotation (a move on face g is a move on face origFace[g]), then undo the
// inversion (reverse the order, invert each move).
function mapSolution(moves: number[], rot: Rotation | null, inv: boolean): number[] {
  let out = rot ? moves.map((m) => rot.origFace[MOVE_FACE[m]] * 3 + MOVE_POW[m]) : moves;
  if (inv) out = out.slice().reverse().map((m) => MOVE_FACE[m] * 3 + (2 - MOVE_POW[m]) % 3);
  return out;
}

function solveCube(facelets: string): number[] {
  const totalBudget = NODES_PER_CUBE;
  let best: number[] | null = null;
  let spent = 0;
  // Four attempts: two orientations, each as itself and as its inverse.
  const attempts: { rot: Rotation | null; inv: boolean }[] = [];
  for (const rot of ROTATIONS) { attempts.push({ rot, inv: false }, { rot, inv: true }); }
  for (let ai = 0; ai < attempts.length; ai++) {
    const { rot, inv } = attempts[ai];
    const s = rot ? rotateFacelets(facelets, rot) : facelets;
    let cube = fromFacelets(s);
    if (cube === null) return [];
    if (inv) cube = invertCube(cube);
    // Split what is left of the budget evenly over the attempts still to try,
    // so an early attempt cannot starve the later ones.
    const remaining = attempts.length - ai;
    const budget = Math.max(1, Math.min(totalBudget - spent, Math.ceil((totalBudget - spent) / remaining)));
    const sol = solveCoords(cube, budget, FIRST_TOTAL);
    spent += lastNodesUsed;
    if (sol !== null) {
      const mapped = mapSolution(sol, rot, inv);
      if (best === null || mapped.length < best.length) best = mapped;
      if (best.length <= STOP_LEN) break;
    }
    // An attempt that spent its share stops only that attempt: the remaining
    // attempts still get theirs. Only the whole budget being spent ends this.
    if (spent >= totalBudget) break;
  }
  if (best !== null) return best;
  // Fallback: a second, deeper pass on the unrotated cube, still node-bounded.
  const cube = fromFacelets(facelets);
  if (cube === null) return [];
  const sol = solveCoords(cube, 1200000, 24);
  return sol ?? [];
}

// ------------------------------------------------------------------ driver
export function main(): void {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  buildTables();
  buildPruning();
  for (const id of readdirSync(I).sort()) {
    let moves: number[] = [];
    try {
      const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
      moves = solveCube(facelets);
    } catch {
      moves = [];
    }
    // Self-check: never write a solution that does not solve the cube.
    try {
      const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
      const cube = fromFacelets(facelets);
      if (cube !== null) {
        for (const m of moves) applyMove(cube, m);
        if (!isSolved(cube)) moves = [];
      }
    } catch {
      moves = [];
    }
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), moves.map((m) => MOVE_NAME[m]).join(' ') + '\n');
  }
}

// Dev-only: expose tables for debugging (harmless when run as a program).
export const DEBUG_TABLES = { get twistPrun() { return twistPrun; }, get flipPrun() { return flipPrun; }, get slicePrun() { return slicePrun; }, get cpermPrun() { return cpermPrun; }, get epermPrun() { return epermPrun; }, get spermPrun() { return spermPrun; }, get twistFlipPrun() { return twistFlipPrun; }, get cpSpPrun() { return cpSpPrun; }, get twistMove() { return twistMove; }, get flipMove() { return flipMove; }, get sliceMove() { return sliceMove; }, get cpermMove() { return cpermMove; }, get epermMove() { return epermMove; }, get spermMove() { return spermMove; }, get lastNodesUsed() { return lastNodesUsed; }, get searchAborted() { return searchAborted; }, get dbg() { return { p1: dbgP1Nodes, sub: dbgSubgroupNodes, p2calls: dbgP2Calls, p2nodes: dbgP2NodesTotal }; } };

// Run the driver only when this file is the program being run, so the solver
// can also be imported (for tests) without solving.
import { pathToFileURL } from 'node:url';
const isMainEntry = (() => {
  try {
    if (!process.argv[1]) return false;
    if (pathToFileURL(process.argv[1]).href === import.meta.url) return true;
    // Fallback for any path spelling the grader might use.
    return process.argv[1].endsWith('main.ts');
  } catch {
    return false;
  }
})();
if (isMainEntry) main();
