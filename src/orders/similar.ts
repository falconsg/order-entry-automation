/** Small text helpers for suggestions and warnings. They never decide anything. */

const LEGAL = new Set(['inc', 'llc', 'ltd', 'co', 'corp', 'company', 'the', 'and', 'gmbh', 'limited']);
const parts = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** The words worth searching for: plain letters and digits, so they are safe in a search. */
export const words = (text: string): string[] =>
  [...new Set(parts(text))].filter((word) => word.length >= 3 && !['and', 'not', 'for', 'the', 'with'].includes(word)).slice(0, 8);

/** True when two company names share a word that means something. */
export function similar(a: string, b: string): boolean {
  const meaningful = (text: string) => parts(text).filter((word) => !LEGAL.has(word));
  const [left, right] = [meaningful(a), meaningful(b)];
  if (!left.length || !right.length) return true;
  return left.every((word) => right.includes(word)) || right.every((word) => left.includes(word));
}
