export type Role = "user" | "assistant";

export interface Message {
  id: string;
  role: Role;
  content: string;
  /** true while the assistant reply is still being fetched */
  pending?: boolean;
  /** set when this assistant turn failed */
  error?: boolean;
}
