/** Sin acentos ni mayúsculas, para buscar «limpieza» y encontrar «Limpieza dental». */
const normalizar = (t: string): string =>
  t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

/** Los elementos cuyo texto contiene lo buscado (sin acentos ni mayúsculas). Vacío = todos. */
export function filtrarItems<T extends { label: string }>(items: T[], texto: string): T[] {
  const q = normalizar(texto);
  if (!q) return items;
  return items.filter((i) => normalizar(i.label).includes(q));
}

/**
 * Marca o desmarca TODOS los `visibles` (los que deja ver el filtro) sin tocar lo demás: filtrar nunca desmarca lo que quedó oculto.
 * Conserva el orden de lo ya marcado y no duplica.
 */
export function aplicarAMarcados(value: string[], visibles: Array<{ id: string }>, marcar: boolean): string[] {
  const ids = new Set(visibles.map((v) => v.id));
  if (!marcar) return value.filter((id) => !ids.has(id));
  const ya = new Set(value);
  return [...value, ...visibles.map((v) => v.id).filter((id) => !ya.has(id))];
}
