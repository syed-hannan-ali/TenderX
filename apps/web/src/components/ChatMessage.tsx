import { memo, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Check, Copy, RotateCcw } from "lucide-react";
import type { Citation, Message } from "../types";
import { citationLinks } from "../lib/citations";
import { InventoryCards } from "./InventoryCards";

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  return <button type="button" onClick={async () => {
    try { await navigator.clipboard.writeText(text); setCopied(true); setFailed(false); setTimeout(() => setCopied(false), 1500); }
    catch { setFailed(true); }
  }} className="message-action" aria-label="Copy answer">
    {copied ? <Check size={13} /> : <Copy size={13} />}{failed ? "Select text to copy" : copied ? "Copied" : "Copy"}
  </button>;
}

function ChatMessageBase({ message, onSource, onRetry, busy }: {
  message: Message; onSource: (source: Citation) => void; onRetry: (message: Message) => void; busy: boolean;
}) {
  if (message.role === "user") return <div className="flex justify-end"><div className="max-w-[85%] whitespace-pre-wrap rounded-[20px] rounded-br-md bg-gradient-to-br from-[var(--accent)] to-[#6366f1] px-4 py-2.5 text-white shadow-[0_8px_24px_-10px_var(--accent)]">{message.content}</div></div>;
  const citations = message.citations ?? [];
  const markdown = (content: string) => <div className="prose-answer"><ReactMarkdown remarkPlugins={[remarkGfm, [citationLinks, citations]]}
    components={{ a: ({ children, href, title }) => {
      const source = citations.find(source => source.url === href);
      return <a href={href} title={source ? source.title : title} target="_blank" rel="noreferrer" className={source ? "cite-chip" : undefined} onClick={event => {
        if (source && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) { event.preventDefault(); onSource(source); }
      }}>{children}</a>;
    } }}>{content}</ReactMarkdown></div>;
  const inventory = message.inventory;
  return <article aria-label="Assistant response" aria-busy={message.pending} className="group flex flex-col gap-2">
    <div aria-live="polite">
      {inventory ? <>
        {markdown(inventory.preamble)}
        <InventoryCards inventory={inventory} citations={citations} onSource={onSource} />
        {inventory.footer && markdown(inventory.footer)}
        {message.content.length > inventory.markdownLength && markdown(message.content.slice(inventory.markdownLength))}
      </> : message.content && markdown(message.content)}
    </div>
    {message.pending && <p role="status" className="flex items-center gap-2 text-sm text-[var(--text-muted)]">
      <span className="inline-flex gap-1" aria-hidden="true"><span className="dot h-1.5 w-1.5 rounded-full bg-current" /><span className="dot h-1.5 w-1.5 rounded-full bg-current" /><span className="dot h-1.5 w-1.5 rounded-full bg-current" /></span>
      {message.status ?? "Preparing your answer…"}
    </p>}
    {message.error && <div role="alert" className="text-sm text-[var(--danger)]"><p>{message.error}</p>
      <button type="button" className="message-action mt-2" disabled={busy} onClick={() => onRetry(message)}><RotateCcw size={14} /> Retry response</button>
    </div>}
    {!!citations.length && <nav aria-label="Answer sources" className="my-2 flex flex-wrap gap-2">
      {citations.map(source => <a key={source.number} href={source.url} target="_blank" rel="noreferrer" title={source.title}
        onClick={event => { if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) { event.preventDefault(); onSource(source); } }} className="source-chip">
        [{source.number}] {source.referenceNumber ?? source.title} · Page {source.pageNumber}
      </a>)}
    </nav>}
    {!message.pending && !message.error && message.content && <div><CopyButton text={message.content} /></div>}
  </article>;
}
export const ChatMessage = memo(ChatMessageBase);
