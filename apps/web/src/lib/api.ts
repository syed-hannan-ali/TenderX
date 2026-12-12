/**
 * The single backend call: send a prompt, get an answer back.
 *
 * Configure the endpoint with VITE_API_URL (see .env.example). In dev it
 * defaults to "/api/chat", which Vite proxies to your backend
 * (see vite.config.ts). This is the ONLY place the UI talks to the server,
 * so swap the transport here without touching the components.
 */
const API_URL = import.meta.env.VITE_API_URL || "/api/chat";

export async function sendPrompt(
  prompt: string,
  signal?: AbortSignal
): Promise<string> {
  const res = await fetch(API_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt }),
    signal,
  });

  if (!res.ok) {
    throw new Error(`Request failed (${res.status})`);
  }

  const contentType = res.headers.get("content-type") || "";

  // Plain-text response.
  if (!contentType.includes("application/json")) {
    return (await res.text()).trim();
  }

  // JSON response — accept the common field names so the UI works with
  // whatever the backend returns.
  const data: unknown = await res.json();
  if (typeof data === "string") return data;
  if (data && typeof data === "object") {
    const d = data as Record<string, unknown>;
    const value =
      d.response ?? d.answer ?? d.message ?? d.text ?? d.output ?? d.result;
    if (typeof value === "string") return value;
  }
  throw new Error("Unexpected response shape from the API.");
}
