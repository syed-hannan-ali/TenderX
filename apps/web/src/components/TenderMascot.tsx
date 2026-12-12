import { useEffect, useRef, useState } from "react";

const TIPS = [
  "Let's find your tender! 📄",
  "Ask me about deadlines ⏱️",
  "I read the fine print so you don't have to 🔍",
  "Ready to review some bids!",
  "No clause left unread 📑",
  "Deadlines don't stand a chance ⏳",
  "Bid smarter, not harder 💡",
  "I eat RFPs for breakfast 🍽️",
  "Eligibility? Already memorized ✅",
  "Hundreds of pages? Say less 📚",
  "Point me at a document — go on 👀",
  "Compliance is my middle name ⚖️",
  "Winning bids start with good questions 🏆",
  "Lost in the paperwork? I'm your map 🗺️",
  "Ctrl+F could never 😎",
];

/**
 * A playful "tender box" mascot: a document-buddy peeks out of a sealed bid
 * box and springs up (with sparkles + a wave) when clicked. Pure SVG + CSS.
 */
export function TenderMascot() {
  const [popped, setPopped] = useState(false);
  const [tip, setTip] = useState(TIPS[0]);
  const timer = useRef<number | null>(null);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const poke = () => {
    // Pick a line different from the one just shown.
    setTip((prev) => {
      let next = prev;
      while (next === prev) {
        next = TIPS[Math.floor(Math.random() * TIPS.length)];
      }
      return next;
    });
    setPopped(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setPopped(false), 2800);
  };

  return (
    <button
      type="button"
      onClick={poke}
      className="mascot-btn group relative block cursor-pointer border-0 bg-transparent p-0"
      aria-label="Say hi to the TenderX assistant"
    >
      {/* Speech bubble */}
      <span
        className={`pointer-events-none absolute left-1/2 top-0 z-10 -translate-x-1/2 whitespace-nowrap rounded-full border border-[var(--border)] bg-[var(--surface)]/90 px-3.5 py-1.5 text-xs font-medium text-[var(--text)] shadow-[var(--shadow)] backdrop-blur transition-all duration-300 ${
          popped
            ? "-translate-y-1 opacity-100"
            : "translate-y-2 opacity-0"
        }`}
      >
        {tip}
      </span>

      <svg
        className="mascot block h-[200px] w-[220px]"
        data-popped={popped}
        viewBox="0 0 220 210"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        role="img"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id="boxGrad" x1="54" y1="116" x2="166" y2="182">
            <stop offset="0" stopColor="var(--accent)" />
            <stop offset="1" stopColor="#22d3ee" />
          </linearGradient>
        </defs>

        {/* ---- Character (drawn first so the box overlaps its lower half) ---- */}
        <g className="mascot-lift">
          <g className="mascot-bob">
            {/* body / paper stack */}
            <rect x="92" y="104" width="36" height="46" rx="9" fill="#e0e7ff" />

            {/* left arm holding a magnifier */}
            <g className="mascot-arm">
              <path
                d="M88 112 C 75 106 70 96 72 86"
                stroke="#a5b4fc"
                strokeWidth="7"
                strokeLinecap="round"
              />
              <circle
                cx="70"
                cy="79"
                r="9"
                fill="#22d3ee"
                fillOpacity="0.22"
                stroke="#22d3ee"
                strokeWidth="3"
              />
              <line
                x1="76"
                y1="85"
                x2="83"
                y2="92"
                stroke="#22d3ee"
                strokeWidth="3"
                strokeLinecap="round"
              />
            </g>

            {/* right arm (waves) */}
            <g className="mascot-wave">
              <path
                d="M132 112 C 146 108 151 99 149 90"
                stroke="#a5b4fc"
                strokeWidth="7"
                strokeLinecap="round"
              />
            </g>

            {/* head / document */}
            <rect
              x="82"
              y="60"
              width="56"
              height="58"
              rx="15"
              fill="#ffffff"
              stroke="#e5e7eb"
              strokeWidth="1.5"
            />
            {/* folded corner */}
            <path d="M124 60 H138 V74 Z" fill="#dfe3f0" />
            {/* doc lines */}
            <rect x="92" y="72" width="26" height="4" rx="2" fill="#c7d2fe" />
            <rect x="92" y="80" width="18" height="4" rx="2" fill="#e0e7ff" />

            {/* face */}
            <g className="mascot-eyes">
              <circle cx="100" cy="97" r="4.3" fill="#312e81" />
              <circle cx="120" cy="97" r="4.3" fill="#312e81" />
            </g>
            <circle cx="94" cy="105" r="3.4" fill="#fda4af" fillOpacity="0.75" />
            <circle cx="126" cy="105" r="3.4" fill="#fda4af" fillOpacity="0.75" />
            <path
              d="M103 106 Q110 112 117 106"
              stroke="#312e81"
              strokeWidth="2.2"
              strokeLinecap="round"
            />

            {/* sparkles on pop */}
            <g className="mascot-spark" fill="#fbbf24">
              <path d="M66 62 l2 5 5 2 -5 2 -2 5 -2 -5 -5 -2 5 -2 Z" />
              <path d="M152 70 l1.6 4 4 1.6 -4 1.6 -1.6 4 -1.6 -4 -4 -1.6 4 -1.6 Z" fill="#22d3ee" />
              <path d="M140 50 l1.4 3.4 3.4 1.4 -3.4 1.4 -1.4 3.4 -1.4 -3.4 -3.4 -1.4 3.4 -1.4 Z" fill="var(--accent)" />
            </g>
          </g>
        </g>

        {/* ---- Tender box (front, overlaps character) ---- */}
        <ellipse cx="110" cy="184" rx="66" ry="7" fill="#312e81" fillOpacity="0.1" />
        <rect x="54" y="116" width="112" height="68" rx="14" fill="url(#boxGrad)" />
        <rect x="54" y="116" width="112" height="11" rx="5.5" fill="#ffffff" fillOpacity="0.18" />
        {/* slot */}
        <rect x="92" y="120" width="36" height="5" rx="2.5" fill="#1e1b4b" fillOpacity="0.35" />
        <text
          x="110"
          y="162"
          textAnchor="middle"
          fontSize="15"
          fontWeight="700"
          letterSpacing="2"
          fill="#ffffff"
          fillOpacity="0.95"
          fontFamily="Inter, sans-serif"
        >
          TENDERS
        </text>
      </svg>
    </button>
  );
}
