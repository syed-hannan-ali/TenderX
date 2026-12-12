import {
  ArrowUpRight,
  CalendarClock,
  FileCheck2,
  Scale,
  Sparkles,
  type LucideIcon,
} from "lucide-react";
import { TenderMascot } from "./TenderMascot";

interface Example {
  icon: LucideIcon;
  label: string;
}

const EXAMPLES: Example[] = [
  { icon: Sparkles, label: "Summarize the eligibility criteria for ITOPS-18" },
  { icon: CalendarClock, label: "What is the submission deadline for ITOPS-18?" },
  { icon: FileCheck2, label: "List all items and specifications for ITOPS-18" },
  { icon: Scale, label: "What prior experience is required for ITOPS-18?" },
];

export function EmptyState({ onPick }: { onPick: (text: string) => void }) {
  return (
    <div className="flex flex-col items-center gap-5 px-4 py-10 text-center">
      <TenderMascot />
      <div>
        <h1 className="bg-gradient-to-r from-[var(--text)] to-[var(--text-muted)] bg-clip-text text-2xl font-semibold tracking-tight text-transparent">
          Ask TenderX
        </h1>
        <p className="mt-1.5 text-[var(--text-muted)]">
          Start with a tender reference, then ask follow-up questions naturally.
        </p>
      </div>
      <div className="grid w-full max-w-[600px] grid-cols-1 gap-3 sm:grid-cols-2">
        {EXAMPLES.map(({ icon: Icon, label }) => (
          <button
            key={label}
            type="button"
            onClick={() => onPick(label)}
            className="group relative flex items-center gap-3 overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)]/60 p-3.5 text-left backdrop-blur-md transition-all duration-200 hover:-translate-y-0.5 hover:border-[var(--accent)] hover:shadow-[0_10px_30px_-12px_var(--accent)]"
          >
            {/* accent wash on hover */}
            <span className="pointer-events-none absolute inset-0 bg-gradient-to-br from-[var(--accent-weak)] to-transparent opacity-0 transition-opacity duration-200 group-hover:opacity-100" />
            <span className="relative grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-[var(--accent-weak)] text-[var(--accent-ink)] transition-transform duration-200 group-hover:scale-105">
              <Icon size={17} />
            </span>
            <span className="relative flex-1 text-sm leading-snug text-[var(--text)]">
              {label}
            </span>
            <ArrowUpRight
              size={16}
              className="relative shrink-0 -translate-x-1 text-[var(--text-muted)] opacity-0 transition-all duration-200 group-hover:translate-x-0 group-hover:text-[var(--accent)] group-hover:opacity-100"
            />
          </button>
        ))}
      </div>
    </div>
  );
}
