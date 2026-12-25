/** Lowercase without Vietnamese marks (đ → d), so "mo hinh chinh" finds "mô hình chính". */
export function fold(s: string): string {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[đĐ]/g, "d").toLowerCase();
}

/** One string to search a row in: the texts the row shows, folded once (build it when the rows change, not per keystroke). */
export function searchText(texts: (string | number | null | undefined)[]): string {
  return fold(texts.filter((t) => t != null && t !== "").join("\n"));
}

/** Every word of the query must occur in the row's text, in any order; an empty query keeps every row. */
export function matchesSearch(text: string, query: string): boolean {
  const words = fold(query).split(/\s+/).filter(Boolean);
  return words.every((w) => text.includes(w));
}

/** A number as the page shows it (12,35) and as people often type it (12.35). */
export function numberForms(v: number | null | undefined, format: Intl.NumberFormat): string[] {
  if (v == null) return [];
  const shown = format.format(v);
  return [shown, shown.replace(/\./g, "").replace(",", ".")];
}
