import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowDown, Moon, Plus, Sun } from "lucide-react";
import { Logo } from "./components/Logo";
import { useChat } from "./hooks/useChat";
import { useTheme } from "./hooks/useTheme";
import { ChatMessage } from "./components/ChatMessage";
import { Composer } from "./components/Composer";
import { EmptyState } from "./components/EmptyState";
import { SourcePanel } from "./components/SourcePanel";
import type { Citation, Message } from "./types";

export function App() {
  const { messages, isLoading, send, retry, stop, reset } = useChat();
  const { theme, toggle } = useTheme();
  const scrollRef = useRef<HTMLDivElement>(null);
  const followRef = useRef(true);
  const returnFocus = useRef<HTMLElement | null>(null);
  const [source, setSource] = useState<Citation | null>(null);
  const [showJump, setShowJump] = useState(false);
  const [composerKey, setComposerKey] = useState(0);
  const openSource = useCallback((citation: Citation) => {
    returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setSource(citation);
  }, []);
  const closeSource = useCallback(() => {
    setSource(null);
    requestAnimationFrame(() => { if (returnFocus.current?.isConnected) returnFocus.current.focus(); });
  }, []);
  const submit = useCallback((question: string) => { followRef.current = true; setShowJump(false); return send(question); }, [send]);
  const retryResponse = useCallback((message: Message) => { setSource(null); void retry(message); }, [retry]);
  const newChat = () => { reset(); setSource(null); setComposerKey(key => key + 1); followRef.current = true; setShowJump(false); };
  const auroraRef = useRef<HTMLDivElement>(null);

  // Parallax: nudge the aurora layers toward the cursor.
  useEffect(() => {
    const el = auroraRef.current;
    if (!el) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    let raf = 0;
    const onMove = (e: PointerEvent) => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const x = e.clientX / window.innerWidth - 0.5;
        const y = e.clientY / window.innerHeight - 0.5;
        el.style.setProperty("--mx", x.toFixed(3));
        el.style.setProperty("--my", y.toFixed(3));
        // Glow that sits right under the cursor.
        el.style.setProperty("--cx", `${e.clientX}px`);
        el.style.setProperty("--cy", `${e.clientY}px`);
      });
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    return () => {
      window.removeEventListener("pointermove", onMove);
      cancelAnimationFrame(raf);
    };
  }, []);

  useEffect(() => {
    const viewport = scrollRef.current;
    if (viewport && followRef.current) viewport.scrollTo({ top: viewport.scrollHeight, behavior: "auto" });
  }, [messages]);

  const hasMessages = messages.length > 0;

  return (
    <div className="relative flex h-full flex-col">
      {/* Animated background */}
      <div className="aurora" aria-hidden="true" ref={auroraRef}>
        <div className="aurora-layer l1">
          <div className="aurora-blob b1" />
        </div>
        <div className="aurora-layer l2">
          <div className="aurora-blob b2" />
        </div>
        <div className="aurora-layer l3">
          <div className="aurora-blob b3" />
        </div>
        <div className="aurora-cursor" />
      </div>

      {/* Top bar */}
      <header className="relative z-10 flex h-14 shrink-0 items-center justify-between border-b border-[var(--border)] bg-[var(--bg)]/70 px-4 backdrop-blur-md">
        <div className="flex items-center gap-2">
          <span className="block h-8 w-8 overflow-hidden rounded-xl shadow-[0_6px_18px_-6px_var(--accent)]">
            <Logo className="h-full w-full" />
          </span>
          <span className="font-semibold tracking-tight text-[var(--text)]">
            TenderX
          </span>
        </div>
        <div className="flex items-center gap-1">
          {hasMessages && (
            <button
              type="button"
              onClick={newChat}
              className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-sm text-[var(--text-muted)] transition hover:bg-[var(--surface-2)] hover:text-[var(--text)]"
            >
              <Plus size={15} /> New chat
            </button>
          )}
          <button
            type="button"
            onClick={toggle}
            className="grid h-8 w-8 place-items-center rounded-[var(--radius-sm)] text-[var(--text-muted)] transition hover:bg-[var(--surface-2)] hover:text-[var(--text)]"
            aria-label="Toggle theme"
          >
            {theme === "dark" ? <Sun size={17} /> : <Moon size={17} />}
          </button>
        </div>
      </header>

      <div className="chat-workspace relative z-10 flex min-h-0 flex-1">
        <main className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          <div ref={scrollRef} className="conversation-scroll min-h-0 flex-1 overflow-y-auto" role="region" tabIndex={0} aria-label="Conversation"
            onScroll={event => {
              const el = event.currentTarget;
              followRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 100;
              setShowJump(!followRef.current);
            }}>
            {hasMessages ? <div className="mx-auto flex max-w-[760px] flex-col gap-6 px-4 py-8">
              {messages.map(message => <ChatMessage key={message.id} message={message} onSource={openSource} onRetry={retryResponse} busy={isLoading} />)}
            </div> : <div className="flex min-h-full items-center justify-center"><EmptyState onPick={submit} /></div>}
          </div>
          {showJump && hasMessages && <button type="button" className="jump-latest" onClick={() => {
            followRef.current = true; setShowJump(false);
            const el = scrollRef.current;
            el?.scrollTo({ top: el.scrollHeight, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
          }}><ArrowDown size={14} /> Jump to latest</button>}
          <div className="shrink-0 bg-gradient-to-t from-[var(--bg)] to-transparent">
            <Composer key={composerKey} onSend={submit} onStop={stop} isLoading={isLoading} />
          </div>
        </main>
        {source && <SourcePanel source={source} onClose={closeSource} />}
      </div>
    </div>
  );
}
