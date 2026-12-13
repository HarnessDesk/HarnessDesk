/**
 * A host refusal that ends "Try again." asks for a retry the sentence cannot give. Where a surface can read again,
 * it shows the sentence without those words and a Try again button beside it; where it cannot, it drops them.
 */
export const retryWords = (text: string): { readonly text: string; readonly retry: boolean } => {
  const stripped = text.replace(/\s*Try again\.$/, '')
  return stripped !== text && stripped.length > 0 ? { text: stripped, retry: true } : { text, retry: false }
}
