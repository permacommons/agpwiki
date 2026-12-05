import type MarkdownIt from 'markdown-it';

// CriticMarkup's insertion, deletion and substitution marks, used by
// proposals to show how a guideline's text would change:
// {++added++}, {--removed--} and {~~old~>new~~}.
export const CHANGE_ADDED_CLASS = 'change-added';
export const CHANGE_REMOVED_CLASS = 'change-removed';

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
