import { typedUserText, type ItemId, type Turn, type TurnId } from '@harnessdesk/protocol'

export interface SentPrompt {
  readonly turn: TurnId
  readonly item: ItemId
  readonly text: string
}

/** Wrapped text needs the native arrows too, even if it contains no newline. */
const atHistoryEdge = (field: HTMLTextAreaElement, back: boolean): boolean => {
  if (field.selectionStart !== field.selectionEnd) return false
  if (field.selectionStart === (back ? 0 : field.value.length)) return true
  if (field.value.includes('\n')) return false
  const style = getComputedStyle(field)
  const pixels = (value: string) => Number.parseFloat(value) || 0
  const oneLine = pixels(style.lineHeight) + pixels(style.paddingTop) + pixels(style.paddingBottom)
  return field.scrollHeight <= Math.max(pixels(style.minHeight), oneLine) + 1
}

/** Read the transcript only on a history keystroke, never on a streaming update. */
export const stepPromptHistory = (
  turns: readonly Turn[],
  field: HTMLTextAreaElement,
  previous: SentPrompt | null,
  direction: 'ArrowUp' | 'ArrowDown',
): { readonly prompt: SentPrompt | null } | null => {
  const back = direction === 'ArrowUp'
  const current = previous?.text === field.value ? previous : null
  if ((!current && (!back || field.value !== '')) || !atHistoryEdge(field, back)) return null

  const prompts: SentPrompt[] = []
  for (const turn of turns) {
    for (const item of turn.items) {
      if (item.type !== 'userMessage') continue
      const text = typedUserText(item.content)
      if (text.trim() && text !== prompts.at(-1)?.text) prompts.push({ turn: turn.id, item: item.id, text })
    }
  }
  const index = current
    ? prompts.findIndex(prompt => prompt.turn === current.turn && prompt.item === current.item && prompt.text === current.text)
    : prompts.length
  if (index === -1 || (back && index === 0)) return null
  return { prompt: prompts[index + (back ? -1 : 1)] ?? null }
}
