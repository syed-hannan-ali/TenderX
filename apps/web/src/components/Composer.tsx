import { useEffect, useRef, useState } from "react";
import { ArrowUp, Square } from "lucide-react";

interface Props {
  onSend: (text: string) => Promise<boolean | undefined>;
  onStop: () => void;
  isLoading: boolean;
}

export function Composer({ onSend, onStop, isLoading }: Props) {
  const [value, setValue] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Auto-grow up to ~6 lines.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [value]);

  const submit = async () => {
    const question = value.trim();
    if (!question || isLoading) return;
    setValue("");
    const sent = await onSend(question);
    if (sent === false) setValue(current => current || question);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  };

  return (
    <div className="mx-auto w-full max-w-[760px] px-4 pb-4">
      <div className="flex items-end gap-2 rounded-[22px] border border-[var(--border)] bg-[var(--surface)]/70 p-2 shadow-[var(--shadow)] backdrop-blur-md transition-colors focus-within:border-[var(--accent)]">
        <textarea
          ref={textareaRef}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={onKeyDown}
          rows={1}
          maxLength={8000}
          aria-label="Message TenderX"
          placeholder="Ask about your tenders…"
          className="max-h-40 flex-1 resize-none bg-transparent px-2 py-1.5 text-[var(--text)] outline-none placeholder:text-[var(--text-muted)]"
        />
        {isLoading ? (
          <button
            type="button"
            onClick={onStop}
            className="grid h-9 w-9 shrink-0 place-items-center rounded-[var(--radius-sm)] bg-[var(--surface-2)] text-[var(--text)] transition hover:opacity-80"
            aria-label="Stop"
          >
            <Square size={15} fill="currentColor" />
          </button>
        ) : (
          <button
            type="button"
            onClick={submit}
            disabled={!value.trim()}
            className="grid h-9 w-9 shrink-0 place-items-center rounded-[var(--radius-sm)] bg-[var(--accent)] text-white transition enabled:hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
            aria-label="Send"
          >
            <ArrowUp size={18} />
          </button>
        )}
      </div>
      <p className="mt-2 text-center text-xs text-[var(--text-muted)]">
        Answers are generated from your indexed tender documents.
      </p>
    </div>
  );
}
