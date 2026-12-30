import { sessionKey, splitSessionKey, type WorkspaceFolderBinding } from '@harnessdesk/protocol'

import { sameSessionFolder, sessionFolderRecord } from '../lib/session-folders'
import { indexedSessionLabel } from '../lib/sessions'
import { namedById } from '../lib/session-branches'
import { recreatableWorktree } from '../lib/session-worktree'
import { useSessionKey, useSnapshot, useStore } from '../state/context'
import { Banner, BannerAction, MiddleTruncate } from '../design'
import { WorktreeGone } from './WorktreeGone'

/**
 * What a conversation says when the folder it ran in is gone.
 *
 * It sits where the composer would be, because that is the thing it is
 * answering: there is nowhere to send a message to. The transcript above it is
 * whole — the host keeps its own copy and serves it when the agent cannot —
 * so the pane is not broken, it is *read-only*, and saying which of those two
 * it is was the whole complaint (#127). This used to be a toast per open, and
 * three conversations from one deleted worktree were three identical toasts
 * over three perfectly readable transcripts.
 *
 * Keep the agent's refusal, shortening only the folder path to its name. The
 * full path stays on hover; a refusal that omits it gets the name as a prefix.
 */
export const FolderGone = ({ folder, said, binding, replaced, project }: {
  readonly folder: string; readonly said: string; readonly binding?: WorkspaceFolderBinding | null
  /** Set where another folder stands at the path: true where opening it brings this conversation along. */
  readonly replaced?: boolean
  /** What Open again opens (`folderToOpenAgain`). */
  readonly project?: string
}) => {
  const store = useStore()
  const snapshot = useSnapshot()
  const key = useSessionKey()
  // A worktree the desk named by an id is said as what it was; its path stays on hover.
  const name = namedById(folder) ? 'Its worktree' : folder.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || folder
  const folderName = <MiddleTruncate title={folder}>{name}</MiddleTruncate>
  const parts = said.split(folder)
  /* Every conversation this folder took, not only the one in front. A deleted
     worktree is one piece of news however many conversations ran in it, and
     the count is what tells the reader whether the row they are looking at is
     the whole of it — a review room's three members are the case that made
     this an issue.
     We check both active sessions and history, deduplicated by session key. */
  const conversations = new Map([...snapshot.historyIdentity, ...snapshot.history, ...snapshot.sessions.values()]
    .map(row => [sessionKey(row.runtime, row.id), sessionFolderRecord(snapshot, row)] as const))
  const target = { cwd: folder, folderBinding: binding }
  const also = [...conversations].filter(([other, row]) => other !== key && sameSessionFolder(row, target)).length
  const archive = (): void => {
    if (!key) return
    const { runtime, id } = splitSessionKey(key)
    const live = snapshot.sessions.get(key)
    const indexed = snapshot.history.find(summary => summary.id === id && summary.runtime === runtime)
    void store.archiveSession(id, runtime, indexedSessionLabel(indexed ?? live ?? {}, live))
  }

  /* The conversation's own worktree, removed while it stayed, with its branch
     still recorded: the folder can be put back, so that is the answer offered
     first rather than a copy somewhere else (#2443). */
  const own = key ? snapshot.history.find(summary => String(sessionKey(summary.runtime, summary.id)) === key) : undefined
  const recreatable = recreatableWorktree(own && sameSessionFolder(own, target) ? own : undefined)
  if (key && recreatable) {
    return <WorktreeGone branch={recreatable.branch} branchGone={recreatable.branchGone} onRecreate={() => store.recreateWorktree(key)}
      onCopy={() => void store.openCopyElsewhere(key)} onArchive={archive} />
  }

  const copy = <BannerAction
    {...(replaced ? { variant: 'secondary' as const } : {})}
    title="Starts a new conversation with this one's summary; you choose the folder."
    onClick={() => { if (key) void store.openCopyElsewhere(key) }}
  >Open a copy in another folder</BannerAction>

  if (replaced !== undefined) return (
    <Banner
      tone="warning"
      role="status"
      title="Folder changed"
      actions={<>
        {replaced && <BannerAction onClick={() => void store.openWorkspace(project ?? folder, { chosen: true, ...(key ? { staysOn: key } : {}) })}>Open again</BannerAction>}
        {copy}
        <BannerAction variant="secondary" onClick={archive}>Archive</BannerAction>
      </>}
    >
      {folderName} changed since you opened it.{replaced ? ' Open it again to use it.' : ' The transcript is here to read; nothing more can be sent to it.'}
    </Banner>
  )

  return (
    <Banner
      tone="warning"
      role="status"
      title="This conversation's folder is gone"
      actions={<>
        {copy}
        <BannerAction variant="secondary" onClick={archive}>Archive</BannerAction>
      </>}
    >
      {parts.length > 1
        ? parts.map((part, index) => <span key={index}>{index > 0 && folderName}{part}</span>)
        : <>{folderName}: {said}</>} The transcript is here to read; nothing more can be sent to it.
      {also > 0 && ` ${also === 1 ? 'One other conversation' : `${also} other conversations`} ran in the same folder.`}
    </Banner>
  )
}
