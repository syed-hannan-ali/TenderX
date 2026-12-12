/**
 * Compact TenderX logo mark: the document-buddy peeking out of the tender
 * box, simplified to read at small sizes. Kept in sync with the favicon
 * (public/favicon.svg) — update both together.
 */
export function Logo({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      role="img"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="tx-logo" x1="0" y1="0" x2="32" y2="32">
          <stop offset="0" stopColor="#4f46e5" />
          <stop offset="1" stopColor="#22d3ee" />
        </linearGradient>
      </defs>

      {/* box / tile */}
      <rect width="32" height="32" rx="8" fill="url(#tx-logo)" />

      {/* peeking document buddy */}
      <rect x="9" y="6" width="14" height="14" rx="4" fill="#ffffff" />
      <circle cx="13" cy="13" r="1.7" fill="#312e81" />
      <circle cx="19" cy="13" r="1.7" fill="#312e81" />
      <path
        d="M13.4 15.6 Q16 17.6 18.6 15.6"
        stroke="#312e81"
        strokeWidth="1.3"
        strokeLinecap="round"
      />

      {/* box front (occludes the buddy's lower half) */}
      <rect x="4.5" y="17.5" width="23" height="10" rx="3.5" fill="#3730a3" />
      <rect x="4.5" y="17.5" width="23" height="3" rx="1.5" fill="#ffffff" fillOpacity="0.2" />
      <rect x="12" y="19.6" width="8" height="1.6" rx="0.8" fill="#1e1b4b" fillOpacity="0.55" />
    </svg>
  );
}
