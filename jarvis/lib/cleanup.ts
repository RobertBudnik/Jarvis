// Poranne czyszczenie czatu bez bazy danych: numery wiadomości w prywatnym czacie są kolejne
// (wspólne dla Roberta i bota), więc usuwamy zakres numerów tuż przed świeżo wysłanym briefem.

/** Numery do usunięcia: od `beforeId - 1` w dół, `depth` sztuk, bez `keep`, w paczkach po 100. */
export function idsToDelete(beforeId: number, keep: (number | null)[], depth: number): number[][] {
  const skip = new Set(keep.filter((x): x is number => typeof x === "number"));
  const ids: number[] = [];
  for (let id = beforeId - 1; id >= 1 && id >= beforeId - depth; id--) if (!skip.has(id)) ids.push(id);
  const batches: number[][] = [];
  for (let i = 0; i < ids.length; i += 100) batches.push(ids.slice(i, i + 100));
  return batches;
}
