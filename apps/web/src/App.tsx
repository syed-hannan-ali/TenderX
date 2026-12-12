import { useEffect, useRef } from "react";
import { Moon, Plus, Sun } from "lucide-react";
import { Logo } from "./components/Logo";
import { useChat } from "./hooks/useChat";
import { useTheme } from "./hooks/useTheme";
import { ChatMessage } from "./components/ChatMessage";
import { Composer } from "./components/Composer";
import { EmptyState } from "./components/EmptyState";

export function App() {
  const { messages, isLoading, send, stop, reset } = useChat();
  const { theme, toggle } = useTheme();
  const scrollRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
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

  // Keep the latest message in view.
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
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
              onClick={reset}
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

      {/* Conversation */}
      <div ref={scrollRef} className="relative z-10 flex-1 overflow-y-auto">
        {hasMessages ? (
          <div className="mx-auto flex max-w-[760px] flex-col gap-6 px-4 py-8">
            {messages.map((m) => (
              <ChatMessage key={m.id} message={m} />
            ))}
            <div ref={bottomRef} />
          </div>
        ) : (
          <div className="flex min-h-full items-center justify-center">
            <EmptyState onPick={send} />
          </div>
        )}
      </div>

      {/* Composer */}
      <div className="relative z-10 shrink-0 bg-gradient-to-t from-[var(--bg)] to-transparent">
        <Composer onSend={send} onStop={stop} isLoading={isLoading} />
      </div>
    </div>
  );
}
