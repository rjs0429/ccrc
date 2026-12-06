// Where the Markdown of a reply still being written splits into top-level blocks that text written after them cannot
// change: before a line that starts with a letter, a heading, quote, table, emphasis or image mark or a code fence (never
// a list marker or a link definition), after a blank line, outside a fence and before any HTML block (which may run over
// blank lines). Each split stays as the text grows, so a block before the last is drawn once. A fence opens at a line's
// start or after a list item's marker (a backtick one with no backtick after its mark), and closes with its mark indented
// up to 3 spaces past the item's text, or with the item at a line indented less.
const OPEN = /^( {0,3}(?:(?:[-+*]|\d{1,9}[.)]) {1,4})?)(`{3,}(?!.*`)|~{3,})/;
const CLOSE = /^( *)(`{3,}|~{3,})[ \t]*$/;
const MARKER = /[-+*\d]/;
const START = /^(\p{L}|#|>|\||\*\*|_|!|`{3}|~{3})/u;
const HTML = /^ {0,3}</;
const BLANK = /^\s*$/;

export function mdBlocks(text: string): string[] {
  const blocks: string[] = [];
  let start = 0;
  let at = 0;
  let fence: { mark: string; item: number } | undefined;
  let blank = false;
  for (;;) {
    const end = text.indexOf("\n", at);
    const line = end < 0 ? text.slice(at) : text.slice(at, end);
    if (fence?.item && !BLANK.test(line) && line.length - line.trimStart().length < fence.item) fence = undefined;
    if (!fence && blank && at > start && START.test(line)) {
      blocks.push(text.slice(start, at));
      start = at;
    }
    if (end < 0) break;
    if (fence) {
      const close = CLOSE.exec(line);
      if (close && close[2][0] === fence.mark[0] && close[2].length >= fence.mark.length && close[1].length <= fence.item + 3) fence = undefined;
    } else {
      const open = OPEN.exec(line);
      if (open) fence = { mark: open[2], item: MARKER.test(open[1]) ? open[1].length : 0 };
      else if (HTML.test(line)) break;
    }
    blank = BLANK.test(line);
    at = end + 1;
  }
  blocks.push(text.slice(start));
  return blocks;
}
