import { useCallback, useRef, useState } from "react";
import type { Message } from "../types";
import { sendPrompt } from "../lib/api";

const uid = () =>
  (crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`).toString();

export function useChat() {
  const [messages, setMessages] = useState<Message[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const send = useCallback(
    async (text: string) => {
      const prompt = text.trim();
      if (!prompt || isLoading) return;

      const userMsg: Message = { id: uid(), role: "user", content: prompt };
      const assistantId = uid();
      setMessages((prev) => [
        ...prev,
        userMsg,
        { id: assistantId, role: "assistant", content: "", pending: true },
      ]);
      setIsLoading(true);

      const controller = new AbortController();
      abortRef.current = controller;

      try {
        const answer = await sendPrompt(prompt, controller.signal);
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId
              ? { ...m, content: answer, pending: false }
              : m
          )
        );
      } catch (err) {
        if (controller.signal.aborted) {
          // User cancelled: drop the empty pending bubble.
          setMessages((prev) => prev.filter((m) => m.id !== assistantId));
        } else {
          const msg =
            err instanceof Error ? err.message : "Something went wrong.";
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId
                ? {
                    ...m,
                    content: `Couldn't get a response: ${msg}`,
                    pending: false,
                    error: true,
                  }
                : m
            )
          );
        }
      } finally {
        setIsLoading(false);
        abortRef.current = null;
      }
    },
    [isLoading]
  );

  const stop = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const reset = useCallback(() => {
    abortRef.current?.abort();
    setMessages([]);
  }, []);

  return { messages, isLoading, send, stop, reset };
}
