import type MarkdownIt from 'markdown-it';

// CriticMarkup's insertion, deletion and substitution marks, used by
// proposals to show how a guideline's text would change:
// {++added++}, {--removed--} and {~~old~>new~~} inside a paragraph, and
// a line holding only {++ or {-- up to a line holding only ++} or --}
// around any number of paragraphs, lists and headings.
export const CHANGE_ADDED_CLASS = 'change-added';
export const CHANGE_REMOVED_CLASS = 'change-removed';
export const CHANGE_BLOCK_CLASS = 'change-block';

const BLOCK_OPENERS: Record<string, { kind: 'added' | 'removed'; closer: string }> = {
  '{++': { kind: 'added', closer: '++}' },
  '{--': { kind: 'removed', closer: '--}' },
};

type Part = { kind: 'added' | 'removed'; start: number; end: number };

const OPEN_BRACE = 0x7b;
const NESTED_OPENER = /\{(\+\+|--|~~)/;

// Marks don't nest, so a candidate that contains another opener (or is
// empty) is stray text such as "C++" rather than a mark.
const isMarkContent = (content: string) =>
  content.trim() !== '' && !content.startsWith('}') && !NESTED_OPENER.test(content);

const findMark = (src: string, pos: number, max: number): { parts: Part[]; end: number } | null => {
  const opener = src.slice(pos, pos + 3);
  if (opener === '{++' || opener === '{--') {
    const closer = opener === '{++' ? '++}' : '--}';
    const close = src.indexOf(closer, pos + 3);
    if (close < 0 || close + 3 > max || !isMarkContent(src.slice(pos + 3, close))) return null;
    const kind = opener === '{++' ? 'added' : 'removed';
    return { parts: [{ kind, start: pos + 3, end: close }], end: close + 3 };
  }
  if (opener === '{~~') {
    const close = src.indexOf('~~}', pos + 3);
    if (close < 0 || close + 3 > max) return null;
    const arrow = src.indexOf('~>', pos + 3);
    if (arrow < 0 || arrow > close || !isMarkContent(src.slice(pos + 3, close))) return null;
    const parts: Part[] = [];
    if (arrow > pos + 3) parts.push({ kind: 'removed', start: pos + 3, end: arrow });
    if (close > arrow + 2) parts.push({ kind: 'added', start: arrow + 2, end: close });
    if (parts.length === 0) return null;
    return { parts, end: close + 3 };
  }
  return null;
};

export const changeMarksPlugin = () => (md: MarkdownIt) => {
  md.block.ruler.before(
    'fence',
    'change_block',
    (state, startLine, endLine, silent) => {
      if (state.sCount[startLine] - state.blkIndent >= 4) return false;
      const lineText = (line: number) =>
        state.src.slice(state.bMarks[line] + state.tShift[line], state.eMarks[line]).trim();
      const opener = BLOCK_OPENERS[lineText(startLine)];
      if (!opener) return false;

      let closeLine = -1;
      for (let line = startLine + 1; line < endLine; line++) {
        const text = lineText(line);
        // A non-empty line indented less than the block ends the
        // surrounding list item or quote, so the mark can't continue.
        if (text !== '' && state.sCount[line] < state.blkIndent) break;
        if (text === opener.closer && state.sCount[line] - state.blkIndent < 4) {
          closeLine = line;
          break;
        }
      }
      if (closeLine < 0) return false;
      if (silent) return true;

      const tag = opener.kind === 'added' ? 'ins' : 'del';
      const className = opener.kind === 'added' ? CHANGE_ADDED_CLASS : CHANGE_REMOVED_CLASS;
      const open = state.push(`change_${opener.kind}_block_open`, tag, 1);
      open.block = true;
      open.attrs = [['class', `${className} ${CHANGE_BLOCK_CLASS}`]];
      open.map = [startLine, closeLine + 1];

      const parentType = state.parentType;
      const lineMax = state.lineMax;
      state.parentType = 'change_block' as typeof state.parentType;
      state.lineMax = closeLine;
      state.md.block.tokenize(state, startLine + 1, closeLine);
      state.parentType = parentType;
      state.lineMax = lineMax;

      const close = state.push(`change_${opener.kind}_block_close`, tag, -1);
      close.block = true;
      state.line = closeLine + 1;
      return true;
    },
    { alt: ['paragraph', 'reference', 'blockquote', 'list'] }
  );

  md.inline.ruler.before('emphasis', 'change_marks', (state, silent) => {
    if (state.src.charCodeAt(state.pos) !== OPEN_BRACE) return false;
    const mark = findMark(state.src, state.pos, state.posMax);
    if (!mark) return false;
    if (!silent) {
      for (const part of mark.parts) {
        const tag = part.kind === 'added' ? 'ins' : 'del';
        const open = state.push(`change_${part.kind}_open`, tag, 1);
        open.attrs = [['class', part.kind === 'added' ? CHANGE_ADDED_CLASS : CHANGE_REMOVED_CLASS]];
        const pos = state.pos;
        const max = state.posMax;
        state.pos = part.start;
        state.posMax = part.end;
        state.md.inline.tokenize(state);
        state.pos = pos;
        state.posMax = max;
        state.push(`change_${part.kind}_close`, tag, -1);
      }
    }
    state.pos = mark.end;
    return true;
  });
};
