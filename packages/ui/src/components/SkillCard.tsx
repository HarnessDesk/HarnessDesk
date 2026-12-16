import { useId, type KeyboardEvent } from 'react'
import type { LibraryEntry } from '@harnessdesk/protocol'
import { Button, Chip, CompactBoardCard, ContextMenu, MenuItem, RowButton, Text, useContextMenu } from '../design'
import { MoreIcon } from './Icons'
import { inlineMarkdown } from '../lib/markdown-inline'
import { libraryUpdateFor } from '../lib/library-updates'
import { findingFor } from './SkillRow'
import { removeSkillCopy, type LibraryColumn, type LibraryFlow } from './LibraryActions'

export const SkillCard = ({ entry, columns, onOpen, onFlow, view = 'cards' }: {
  readonly view?: 'cards' | 'list'; readonly entry: LibraryEntry; readonly columns: readonly LibraryColumn[]; readonly onOpen: () => void; readonly onFlow: (flow: LibraryFlow) => void
}) => {
  const descriptionId = useId()
  const findingId = useId()
  const scopeId = useId()
  const reachId = useId()
  const readersId = useId()
  const finding = findingFor(entry, columns)
  const warning = finding?.tone === 'warn'
  const problem = warning ? finding.text : libraryUpdateFor(entry)?.status === 'behind' ? 'Update available' : null
  const loaded = entry.reach.filter(one => one.state === 'reaches')
  const readers = loaded.map(one => columns.find(column => column.id === one.runtime)?.label ?? one.runtime).join(', ')
  const scope = [...new Set(entry.copies.map(copy => copy.scope === 'user' ? 'Personal' : 'Project'))].join(' · ')
  const unread = entry.reach.some(one => one.state === 'unscanned' || one.state === 'stale')
  /* "Agent", not "runtime": the left column calls them Agents, and a count of runtimes meant nothing to a newcomer. */
  const reachLabel = loaded.length === 0 ? (unread ? 'Not read yet' : 'Not loaded') : `${loaded.length} ${loaded.length === 1 ? 'agent' : 'agents'}`
  const reachTitle = readers ? `Loaded by ${readers}: these agents can use this skill.` : unread ? 'No agent’s skill folders have been read yet, so it is not known who can use this skill.' : 'Not loaded: none of the agents can use this skill yet. Open it to see where it lives.'
  const menu = useContextMenu()
  const writable = entry.copies.filter(copy => !copy.readOnly)
  const actionsLabel = `Actions for ${entry.title ?? entry.name}`
  const menuProps = writable.length > 0 ? {
    onContextMenu: menu.open,
    onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
      if ((event.shiftKey && event.key === 'F10') || event.key === 'ContextMenu') menu.open(event)
    },
  } : {}
  const actions = <ContextMenu label={actionsLabel} at={menu.at} onClose={menu.close}>
    {writable.map(copy => <MenuItem key={copy.path} danger label="Remove…" hint={copy.path}
      onSelect={() => onFlow(removeSkillCopy(entry.name, copy.path))} />)}
  </ContextMenu>
  if (view === 'list') return <><RowButton kind="record" title={entry.title ?? entry.name} onClick={onOpen}
    data-skill-open={entry.name} {...menuProps}
    action={writable.length > 0 ? <Button variant="ghost" size="icon-sm" aria-label={actionsLabel} title={actionsLabel}
      aria-haspopup="menu" aria-expanded={menu.at !== null} onClick={menu.open}><MoreIcon size={16} /></Button> : undefined}
    desc={<Text role="muted" lines={2}><span dangerouslySetInnerHTML={{ __html: inlineMarkdown(entry.description ?? 'No description in its frontmatter') }} /></Text>}
    control={problem ? <Chip tone={warning ? 'warning' : 'neutral'} size="sm">{problem}</Chip> : <Text role="meta" title={reachTitle}>{reachLabel}</Text>} />{actions}</>
  return <><CompactBoardCard data-slot="skill-card" data-skill-open={entry.name} {...menuProps} label={entry.title ?? entry.name} title={entry.title ?? entry.name} onOpen={onOpen}
    aria-describedby={`${descriptionId} ${scopeId} ${reachId} ${readersId}${problem ? ` ${findingId}` : ''}`} detailProps={{ id: descriptionId }}
    detailLines={2} detail={<span data-skill-description="" dangerouslySetInnerHTML={{ __html: inlineMarkdown(entry.description ?? 'No description in its frontmatter') }} />}
    footer={<><Text id={scopeId} role="meta" ink="muted">{scope}</Text><Text id={reachId} role="meta" ink="muted" title={reachTitle}>{reachLabel}</Text><span id={readersId} className="sr-only">{readers ? `Loaded by ${readers}` : reachTitle}</span></>}
    finding={problem ? { text: problem, tone: warning ? 'warn' : 'quiet', id: findingId } : undefined} />{actions}</>
}
