// Only the generated document reaches a frame. Parse off-page in a template
// whose contents never enter the document. Rebuild from known HTML elements
// and attributes instead of serializing the untrusted input tree.
const elements = new Set((
  'main section article aside nav header footer div span h1 h2 h3 h4 h5 h6 p strong em b i u s small ol ul li ' +
  'dl dt dd pre code kbd samp mark sub sup del ins time address blockquote q cite figure figcaption abbr ' +
  'br hr wbr table caption colgroup col thead tbody tfoot tr th td details summary label button input ' +
  'select option optgroup fieldset legend output meter progress bdi bdo'
).split(' '));
const empty = new Set(['br','hr','wbr','input','col']);
const attributes = new Set((
  'class id dir lang title aria-label aria-hidden aria-expanded aria-checked role hidden ' +
  'colspan rowspan span scope start reversed open for checked selected disabled min max step value label'
).split(' '));
const policy = [
  "default-src 'none'", "script-src 'none'", "style-src 'unsafe-inline'", "img-src 'none'",
  "font-src 'none'", "media-src 'none'", "connect-src 'none'", "object-src 'none'", "frame-src 'none'",
  "worker-src 'none'", "form-action 'none'", "base-uri 'none'",
].join('; ');
const preamble = '<!doctype html><html><head><meta charset="utf-8">' +
  '<meta http-equiv="Content-Security-Policy" content="' + policy + '">' +
  '<meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width, initial-scale=1">' +
  '<style>*{box-sizing:border-box}body{font:15px/1.55 system-ui,sans-serif;color:#172033;background:white;' +
  'overflow-wrap:anywhere;margin:16px}summary,label,select,input{cursor:pointer}button,input,select{font:inherit}' +
  'pre{white-space:pre-wrap}table{max-width:100%}</style></head><body>';

function escape(value: string) {
  return value.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

// Keep layout CSS. Exclude imports, escapes, comments and resource functions.
// The independent frame CSP also denies every resource load.
function css(value: string) {
  if (/[<\\]|\/\*|@(?!(?:media|supports|container|layer|keyframes)\b)|(?:url|image|image-set|src|paint|element|expression)\s*\(/i.test(value)) return '';
  return value;
}

export function isolatedHtml(source: string): string | null {
  if (typeof document === 'undefined' || new TextEncoder().encode(source).length > 65536) return null;
  const template = document.implementation.createHTMLDocument('').createElement('template');
  let count = 0;
  let visible = false;
  function render(node: Node, depth: number): string {
    if (++count > 4096 || depth > 64) throw new RangeError('Preview exceeds the supported element count or depth.');
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.textContent || '';
      if (text.trim()) visible = true;
      return escape(text);
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return '';
    const element = node as Element;
    if (element.namespaceURI !== 'http://www.w3.org/1999/xhtml') return '';
    const tag = element.localName;
    if (tag === 'style') return '<style>' + css(element.textContent || '') + '</style>';
    const children = () => Array.from(element.childNodes, child => render(child, depth + 1)).join('');
    if (tag === 'a' || tag === 'form') return children();
    if (!elements.has(tag)) return '';
    let result = '<' + tag;
    if (tag === 'input') {
      const type = element.getAttribute('type')?.toLowerCase() || '';
      if (!['checkbox','radio','range'].includes(type)) return '';
      result += ' type="' + type + '" autocomplete="off"';
      if (type === 'radio') result += ' name="' + escape(element.getAttribute('name') || 'group') + '"';
    }
    if (tag === 'button') result += ' type="button"';
    for (const {name, value} of Array.from(element.attributes)) {
      if (name === 'style') result += ' style="' + escape(css(value)) + '"';
      else if (attributes.has(name)) result += ' ' + name + '="' + escape(value) + '"';
    }
    visible = true;
    result += '>';
    return empty.has(tag) ? result : result + children() + '</' + tag + '>';
  }
  try {
    template.innerHTML = source;
    const result = Array.from(template.content.childNodes, child => render(child, 1)).join('');
    return visible ? preamble + result + '</body></html>' : null;
  } catch { return null; }
}
