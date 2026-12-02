import { parser } from '@lezer/markdown'

/** Marked can absorb an outdented link definition into the open list fence
 * above it. The editor grammar knows where the list ends, including nested
 * list items. Give Marked a blank boundary only at those definitions. */
export function separateListReferences(text: string): string {
  if (!text.includes(']:') || (!text.includes('```') && !text.includes('~~~'))) return text

  const parts: string[] = []
  let copied = 0
  let fenceEnd = -1
  parser.parse(text).iterate({
    enter(ref) {
      if (ref.name === 'FencedCode') {
        const fence = ref.node
        const openInList = fence.parent?.name === 'ListItem' && fence.getChildren('CodeMark').length === 1
        fenceEnd = openInList ? ref.to : -1
        return false
      }
      if (ref.name === 'LinkReference' && fenceEnd >= 0) {
        if (/^\r?\n[ \t]*$/.test(text.slice(fenceEnd, ref.from))) {
          parts.push(text.slice(copied, fenceEnd), '\n')
          copied = fenceEnd
        }
        fenceEnd = -1
        return false
      }
    },
  })
  if (!parts.length) return text
  parts.push(text.slice(copied))
  return parts.join('')
}
