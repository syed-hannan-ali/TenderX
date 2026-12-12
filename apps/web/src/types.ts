export type Role = "user" | "assistant";

export interface Citation {
  number: number;
  pageId: string;
  pageNumber: number;
  documentId: string;
  title: string;
  referenceNumber: string | null;
  text: string;
  url: string;
}

export interface Message {
  id: string;
  role: Role;
  content: string;
  pending?: boolean;
  error?: string;
  citations?: Citation[];
}
