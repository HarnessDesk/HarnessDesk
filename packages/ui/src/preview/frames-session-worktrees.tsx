import type { ReactNode } from 'react'

import { WorktreeGone, WorktreeGoneCard } from '../components/WorktreeGone'
import { DeleteMerged, SessionBranchList } from '../components/SessionBranches'
import { ArchiveWorktreeSection } from '../components/SettingsArchiveWorktree'
import { BranchIcon } from '../components/Icons'
import { CodeText, ComposerNoticeStack, ComposerShell, PaneColumn, Text } from '../design'
import { useTheme } from '../state/theme'
import { sessionBranchesFixture } from './session-branches-fixture'

/**
 * A conversation's own worktree after it is gone, and the branches that
 * outlive it: the shipped recreate notice over a conversation, and the
 * Session branches list (History › Worktrees › Session branches…), drawn
 * from placeholder data. The list's dialog itself opens from the Worktrees
 * dialog on the preview's main page.
 *
 * `?session-worktrees` shows every frame; `?session-worktrees=<frame id>` one
 * of them; `&theme=dark` the dark theme.
 */

const NOOP = (): void => {}
const BRANCH = 'harnessdesk/checkout-retry'

const ConversationHead = () => (
  <div className="flex h-12 shrink-0 items-center gap-3 border-b border-(--hd-border) px-4">
    <Text role="subject" className="min-w-0 flex-1 truncate">Retry the checkout call</Text>
    <span className="flex items-center gap-1.5">
      <BranchIcon size={14} />
      <Text role="meta">checkout-retry</Text>
    </span>
  </div>
)

const Transcript = () => (
  <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-hidden px-8 py-6">
    <div className="self-end rounded-(--hd-radius-lg) bg-(--hd-muted) px-3 py-2">
      <Text role="prose">Retry the checkout call once when it times out, and cover it with a test.</Text>
    </div>
    <Text role="prose" className="max-w-[60ch]">
      Done. The checkout request now retries once after a timeout, through a small helper in
      <CodeText> retry.ts</CodeText>, and the change is committed on the branch.
    </Text>
  </div>
)

const Conversation = ({ notice }: { notice: ReactNode }) => (
  <div className="flex h-[520px] w-[920px] flex-col bg-(--hd-background)">
    <ConversationHead />
    <Transcript />
    <div className="flex shrink-0 flex-col gap-2 px-8 pb-6">
      <ComposerNoticeStack>{notice}</ComposerNoticeStack>
      <ComposerShell className="relative min-h-20 px-4 py-3">
        <Text role="muted">Recreate the worktree to carry on</Text>
      </ComposerShell>
    </div>
  </div>
)

const BRANCHES = sessionBranchesFixture('/workspace/storefront')

/** The list as the dialog's body shows it, with Delete merged where the dialog's footer puts it. */
const BranchList = () => (
  <div className="w-[720px] bg-(--hd-background)">
    <PaneColumn inset="reading">
      <SessionBranchList list={BRANCHES} busy={false} onDeleteMerged={NOOP} onDeleteOne={NOOP} />
      <DeleteMerged list={BRANCHES} busy={false} onDelete={NOOP} />
    </PaneColumn>
  </div>
)

export const SESSION_WORKTREE_FRAMES: readonly (readonly [string, string, () => ReactNode])[] = [
  ['recreate', 'The worktree was removed; its branch is still there', () => <Conversation notice={<WorktreeGoneCard branch={BRANCH} onChoose={NOOP} />} />],
  ['recreating', 'Recreating it from the branch', () => <Conversation notice={<WorktreeGoneCard branch={BRANCH} busy onChoose={NOOP} />} />],
  ['refused', 'The branch went missing outside the app', () => <Conversation notice={<WorktreeGoneCard branch={BRANCH} error={`The branch ${BRANCH} is gone, so the worktree cannot be recreated. Open a copy in another folder instead.`} onChoose={NOOP} />} />],
  ['branches', 'Session branches: two merged into main, one not', () => <BranchList />],
]

export const SessionWorktreeFrames = ({ selected }: { selected: string | null }) => {
  useTheme()
  return (
    <div className="flex flex-col gap-10 bg-(--hd-background) p-8">
      {SESSION_WORKTREE_FRAMES.filter(([id]) => !selected || id === selected).map(([id, title, Scene]) => (
        <section key={id} data-frame-id={`session-worktrees-${id}`} className="flex flex-col gap-2">
          <Text role="meta" as="h2">{title}</Text>
          <div data-session-worktrees-frame={id} className="w-fit overflow-hidden rounded-(--hd-radius-lg) border border-(--hd-border)">
            <Scene />
          </div>
        </section>
      ))}
    </div>
  )
}

/** The wired components, mounted on the preview's main page so the coverage sweep sees them. */
export const SessionWorktreesCoverage = () => (
  <div className="flex flex-col gap-4 p-4">
    <WorktreeGone branch={BRANCH} onRecreate={async () => null} onCopy={NOOP} onArchive={NOOP} />
    <SessionBranchList list={BRANCHES} busy={false} onDeleteMerged={NOOP} onDeleteOne={NOOP} />
    <DeleteMerged list={BRANCHES} busy={false} onDelete={NOOP} />
    <ArchiveWorktreeSection />
  </div>
)
