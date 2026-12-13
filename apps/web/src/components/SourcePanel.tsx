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
  const pdfSrc = `${source.url}${source.url.includes("#") ? "&" : "#"}toolbar=0&navpanes=0&view=FitH`;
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
      <header className="source-header">
        <div className="source-head-main">
          <span className="source-badge">{source.number}</span>
          <div className="min-w-0">
            <h2 className="source-title">{source.referenceNumber ?? "Tender document"}</h2>
            <p className="source-sub">Page {source.pageNumber}{source.title ? ` · ${source.title}` : ""}</p>
          </div>
        </div>
        <button ref={closeRef} type="button" className="icon-button" aria-label="Close source preview" onClick={onClose}><X size={18} /></button>
      </header>
      <details className="source-excerpt" open><summary>Matched excerpt</summary><div className="prose-answer source-text">
        <ReactMarkdown remarkPlugins={[remarkGfm]}>{source.text}</ReactMarkdown>
      </div></details>
      <div className="source-doc">
        <div className="source-doc-head">
          <span>Document · page {source.pageNumber}</span>
          <a className="source-open" href={source.url} target="_blank" rel="noreferrer">Open PDF<ExternalLink size={13} aria-hidden="true" /></a>
        </div>
        <div className="source-pdf-frame">
          <iframe key={`${source.documentId}-${source.pageNumber}`} src={pdfSrc} title={`PDF source page ${source.pageNumber}`} className="source-pdf" tabIndex={-1} />
        </div>
      </div>
    </aside>
  </>;
}
