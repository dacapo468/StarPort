import assert from 'node:assert/strict';
import test from 'node:test';
import { findPdfToken, refineSyncTex } from '../public/latex/synctex-refine.js';

function click(text, word) {
  const offset = text.indexOf(word);
  assert.ok(offset >= 0, word);
  return { text, offset };
}

function lands(lines, syncLine, pdf, word, line, sourceWord = word) {
  const column = lines[line - 1].indexOf(sourceWord);
  assert.ok(column >= 0);
  assert.deepEqual(refineSyncTex(lines.join('\n'), syncLine, click(pdf, word)),
    { line, column, length: sourceWord.length, refined: true });
}

test('hard lines, unsaved insertions, and repeated words are resolved using the click and its neighbors', () => {
  const lines = ['% unsaved first line', '', 'We measured the first spectrum.',
    'Later the second detector measured the narrow resonance.', 'Finally the apparatus was calibrated.'];
  const pdf = lines.slice(2).join(' ');
  const result = refineSyncTex(lines.join('\n'), 3, click(pdf, 'the narrow'));
  assert.equal(result.column, lines[3].lastIndexOf('the'));
  lands(lines, 6, pdf, 'apparatus', 5);
});

test('visible arguments of custom macros, captions, and footnotes retain physical lines', () => {
  const lines = [String.raw`\redtext{The colored paragraph begins with a first sentence.`,
    'The next line contains evidence.}', String.raw`\bluetext{A separate colored paragraph contains the opening statement.`,
    ...Array(30).fill(''), 'The second paragraph introduces the central example.}',
    String.raw`\textcolor{MidnightBlue}{Experimental results`, 'were checked independently.}',
    String.raw`The paper\footnote{More details follow in the appendix`, 'under experimental conditions.} continues.',
    String.raw`\caption[Short metadata]{An overview of several modes`, 'that match observations.}'];
  lands(lines, 2, 'The colored paragraph begins with a first sentence. The next line contains evidence.', 'begins', 1);
  lands(lines, 34, 'A separate colored paragraph contains the opening statement.', 'opening', 3);
  lands(lines, 36, 'Experimental results were checked independently.', 'results', 35);
  lands(lines, 38, 'More details follow in the appendix under experimental conditions.', 'More', 37);
  lands(lines, 40, 'Figure 1 An overview of several modes that match observations.', 'overview', 39);
});

test('a generated caption label leaves a single source word on the SyncTeX line', () => {
  const lines = [String.raw`\includegraphics{plot.pdf}`, String.raw`\caption{Map}`];
  lands(lines, 2, '(a) Map', 'Map', 2);
  lands(lines, 1, '(a) Map', 'Map', 2);
  const wrapped = [String.raw`\includegraphics{plot.pdf}`, String.raw`\caption[metadata]{`, '  3D-view', '}', String.raw`\end{figure}`];
  for (const line of [1, 3, 5]) lands(wrapped, line, 'FIG. 1. 3D-view', '3D-view', 3);
  lands([String.raw`\caption{Model1}`], 1, '(a) Model1', 'Model1', 1);
  assert.deepEqual(refineSyncTex('Photo\nModel1', 1, click('(a) Model1', 'Model1')), { line: 1, refined: false });
});

test('references, citations, literal brackets and mathematical symbols provide context', () => {
  const lines = [String.raw`The remote result agrees with independent observations.`,
    String.raw`The measured result [Eqs.~(\eqref{eq:never-visible})] agrees with theory~\citep[see][chap.~2]{referencekey}.`,
    String.raw`The final result \ref{hiddenkey} matches simulated observations.`,
    String.raw`\begin{align}`,
    String.raw`  \alpha &= 131312 + \mathbf{m}\\`,
    String.raw`  \beta &= 232323 + \operatorname{rank}(M) \notag\\`,
    String.raw`  \gamma &\leq 343434 + \mathcal{N}`,
    String.raw`\end{align}`];
  lands(lines, 1, 'The measured result [Eqs. (9)] agrees with theory (12).', 'agrees', 2);
  lands(lines, 2, 'The final result 7 matches simulated observations.', 'matches', 3);
  lands(lines, 8, 'α = 131312 + m β = 232323 + rank(M) γ ≤ 343434 + 𝒩', '232323', 6);
  lands(lines, 8, 'γ ≤ 343434 + 𝒩', '≤', 7, String.raw`\leq`);
});

test('context can bridge a short inline formula whose extracted glyphs are split', () => {
  const lines = ['The detector confirms the lower bounds.', String.raw`Initial conditions $\frac{x}{y}$ confirm the upper bounds.`];
  lands(lines, 1, 'Initial conditions x y confirm the upper bounds.', 'confirm', 2);
  const source = 'One exact phrase.\nAn empty middle.\nOne exact phrase.';
  assert.deepEqual(refineSyncTex(source, 2, click('One exact phrase.', 'exact')), { line: 2, refined: false });
});

test('punctuation, spaces, generated references and fused scripts use unmarked neighboring anchors', () => {
  const lines = [
    String.raw`\redtext{The optical apparatus, calibrated carefully, emitted photons.`,
    String.raw`Compare these results \eqref{equation} for well controlled systems.`,
    String.raw`Recent independent measurements \cite{earlier} confirm the same transition.`,
    String.raw`The effective operator $H_{\mathrm{bot}}^2$ controls emission from the sample.`,
    'The final line closes the argument.}'
  ];
  const cases = [
    [1, 'The optical apparatus, calibrated carefully, emitted photons.', ',', 'apparatus'],
    [1, 'The optical apparatus, calibrated carefully, emitted photons.', ' carefully', 'calibrated'],
    [2, 'Compare these results (9) for well controlled systems.', '9', 'results'],
    [3, 'Recent independent measurements [12] confirm the same transition.', '12', 'measurements'],
    [4, 'The effective operator Hbot2 controls emission from the sample.', 'Hbot2', 'operator']
  ];
  for (const [line, pdf, hit, left] of cases) {
    const column = lines[line - 1].indexOf(left) + left.length;
    assert.deepEqual(refineSyncTex(lines.join('\n'), 5, click(pdf, hit)), { line, column, length: 0, refined: true });
  }
  const right = 'The effective operator Hbot2 controls emission from the sample.';
  lands(lines, 5, right, 'controls', 4);
  assert.deepEqual(refineSyncTex(lines.join('\n'), 5, click('        The optical apparatus', '   ')),
    { line: 5, refined: false });
  const repeated = 'The optical apparatus, calibrated carefully.\n\nThe optical apparatus, calibrated carefully.';
  assert.deepEqual(refineSyncTex(repeated, 2, click('The optical apparatus, calibrated carefully.', ',')),
    { line: 2, refined: false });
});

test('literal commutator brackets, row lengths and two-argument math remain searchable', () => {
  const lines = [
    String.raw`\noindent [Eqs. (1)] show the optical results.`,
    String.raw`The series continues \dots [1] under reasonable assumptions.`,
    String.raw`The expression $C = \bigl[H, O\bigr] + R$ connects measured quantities.`,
    String.raw`\begin{align}`,
    String.raw` P &= 131312 \\[6pt]`,
    String.raw` Q &= 232323 + \frac{343434}{454545} + \binom{565656}{676767}`,
    String.raw`\end{align}`,
    'P = 909090 Q = 232323',
    String.raw`\caption[Unprinted heading]{Visible optical results.}`
  ];
  lands(lines, 4, '[Eqs. (1)] show the optical results.', 'Eqs', 1);
  lands(lines, 4, 'The series continues … [1] under reasonable assumptions.', '1', 2);
  lands(lines, 5, 'The expression C = [H, O] + R connects measured quantities.', 'H', 3);
  lands(lines, 8, 'P = 131312 Q = 232323', 'Q', 6);
  for (const word of ['343434', '454545', '565656', '676767']) {
    lands(lines, 7, 'Q = 232323 + 343434 454545 + 565656 676767', word, 6);
  }
  lands(lines, 8, 'Visible optical results.', 'Visible', 9);
  assert.deepEqual(refineSyncTex(lines.join('\n'), 8, click('Unprinted heading in the margin', 'Unprinted')),
    { line: 8, refined: false });
});

test('a paragraph-ending empty line favors the preceding paragraph when exact context ties', () => {
  const lines = ['The measured optical result follows.', '', 'The measured optical result follows.'];
  lands(lines, 2, lines[0], 'optical', 1);
});

test('UTF-16 positions survive line breaks, soft and hard hyphens, ligatures and accents', () => {
  const lines = [String.raw`😀 Efficient mul\-tiplication improved low-energy measurements.`,
    String.raw`A Caf\'{e} and an na\"ive choice introduced a 10\% margin.`];
  const pdf = 'Eﬃcient mul-\ntiplication improved low-\nenergy measurements. A Cafe\u0301 and an naïve choice introduced a 10% margin.';
  lands(lines, 2, pdf, 'tiplication', 1, String.raw`mul\-tiplication`);
  lands(lines, 2, pdf, 'energy', 1, 'low-energy');
  lands(lines, 1, pdf, 'Cafe', 2, String.raw`Caf\'{e`);
  lands(lines, 1, pdf, 'naïve', 2, String.raw`na\"ive`);
  lands(lines, 2, pdf, '%', 2, String.raw`\%`);
});

test('unspaced CJK context lands on the correct repeated character and source line', () => {
  const lines = ['实验的第一行介绍体系。', '实验的第二行讨论测量过程。', '实验的第三行总结结果。'];
  lands(lines, 3, lines.join('\n'), '测', 2);
  const outcome = refineSyncTex(lines.join('\n'), 3, click(lines.join('\n'), '实验的第二行'));
  assert.equal(outcome.line, 2);
  assert.equal(outcome.column, 0);
});

test('invisible arguments, comments, boundaries and ambiguous contexts fall back', () => {
  const lines = [String.raw`\section{Previous chapter}`, 'Hidden needle describes an earlier result.',
    String.raw`\section{Current chapter}`, '% Hidden needle appears in a comment.',
    String.raw`\includegraphics[alt={Hidden needle}]{Hidden needle} \label{Hidden needle}`,
    String.raw`\href{Hidden needle}{A visible fragment} \texorpdfstring{shown text}{Hidden needle}`,
    String.raw`\phantom{Hidden needle} \colorbox{Hidden needle}{an explanation}`,
    'The the the.'];
  const source = lines.join('\r\n');
  const fallback = { line: 7, refined: false };
  for (const context of [null, click('The', 'The'), click('Hidden needle', 'needle'),
    click('Generated content from elsewhere', 'content'), { text: 'a', offset: -1 }]) {
    assert.deepEqual(refineSyncTex(source, 7, context), fallback);
  }
  lands(lines, 7, 'A visible fragment', 'visible', 6);
  lands(lines, 7, 'shown text', 'shown', 6);
});

test('a long wrapped physical line retains its column and the search stays bounded', () => {
  const lines = ['An unrelated paragraph.', 'same wording '.repeat(100) + 'near the final optical resonance of the sample.'];
  lands(lines, 2, 'near the final optical resonance of the sample.', 'resonance', 2);
  const muchText = Array(3000).fill('One physical line with typical prose and several tokens.');
  muchText[50] = 'Only here is the unique source fragment.';
  const start = performance.now();
  assert.deepEqual(refineSyncTex(muchText.join('\n'), 1000, click(muchText[50], 'unique')), { line: 1000, refined: false });
  assert.ok(performance.now() - start < 250);
  assert.deepEqual(refineSyncTex('', 1, null), { line: 1, refined: false });
});

test('a section heading returned by the CLI can resolve the preceding wrapped macro', () => {
  const lines = [String.raw`\section{Setup}`, String.raw`\notice{The 2-sphere calculation establishes a correspondence.`,
    ...Array(230).fill(''), 'This is the last visible line.}', String.raw`\section{Next}`];
  lands(lines, lines.length, 'The 2-\nsphere calculation establishes a correspondence.', 'sphere', 2, '2-sphere');
});

test('forward SyncTeX narrows a multiline box using the caret and surrounding prose', () => {
  const source = 'The apparatus measured the spectrum independently. The optical probe measured the resonance twice.';
  const rows = [
    { text: 'The apparatus measured the spectrum independently.', eligible: true },
    { text: 'The optical probe measured the resonance twice.', eligible: true }
  ];
  const match = findPdfToken(source, 1, source.lastIndexOf('measured'), [{page: 3, rows}]);
  assert.equal(match.page, 3);
  assert.equal(match.row, rows[1]);
  assert.equal(match.row.text.slice(match.from, match.to), 'measured');
  assert.equal(findPdfToken(source, 1, source.lastIndexOf('measured'), [{page: 3, rows: [rows[1], rows[1]]}]), null);
});

test('forward SyncTeX keeps a CJK character under the UTF-16 caret', () => {
  const text = '量子计算讨论实验结果。';
  const hit = findPdfToken(text, 1, text.indexOf('实'), [{ page: 1, rows: [{text, eligible: true}] }]);
  assert.equal(hit.row.text.slice(hit.from, hit.to), '实');
  const row = { text: 'Overview', eligible: true };
  assert.equal(findPdfToken(row.text, 1, row.text.length, [{ page: 1, rows: [row] }]).row, row);
});

test('forward SyncTeX uses nearby words for unprinted or differently extracted source', () => {
  const text = String.raw`Independent trials confirm $O(\sqrt{N})$, supporting the expected outcome~\ref{thm:result}.`;
  const label = String.raw`\label{a-label-with-` + 'a-very-long-qualifier-'.repeat(18) + '}';
  const reference = String.raw`\cite{` + Array.from({ length: 27 }, (_, n) => 'paper' + n).join(',') + '}';
  const sources = [
    [text, '$', 'Independent trials confirm Ω√N, supporting the expected outcome 7.'],
    [text, 'O(', 'Independent trials confirm Ω√N, supporting the expected outcome 7.'],
    [text, '\\ref', 'Independent trials confirm Ω√N, supporting the expected outcome 7.'],
    [text, ',', 'Independent trials confirm Ω√N, supporting the expected outcome 7.'],
    [label + ' Independent trials confirm the expected outcome.', 'a-very-long', 'Independent trials confirm the expected outcome.'],
    ['Independent trials confirm ' + reference + ' the expected outcome.', 'paper13', 'Independent trials confirm 1 3 5 7 9 11 13 15 the expected outcome.'],
    [' '.repeat(80) + 'Independent trials confirm the expected outcome.', '   ', 'Independent trials confirm the expected outcome.']
  ];
  for (const [source, caret, printed] of sources) {
    const row = { text: printed, eligible: true };
    const hit = findPdfToken(source, 1, source.indexOf(caret), [{ page: 1, rows: [row] }]);
    assert.ok(hit?.row === row && hit.matches >= 2, caret);
  }
  assert.equal(findPdfToken(label + '\nIndependent trials confirm the expected outcome.', 1, 40,
    [{ page: 1, rows: [{ text: 'Independent trials confirm the expected outcome.', eligible: true }] }]), null);
});

test('SyncTeX favors the box on a context tie and stronger exact text on the next page', () => {
  const text = '量子态投影留下一个综合征向量用于后续的纠错过程。';
  const caret = text.indexOf('综');
  const page = (number, text, eligible) => ({ page: number, rows: [{ text, eligible }] });
  const strong = page(9, text, false);
  assert.equal(findPdfToken(text, 1, caret, [strong, page(8, text, true)]).page, 8);
  const weak = page(8, '设定：标签、代表、综合征', true);
  assert.equal(findPdfToken(text, 1, caret, [weak]).matches, 2);
  const precise = findPdfToken(text, 1, caret, [weak, strong]);
  assert.equal(precise.page, 9);
  assert.ok(precise.matches >= 4);
  assert.equal(findPdfToken(text, 1, caret, [weak, strong, page(10, text, false)]).page, 8);
});

test('long rendered citations and formulas bridge to a distinctive phrase', () => {
  lands(['A measurement summarizes different results.', String.raw`A measurement \cite{many,papers} identifies the optical transition.`],
    1, 'A measurement 1 3 5 7 9 11 13 15 identifies the optical transition.', 'measurement', 2);
  lands(['A measurement summarizes different results.', 'A measurement $a + b + c + d + e + f + g$ identifies the optical transition.'],
    1, 'A measurement α β γ δ ε η θ ι κ identifies the optical transition.', 'measurement', 2);
});
