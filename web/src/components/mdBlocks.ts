// Where the Markdown of a reply still being written splits into top-level blocks that text written after them cannot
// change: before a line that starts with a letter, a heading mark or a code fence, after a blank line, outside a fence and
// before any HTML block (which may run over blank lines). Each split stays as the text grows, so a block before the last
// is drawn once.
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const START = /^(\p{L}|#|`{3}|~{3})/u;
const HTML = /^ {0,3}</;
const BLANK = /^\s*$/;

export function mdBlocks(text: string): string[] {
  const blocks: string[] = [];
  let start = 0;
  let at = 0;
  let fence: string | undefined;
  let blank = false;
  for (;;) {
    const end = text.indexOf("\n", at);
    const line = end < 0 ? text.slice(at) : text.slice(at, end);
    if (!fence && blank && at > start && START.test(line)) {
      blocks.push(text.slice(start, at));
      start = at;
    }
    if (end < 0) break;
    const mark = FENCE.exec(line)?.[1];
    if (fence) {
      if (mark && mark[0] === fence[0] && mark.length >= fence.length && BLANK.test(line.slice(line.indexOf(mark) + mark.length))) fence = undefined;
    } else if (mark) fence = mark;
    else if (HTML.test(line)) break;
    blank = BLANK.test(line);
    at = end + 1;
  }
  blocks.push(text.slice(start));
  return blocks;
}
