import type { ExtractedScalar, Inventory, InventoryItem, ItemRequirement } from "../types";

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const scalar = (value: unknown): value is ExtractedScalar => value === null || typeof value === "string" || typeof value === "number" && Number.isFinite(value);
const label = (value: unknown) => value === null || Number.isInteger(value) && Number(value) > 0;

export function parseInventory(value: unknown): Inventory {
  if (!record(value) || typeof value.title !== "string" || typeof value.preamble !== "string" || typeof value.footer !== "string"
    || !Number.isInteger(value.markdownLength) || Number(value.markdownLength) < 0 || typeof value.requirementsRequested !== "boolean"
    || !Array.isArray(value.items) || value.items.length > 1000) throw new Error("Invalid inventory response");
  const ids = new Set<string>();
  for (const item of value.items) {
    if (!record(item) || typeof item.id !== "string" || ids.has(item.id) || !label(item.sourceNumber)
      || ![item.itemNumber, item.itemName, item.quantity, item.manufacturer, item.lotNumber, item.requirementType].every(scalar)
      || !Number.isInteger(item.totalRequirements) || Number(item.totalRequirements) < 0
      || !Array.isArray(item.requirements) || item.requirements.length > 5000) throw new Error("Invalid inventory item");
    ids.add(item.id);
    const requirements = new Set<string>();
    for (const row of item.requirements) {
      if (!record(row) || typeof row.id !== "string" || requirements.has(row.id) || !label(row.sourceNumber)
        || ![row.attribute, row.operator, row.value, row.unit, row.requirementType, row.evidence].every(scalar)) throw new Error("Invalid item requirement");
      requirements.add(row.id);
    }
  }
  return value as unknown as Inventory;
}

export function attributeLabel(value: ExtractedScalar) {
  if (value === null) return "Unspecified property";
  const acronyms: Record<string, string> = { ram: "RAM", cpu: "CPU", gpu: "GPU", os: "OS", usb: "USB", dpi: "DPI", ssd: "SSD", ipad: "iPad", ios: "iOS" };
  const words = String(value).split("_").filter(Boolean).map((word, index) => acronyms[word.toLowerCase()] ?? (index === 0 ? word[0].toUpperCase() + word.slice(1) : word));
  return words.join(" ") || "Unspecified property";
}

export function requirementValue(row: ItemRequirement) {
  const prefixes: Record<string, string> = { ">=": "At least ", ">": "More than ", "<=": "At most ", "<": "Less than ", "!=": "Must differ from " };
  const operator = row.operator === null || ["=", "contains"].includes(String(row.operator)) ? "" : prefixes[String(row.operator)] ?? `${row.operator} `;
  return `${operator}${row.value ?? "Unspecified"}${row.unit === null ? "" : ` ${row.unit}`}`;
}

export function matchesInventory(item: InventoryItem, query: string) {
  const text = query.trim().toLocaleLowerCase();
  if (!text) return true;
  const values = [item.itemName, item.itemNumber, item.manufacturer, item.lotNumber, item.quantity,
    ...item.requirements.flatMap(row => [attributeLabel(row.attribute), row.attribute, row.value, row.unit, row.evidence])];
  return values.some(value => String(value ?? "").toLocaleLowerCase().includes(text));
}
