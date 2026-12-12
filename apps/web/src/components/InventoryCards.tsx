import { useId, useState } from "react";
import { ChevronDown, Search } from "lucide-react";
import type { Citation, Inventory } from "../types";
import { attributeLabel, matchesInventory, requirementValue } from "../lib/inventory";

export function InventoryCards({ inventory, citations, onSource }: {
  inventory: Inventory; citations: Citation[]; onSource: (source: Citation) => void;
}) {
  const [query, setQuery] = useState("");
  const instanceId = useId();
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const visible = inventory.items.filter(item => matchesInventory(item, query));
  const cite = (number: number | null) => {
    const source = citations.find(source => source.number === number);
    return source ? <button type="button" className="source-button" onClick={() => onSource(source)}
      aria-label={`View source ${source.number}, page ${source.pageNumber}`}>[{source.number}] Page {source.pageNumber}</button> : null;
  };
  const toggle = (id: string) => setExpanded(previous => {
    const next = new Set(previous); if (next.has(id)) next.delete(id); else next.add(id); return next;
  });
  return (
    <section aria-label="Procurement items" className="inventory-cards">
      <div className="inventory-tools">
        <label className="inventory-search"><Search size={15} aria-hidden="true" />
          <input type="search" aria-label="Search inventory" placeholder="Search items or specifications" value={query} onChange={event => setQuery(event.target.value)} />
        </label>
        <button type="button" onClick={() => setExpanded(new Set(inventory.items.map(item => item.id)))}>Expand all</button>
        <button type="button" onClick={() => setExpanded(new Set())}>Collapse all</button>
      </div>
      {visible.length === 0 && <p role="status" className="text-sm text-[var(--text-muted)]">No items match your search.</p>}
      {visible.map(item => {
        const open = expanded.has(item.id);
        return <section key={item.id} className="inventory-card" aria-label={`Item ${item.itemNumber}: ${item.itemName}`}>
          <h3><button type="button" className="inventory-summary" aria-expanded={open} aria-controls={`${instanceId}-${item.id}`}
            onClick={() => toggle(item.id)}>
            <span><span className="inventory-number">Item {item.itemNumber}</span><span className="block font-semibold">{item.itemName ?? "Unnamed item"}</span>
              <span className="text-xs text-[var(--text-muted)]">Quantity: {item.quantity ?? "Unspecified"}{item.lotNumber !== null ? ` · Lot ${item.lotNumber}` : ""} · {item.totalRequirements} requirements</span>
            </span><ChevronDown size={18} className={open ? "rotate-180" : ""} aria-hidden="true" />
          </button></h3>
          {open && <div id={`${instanceId}-${item.id}`} className="inventory-requirements">
            <div className="mb-3 text-sm text-[var(--text-muted)]">{item.manufacturer !== null && <span>Manufacturer: {item.manufacturer} · </span>}
              {item.requirementType !== null && <span>{attributeLabel(item.requirementType)} · </span>}{cite(item.sourceNumber)}</div>
            {!inventory.requirementsRequested && <p>Ask for this item’s specifications to retrieve its requirements.</p>}
            {inventory.requirementsRequested && item.totalRequirements === 0 && <p>No item-specific requirements are stored.</p>}
            {inventory.requirementsRequested && item.requirements.length < item.totalRequirements && <p>Partial requirements: {item.requirements.length}/{item.totalRequirements}.</p>}
            <dl>{item.requirements.map(row => <div key={row.id} className="requirement-row">
              <dt>{attributeLabel(row.attribute)}</dt><dd>
                <div>{requirementValue(row)} {row.requirementType !== null && row.requirementType !== "required" && <span className="text-xs text-[var(--text-muted)]">({attributeLabel(row.requirementType)})</span>} {cite(row.sourceNumber)}</div>
                {row.sourceNumber === null && <span className="text-xs text-[var(--text-muted)]">Source page unresolved.</span>}
                {row.evidence !== null && <details className="requirement-evidence"><summary>View evidence</summary><blockquote>{row.evidence}</blockquote></details>}
              </dd>
            </div>)}</dl>
          </div>}
        </section>;
      })}
    </section>
  );
}
