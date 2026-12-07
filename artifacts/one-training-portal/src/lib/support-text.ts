const allowedTags = new Set([
  'address', 'b', 'blockquote', 'br', 'caption', 'col', 'colgroup', 'div', 'em',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'i', 'li', 'ol', 'p', 's',
  'span', 'strong', 'sub', 'sup', 'table', 'tbody', 'td', 'tfoot', 'th',
  'thead', 'tr', 'u', 'ul',
]);
const droppedTags = new Set(['audio', 'base', 'embed', 'form', 'iframe', 'img', 'input', 'link', 'math', 'meta', 'object', 'script', 'style', 'svg', 'video']);
const markupTags = /<\s*\/?\s*(?:table|thead|tbody|tfoot|tr|th|td|caption|colgroup|col|p|br|div|span|strong|b|em|i|u|s|ul|ol|li|h[1-6]|blockquote)\b/i;
const richTags = /<\s*\/?\s*(?:table|thead|tbody|tfoot|tr|th|td|caption|colgroup|col|strong|b|em|i|u|s|ul|ol|li|h[1-6]|blockquote)\b/i;
const colorValue = /^(?:#[\da-f]{3,8}|rgba?\([\d\s.,%]+\)|[a-z]{1,20})$/i;
const dimensionValue = /^(?:\d+(?:\.\d+)?(?:px|pt|em|rem|%)?|auto)$/i;
const borderValue = /^(?:(?:0|\d+(?:\.\d+)?)(?:px|pt|em)?\s+)?(?:none|solid|dashed|dotted|double)(?:\s+(?:#[\da-f]{3,8}|[a-z]{1,20}))?$/i;
const styleRules: Record<string, RegExp> = {
  color: colorValue,
  'background-color': colorValue,
  'text-align': /^(?:left|center|right|justify)$/i,
  'vertical-align': /^(?:top|middle|bottom|baseline)$/i,
  'font-weight': /^(?:normal|bold|[1-9]00)$/i,
  'font-style': /^(?:normal|italic|oblique)$/i,
  'text-decoration': /^(?:none|underline|line-through)$/i,
  'font-size': /^\d+(?:\.\d+)?(?:px|pt|em|rem|%)$/i,
  'font-family': /^[a-z\d ,"'-]{1,100}$/i,
  'line-height': /^(?:normal|\d+(?:\.\d+)?(?:px|pt|em|rem|%)?)$/i,
  border: borderValue,
  'border-top': borderValue,
  'border-right': borderValue,
  'border-bottom': borderValue,
  'border-left': borderValue,
  'border-collapse': /^(?:collapse|separate)$/i,
  padding: /^(?:\d+(?:\.\d+)?(?:px|pt|em|rem|%)?\s*){1,4}$/i,
  width: dimensionValue,
  height: dimensionValue,
};
const blockTags = new Set(['ADDRESS', 'BLOCKQUOTE', 'CAPTION', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HR', 'LI', 'OL', 'P', 'TABLE', 'TR', 'UL']);

function safeStyles(style: string) {
  return style.split(';').flatMap((declaration) => {
    const colon = declaration.indexOf(':');
    if (colon < 1) return [];
    const property = declaration.slice(0, colon).trim().toLowerCase();
    const value = declaration.slice(colon + 1).trim();
    return styleRules[property]?.test(value) ? [`${property}: ${value}`] : [];
  }).join('; ');
}

function sanitizeNode(node: Node, target: Document): Node[] {
  if (node.nodeType === 3) return [target.createTextNode(node.textContent ?? '')];
  if (node.nodeType !== 1) return [];

  const source = node as Element;
  const tag = source.tagName.toLowerCase();
  if (droppedTags.has(tag)) return [];
  const children = Array.from(source.childNodes).flatMap((child) => sanitizeNode(child, target));
  if (!allowedTags.has(tag)) return children;

  const safe = target.createElement(tag);
  for (const attribute of Array.from(source.attributes)) {
    const name = attribute.name.toLowerCase();
    const value = attribute.value.trim();
    if (name === 'style') {
      const styles = safeStyles(value);
      if (styles) safe.setAttribute('style', styles);
    } else if (['colspan', 'rowspan', 'span', 'border', 'cellpadding', 'cellspacing'].includes(name) && /^\d{1,3}$/.test(value)) {
      safe.setAttribute(name, value);
    } else if (['width', 'height'].includes(name) && dimensionValue.test(value)) {
      safe.setAttribute(name, value);
    } else if (name === 'scope' && /^(?:row|col|rowgroup|colgroup)$/i.test(value)) {
      safe.setAttribute(name, value);
    } else if (['align', 'valign'].includes(name) && /^(?:left|right|center|justify|top|middle|bottom)$/i.test(value)) {
      safe.setAttribute(name, value);
    }
  }
  children.forEach((child) => safe.append(child));
  return [safe];
}

export function sanitizeSupportTextMarkup(value: string) {
  const parsed = new DOMParser().parseFromString(value, 'text/html');
  const output = document.createElement('div');
  Array.from(parsed.body.childNodes).flatMap((node) => sanitizeNode(node, document)).forEach((node) => output.append(node));
  return output.innerHTML;
}

export function hasSupportTextMarkup(value: string) {
  return markupTags.test(value);
}

export function supportTextEditorHtml(value: string) {
  if (hasSupportTextMarkup(value)) return sanitizeSupportTextMarkup(value);
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r\n?/g, '\n').replace(/\n/g, '<br>');
}

function editorTextWithBreaks(node: Node): string {
  if (node.nodeType === 3) return node.textContent ?? '';
  if (node.nodeType !== 1) return '';
  const element = node as Element;
  if (element.tagName === 'BR') return '\n';
  const content = Array.from(element.childNodes).map(editorTextWithBreaks).join('');
  return blockTags.has(element.tagName) ? `\n${content}\n` : content;
}

export function serializeSupportTextEditor(editor: HTMLElement) {
  const cleanMarkup = sanitizeSupportTextMarkup(editor.innerHTML);
  const parsed = new DOMParser().parseFromString(cleanMarkup, 'text/html');
  if (richTags.test(cleanMarkup) || parsed.body.querySelector('[style]')) return cleanMarkup;
  return editorTextWithBreaks(parsed.body).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').replace(/^\n|\n$/g, '');
}

export function supportTextDisplayHtml(value: string) {
  return hasSupportTextMarkup(value) ? sanitizeSupportTextMarkup(value) : null;
}
