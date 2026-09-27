import { timingSafeEqual } from "node:crypto";

/** Porównanie sekretów odporne na timing attack. */
export function safeEqual(a: string | null | undefined, b: string): boolean {
  if (!a || !b) return false;
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
