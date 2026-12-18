/** "PO 4500-123", "po4500123" and "4500123" are the same order to a person, so compare them as one. */
export function poKey(value: string): string {
  return value
    .toUpperCase()
    .replace(/[^\p{L}\p{N}]/gu, '')
    .replace(/^(?:PO|PURCHASEORDER)(?:NO|NUMBER)?(?=\p{N})/u, '');
}
