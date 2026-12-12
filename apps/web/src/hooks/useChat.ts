import { useCallback, useEffect, useRef, useState } from "react";
import type { Message } from "../types";
import { createConversation, sendPrompt } from "../lib/api";

export function useChat() {
  const [messages, setMessages] = useState<Message[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  // shortcut: keep the active thread in this mounted tab; add history restoration when saved-chat UI is needed.
  const conversationRef = useRef<string | null>(null);

  useEffect(() => () => {
    abortRef.current?.abort();
    abortRef.current = null;
  }, []);

  const send = useCallback(async (text: string) => {
    const message = text.trim();
    if (!message || abortRef.current) return;
    const assistantId = crypto.randomUUID();
    const controller = new AbortController();
    abortRef.current = controller;
    const current = () => abortRef.current === controller;
    const update = (change: (message: Message) => Message) => {
      if (current()) setMessages(previous => previous.map(row => row.id === assistantId ? change(row) : row));
    };
    setMessages(previous => [...previous, { id: crypto.randomUUID(), role: "user", content: message },
      { id: assistantId, role: "assistant", content: "", pending: true, citations: [] }]);
    setIsLoading(true);
    try {
      if (!conversationRef.current) {
        const id = await createConversation(controller.signal);
        if (!current()) return;
        conversationRef.current = id;
      }
      await sendPrompt(conversationRef.current, message, event => {
        if (event.event === "delta") update(row => ({ ...row, content: row.content + event.data.text }));
        if (event.event === "citation") update(row => ({ ...row, citations: [...(row.citations ?? []), event.data] }));
        if (event.event === "done") update(row => ({ ...row, pending: false }));
      }, controller.signal);
    } catch (error) {
      update(row => ({ ...row, pending: false, error: controller.signal.aborted ? "Stopped. Partial output may be incomplete."
        : error instanceof Error ? error.message : "Could not complete the response" }));
    } finally {
      if (current()) { abortRef.current = null; setIsLoading(false); }
    }
  }, []);

  const stop = useCallback(() => { abortRef.current?.abort(); }, []);
  const reset = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    conversationRef.current = null;
    setMessages([]);
    setIsLoading(false);
  }, []);

  return { messages, isLoading, send, stop, reset };
}
