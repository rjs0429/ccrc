import { useRef, useState } from "react";
import { dismissTop, useLayer } from "../../nav.ts";
import { FileView, type FileTarget } from "../files/FileView.tsx";

export type { FileTarget };

// A file opened from a link in another stands over it in the history, so the back returns to the file before.
function LinkedFile({ onClose }: { onClose: () => void }) {
  useLayer(onClose);
  return null;
}

// Full-screen viewer for a file a sheet links to, over the sheet. Links inside a Markdown file open on top of it; the
// back button returns to the file before. onError hears why a file Claude sent did not open.
export default function FileViewer({
  sessionId,
  cwd,
  target,
  onClose,
  onError,
}: {
  sessionId: string;
  cwd: string;
  target: FileTarget;
  onClose: () => void;
  onError?: (code: string) => void;
}) {
  const [stack, setStack] = useState<FileTarget[]>([target]);
  // Where each file of the stack was scrolled when a link went over it.
  const places = useRef<(number | undefined)[]>([]);
  const dismiss = useLayer(onClose);
  const linked = stack.length > 1;
  const at = stack.length - 1;
  return (
    <>
      {stack.slice(1).map((_, i) => (
        <LinkedFile key={i} onClose={() => setStack((s) => s.slice(0, i + 1))} />
      ))}
      <FileView
        key={stack.length}
        api={`/api/sessions/${encodeURIComponent(sessionId)}`}
        sessionId={sessionId}
        cwd={cwd}
        target={stack[at]}
        linked={linked}
        onBack={dismissTop}
        onClose={dismiss}
        onDrop={linked ? dismissTop : dismiss}
        onLink={(next) => {
          places.current.length = stack.length;
          setStack((s) => [...s, next]);
        }}
        onError={onError}
        dialog
        scrollTo={places.current[at]}
        onKeepScroll={(y) => {
          places.current[at] = y;
        }}
      />
    </>
  );
}
