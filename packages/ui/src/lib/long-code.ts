const LINES_PER_CHUNK = 128
const INLINE_HIGHLIGHT_LIMIT = 16_384

export const isLongCode = (text: string): boolean => {
  if (text.length > INLINE_HIGHLIGHT_LIMIT) return true
  let end = -1
  for (let line = 0; line < LINES_PER_CHUNK; line++) {
    end = text.indexOf('\n', end + 1)
    if (end === -1) return false
  }
  return end < text.length - 1
}

/** Each piece has real, selectable text, including its source line breaks. */
export const splitLongCode = (text: string): string[] => {
  const chunks: string[] = []
  let start = 0
  let end = 0
  for (let lines = 1; (end = text.indexOf('\n', end) + 1) > 0; lines++) {
    if (lines % LINES_PER_CHUNK !== 0) continue
    chunks.push(text.slice(start, end))
    start = end
  }
  if (start < text.length) chunks.push(text.slice(start))
  return chunks
}
