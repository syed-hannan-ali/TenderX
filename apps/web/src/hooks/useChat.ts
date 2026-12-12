import { useCallback, useEffect, useRef, useState } from "react";
import type { Message } from "../types";
import { createConversation, findSavedAnswer, getConversation, sendPrompt } from "../lib/api";

export function useChat() {
  const [messages, setMessages] = useState<Message[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  // shortcut: active threads live in the mounted tab; refresh restoration is intentionally excluded.
  const conversationRef = useRef<string | null>(null);
  const sequenceRef = useRef(0);

  useEffect(() => () => { abortRef.current?.abort(); abortRef.current = null; }, []);

  const run = useCallback(async (text: string, failed?: Message): Promise<boolean | undefined> => {
    const question = text.trim();
    if (!question || abortRef.current) return;
    const assistantId = failed?.id ?? crypto.randomUUID();
    const baseSequence = failed?.baseSequence ?? sequenceRef.current;
    const controller = new AbortController();
    abortRef.current = controller;
    const current = () => abortRef.current === controller;
    const update = (change: (row: Message) => Message) => {
      if (current()) setMessages(previous => previous.map(row => row.id === assistantId ? change(row) : row));
    };
    if (failed) update(row => ({ ...row, pending: true, error: undefined, status: "Checking for a saved response…" }));
    else setMessages(previous => [...previous, { id: crypto.randomUUID(), role: "user", content: question },
      { id: assistantId, role: "assistant", content: "", question, baseSequence, pending: true, citations: [], status: "Connecting…" }]);
    setIsLoading(true);
    try {
      if (failed && conversationRef.current) {
        const saved = findSavedAnswer(await getConversation(conversationRef.current, controller.signal), baseSequence, question);
        if (!current()) return;
        if (saved) {
          sequenceRef.current = saved.sequenceNumber;
          update(row => ({ ...row, content: saved.content, citations: saved.citations, pending: false, error: undefined, status: undefined }));
          return true;
        }
      }
      if (failed) update(row => ({ ...row, content: "", inventory: undefined, citations: [], status: "Connecting…" }));
      if (!conversationRef.current) {
        const id = await createConversation(controller.signal);
        if (!current()) return;
        conversationRef.current = id;
      }
      await sendPrompt(conversationRef.current, question, event => {
        if (!current()) return;
        if (event.event === "status") update(row => ({ ...row, status: event.data.message }));
        if (event.event === "inventory") update(row => ({ ...row, inventory: event.data }));
        if (event.event === "delta") update(row => ({ ...row, content: row.content + event.data.text }));
        if (event.event === "citation") update(row => ({ ...row, citations: [...(row.citations ?? []), event.data] }));
        if (event.event === "done") {
          sequenceRef.current = baseSequence + 2;
          update(row => ({ ...row, pending: false, status: undefined }));
        }
      }, controller.signal);
      return true;
    } catch (error) {
      if (!current()) return;
      update(row => ({ ...row, pending: false, status: undefined, error: controller.signal.aborted ? "Stopped. Partial output may be incomplete."
        : error instanceof Error ? error.message : "Could not complete the response" }));
      return false;
    } finally {
      if (current()) { abortRef.current = null; setIsLoading(false); }
    }
  }, []);

  const send = useCallback((question: string) => run(question), [run]);
  const retry = useCallback((message: Message) => run(message.question ?? "", message), [run]);
  const stop = useCallback(() => { abortRef.current?.abort(); }, []);
  const reset = useCallback(() => {
    abortRef.current?.abort(); abortRef.current = null; conversationRef.current = null; sequenceRef.current = 0;
    setMessages([]); setIsLoading(false);
  }, []);
  return { messages, isLoading, send, retry, stop, reset };
}
