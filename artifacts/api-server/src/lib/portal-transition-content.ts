// Exact editorial substitutions only in current course content, never in enrollment snapshots.
const replacements = new Map([
  ["O percurso é demonstrativo; canais e políticas oficiais devem ser consultados nos sistemas internos.", "Canais e políticas oficiais devem ser consultados nos sistemas internos."],
  ["Este protótipo não substitui políticas, benefícios ou contatos oficiais.", "Consulte as políticas, benefícios e contatos oficiais nos canais internos."],
  ["Em materiais de demonstração", "Em materiais não revisados"],
]);
export function cleanInitialContent(value: unknown) {
  let changed = false;
  const visit = (item: unknown): unknown => {
    if (typeof item === "string" && replacements.has(item)) { changed = true; return replacements.get(item); }
    if (Array.isArray(item)) return item.map(visit);
    if (item && typeof item === "object") return Object.fromEntries(Object.entries(item).map(([key, val]) => [key, visit(val)]));
    return item;
  };
  return { content: visit(value), get changed() { return changed; } };
}
