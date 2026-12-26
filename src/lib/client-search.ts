/** Texto comparable: sin mayúsculas, tildes ni espacios sobrantes. */
export function normalizeSearch(text: string | null | undefined): string {
  return (text ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Cada palabra buscada debe aparecer en alguna parte: "loja opt" encuentra "Óptica Loja". */
export function matchesSearch(text: string | null | undefined, query: string): boolean {
  const target = normalizeSearch(text);
  return normalizeSearch(query)
    .split(" ")
    .every((word) => target.includes(word));
}

/** Ordena por nombre y deja los que coinciden; primero los que empiezan por lo buscado. */
export function searchClients<T extends { name: string }>(clients: readonly T[], query: string): T[] {
  const start = normalizeSearch(query);
  const rank = (client: T) => (start && normalizeSearch(client.name).startsWith(start) ? 0 : 1);
  return clients
    .filter((client) => matchesSearch(client.name, query))
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, "es", { sensitivity: "base" }));
}

/** Iniciales de un nombre: primera letra de las dos primeras palabras. */
export function nameInitials(name: string | null | undefined): string {
  const words = (name ?? "").split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return words.slice(0, 2).map((word) => word[0]).join("").toUpperCase() || "?";
}
