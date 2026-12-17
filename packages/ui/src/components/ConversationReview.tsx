import { useEffect, useState } from 'react'
import { shellCommandOf, typedUserText, type Session, type StartContext } from '@harnessdesk/protocol'

import { ActionError, Button, Dialog, Note } from '../design'
import { measuredSessionFolder, missingSessionFolder, sessionFolderRecord } from '../lib/session-folders'
import { projectActionFolder } from '../lib/chats'
import { sanitizeText } from '../lib/sanitize'
import { carriedGoal } from '../lib/handoff'
import { TEST_COMMAND } from '../lib/turn-summary'
import { effectiveItemStatus } from '../lib/turn-view'
import { useStore } from '../state/context'
import { FrontDoor } from './FrontDoor'

/** Only the stated task and recent recorded test commands travel with the committed diff. */
const reviewBrief = (session: Session, title: string): string => {
  const items = session.turns.flatMap(turn => turn.items)
  const firstAsk = items.find(item => item.type === 'userMessage' && typedUserText(item.content).trim())
  const goal = session.goal?.objective || carriedGoal(session) ||
    (firstAsk?.type === 'userMessage' ? typedUserText(firstAsk.content).trim() : title)
  const tests = items.flatMap(item => {
    const command = item.type === 'command' ? item.command : item.type === 'toolCall' ? shellCommandOf(item) : null
    const matched = command && TEST_COMMAND.exec(command)?.[1]
    if (!matched) return []
    // The command line can carry credentials or arbitrary shell fragments. Keep
    // only the recognized runner, including for patterns with arguments in the middle.
    const runner = matched.replace(/^(xcodebuild|mvn|gradle\w*)\s.+$/i, (_, tool: string) =>
      `${tool.toLowerCase().startsWith('gradle') ? 'gradle' : tool} test`)
    const status = item.type === 'command' && typeof item.exitCode === 'number' ? `exit ${item.exitCode}` : effectiveItemStatus(item)
    return [`${runner} — ${status === 'inProgress' ? 'running' : status ?? 'result unknown'}`]
  })
  const evidence = tests.length ? `Command records mentioning tests (last ${Math.min(tests.length, 5)}):\n${tests.slice(-5).join('\n')}` : 'No test command was recorded in this conversation.'
  // Front-door variables admit 4,096 characters. Preserve the test evidence
  // and mark the excerpt if an unusually long original objective fills the rest.
  const task = sanitizeText(goal)
  const available = 4096 - evidence.length - 2
  return `${task.length > available ? task.slice(0, available - 1) + '…' : task}\n\n${evidence}`
}

type Read = { context: StartContext; localFiles: number; source: string } | { error: string } | { unavailable: string }

/** Read the originating checkout, even when another project is focused. No seat opens on this read. */
export const ConversationReview = ({ session, title, author, onClose }: { session: Session; title: string; author: string; onClose: () => void }) => {
  const store = useStore()
  const [read, setRead] = useState<Read | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [brief] = useState(() => reviewBrief(session, title))
  const [folder] = useState(() => {
    const snapshot = store.getSnapshot()
    const row = sessionFolderRecord(snapshot, session)
    const root = measuredSessionFolder(row)
    return { row, root, expected: row.folderBinding ?? projectActionFolder(snapshot, root) }
  })
  const { root, expected } = folder
  const { runtime, id: sessionId } = session
  useEffect(() => {
    let live = true
    const readTarget = async (): Promise<Read> => {
      const missing = missingSessionFolder(folder.row, store.getSnapshot())
      if (missing) return { error: missing }
      const status = await store.transport.request('git/status', { root, ...(expected ? { expectedFolder: expected } : {}) })
      const head = status?.headSha
      if (!head) return { unavailable: 'A committed change is needed for this review. Commit the changes you want reviewed first.' }
      // The host's answer: the commit this conversation started on, or for an older one where its worktree branched.
      const { sha: recorded } = await store.transport.request('session/reviewBase', { runtime, sessionId })
      if (!recorded || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(recorded)) return { error: 'No starting point for this review could be found. Pick the commits to review from the history instead.' }
      if (recorded.toLowerCase() === head.toLowerCase()) return { unavailable: 'No new commits since this conversation started. Commit the changes you want reviewed first.' }
      const context: StartContext = { kind: 'diff', root, from: recorded, to: head }
      // A project may have a different Flow named “Review”. This shortcut uses the
      // read-only built-in the label describes, even when the project shadows it.
      const definition = await store.readAuthoring({ kind: 'flow', origin: 'builtin', id: 'review', root })
      return { context, localFiles: status.files.length, source: definition.source }
    }
    void readTarget().then(value => { if (live) setRead(value) }, error => {
      if (live) setRead({ error: error instanceof Error ? error.message : 'This checkout could not be read.' })
    })
    return () => { live = false }
  }, [attempt, folder, root, expected, runtime, sessionId, store])

  if (read && 'unavailable' in read) return (
    <Dialog title="Request independent review" onClose={onClose}
      footer={<Button variant="default" onClick={onClose}>Close</Button>}>
      <Note role="status">{read.unavailable}</Note>
    </Dialog>
  )
  if (!read || 'error' in read) return <Dialog title="Request independent review" onClose={onClose} footer={read ? <>
    <Button variant="default" onClick={() => { setRead(null); setAttempt(previous => previous + 1) }}>Try again</Button>
    <Button variant="secondary" onClick={onClose}>Cancel</Button>
  </> : <Button variant="default" onClick={onClose}>Cancel</Button>}>{read ? <ActionError>{read.error}</ActionError> : <Note role="status">Reading the conversation’s checkout…</Note>}</Dialog>
  return <FrontDoor context={read.context} initial={{ id: 'review', origin: 'builtin' }} initialSource={read.source} initialTask={brief}
    conversationReview={{ author, title: sanitizeText(title), folder: expected, localFiles: read.localFiles }}
    onClose={onClose} onStarted={execution => { store.openGoal(execution.goal); onClose() }} />
}
