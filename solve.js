// solve.js — a fast drop-in for makefun-diff 1.0.0.
//
// run({ old, new }) returns exactly the patch string makefun-diff 1.0.0
// returns for the two texts: a first line
//   makefun-diff/1 old=N new=M hunks=H deleted=D inserted=I
// then one hunk per change run, each showing up to 3 kept lines of context
// on either side, with hunks merged when at most 6 kept lines lie between
// two change runs. Lines are cut after every "\n" (a "\r" is part of its
// line); a last line with no "\n" is a line too, written with one and
// followed by a line "%". The edit script is Myers's greedy search with
// make.fun's tie-break: on each diagonal the path reaching furthest into
// the old text wins, and a deletion wins a tie with an insertion.
//
// Speed comes from three choices:
//  1. lines are interned to small integers once, so the search compares
//     integers instead of strings;
//  2. the search keeps its V arrays in Int32Arrays and stores one snapshot
//     per edit distance, then walks the script back from the end — no path
//     object is allocated per step the way a linked-list search does;
//  3. the common prefix and suffix are trimmed on integers before the
//     search, so the search only ever runs on the lines that changed.

const KEEP = 0;
const DEL = 1;
const INS = 2;
const CONTEXT = 3;

/**
 * Myers's greedy search on the interned middle lines, returning the edit
 * runs [{ kind, count }] in order: KEEP for a kept run, DEL for deleted
 * old lines, INS for inserted new lines. aIds/bIds hold the interned line
 * ids; the middle runs from aOff/bOff for n1/m1 lines. The search is the
 * reference's, step for step: for d = 0, 1, 2, ... and each diagonal
 * k = x - y from -d to d in steps of 2, the furthest point a path of d
 * edits reaches on k is one old line past the (d-1)-point on k - 1 (a
 * deletion) or one new line past the (d-1)-point on k + 1 (an insertion),
 * whichever lies further into the old text, the deletion when both reach
 * the same point; a move past either text's end is no candidate; from
 * that point the path follows every run of equal lines as far as it goes;
 * the first path to reach both ends is the script.
 *
 * Storage: two Int32Array V rows, prev and cur, plus one snapshot slice
 * per distance so the script can be walked back afterwards. A row's
 * entry is x + 1, the old lines consumed plus one, so 0 means "no path
 * here" and the rows never need clearing: every slot a distance writes
 * is written, and a slot no distance wrote is still 0.
 */
function editRuns(aIds, bIds, aOff, bOff, n1, m1) {
  const maxD = n1 + m1;
  const off = maxD + 1;
  const width = 2 * maxD + 3;
  const snapshots = [];
  let prev = new Int32Array(width);
  let cur = new Int32Array(width);

  // d = 0: the snake from (0, 0) on diagonal 0.
  let x = 0;
  let y = 0;
  while (x < n1 && y < m1 && aIds[aOff + x] === bIds[bOff + y]) {
    x++;
    y++;
  }
  prev[off] = x + 1;
  snapshots[0] = new Int32Array([x + 1]);
  let D = -1;
  if (x === n1 && y === m1) {
    D = 0;
  } else {
    for (let d = 1; d <= maxD; d++) {
      for (let k = -d; k <= d; k += 2) {
        const vDown = prev[off + k - 1];
        const vRight = prev[off + k + 1];
        const xd = vDown > 0 && vDown <= n1 ? vDown : -1;
        const xi = vRight > 0 && vRight - 1 - k <= m1 ? vRight - 1 : -1;
        let xx;
        if (xd >= 0 && xi >= 0) xx = xd >= xi ? xd : xi;
        else if (xd >= 0) xx = xd;
        else if (xi >= 0) xx = xi;
        else {
          cur[off + k] = 0;
          continue;
        }
        let yy = xx - k;
        while (xx < n1 && yy < m1 && aIds[aOff + xx] === bIds[bOff + yy]) {
          xx++;
          yy++;
        }
        cur[off + k] = xx + 1;
        if (xx === n1 && yy === m1) {
          D = d;
          break;
        }
      }
      snapshots[d] = cur.slice(off - d, off + d + 1);
      if (D >= 0) break;
      const tmp = prev;
      prev = cur;
      cur = tmp;
    }
  }
  if (D < 0) throw new Error('diff-speed: the search ended without reaching both ends');

  // Walk the script back from (n1, m1), one edit at a time, bounded by the
  // point the previous distance's snake ended at — the same bound the
  // forward search's own snake stopped at.
  const rev = [];
  const pushRev = (kind) => {
    const last = rev[rev.length - 1];
    if (last !== undefined && last[0] === kind) last[1]++;
    else rev.push([kind, 1]);
  };
  let X = n1;
  let Y = m1;
  let k = n1 - m1;
  for (let d = D; d >= 1; d--) {
    const vd = snapshots[d - 1];
    const idx = (kk) => kk + (d - 1);
    let del;
    if (k === -d) del = false;
    else if (k === d) del = true;
    else {
      const vDown = vd[idx(k - 1)];
      const vRight = vd[idx(k + 1)];
      const xd = vDown > 0 && vDown <= n1 ? vDown : -1;
      const xi = vRight > 0 && vRight - 1 - k <= m1 ? vRight - 1 : -1;
      del = xd >= 0 && xi >= 0 ? xd >= xi : xd >= 0;
    }
    let prevX;
    let prevY;
    if (del) {
      prevX = vd[idx(k - 1)] - 1;
      prevY = prevX - (k - 1);
      while (X > prevX + 1 && Y > prevY && aIds[aOff + X - 1] === bIds[bOff + Y - 1]) {
        X--;
        Y--;
        pushRev(KEEP);
      }
      X--;
      pushRev(DEL);
      k--;
    } else {
      prevX = vd[idx(k + 1)] - 1;
      prevY = prevX - (k + 1);
      while (X > prevX && Y > prevY + 1 && aIds[aOff + X - 1] === bIds[bOff + Y - 1]) {
        X--;
        Y--;
        pushRev(KEEP);
      }
      Y--;
      pushRev(INS);
      k++;
    }
  }
  while (X > 0 && Y > 0 && aIds[aOff + X - 1] === bIds[bOff + Y - 1]) {
    X--;
    Y--;
    pushRev(KEEP);
  }
  rev.reverse();
  return rev;
}

/** make.fun's own patch of input.old into input.new. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('diff-speed: the input is { old, new }, two strings');
  }
  const aParts = input.old.split('\n');
  const bParts = input.new.split('\n');
  const aLast = aParts.length - 1;
  const bLast = bParts.length - 1;
  const n = aLast + (aParts[aLast] !== '' ? 1 : 0);
  const m = bLast + (bParts[bLast] !== '' ? 1 : 0);

  // Intern every line to a small integer. A line's identity is its text
  // plus whether it ends in "\n": the id is base * 2 + (ends in "\n" ? 1 : 0),
  // so a bare last line never collides with the same text mid-file.
  const bases = new Map();
  let nextBase = 0;
  const aIds = new Int32Array(n);
  const bIds = new Int32Array(m);
  for (let i = 0; i < n; i++) {
    const part = aParts[i];
    let base = bases.get(part);
    if (base === undefined) {
      base = nextBase++;
      bases.set(part, base);
    }
    aIds[i] = base * 2 + (i < aLast ? 1 : 0);
  }
  for (let i = 0; i < m; i++) {
    const part = bParts[i];
    let base = bases.get(part);
    if (base === undefined) {
      base = nextBase++;
      bases.set(part, base);
    }
    bIds[i] = base * 2 + (i < bLast ? 1 : 0);
  }

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && aIds[prefix] === bIds[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && aIds[n - 1 - suffix] === bIds[m - 1 - suffix]) suffix++;
  const n1 = n - prefix - suffix;
  const m1 = m - prefix - suffix;

  const runs = [];
  if (prefix > 0) runs.push([KEEP, prefix]);
  if (n1 === 0 && m1 === 0) {
    // Identical in the middle: nothing more to run.
  } else if (n1 === 0) {
    runs.push([INS, m1]);
  } else if (m1 === 0) {
    runs.push([DEL, n1]);
  } else {
    runs.push(...editRuns(aIds, bIds, prefix, prefix, n1, m1));
  }
  if (suffix > 0) runs.push([KEEP, suffix]);

  // The change runs: each a stretch of deletions and insertions between
  // two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const [kind, count] of runs) {
    if (kind === KEEP) {
      o += count;
      p += count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (kind === DEL) {
      c.dels += count;
      o += count;
      deleted += count;
    } else {
      c.ins += count;
      p += count;
      inserted += count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }

  // A line as the patch writes it: its op, the line, a newline, and "%" on
  // a line of its own when it had none.
  const writtenOld = (op, i) => (i < aLast ? `${op}${aParts[i]}\n` : `${op}${aParts[i]}\n%\n`);
  const writtenNew = (op, i) => (i < bLast ? `${op}${bParts[i]}\n` : `${op}${bParts[i]}\n%\n`);

  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(writtenOld('=', at));
      for (let i = 0; i < c.dels; i++) out.push(writtenOld('-', c.o + i));
      for (let i = 0; i < c.ins; i++) out.push(writtenNew('+', c.p + i));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(writtenOld('=', at));
  }
  return out.join('');
}
