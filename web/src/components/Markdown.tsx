import { Fragment, createContext, createElement, memo, useContext, useState } from "react";
import ReactMarkdown, { type Components, type ExtraProps } from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import { t } from "../i18n/index.ts";
import { FileImages, FileLinks, isWebLink, urlTransform } from "./fileLinks.ts";
import { mdBlocks } from "./mdBlocks.ts";
import { ImageViewer } from "./UserAttachments.tsx";

function Link({ href, children }: { href?: string; children?: React.ReactNode }) {
  const open = useContext(FileLinks);
  // iOS's link menu opens a link without its click, so a link the app opens itself offers none.
  if (href && open && !isWebLink(href)) {
    return (
      <a
        href={href}
        className="[-webkit-touch-callout:none]"
        onClick={(e) => {
          e.preventDefault();
          open(href);
        }}
      >
        {children}
      </a>
    );
  }
  return (
    <a href={href} target="_blank" rel="noreferrer noopener">
      {children}
    </a>
  );
}

// A tap opens the picture in the large view, unless it is a link's.
function Image({ src, alt }: { src?: unknown; alt?: string }) {
  const resolve = useContext(FileImages);
  const [failed, setFailed] = useState<string>();
  const [open, setOpen] = useState(false);
  const url = typeof src === "string" && src ? (resolve ? resolve(src) : src) : "";
  if (!url || failed === url) {
    return (
      <span className="inline-block rounded-md border border-line bg-surface-2 px-2 py-1 text-xs text-muted" title={alt || undefined}>
        {t("이미지를 불러올 수 없습니다")}
      </span>
    );
  }
  return (
    <>
      <img
        src={url}
        alt={alt ?? ""}
        onError={() => setFailed(url)}
        onClick={(e) => {
          if (!e.currentTarget.closest("a")) setOpen(true);
        }}
        className="max-w-full cursor-zoom-in rounded-md [a_&]:cursor-pointer"
      />
      {open && <ImageViewer images={[{ remote: url, size: 0 }]} start={0} onClose={() => setOpen(false)} label={t("이미지")} />}
    </>
  );
}

const components: Components = { a: Link, img: Image };

// The source lines a text's blocks were drawn from, for a view that comments on them: the block being commented on
// and the blocks that have a comment, by their first line.
export const LineMarks = createContext<{ picked?: number; marked: ReadonlySet<number> } | null>(null);

const BLOCKS = ["p", "li", "h1", "h2", "h3", "h4", "h5", "h6", "pre", "blockquote", "tr"] as const;

function lined(tag: (typeof BLOCKS)[number]) {
  return function Lined({ node, className, ...props }: React.HTMLAttributes<HTMLElement> & ExtraProps) {
    const marks = useContext(LineMarks);
    const start = node?.position?.start.line;
    const mark = start === undefined ? "" : marks?.picked === start ? "md-picked" : marks?.marked.has(start) ? "md-marked" : "";
    return createElement(tag, { ...props, className: [className, mark].filter(Boolean).join(" ") || undefined, "data-line": start, "data-end": node?.position?.end.line });
  };
}

const lineComponents: Components = { ...components, ...Object.fromEntries(BLOCKS.map((t) => [t, lined(t)])) };

const Drawn = memo(function Drawn({ text, lines }: { text: string; lines?: boolean }) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      rehypePlugins={[[rehypeHighlight, { detect: false, ignoreMissing: true }]]}
      components={lines ? lineComponents : components}
      urlTransform={urlTransform}
    >
      {text}
    </ReactMarkdown>
  );
});

// Markdown is always text to read, so it selects on a touch screen too. lines: each block names the lines of the text it
// was drawn from (data-line, data-end).
export const Markdown = memo(function Markdown({ text, className = "", lines }: { text: string; className?: string; lines?: boolean }) {
  return (
    <div className={`md selectable ${className}`}>
      <Drawn text={text} lines={lines} />
    </div>
  );
});

// The Markdown of a reply still being written: each block it has finished is drawn once, and only the last one again as
// the text grows. A line break stands between blocks as between those of the whole text.
export const StreamMarkdown = memo(function StreamMarkdown({ text, className = "" }: { text: string; className?: string }) {
  let at = 0;
  return (
    <div className={`md selectable ${className}`}>
      {mdBlocks(text).map((block, n) => {
        const key = at;
        at += block.length;
        return (
          <Fragment key={key}>
            {n > 0 && "\n"}
            <Drawn text={block} />
          </Fragment>
        );
      })}
    </div>
  );
});
