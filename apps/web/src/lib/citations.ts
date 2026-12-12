import type { Citation } from "../types";

interface MarkdownNode {
  type: string;
  value?: string;
  url?: string;
  children?: MarkdownNode[];
}

// Link only backend-provided labels; leave code and existing Markdown links intact.
export function citationLinks(citations: Citation[]) {
  const sources = new Map(citations.map(source => [source.number, source.url]));
  return (tree: MarkdownNode) => {
    const visit = (node: MarkdownNode) => {
      if (!node.children || ["link", "linkReference", "code", "inlineCode"].includes(node.type)) return;
      node.children = node.children.flatMap(child => {
        if (child.type !== "text" || !child.value) { visit(child); return [child]; }
        const result: MarkdownNode[] = [];
        let position = 0;
        for (const match of child.value.matchAll(/\[(\d+)\]/g)) {
          const url = sources.get(Number(match[1]));
          if (!url) continue;
          if (match.index > position) result.push({ type: "text", value: child.value.slice(position, match.index) });
          result.push({ type: "link", url, children: [{ type: "text", value: match[0] }] });
          position = match.index + match[0].length;
        }
        if (!position) return [child];
        if (position < child.value.length) result.push({ type: "text", value: child.value.slice(position) });
        return result;
      });
    };
    visit(tree);
  };
}
