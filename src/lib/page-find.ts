// Search rendered text without replacing elements owned by React. Local
// matches never leave the document and never include form field values.
const omit = [
  'nav[aria-label="Primary"]', '[hidden]', '[inert]', '[aria-hidden="true"]', '.sr-only',
  'script', 'style', 'noscript', 'template', 'textarea', 'input', 'select', 'option',
  '[contenteditable]:not([contenteditable="false"])', 'dialog:not([open])', '[data-find-ignore]',
].join(',');
const block = 'address,article,aside,blockquote,button,dd,div,dt,figcaption,footer,h1,h2,h3,h4,h5,h6,header,li,main,p,pre,section,summary,td,th';
const maxMatches = 2000;
// Allow a 2 MiB local file plus the reader and the current folder page.
const maxCharacters = 2 * 1024 * 1024 + 128 * 1024;

export function findPattern(query: string) {
  const words = query.trim().split(/\s+/u).filter(Boolean);
  if (!words.length || query.length > 500) return null;
  return new RegExp(words.map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+'), 'giu');
}

export function pageMatches(query: string) {
  const pattern = findPattern(query);
  const ranges: Range[] = [];
  let limited = false;
  if (!pattern) return {ranges, limited};

  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (node.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT;
      const element = node as Element;
      if (element.matches(omit)) return NodeFilter.FILTER_REJECT;
      return element.matches('br,hr') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
    },
  });
  let group: Element | null = null;
  let parts: {node: Text; start: number}[] = [];
  let text = '', scanned = 0;
  function flush() {
    let i = 0;
    if (pattern && text) {
      for (const match of text.matchAll(pattern)) {
        const from = match.index!, to = from + match[0].length;
        while (i + 1 < parts.length && parts[i + 1].start <= from) i++;
        const first = parts[i];
        while (i + 1 < parts.length && parts[i + 1].start < to) i++;
        const last = parts[i];
        const range = document.createRange();
        range.setStart(first.node, from - first.start);
        range.setEnd(last.node, to - last.start);
        if (![first, last].every(p => p.node.parentElement &&
          getComputedStyle(p.node.parentElement).visibility === 'visible')) continue;
        if (!range.getClientRects().length) continue;
        ranges.push(range);
        if (ranges.length >= maxMatches) { limited = true; break; }
      }
    }
    parts = [];
    text = '';
  }
  // Inline markup can split a phrase. Preserve offsets within the same text
  // block, but never join a table cell or paragraph to the following one.
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType !== Node.TEXT_NODE) { flush(); if (limited) break; continue; }
    const next = node.parentElement?.closest(block) ?? null;
    if (group !== next) { flush(); group = next; }
    if (limited) break;
    const value = (node as Text).data;
    if (!value) continue;
    parts.push({node: node as Text, start: text.length});
    text += value.slice(0, maxCharacters - scanned);
    scanned += value.length;
    if (scanned >= maxCharacters) { flush(); limited = true; break; }
  }
  if (!limited) flush();
  return {ranges, limited};
}

export function markMatches(ranges: Range[], index: number) {
  const active = ranges[index];
  if (!active) return;
  const {Highlight, CSS} = window as unknown as {
    Highlight?: new (...ranges: Range[]) => unknown;
    CSS?: {highlights?: Pick<Map<string, unknown>, 'set' | 'delete'>};
  };
  const registry = CSS?.highlights;
  if (Highlight && registry) {
    registry.set('pcp-find', new Highlight(...ranges));
    registry.set('pcp-current', new Highlight(active));
    return () => {
      registry.delete('pcp-find');
      registry.delete('pcp-current');
    };
  }
  // Older engines can still display the active match as native selection.
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(active);
  return () => {
    if (selection?.rangeCount && selection.getRangeAt(0) === active) selection.removeAllRanges();
  };
}

// A message can be inside a scrollable transcript, code block or side panel.
// Reveal the text range itself, even when its container is taller than a page.
export function revealMatch(range: Range, panel: HTMLElement | null) {
  const popup = panel?.getBoundingClientRect();
  const inset = parseFloat(getComputedStyle(document.documentElement).scrollPaddingBottom) || 0;
  const bottom = window.innerHeight - inset;
  const top = Math.min((popup?.bottom ?? 72) + 8, bottom * 0.65);
  for (let el = range.startContainer.parentElement; el && el !== document.body; el = el.parentElement) {
    const style = getComputedStyle(el);
    const rect = range.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    if (/auto|scroll/.test(style.overflowY) && el.scrollHeight > el.clientHeight) {
      const above = Math.max(box.top, top);
      if (rect.top < above || rect.bottom > box.bottom) el.scrollTop += rect.top - (above + box.bottom) / 2;
    }
    if (/auto|scroll/.test(style.overflowX) && el.scrollWidth > el.clientWidth &&
        (rect.left < box.left || rect.right > box.right)) el.scrollLeft += rect.left - box.left - 12;
  }
  const rect = range.getBoundingClientRect();
  if (rect.top < top || rect.bottom > bottom) {
    window.scrollBy({top: rect.top - (bottom + top) / 2, behavior: 'instant'});
  }
}
