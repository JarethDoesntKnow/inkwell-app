import { allLines, lineText, type Line, type ScriptDoc } from '../../model.js';

export type WordOp = { op: 'same' | 'add' | 'del'; text: string };
export interface LineDiff {
  op: 'same' | 'add' | 'del' | 'change';
  a?: Line;
  b?: Line;
  words?: WordOp[];
}

function lcs<T>(a: T[], b: T[], eq: (x: T, y: T) => boolean): [number, number][] {
  const n = a.length;
  const m = b.length;
  // trim common prefix/suffix for speed
  let pre = 0;
  while (pre < n && pre < m && eq(a[pre], b[pre])) pre++;
  let suf = 0;
  while (suf < n - pre && suf < m - pre && eq(a[n - 1 - suf], b[m - 1 - suf])) suf++;
  const A = a.slice(pre, n - suf);
  const B = b.slice(pre, m - suf);
  const pairs: [number, number][] = [];
  for (let i = 0; i < pre; i++) pairs.push([i, i]);
  if (A.length && B.length) {
    if (A.length * B.length > 4e6) {
      // too big: greedy alignment
      let j = 0;
      for (let i = 0; i < A.length && j < B.length; i++) {
        const k = B.findIndex((y, idx) => idx >= j && eq(A[i], y));
        if (k >= 0) {
          pairs.push([pre + i, pre + k]);
          j = k + 1;
        }
      }
    } else {
      const dp: Uint32Array[] = Array.from({ length: A.length + 1 }, () => new Uint32Array(B.length + 1));
      for (let i = A.length - 1; i >= 0; i--) for (let j = B.length - 1; j >= 0; j--) dp[i][j] = eq(A[i], B[j]) ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      let i = 0;
      let j = 0;
      while (i < A.length && j < B.length) {
        if (eq(A[i], B[j])) {
          pairs.push([pre + i, pre + j]);
          i++;
          j++;
        } else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
        else j++;
      }
    }
  }
  for (let k = suf; k > 0; k--) pairs.push([n - k, m - k]);
  return pairs;
}

export function diffWords(a: string, b: string): WordOp[] {
  const ta = a.match(/\s+|[^\s]+/g) || [];
  const tb = b.match(/\s+|[^\s]+/g) || [];
  const pairs = lcs(ta, tb, (x, y) => x === y);
  const out: WordOp[] = [];
  let i = 0;
  let j = 0;
  const push = (op: WordOp['op'], text: string) => {
    const last = out[out.length - 1];
    if (last && last.op === op) last.text += text;
    else out.push({ op, text });
  };
  for (const [pi, pj] of [...pairs, [ta.length, tb.length] as [number, number]]) {
    while (i < pi) push('del', ta[i++]);
    while (j < pj) push('add', tb[j++]);
    if (pi < ta.length && pj < tb.length) {
      push('same', ta[pi]);
      i = pi + 1;
      j = pj + 1;
    }
  }
  return out;
}

/** Compare two versions line by line (by stable line id, falling back to text). */
export function diffDocs(a: ScriptDoc, b: ScriptDoc): LineDiff[] {
  const la = [...allLines(a)];
  const lb = [...allLines(b)];
  const idsShared = la.some((l) => lb.some((m) => m.id === l.id));
  const eq = idsShared ? (x: Line, y: Line) => x.id === y.id : (x: Line, y: Line) => x.type === y.type && lineText(x) === lineText(y);
  const pairs = lcs(la, lb, eq);
  const out: LineDiff[] = [];
  let i = 0;
  let j = 0;
  for (const [pi, pj] of [...pairs, [la.length, lb.length] as [number, number]]) {
    while (i < pi) out.push({ op: 'del', a: la[i++] });
    while (j < pj) out.push({ op: 'add', b: lb[j++] });
    if (pi < la.length && pj < lb.length) {
      const x = la[pi];
      const y = lb[pj];
      const tx = lineText(x);
      const ty = lineText(y);
      if (tx === ty && x.type === y.type) out.push({ op: 'same', a: x, b: y });
      else out.push({ op: 'change', a: x, b: y, words: diffWords(tx, ty) });
      i = pi + 1;
      j = pj + 1;
    }
  }
  return out;
}

export function diffSummary(d: LineDiff[]): { added: number; removed: number; changed: number } {
  return {
    added: d.filter((x) => x.op === 'add').length,
    removed: d.filter((x) => x.op === 'del').length,
    changed: d.filter((x) => x.op === 'change').length,
  };
}
