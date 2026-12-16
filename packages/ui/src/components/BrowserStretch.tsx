import { useMemo } from 'react'

import type { AgentItem } from '@harnessdesk/protocol'

import { AttachmentMedia } from '../design'
import { readBrowserStretch, stepCount } from '../lib/browser-stretch'
import { sanitizeText } from '../lib/sanitize'
import { GlobeIcon } from './Icons'
import { StepGroup } from './StepGroup'

/**
 * One stretch of browser work in the transcript: a single card for the dozen
 * small calls an agent makes working a page.
 *
 * Folded, it says which page, how many steps, what is happening this second,
 * and shows the page as the agent last saw it. Once the stretch is over it
 * reads as a short past-tense headline — "Opened localhost:5173 · 6 steps".
 * Opened, every call is drawn exactly as it is anywhere else in a turn.
 *
 * The title and address are the page's words, so they are sanitized here
 * before anything draws them (agent output is untrusted).
 */
export const BrowserStretch = ({
  items,
  running,
  root,
  register,
}: {
  items: readonly AgentItem[]
  running: boolean
  root?: string
  register?: 'light'
}) => {
  const stretch = useMemo(() => readBrowserStretch(items), [items])
  const title = stretch.title ? sanitizeText(stretch.title) : null
  const host = stretch.host ? sanitizeText(stretch.host) : null
  const count = stepCount(stretch.steps)
  const summary = running ? `${title ?? host ?? 'The browser'} · ${count}` : `${sanitizeText(stretch.headline)} · ${count}`
  const detail = running ? stretch.doing : [stretch.failed > 0 && `${stretch.failed} failed`, stretch.declined > 0 && `${stretch.declined} declined`].filter(Boolean).join(', ') || null
  const tooltip = [title, host].filter(Boolean).join(' — ') || undefined
  return (
    <StepGroup
      items={items}
      running={running}
      root={root}
      register={register}
      openWhileRunning={false}
      mark={
        stretch.picture ? (
          <AttachmentMedia variant="image" aria-hidden="true">
            <AttachmentMedia variant="picture" fill src={stretch.picture} alt="" draggable={false} />
          </AttachmentMedia>
        ) : (
          <GlobeIcon size={13} />
        )
      }
      summary={summary}
      detail={detail}
      tooltip={tooltip}
    />
  )
}
