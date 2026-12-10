import { cursorCharLeft, cursorCharRight, cursorLineDown, cursorLineUp, defaultKeymap, history, historyKeymap, indentMore, redo, redoDepth, undo, undoDepth } from "@codemirror/commands";
import { HighlightStyle, LanguageDescription, bracketMatching, indentOnInput, indentUnit, syntaxHighlighting } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import { EditorView, dropCursor, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, keymap, lineNumbers } from "@codemirror/view";
import { tags as tag } from "@lezer/highlight";
import { CHANGE_MS, indentOf, type EditorHandle, type EditorProps, type Move } from "./handle.ts";

// The viewer's colours for code (the hljs classes of styles.css), so a file reads the same shown and edited.
const highlight = HighlightStyle.define([
  { tag: [tag.comment, tag.quote, tag.meta], class: "hljs-comment" },
  { tag: [tag.keyword, tag.bool, tag.null, tag.atom, tag.typeName, tag.tagName, tag.self], class: "hljs-keyword" },
  { tag: [tag.string, tag.special(tag.string), tag.regexp, tag.character, tag.escape, tag.inserted], class: "hljs-string" },
  { tag: [tag.number, tag.integer, tag.float, tag.unit, tag.color], class: "hljs-number" },
  {
    tag: [tag.heading, tag.function(tag.variableName), tag.function(tag.propertyName), tag.className, tag.propertyName, tag.attributeName, tag.labelName, tag.standard(tag.variableName)],
    class: "hljs-title",
  },
  { tag: [tag.deleted, tag.invalid], class: "hljs-deletion" },
  { tag: tag.strong, fontWeight: "bold" },
  { tag: tag.emphasis, fontStyle: "italic" },
  { tag: tag.strikethrough, textDecoration: "line-through" },
  { tag: tag.link, textDecoration: "underline" },
]);

// The page's colours. The editor grows with its text and the tab's scroll box scrolls it, as it does every page.
const theme = EditorView.theme({
  "&": { flexGrow: "1", color: "var(--text)", backgroundColor: "transparent", fontSize: "13px" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { overflow: "visible", flexGrow: "1", fontFamily: "var(--font-mono)", lineHeight: "1.55" },
  ".cm-content": { padding: "8px 0 24px", caretColor: "var(--accent)" },
  ".cm-line": { padding: "0 12px 0 6px" },
  ".cm-gutters": { backgroundColor: "var(--bg)", color: "var(--muted)", border: "none" },
  ".cm-lineNumbers .cm-gutterElement": { padding: "0 8px 0 20px" },
  ".cm-activeLine, .cm-activeLineGutter": { backgroundColor: "var(--code-chip)" },
  ".cm-activeLineGutter": { color: "var(--text)" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--accent)" },
  "&.cm-focused .cm-matchingBracket": { backgroundColor: "var(--accent-soft)", outline: "1px solid var(--accent)" },
  "&.cm-focused .cm-nonmatchingBracket": { color: "var(--danger)" },
});

const MOVES = { left: cursorCharLeft, right: cursorCharRight, up: cursorLineUp, down: cursorLineDown };

// Tab indents the lines a selection spans, else puts in one step of the file's own indent.
function tab(view: EditorView): boolean {
  const { state } = view;
  if (state.selection.ranges.some((r) => state.doc.lineAt(r.from).number !== state.doc.lineAt(r.to).number)) return indentMore(view);
  view.dispatch(state.replaceSelection(state.facet(indentUnit)), { scrollIntoView: true, userEvent: "input" });
  return true;
}

// CodeMirror over `parent`, with the file's language once its part has come. The selection is the browser's own, which
// keeps a phone's selection handles and menu. Escape does nothing here: it never leaves the editor or the conversation.
// The caret stays in view as the tab's scroll box shrinks under the focused editor, the keyboard coming up.
export function codeEditor(parent: HTMLElement, p: Omit<EditorProps, "handle">): EditorHandle & { destroy(): void } {
  const language = new Compartment();
  let support: Extension = [];
  let timer: number | undefined;
  let gone = false;

  const stateOf = (text: string) =>
    EditorState.create({
      doc: text,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightSpecialChars(),
        history(),
        dropCursor(),
        indentOnInput(),
        bracketMatching(),
        highlightActiveLine(),
        syntaxHighlighting(highlight),
        indentUnit.of(indentOf(text)),
        language.of(support),
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({ autocapitalize: "off", autocorrect: "off", spellcheck: "false", "aria-label": p.label }),
        keymap.of([
          { key: "Mod-s", run: () => (p.onSave(), true), preventDefault: true },
          { key: "Escape", run: () => true },
          { key: "Tab", run: tab },
          ...defaultKeymap,
          ...historyKeymap,
        ]),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) {
            window.clearTimeout(timer);
            timer = window.setTimeout(p.onChange, CHANGE_MS);
          }
          if (u.transactions.length) p.onHistory?.(undoDepth(u.state) > 0, redoDepth(u.state) > 0);
        }),
        theme,
      ],
    });

  const view = new EditorView({ parent, state: stateOf(p.text) });
  const scroller = parent.closest("[data-tool-scroll]");
  let height = 0;
  const sized = new ResizeObserver(([e]) => {
    if (e.contentRect.height < height && view.hasFocus) view.dispatch({ effects: EditorView.scrollIntoView(view.state.selection.main.head) });
    height = e.contentRect.height;
  });
  if (scroller) sized.observe(scroller);
  LanguageDescription.matchFilename(languages, p.name)
    ?.load()
    .then((s) => {
      support = s;
      if (!gone) view.dispatch({ effects: language.reconfigure(s) });
    })
    .catch(() => {});

  return {
    text: () => view.state.doc.toString(),
    reset: (text) => {
      window.clearTimeout(timer);
      view.setState(stateOf(text));
      p.onHistory?.(false, false);
    },
    insert: (s) => view.dispatch(view.state.replaceSelection(s), { scrollIntoView: true, userEvent: "input" }),
    indent: () => void tab(view),
    move: (dir: Move) => void MOVES[dir](view),
    undo: () => void undo(view),
    redo: () => void redo(view),
    focus: () => view.focus(),
    destroy: () => {
      gone = true;
      sized.disconnect();
      window.clearTimeout(timer);
      view.destroy();
    },
  };
}
