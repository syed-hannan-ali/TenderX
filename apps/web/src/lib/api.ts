import type { Citation, Inventory, Message } from "../types";
import { parseInventory } from "./inventory.ts";

const API_BASE = (import.meta.env?.VITE_API_BASE_URL || "/api").replace(/\/$/, "");

export type ChatEvent =
  | { event: "meta"; data: { conversationId: string } }
  | { event: "status"; data: { message: string } }
  | { event: "inventory"; data: Inventory }
  | { event: "delta"; data: { text: string } }
  | { event: "citation"; data: Citation }
  | { event: "done"; data: { conversationId: string; messageId: string; citations: number } };

async function checkResponse(response: Response) {
  if (response.ok) return;
  const body = await response.json().catch(() => null);
  throw new Error(typeof body?.message === "string" ? body.message : `Request failed (${response.status})`);
}

export async function createConversation(signal: AbortSignal): Promise<string> {
  const response = await fetch(`${API_BASE}/conversations`, { method: "POST", signal });
  await checkResponse(response);
  const body = await response.json();
  if (typeof body?.conversationId !== "string" || !body.conversationId) throw new Error("Invalid conversation response");
  return body.conversationId;
}

function citation(value: Record<string, unknown>): Citation {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid source citation");
  const { number, pageNumber, documentId, url } = value;
  if (!Number.isInteger(number) || Number(number) < 1 || !Number.isInteger(pageNumber) || Number(pageNumber) < 1
    || typeof documentId !== "string" || typeof value.pageId !== "string" || typeof value.title !== "string"
    || typeof value.text !== "string" || !(value.referenceNumber === null || typeof value.referenceNumber === "string")
    || typeof url !== "string") throw new Error("Invalid source citation");
  const target = new URL(url);
  if (!["http:", "https:"].includes(target.protocol) || target.username || target.password
    || target.pathname !== `/api/documents/${documentId}/file` || target.hash !== `#page=${pageNumber}`) {
    throw new Error("Invalid source PDF link");
  }
  return value as unknown as Citation;
}

export async function readChatStream(response: Response, conversationId: string, onEvent: (event: ChatEvent) => void) {
  await checkResponse(response);
  if (!response.headers.get("content-type")?.includes("text/event-stream") || !response.body) throw new Error("Expected a streaming chat response");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "", event = "", data: string[] = [], started = false, done = false;
  const dispatch = () => {
    if (!data.length) { event = ""; return; }
    const value: unknown = JSON.parse(data.join("\n"));
    data = [];
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid chat event");
    const body = value as Record<string, unknown>;
    if (event === "error") throw new Error(typeof body.message === "string" ? body.message : "Chat failed");
    if (event === "meta") {
      if (body.conversationId !== conversationId) throw new Error("Conversation mismatch");
      started = true;
      onEvent({ event, data: { conversationId } });
    } else if (["status", "inventory", "delta", "citation", "done"].includes(event)) {
      if (!started) throw new Error("Missing conversation metadata");
      if (event === "status") {
        if (typeof body.message !== "string" || body.message.length > 200) throw new Error("Invalid progress event");
        onEvent({ event, data: { message: body.message } });
      } else if (event === "inventory") onEvent({ event, data: parseInventory(body) });
      else if (event === "delta") {
        if (typeof body.text !== "string") throw new Error("Invalid answer text");
        onEvent({ event, data: { text: body.text } });
      } else if (event === "citation") onEvent({ event, data: citation(body) });
      else {
        if (body.conversationId !== conversationId || typeof body.messageId !== "string"
          || !Number.isInteger(body.citations) || Number(body.citations) < 0) throw new Error("Invalid completion event");
        onEvent({ event: "done", data: { conversationId, messageId: body.messageId, citations: Number(body.citations) } });
        done = true;
      }
    }
    event = "";
  };
  const line = (value: string) => {
    if (!value) { dispatch(); return; }
    if (value.startsWith(":")) return;
    const separator = value.indexOf(":");
    const field = separator < 0 ? value : value.slice(0, separator);
    const content = separator < 0 ? "" : value.slice(separator + 1).replace(/^ /, "");
    if (field === "event") event = content;
    if (field === "data") data.push(content);
  };
  try {
    while (!done) {
      const part = await reader.read();
      buffer += decoder.decode(part.value, { stream: !part.done });
      if (buffer.length > 1_000_000) throw new Error("Chat event exceeds the response limit");
      let end: number;
      while (!done && (end = buffer.indexOf("\n")) >= 0) {
        line(buffer.slice(0, end).replace(/\r$/, ""));
        buffer = buffer.slice(end + 1);
      }
      if (part.done) {
        if (!done) { if (buffer) line(buffer.replace(/\r$/, "")); dispatch(); }
        break;
      }
    }
    if (!done) throw new Error("The stream ended before completion; the answer may be incomplete");
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function sendPrompt(conversationId: string, message: string, onEvent: (event: ChatEvent) => void, signal: AbortSignal) {
  const response = await fetch(`${API_BASE}/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify({ conversationId, message }),
    signal,
  });
  await readChatStream(response, conversationId, onEvent);
}

export interface SavedMessage {
  messageId: string;
  sequenceNumber: number;
  role: Message["role"];
  content: string;
  citations: Citation[];
}

export async function getConversation(conversationId: string, signal: AbortSignal): Promise<SavedMessage[]> {
  const response = await fetch(`${API_BASE}/conversations/${encodeURIComponent(conversationId)}`, { signal });
  await checkResponse(response);
  const value = await response.json();
  if (value?.conversationId !== conversationId || !Array.isArray(value.messages)) throw new Error("Invalid saved conversation");
  return value.messages.map((row: unknown) => {
    if (!row || typeof row !== "object") throw new Error("Invalid saved message");
    const saved = row as Record<string, unknown>;
    if (typeof saved.messageId !== "string" || !Number.isInteger(saved.sequenceNumber) || Number(saved.sequenceNumber) < 1
      || !["user", "assistant"].includes(String(saved.role)) || typeof saved.content !== "string" || !Array.isArray(saved.citations)) throw new Error("Invalid saved message");
    return { messageId: saved.messageId, sequenceNumber: Number(saved.sequenceNumber), role: saved.role as Message["role"],
      content: saved.content, citations: saved.citations.map(source => citation(source as Record<string, unknown>)) };
  });
}

export function findSavedAnswer(messages: SavedMessage[], baseSequence: number, question: string) {
  const user = messages.find(row => row.sequenceNumber === baseSequence + 1);
  const assistant = messages.find(row => row.sequenceNumber === baseSequence + 2);
  if (user?.role === "user" && user.content === question && assistant?.role === "assistant") return assistant;
  if (messages.some(row => row.sequenceNumber > baseSequence)) throw new Error("This conversation has advanced. Send your question again as a new message.");
  return null;
}
