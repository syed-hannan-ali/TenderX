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
  inventory?: Inventory;
  status?: string;
  question?: string;
  baseSequence?: number;
}

export type ExtractedScalar = string | number | null;
export interface ItemRequirement {
  id: string;
  attribute: ExtractedScalar;
  operator: ExtractedScalar;
  value: ExtractedScalar;
  unit: ExtractedScalar;
  requirementType: ExtractedScalar;
  evidence: ExtractedScalar;
  sourceNumber: number | null;
}
export interface InventoryItem {
  id: string;
  itemNumber: ExtractedScalar;
  itemName: ExtractedScalar;
  quantity: ExtractedScalar;
  manufacturer: ExtractedScalar;
  lotNumber: ExtractedScalar;
  requirementType: ExtractedScalar;
  totalRequirements: number;
  sourceNumber: number | null;
  requirements: ItemRequirement[];
}
export interface Inventory {
  title: string;
  preamble: string;
  footer: string;
  markdownLength: number;
  requirementsRequested: boolean;
  items: InventoryItem[];
}
