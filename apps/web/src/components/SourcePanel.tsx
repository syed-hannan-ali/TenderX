import { useEffect, useRef, useState } from "react";
import { ExternalLink, X } from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Citation } from "../types";

export function SourcePanel({ source, onClose }: { source: Citation; onClose: () => void }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const [drawer, setDrawer] = useState(() => window.matchMedia("(max-width: 1099px)").matches);
  useEffect(() => {
    const media = window.matchMedia("(max-width: 1099px)");
    const change = () => setDrawer(media.matches);
    media.addEventListener("change", change); return () => media.removeEventListener("change", change);
  }, []);
  useEffect(() => { closeRef.current?.focus(); }, [source]);
  return <>
    {drawer && <div className="source-backdrop" onClick={onClose} aria-hidden="true" />}
    <aside ref={panelRef} className="source-panel" role={drawer ? "dialog" : undefined} aria-modal={drawer || undefined} aria-label="Source preview"
      onKeyDown={event => {
        if (event.key === "Escape") { event.preventDefault(); onClose(); }
        if (drawer && event.key === "Tab") {
          const elements = [...(panelRef.current?.querySelectorAll<HTMLElement>('button, a[href], summary, [tabindex="0"]') ?? [])];
          const first = elements[0], last = elements.at(-1);
          if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
          else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
        }
      }}>
      <header className="source-header"><div><p className="text-xs text-[var(--text-muted)]">Source [{source.number}]</p>
        <h2 className="font-semibold">{source.referenceNumber ?? "Tender document"} · Page {source.pageNumber}</h2></div>
        <button ref={closeRef} type="button" className="icon-button" aria-label="Close source preview" onClick={onClose}><X size={19} /></button>
      </header>
      <p className="px-4 py-2 text-xs text-[var(--text-muted)]">{source.title}</p>
      <details className="source-excerpt" open><summary>Source excerpt</summary><div className="prose-answer source-text">
        <ReactMarkdown remarkPlugins={[remarkGfm]}>{source.text}</ReactMarkdown>
      </div></details>
      <a className="source-open" href={source.url} target="_blank" rel="noreferrer">Open PDF at page {source.pageNumber}<ExternalLink size={14} aria-hidden="true" /></a>
      <iframe key={`${source.documentId}-${source.pageNumber}`} src={source.url} title={`PDF source page ${source.pageNumber}`} className="source-pdf" tabIndex={-1} />
    </aside>
  </>;
}
