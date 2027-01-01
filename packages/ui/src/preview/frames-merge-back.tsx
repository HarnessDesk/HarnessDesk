import type { ReactNode } from 'react'

import type { WorktreeMergeState } from '@harnessdesk/protocol'

import { MergeBackCard } from '../components/MergeBackNotice'
import { BranchIcon, DiffIcon } from '../components/Icons'
import { Button, ChangeStats, Chip, CodeText, ComposerNoticeStack, ComposerShell, Text } from '../design'
import { mergeBackCalledOffView, mergeBackPendingView, mergeBackView, type MergeBackBranches, type MergeBackSight } from '../lib/merge-back'
import { useTheme } from '../state/theme'

/**
 * Merging a worktree back from its conversation: the shipped card, in each
 * state it can ask, over a conversation drawn from placeholder data. The
 * card is the real `MergeBackCard` reading the real `mergeBackView`, so a
 * frame here is what the composer shows.
 *
 * `?merge-back` shows every frame; `?merge-back=<frame id>` one of them;
 * `&theme=dark` the dark theme.
 */

const NOOP = (): void => {}
const BASE = 'main'
const BRANCH = 'harnessdesk/checkout-retry'
const STATE: WorktreeMergeState = { base: BASE, branch: BRANCH, tip: 'b1b1b1b', baseTip: 'a0a0a0a', ahead: 1, behind: 0, uncommitted: [], merging: false, mergeHead: null, conflicts: [] }
const ON_ANOTHER: WorktreeMergeState = { ...STATE, branch: 'gift-cards', ahead: 2, commits: ['Half of the gift card form', 'Try a shorter address step'], uncommitted: ['src/api/retry.ts'] }

/** The conversation's header as it is, with the worktree's branch. */
const ConversationHead = () => (
  <div className="flex h-12 shrink-0 items-center gap-3 border-b border-(--hd-border) px-4">
    <Text role="subject" className="min-w-0 flex-1 truncate">Retry the checkout call</Text>
    <span className="flex items-center gap-1.5">
      <BranchIcon size={14} />
      <Text role="meta">checkout-retry</Text>
      <Chip tone="neutral">worktree</Chip>
    </span>
  </div>
)

/** A few lines of transcript, quiet, so the card reads in its place. */
const Transcript = () => (
  <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-hidden px-8 py-6">
    <div className="self-end rounded-(--hd-radius-lg) bg-(--hd-muted) px-3 py-2">
      <Text role="prose">Retry the checkout call once when it times out, and cover it with a test.</Text>
    </div>
    <Text role="prose" className="max-w-[60ch]">
      Done. The checkout request now retries once after a timeout, through a small helper in
      <CodeText> retry.ts</CodeText>. The new test covers both the retry and the second failure.
    </Text>
    <div className="flex max-w-[60ch] items-center gap-2.5 rounded-(--hd-radius) border border-(--hd-border) bg-(--hd-card) px-3 py-2">
      <DiffIcon size={15} />
      <Text role="row" className="flex-1">3 files changed</Text>
      <ChangeStats added={71} removed={5} />
      <Button variant="ghost" size="sm">Review</Button>
    </div>
  </div>
)

const Conversation = ({ notice }: { notice: ReactNode }) => (
  <div className="flex h-[600px] w-[920px] flex-col bg-(--hd-background)">
    <ConversationHead />
    <Transcript />
    <div className="flex shrink-0 flex-col gap-2 px-8 pb-6">
      <ComposerNoticeStack>{notice}</ComposerNoticeStack>
      <ComposerShell className="relative min-h-20 px-4 py-3">
        <Text role="muted">Ask for a change, or say what is next</Text>
      </ComposerShell>
    </div>
  </div>
)

const Card = ({ state, merged, error, branches, sight }: { state: WorktreeMergeState; merged?: Parameters<typeof mergeBackView>[1]; error?: string; branches?: MergeBackBranches; sight?: MergeBackSight }) => {
  const view = mergeBackView(state, merged, 'Retry the checkout call', '/work/worktrees/storefront-3f/checkout-retry', branches, sight)
  return <Conversation notice={view ? <MergeBackCard view={view} onChoose={NOOP} {...(error ? { error } : {})} /> : null} />
}

export const MERGE_BACK_FRAMES = [
  ['uncommitted', 'The turn ended with work not committed', () => <Card state={{ ...STATE, ahead: 0, uncommitted: ['src/api/checkout.ts', 'src/api/retry.ts', 'src/api/checkout.test.ts'] }} />],
  ['uncommitted-with-commits', 'Work not committed, on a branch with commits', () => <Card state={{ ...STATE, ahead: 2, uncommitted: ['src/api/retry.ts'] }} />],
  ['moved', 'The worktree went to another branch', () => <Card branches={{ own: BRANCH, read: BRANCH }} state={ON_ANOTHER} />],
  ['moved-looked-at', 'That branch, looked at', () => <Card branches={{ own: BRANCH, read: ON_ANOTHER.branch }} state={ON_ANOTHER} />],
  ['moved-committed', 'Commits of that branch, looked at', () => <Card branches={{ own: BRANCH, read: ON_ANOTHER.branch }} state={{ ...ON_ANOTHER, uncommitted: [] }} />],
  ['uncommitted-many', 'More files than fit, in a project with commit hooks', () => <Card state={{ ...STATE, ahead: 0, leavesOut: ['hooks'], uncommitted: Array.from({ length: 40 }, (_, at) => `packages/storefront/src/features/checkout/steps/step-${at + 1}.ts`) }} />],
  ['uncommitted-refused', 'Nothing was committed, and why', () => <Card error="Nothing was committed: Git has no name and email for you here. Set user.name and user.email in Git, then try again." state={{ ...STATE, ahead: 0, uncommitted: ['src/api/checkout.ts'] }} />],
  ['committed-not-merged', 'Committed, and the merge was refused', () => <Card error="Committed as 1a2b3c4, not merged into main. Your local changes to src/api/checkout.ts would be overwritten by the merge. Commit or stash those changes in the checkout being merged into, then merge again." state={STATE} />],
  ['hooks', 'The work changes the hooks the merge would run', () => <Card state={{ ...STATE, ahead: 0, uncommitted: ['.husky/post-merge', 'src/api/retry.ts'], changesHooks: ['.husky/post-merge'] }} />],
  ['project-gone', 'The project was moved or deleted', () => <Card state={{ ...STATE, base: null, branch: null, ahead: 0, projectGone: '/work/storefront' }} />],
  ['ready', 'Committed, and main has moved', () => <Card state={{ ...STATE, behind: 1 }} />],
  ['commits-unread', 'Committed, and what the commits change cannot be read', () => <Card sight="commits" state={{ ...STATE, ahead: 3 }} />],
  ['folder-unread', 'The worktree does not answer', () => <Card sight="folder" state={STATE} />],
  ['folder-gone', 'The worktree was deleted', () => <Card state={{ ...STATE, base: null, branch: null, ahead: 0, folderGone: true }} />],
  ['conflict', 'The merge stopped in the worktree', () => <Card state={{ ...STATE, merging: true, conflicts: ['src/api/checkout.ts'] }} />],
  ['resolved', 'Conflicts resolved, not committed', () => <Card state={{ ...STATE, merging: true, uncommitted: ['src/api/checkout.ts'], mergeMessage: "Merge branch 'main' into harnessdesk/checkout-retry" }} />],
  ['pending', 'Handed to the agent: resolve, then merge', () => <Conversation notice={<MergeBackCard view={mergeBackPendingView(BASE)} onChoose={NOOP} />} />],
  ['called-off', 'A message called that merge off, and the agent works on', () => <Conversation notice={<MergeBackCard view={mergeBackCalledOffView({ path: '/work/worktrees/storefront-3f/checkout-retry', base: BASE, branch: BRANCH, phase: 'off', at: 0, reason: `Not merged into ${BASE}: you wrote since.`, work: 'on' })} onChoose={NOOP} />} />],
  ['merged', 'Merged into main', () => <Card state={{ ...STATE, ahead: 0 }} merged={{ kind: 'merged', base: BASE, commit: 'd4e5f6a7b8', root: '/code/storefront', upToDate: false, summary: '' }} />],
] as const

export const MergeBackFrames = ({ selected }: { selected: string | null }) => {
  useTheme()
  return (
    <div className="flex flex-col gap-10 bg-(--hd-background) p-8">
      {MERGE_BACK_FRAMES.filter(([id]) => !selected || id === selected).map(([id, title, Scene]) => (
        <section key={id} data-frame-id={`merge-back-${id}`} className="flex flex-col gap-2">
          <Text role="meta" as="h2">{title}</Text>
          <div data-merge-back-frame={id} className="w-fit overflow-hidden rounded-(--hd-radius-lg) border border-(--hd-border)">
            <Scene />
          </div>
        </section>
      ))}
    </div>
  )
}
