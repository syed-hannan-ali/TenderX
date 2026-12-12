import { parse, type DefaultTreeAdapterMap } from 'parse5';

type Node = DefaultTreeAdapterMap['node'];
type Element = DefaultTreeAdapterMap['element'];

export interface TenderNotice {
  title: string;
  baseTitle: string;
  referenceNumber: string | null;
  sourceUrl: string;
  resourceUrl: string;
  publishedAt: string | null;
  closingDate: string | null;
  documentType: 'bidding_document' | 'amendment' | 'extension_notice';
}

function elements(node: Node, tag: string): Element[] {
  const found: Element[] = [];
  if ('tagName' in node && node.tagName === tag) found.push(node);
  if ('childNodes' in node) for (const child of node.childNodes) found.push(...elements(child, tag));
  return found;
}

const attribute = (node: Element, name: string) => node.attrs.find((attr) => attr.name === name)?.value;
function text(node: Node): string {
  if ('value' in node) return node.value;
  return 'childNodes' in node ? node.childNodes.map(text).join('') : '';
}
const clean = (value: string) => value.replace(/\s+/g, ' ').trim();
const amendmentPrefix = /^(?:(?:corrigendum|addendum|amendment|extension(?:\s+notice)?)(?:\s*[-–—:]?\s*(?:no\.?\s*)?\d+)?(?:\s+(?:to|for|of))?\s*[-–—:]?\s*)+/i;

export function canonicalTitle(title: string): string {
  return title.normalize('NFKC').replace(amendmentPrefix, '').toLowerCase()
    .replace(/[\p{P}\p{S}\s]+/gu, ' ').trim();
}

function date(cell: Element): string | null {
  const value = attribute(elements(cell, 'time')[0] ?? cell, 'datetime') ?? clean(text(cell));
  if (!value) return null;
  let result: string;
  if (/^\d{4}-\d{2}-\d{2}(?:T|$)/.test(value)) result = value.slice(0, 10);
  else {
    const match = /^(Jan\w*|Feb\w*|Mar\w*|Apr\w*|May|Jun\w*|Jul\w*|Aug\w*|Sep\w*|Oct\w*|Nov\w*|Dec\w*)\s+(\d{1,2}),?\s+(\d{4})$/i.exec(value);
    if (!match) throw new Error('PITB listing contains an unsupported date format');
    const month = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(match[1].slice(0, 3).toLowerCase()) + 1;
    result = `${match[3]}-${String(month).padStart(2, '0')}-${match[2].padStart(2, '0')}`;
  }
  const parsed = new Date(`${result}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== result) {
    throw new Error('PITB listing contains an invalid calendar date');
  }
  return result;
}

function sourceLink(href: string, sourceUrl: string): URL {
  const source = new URL(sourceUrl);
  const url = new URL(href, source);
  if (url.protocol !== 'https:' || url.origin !== source.origin || url.username || url.password) {
    throw new Error('PITB listing contains a link outside the configured HTTPS source');
  }
  url.hash = '';
  url.searchParams.sort();
  return url;
}

export function parsePitbListing(html: string, sourceUrl: string) {
  const document = parse(html);
  const table = elements(document, 'table').find((candidate) => {
    const headings = elements(candidate, 'th').map((cell) => clean(text(cell)).toLowerCase());
    return headings.length === 4 && ['', 'title', 'tender'].includes(headings[0])
      && headings[1] === 'file' && headings[2] === 'release date' && headings[3] === 'closing date';
  });
  if (!table) throw new Error('PITB tender table was not found; the page may be blocked or its layout changed');
  const notices: TenderNotice[] = [];
  for (const row of elements(table, 'tr')) {
    const cells = elements(row, 'td');
    if (!cells.length) continue;
    if (cells.length !== 4) throw new Error('PITB tender row has unexpected columns');
    const title = clean(text(cells[0]));
    if (!title) throw new Error('PITB tender row has no title');
    const references = [...title.matchAll(/\(([A-Z][A-Z ]{1,12})\s*[-–—]\s*(\d+(?:\s*[-–—]?\s*[A-Z])?)\)/gi)];
    const reference = references.at(-1);
    const referenceNumber = reference ? `${reference[1].replace(/\s/g, '').toUpperCase()}-${reference[2].replace(/[\s–—-]/g, '').toUpperCase()}` : null;
    const documentType = /^extension\b/i.test(title) ? 'extension_notice'
      : /^(?:corrigendum|addendum|amendment)\b/i.test(title) ? 'amendment' : 'bidding_document';
    const links = elements(cells[1], 'a');
    if (!links.length) throw new Error('PITB tender row has no document link');
    for (const link of links) {
      const href = attribute(link, 'href');
      if (!href) throw new Error('PITB document link has no URL');
      const resourceUrl = sourceLink(href, sourceUrl);
      const filename = resourceUrl.searchParams.get('file') ?? resourceUrl.pathname;
      if (!/^\/system\/files(?:\/|$)/.test(resourceUrl.pathname) || !/\.pdf$/i.test(filename)) {
        throw new Error('PITB tender row contains an unsupported document URL');
      }
      notices.push({
        title, baseTitle: title.replace(amendmentPrefix, '').trim(), referenceNumber,
        sourceUrl, resourceUrl: resourceUrl.href, publishedAt: date(cells[2]), closingDate: date(cells[3]), documentType,
      });
    }
  }
  const next = elements(document, 'a').find((link) =>
    attribute(link, 'rel')?.split(/\s+/).includes('next') || attribute(link, 'title')?.toLowerCase() === 'go to next page');
  let nextPageUrl: string | null = null;
  if (next) {
    const href = attribute(next, 'href');
    if (!href) throw new Error('PITB next-page link has no URL');
    const url = sourceLink(href, sourceUrl);
    if (url.pathname !== new URL(sourceUrl).pathname) throw new Error('PITB pagination leaves the tender listing');
    nextPageUrl = url.href;
  }
  return { notices, nextPageUrl };
}
