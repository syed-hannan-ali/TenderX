import { memo, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Check, Copy } from "lucide-react";
import type { Message } from "../types";
import { citationLinks } from "../lib/citations";

function TypingDots() {
  return (
    <span className="inline-flex items-center gap-1 py-2" aria-label="Thinking">
      <span className="dot h-2 w-2 rounded-full bg-[var(--text-muted)]" />
      <span className="dot h-2 w-2 rounded-full bg-[var(--text-muted)]" />
      <span className="dot h-2 w-2 rounded-full bg-[var(--text-muted)]" />
    </span>
  );
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        navigator.clipboard.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
      className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-[var(--text-muted)] opacity-0 transition hover:bg-[var(--surface-2)] hover:text-[var(--text)] group-hover:opacity-100 focus-visible:opacity-100"
      aria-label="Copy answer"
    >
      {copied ? <Check size={13} /> : <Copy size={13} />}
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

function ChatMessageBase({ message }: { message: Message }) {
  const isUser = message.role === "user";

  if (isUser) {
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] whitespace-pre-wrap rounded-[20px] rounded-br-md bg-gradient-to-br from-[var(--accent)] to-[#6366f1] px-4 py-2.5 text-white shadow-[0_8px_24px_-10px_var(--accent)]">
          {message.content}
        </div>
      </div>
    );
  }

  return (
    <article aria-label="Assistant response" aria-busy={message.pending} className="group flex flex-col gap-1">
      <div
        className={`prose-answer max-w-none ${
          message.error ? "text-[var(--danger)]" : ""
        }`}
        aria-live="polite"
      >
        {message.pending && !message.content ? (
          <TypingDots />
        ) : (
          <ReactMarkdown remarkPlugins={[remarkGfm, [citationLinks, message.citations ?? []]]}
            components={{ a: ({ children, href, title }) => <a href={href} title={title} target="_blank" rel="noreferrer">{children}</a> }}>
            {message.content}
          </ReactMarkdown>
        )}
      </div>
      {message.pending && message.content && <span aria-hidden="true" className="animate-pulse text-[var(--accent)]">▍</span>}
      {message.error && <p role="alert" className="text-sm text-[var(--danger)]">{message.error}</p>}
      {!!message.citations?.length && (
        <nav aria-label="Answer sources" className="my-2 flex flex-wrap gap-2">
          {message.citations.map(source => (
            <a key={source.number} href={source.url} target="_blank" rel="noreferrer"
              title={`${source.title}\n${source.text}`}
              className="rounded-md border border-[var(--border)] bg-[var(--accent-weak)] px-2 py-1 text-xs text-[var(--accent-ink)] hover:underline">
              [{source.number}] {source.referenceNumber ?? source.title} · Page {source.pageNumber}
            </a>
          ))}
        </nav>
      )}
      {!message.pending && !message.error && message.content && (
        <div className="-ml-2">
          <CopyButton text={message.content} />
        </div>
      )}
    </article>
  );
}

export const ChatMessage = memo(ChatMessageBase);
