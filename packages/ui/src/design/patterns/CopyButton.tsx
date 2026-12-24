import { useState } from 'react'

import { CheckIcon, CopyIcon, copyIconMarkup } from '../../components/Icons'
import { Button } from '../ui/button'

export const copyButtonIconMarkup = copyIconMarkup

/**
 * The one copy control: an icon that becomes a tick for a moment once the
 * text is on the clipboard.
 *
 * A message's footer, an answer's actions and a code plate each drew their
 * own, and one of them swallowed a failed write while the other two said so.
 * A failure is the caller's to announce — the app does it with a notice, and
 * this layer has no store — so it is handed back rather than dropped. A row
 * that stays shown while the tick is up hears about it through
 * `onCopiedChange`.
 *
 * Where the copy is the row's main action rather than a convenience beside
 * some text, `caption` gives it words ("Copy link"), drawn as an outline
 * button that reads "Copied" for the same moment. Among a banner's actions it
 * takes their shape instead: `action` is `primary` or `secondary`, drawn as
 * `BannerAction` draws them, at the banner's small size.
 */
export const CopyButton = ({
  text,
  label,
  onError,
  onCopiedChange,
  caption,
  action,
  className,
}: {
  text: string
  /** The accessible name: what is copied, not just "Copy". */
  label: string
  onError?: () => void
  onCopiedChange?: (copied: boolean) => void
  /** Visible words, for a copy that is the row's action; without it the button is an icon. */
  caption?: string
  /** With `caption`: a banner action's emphasis, at its size, rather than an outline button. */
  action?: 'primary' | 'secondary'
  className?: string
}) => {
  const [copied, setCopied] = useState(false)
  const show = (next: boolean) => {
    setCopied(next)
    onCopiedChange?.(next)
  }
  return (
    <Button
      variant={!caption ? 'quiet' : action === 'primary' ? 'default' : action === 'secondary' ? 'secondary' : 'outline'}
      size={!caption ? 'icon-xs' : action ? 'sm' : 'default'}
      title={caption ? undefined : 'Copy'}
      aria-label={label}
      className={className}
      onClick={() =>
        void copyText(text)
          .then(() => {
            show(true)
            window.setTimeout(() => show(false), 1500)
          })
          .catch(() => onError?.())
      }
    >
      {copied ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
      {caption && (copied ? 'Copied' : caption)}
    </Button>
  )
}

/**
 * Puts text on the clipboard. The clipboard API refuses a page that does not hold the focus, and a page without the
 * permission; the older copy command works from the click itself, on a selection of the text, so the text is set in
 * a line of its own off screen, selected, copied, and taken away, and whatever the person had selected is put back.
 * A copy is reported as made only when one of the two took it.
 */
const copyText = async (text: string): Promise<void> => {
  try {
    await navigator.clipboard.writeText(text)
    return
  } catch { /* The command below is the second way. */ }
  const holder = document.createElement('span')
  holder.textContent = text
  holder.className = 'sr-only whitespace-pre'
  holder.setAttribute('aria-hidden', 'true')
  holder.dataset.slot = 'copy-holder'
  document.body.append(holder)
  const selection = document.getSelection()
  const kept = selection ? Array.from({ length: selection.rangeCount }, (_, at) => selection.getRangeAt(at)) : []
  try {
    const range = document.createRange()
    range.selectNodeContents(holder)
    selection?.removeAllRanges()
    selection?.addRange(range)
    if (!document.execCommand?.('copy')) throw new Error('The clipboard did not take the text.')
  } finally {
    selection?.removeAllRanges()
    for (const range of kept) selection?.addRange(range)
    holder.remove()
  }
}
