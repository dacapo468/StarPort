// Line diffs for text that changed on disk: common lines at both ends are skipped and the middle is
// compared line by line, so an edit at the top and one at the bottom stay two separate changes.

// Where `after` differs from `before`, as hunks: before's lines [from, to) become `lines`, which
// stand at line `at` of after (all 0-based). Hunks are in order with an unchanged line between them.
export function lineHunks(before, after) {
  const a = before.split('\n'), b = after.split('\n');
  let start = 0, endA = a.length, endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const A = a.slice(start, endA), B = b.slice(start, endB), n = A.length, m = B.length;
  if (!n && !m) return [];
  if (!n || !m || n * m > 250000) return [{ from: start, to: endA, at: start, lines: B }];
  const table = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) table[i][j] = A[i] === B[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
  const hunks = [];
  let open = null;
  for (let i = 0, j = 0; i < n || j < m;) {
    if (i < n && j < m && A[i] === B[j]) { if (open) hunks.push(open); open = null; i++; j++; continue; }
    open ??= { from: start + i, to: start + i, at: start + j, lines: [] };
    if (j >= m || (i < n && table[i + 1][j] >= table[i][j + 1])) open.to = start + ++i;
    else open.lines.push(B[j++]);
  }
  if (open) hunks.push(open);
  return hunks;
}

// The new text's lines that are not in the old one; a pure deletion marks where it was.
export function changedLines(before, after) {
  const hunks = lineHunks(before, after), lines = hunks.flatMap(h => h.lines.map((_, k) => h.at + k + 1));
  if (lines.length) return lines;
  const count = after.split('\n').length, at = hunks[0]?.at ?? count;
  return [at < count ? at + 1 : count];
}

// The same hunks as character changes { from, to, insert } on `before`, so an editor can apply them
// one by one and the caret between them stays where it is.
export function textChanges(before, after) {
  const rows = before.split('\n'), starts = [0];
  for (const row of rows) starts.push(starts.at(-1) + row.length + 1);
  const n = rows.length, end = i => starts[i + 1] - 1;
  return lineHunks(before, after).map(({ from, to, lines }) => {
    const insert = lines.join('\n');
    if (from < to) {
      if (lines.length) return { from: starts[from], to: end(to - 1), insert };
      if (to < n) return { from: starts[from], to: starts[to], insert: '' };
      return from > 0 ? { from: end(from - 1), to: end(to - 1), insert: '' } : { from: 0, to: before.length, insert: '' };
    }
    return from < n ? { from: starts[from], to: starts[from], insert: insert + '\n' } : { from: before.length, to: before.length, insert: '\n' + insert };
  });
}

// Unsaved edits here (mine) and a change on disk (theirs), both made from `base`: joined when no line
// is changed by both and they do not touch; otherwise null, for the user to decide.
export function mergeLines(base, mine, theirs) {
  if (theirs === base || theirs === mine) return mine;
  if (mine === base) return theirs;
  const hunks = [...lineHunks(base, mine), ...lineHunks(base, theirs)].sort((x, y) => x.from - y.from || x.to - y.to);
  for (let k = 1; k < hunks.length; k++) if (hunks[k].from <= hunks[k - 1].to) return null;
  const rows = base.split('\n'), out = [];
  let at = 0;
  for (const hunk of hunks) { out.push(...rows.slice(at, hunk.from), ...hunk.lines); at = hunk.to; }
  out.push(...rows.slice(at));
  return out.join('\n');
}
