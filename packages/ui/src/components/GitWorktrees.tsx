import { useCallback, useEffect, useMemo, useState } from 'react'

import type {
  GitRefsSummary,
  GitWorktree,
  GitWorktreeCheckout,
  GitWorktreeInventory,
} from '@harnessdesk/protocol'

import { useStore } from '../state/context'
import {
  ActionError,
  Alert,
  Button,
  Chip,
  CodeText,
  ConfirmDialog,
  Dialog,
  Field,
  Menu,
  MenuItem,
  MenuSeparator,
  Input,
  MiddleTruncate,
  NativeSelect,
  Popover,
  Row,
  Rows,
  Separator,
  Note,
  Switch,
  Text,
} from '../design'
import {
  BranchIcon,
  CommitIcon,
  FolderOpenIcon,
  LockIcon,
  MoreIcon,
  MoveFolderIcon,
  PruneIcon,
  TrashIcon,
  UnlockIcon,
  WorktreeIcon,
} from './Icons'
import { shortSha } from '../lib/git-refs'
import { useSessionBranches } from '../lib/session-branches'
import { ltr } from '../lib/projects'
import styles from './GitWorktrees.module.css'
import { SessionBranchesDialog } from './SessionBranches'
import { LostCommits, LOSES_THAT_PART, losesCommits, named, PartlyInGitFiles } from './WorktreeAlerts'

/**
 * Worktrees, managed.
 *
 * A worktree is a second folder the same repository is checked out in, on its
 * own branch. In a git client that is a convenience; here it is the shape of
 * the work — an agent per checkout, each on its own branch, none of them
 * stashing over another's half-finished edits. So this surface does the git
 * verbs (add, remove, prune, lock, move) *and* the two only this app can
 * offer: open a worktree as the workspace, and make one already opened.
 *
 * Two dialogs, never stacked. The list asks its questions *in the row* — a
 * strip that replaces that row's buttons — and hands the one question that
 * needs a form of its own to a second dialog, which hands the list back when
 * it is done.
 *
 * The dialog never decides that a removal is safe. It says what the listing
 * already knows will be lost, sends `force` only when it has said so in red,
 * and shows whatever the host refuses where the refusal happened.
 */

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error))

const folderOf = (path: string): string => path.split('/').filter(Boolean).at(-1) ?? path

/**
 * What a removal would take, in words. Ignored files are counted beside the
 * uncommitted ones because `git worktree remove` deletes both — a checkout
 * holding `.env.local` reads as clean and would be emptied without a word.
 */
const lost = (held: GitWorktreeInventory): string => {
  const parts: string[] = []
  if (held.changeCount > 0) {
    parts.push(`${held.changeCount} uncommitted file${held.changeCount === 1 ? '' : 's'}`)
  }
  if (held.ignoredCount > 0) {
    parts.push(`${held.ignoredCount} ignored file${held.ignoredCount === 1 ? '' : 's'} or folder${held.ignoredCount === 1 ? '' : 's'}`)
  }
  return parts.join(' and ')
}

/** A branch name turned into the folder that would hold it. */
const slug = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 48)

/** What a row is being asked about, when it is being asked anything. */
type RowAsk =
  /** `held` arrives from the host; until it does the question is not asked. */
  | { readonly kind: 'remove'; readonly held: GitWorktreeInventory | null; readonly failed?: string }
  | { readonly kind: 'move'; readonly to: string }
  | { readonly kind: 'lock'; readonly reason: string }

// -------------------------------------------------------------- the manager

/** Git's list is not authority to read through an unopened checkout. Continue
 * only through a surviving folder already represented by an open workspace or
 * conversation; the host still applies its real-path and repository checks.
 * `open` is the host's own answer, compared by real path, so a conversation
 * opened through a link still counts; the spelled paths cover a listing that
 * does not carry it. */
const survivor = (worktrees: readonly GitWorktree[], gone: string, opened: readonly string[]): string | undefined => {
  const admitted = worktrees.filter((entry) => !entry.bare && entry.prunable === null && entry.path !== gone && (entry.open === true || opened.some((path) =>
    path === entry.path || path.startsWith(`${entry.path}/`) || entry.path.startsWith(`${path.replace(/\/$/, '')}/`))))
  return (admitted.find((entry) => entry.isMain) ?? admitted[0])?.path
}

export const WorktreeDialog = ({
  root,
  focus,
  onAdd,
  onDone,
}: {
  root: string
  /** A row to open a question on straight away, when a menu sent us here. */
  focus?: { readonly path: string; readonly intent: 'remove' | 'move' }
  /** Hands over to the add dialog; this one closes rather than stacking. */
  onAdd: (root: string) => void
  onDone: (changed: boolean) => void
}) => {
  const store = useStore()
  const [worktrees, setWorktrees] = useState<readonly GitWorktree[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [changed, setChanged] = useState(false)
  /** Session branches is shown in this dialog's place, and Done comes back here (#2447). */
  const [branches, setBranches] = useState(false)
  /**
   * The checkout this dialog reads the repository through. It starts as the
   * folder the dialog was opened from, and moves to the main checkout when
   * that folder is the one removed (`git -C` on a deleted folder is a raw
   * failure, not a listing), when the host admits that checkout too.
   */
  const [base, setBase] = useState(root)
  /**
   * The folder this dialog read through is gone and the host would not read
   * through any other: a checkout git lists is not one the host admits unless
   * it is open too. The list stays, less the row removed, for Open and Reveal.
   */
  const [stranded, setStranded] = useState(false)
  const [ask, setAsk] = useState<{ readonly path: string; readonly ask: RowAsk } | null>(
    focus
      ? { path: focus.path, ask: focus.intent === 'move' ? { kind: 'move', to: '' } : { kind: 'remove', held: null } }
      : null,
  )

  /**
   * What removing a checkout would actually delete, asked at the moment of
   * asking. Not carried in the listing: reading ignored contents costs a
   * walk per worktree, and the answer is only wanted once, here, where it is
   * about to be acted on. The digest it carries is what the removal is
   * confirmed against.
   */
  const look = useCallback(
    (path: string): void => {
      const opening = { path, ask: { kind: 'remove', held: null } } as const
      setError(null)
      setAsk(opening)
      void store.transport
        .request('git/worktreeInventory', { root: base, path })
        .then((held) => setAsk((current) => (current === opening ? { path, ask: { kind: 'remove', held } } : current)))
        .catch((raised: unknown) =>
          setAsk((current) =>
            current === opening ? { path, ask: { kind: 'remove', held: null, failed: reason(raised) } } : current,
          ),
        )
    },
    [base, store],
  )

  const load = useCallback(
    async (from: string = base): Promise<void> => {
      setWorktrees(await store.transport.request('git/worktrees', { root: from }))
    },
    [base, store],
  )

  useEffect(() => {
    let cancelled = false
    // The first read, from the folder the dialog was opened on; a later move of
    // `base` is read by the verb that made it.
    void store.transport
      .request('git/worktrees', { root })
      .then((listed) => {
        if (!cancelled) setWorktrees(listed)
      })
      .catch((raised: unknown) => {
        if (!cancelled) setError(reason(raised))
      })
    return () => {
      cancelled = true
    }
  }, [root, store])

  // A menu that sent us straight at a removal still has to look first.
  useEffect(() => {
    if (focus?.intent === 'remove') look(focus.path)
  }, [focus, look])

  /**
   * One verb: says which row is working, keeps the refusal beside the list,
   * re-reads afterwards, and remembers that the pane behind must re-read too.
   */
  const act = useCallback(
    (key: string, run: () => Promise<string | null>, gone?: string): void => {
      setBusy(key)
      setError(null)
      void run()
        .then(async (said) => {
          setChanged(true)
          setAsk(null)
          if (said) store.notice('info', said)
          if (gone === undefined) return load()
          // A removal can take the folder read through with it, and the paths
          // alone cannot say so: the dialog may have been opened on a folder
          // inside the checkout, or through a link to it. So read through it
          // again unless it is plainly the one removed; if that fails, read
          // through another checkout the host admits, or keep what is known.
          const here =
            gone === base ? null : await store.transport.request('git/worktrees', { root: base }).catch(() => null)
          if (here) {
            setWorktrees(here)
            return
          }
          const snapshot = store.getSnapshot()
          const opened = [
            ...snapshot.workspaces.flatMap((entry) => [entry.path, ...(entry.realPath ? [entry.realPath] : []), ...(entry.checkoutRoot ? [entry.checkoutRoot] : [])]),
            ...[...snapshot.sessions.values()].flatMap((session) => session.cwd ? [session.cwd] : []),
          ]
          const next = survivor(worktrees ?? [], gone, opened)
          const listed = next
            ? await store.transport.request('git/worktrees', { root: next }).catch(() => null)
            : null
          if (next && listed) {
            setBase(next)
            setWorktrees(listed)
          } else {
            setStranded(true)
            setWorktrees((current) => (current ?? []).filter((entry) => entry.path !== gone))
          }
        })
        .catch((raised: unknown) => setError(reason(raised)))
        .finally(() => setBusy(null))
    },
    [base, load, store, worktrees],
  )

  /** Opening a worktree switches workspace, so this dialog's root is stale. */
  const open = (path: string): void => {
    void store.openCheckout(path)
    onDone(true)
  }

  const stale = (worktrees ?? []).filter((entry) => entry.prunable).length

  if (branches) return <SessionBranchesDialog root={base} onDone={() => setBranches(false)} />

  return (
    <Dialog
      title="Worktrees"
      icon={<WorktreeIcon size={16} />}
      size="lg"
      description="Checkouts of this repository, each with its own working files."
      tall="window"
      onClose={() => onDone(changed)}
      footer={
        <>
          <Button variant="default" disabled={busy !== null || stranded} onClick={() => onAdd(base)}>
            Add worktree…
          </Button>
          <Button variant="secondary" onClick={() => onDone(changed)}>Done</Button>
        </>
      }
      footerAside={
        <>
        {!stranded && (
          <Button variant="secondary" size="sm" disabled={busy !== null}
            title="Branches conversations worked on whose worktrees are gone"
            onClick={() => setBranches(true)}>
            Session branches…
          </Button>
        )}
        {stale > 0 && !stranded ? (
          <Button variant="secondary"
            size="sm"
            disabled={busy !== null}
            title="Drop git's records of the worktrees whose folders are gone"
            onClick={() => act('prune', async () => {
              const { summary, removed, warning } = await store.transport.request('git/worktreePrune', { root: base })
              setError(warning ?? null)
              return warning && removed.length === 0 ? null : summary
            })}
          >
            <PruneIcon size={13} />
            {busy === 'prune' ? 'Pruning…' : `Prune ${stale} stale`}
          </Button>
        ) : null}
        </>
      }
    >
      <div className={styles.body}>
        {stranded && (
          <Note>
            The folder this list was read from is gone, so nothing else can be changed from here. Open one of these
            folders to carry on.
          </Note>
        )}

        {worktrees === null ? (
          <Note>Reading the repository…</Note>
        ) : (
          <Rows role="list" aria-label="Worktrees">
            {worktrees.map((entry, index) => (
              <WorktreeRow
                first={index === 0}
                key={entry.path}
                // Read through another checkout, git calls that one current; the
                // workspace is still the folder that was removed, so no row is Here.
                entry={base === root && !stranded ? entry : { ...entry, isCurrent: false }}
                readOnly={stranded}
                busy={busy === entry.path}
                anyBusy={busy !== null}
                ask={ask?.path === entry.path ? ask.ask : null}
                problem={ask?.path === entry.path ? error : null}
                onAsk={(next) => {
                  setError(null)
                  setAsk(next ? { path: entry.path, ask: next } : null)
                }}
                onLook={() => look(entry.path)}
                onOpen={() => open(entry.path)}
                onReveal={() => void store.revealWorkspace(entry.path)}
                onRemove={(force, expect, partlyInGit) =>
                  act(entry.path, async () => {
                    const { branch } = await store.transport.request('git/worktreeRemove', {
                      root: base,
                      path: entry.path,
                      ...(force ? { force: true } : {}),
                      ...(expect ? { expect } : {}),
                      ...(partlyInGit ? { partlyInGit } : {}),
                    }).catch((raised: unknown) => {
                      // Something has come that the question did not name, so it is asked again with it.
                      if ((raised as { code?: unknown } | null)?.code === 'worktreeChanged') look(entry.path)
                      throw raised
                    })
                    return branch
                      ? `Removed ${folderOf(entry.path)}. The branch ${branch} is still here.`
                      : `Removed ${folderOf(entry.path)}.`
                  }, entry.path)
                }
                onMove={(to) =>
                  act(entry.path, async () => {
                    const moved = await store.transport.request('git/worktreeMove', {
                      root: base,
                      from: entry.path,
                      to,
                    })
                    return `Moved ${folderOf(entry.path)} to ${moved.path}.`
                  })
                }
                onLock={(locked, why) =>
                  act(entry.path, async () => {
                    await store.transport.request('git/worktreeLock', {
                      root: base,
                      path: entry.path,
                      locked,
                      ...(why && why.trim().length > 0 ? { reason: why.trim() } : {}),
                    })
                    return locked ? `Locked ${folderOf(entry.path)}.` : `Unlocked ${folderOf(entry.path)}.`
                  })
                }
              />
            ))}
          </Rows>
        )}

        {error && ask?.ask.kind !== 'remove' && (
          <ActionError className="whitespace-pre-line wrap-anywhere">{error}</ActionError>
        )}
      </div>
    </Dialog>
  )
}

// --------------------------------------------------------------------- rows

/**
 * Removing a row's checkout, asked over everything. It was asked inline in
 * the row, inside the Worktrees dialog, and Tab walked out of the question to
 * the dialog's close button and the main checkout's Open behind it (blind
 * test, 2026-12-15). The confirm traps the keyboard however it is reached:
 * Keep, the verb, then Close.
 */
const RemoveAsk = ({
  entry,
  held,
  failed,
  busy,
  onRemove,
  onKeep,
}: {
  entry: GitWorktree
  held: GitWorktreeInventory | null
  failed: string | null | undefined
  busy: boolean
  onRemove: (force: boolean, expect: string | undefined, partlyInGit: string | undefined) => void
  onKeep: () => void
}) => {
  const gone = entry.prunable !== null
  const blocked = held?.removalBlocked
  const discards = (held?.changeCount ?? 0) > 0 || (held?.ignoredCount ?? 0) > 0
  const commits = losesCommits(held)
  const partly = held?.partlyInGit
  const discardLabel = 'Remove and discard', partLabel = `Remove ${LOSES_THAT_PART}`
  const consequence = held === null
    ? 'Reading what is in it…'
    : gone
      ? `The folder is already gone; this drops git’s record of it${discards ? `, and with it what was staged there: ${named(held.changes.map((change) => change.path), held.changeCount)}` : ''}.`
      : discards ? `${lost(held)} would be deleted.` : partly || commits ? 'The folder goes.' : 'The folder goes, and there is nothing in it to lose.'
  return (
    <ConfirmDialog
      title="Remove worktree"
      icon={<BranchIcon size={15} />}
      tone="destructive"
      confirmLabel={discards ? discardLabel : partly ? partLabel : 'Remove'}
      reserveConfirmLabel={partLabel}
      reserveHeight
      busyLabel="Removing…"
      busy={busy}
      pending={held === null || Boolean(blocked)}
      onConfirm={() => onRemove((held?.changeCount ?? 0) > 0 || commits, held?.stateId, partly?.id)}
      onCancel={onKeep}
    >
      <p>
        <Text as="span" role="subject">
          <MiddleTruncate>{entry.path}</MiddleTruncate>
        </Text>
        <br />
        {blocked ?? (held !== null || !failed ? consequence : '')}
        {!blocked && held && entry.branch ? ` The branch ${entry.branch} is kept either way.` : ''}
      </p>
      {!blocked && held && held.ignoredCount > 0 && (
        <Text as="p" role="meta" tone="danger" className={styles.dangerCode} title={held.ignored.join('\n')}>
          <CodeText>
            {held.ignored.slice(0, 4).join(', ')}
            {held.ignoredCount > 4 ? `, and ${held.ignoredCount - 4} more` : ''}
          </CodeText>
        </Text>
      )}
      {!blocked && held && <PartlyInGitFiles changes={held} />}
      {!blocked && held && <LostCommits changes={held} />}
      {failed && <ActionError>{failed}</ActionError>}
    </ConfirmDialog>
  )
}

const WorktreeRow = ({
  first,
  entry,
  readOnly,
  busy,
  anyBusy,
  ask,
  problem,
  onAsk,
  onLook,
  onOpen,
  onReveal,
  onRemove,
  onMove,
  onLock,
}: {
  first: boolean
  entry: GitWorktree
  /** Only Open and Reveal: the dialog has no folder left to act on git through. */
  readOnly: boolean
  busy: boolean
  anyBusy: boolean
  ask: RowAsk | null
  /** The host's refusal of this row's last verb, said in its question when one is open. */
  problem: string | null
  onAsk: (next: RowAsk | null) => void
  /** Reads what the removal would delete; the question waits on the answer. */
  onLook: () => void
  onOpen: () => void
  onReveal: () => void
  onRemove: (force: boolean, expect: string | undefined, partlyInGit: string | undefined) => void
  onMove: (to: string) => void
  onLock: (locked: boolean, reason?: string) => void
}) => {
  const gone = entry.prunable !== null
  const dirty = entry.dirty ?? 0
  const sessions = useSessionBranches(null)
  const name = sessions.place(entry) ?? (entry.branch ? entry.branch : entry.head ? `detached at ${shortSha(entry.head)}` : 'no commits yet')

  const canManage = !entry.isMain && !readOnly
  return (
    <div role="listitem">
      {!first && <Separator />}
      <Row kind="record" tooltip={entry.path}
        face={entry.branch ? <BranchIcon size={16} /> : <CommitIcon size={16} />}
        title={<Text role="row" truncate title={entry.branch ?? undefined}>{gone ? <s>{name}</s> : name}</Text>}
        titleChip={<>
          {entry.isCurrent && <Chip tone="neutral" emphasis>Here</Chip>}
          {entry.isMain && <Chip tone="neutral">Main checkout</Chip>}
          {entry.managed && <Chip tone="neutral">Session</Chip>}
          {entry.locked && <Chip tone="neutral" title={entry.locked.reason || 'Locked against pruning.'}>Locked</Chip>}
          {gone && <Chip tone="danger" title={entry.prunable?.reason}>Folder is gone</Chip>}
          {busy && <Chip tone="neutral">Working…</Chip>}
        </>}
        desc={<CodeText>{gone ? <s>{ltr(entry.path)}</s> : ltr(entry.path)}</CodeText>}
        truncateDesc
        reading={dirty > 0 ? `${dirty} uncommitted` : undefined}
        control={(!gone || canManage) && (
          <Popover label={<MoreIcon />} title="Worktree actions" aria-label={`Actions for ${name}`}
            disabled={anyBusy} focusableWhenDisabled triggerVariant={{ variant: 'muted', size: 'icon-xs' }} icons="all">
            {close => <Menu close={close}>
              {!gone && <>
                <MenuItem icon={<FolderOpenIcon size={14} />} label="Open" disabled={entry.isCurrent}
                  title={entry.isCurrent ? 'This is the current workspace.' : 'Open this checkout as the workspace'} onSelect={onOpen} />
                <MenuItem icon={<FolderOpenIcon size={14} />} label="Reveal" title="Show the folder in Finder" onSelect={onReveal} />
              </>}
              {canManage && <>
                {!gone && <MenuSeparator />}
                {entry.locked
                  ? <MenuItem icon={<UnlockIcon size={14} />} label="Unlock" onSelect={() => onLock(false)} />
                  : <MenuItem icon={<LockIcon size={14} />} label="Lock…" onSelect={() => onAsk({ kind: 'lock', reason: '' })} />}
                {!gone && <MenuItem icon={<MoveFolderIcon size={14} />} label="Move…" onSelect={() => onAsk({ kind: 'move', to: '' })} />}
                <MenuItem icon={<TrashIcon size={14} />} label="Remove…" danger onSelect={onLook} />
              </>}
            </Menu>}
          </Popover>
        )} />
      {ask?.kind === 'remove' && (
        <RemoveAsk entry={entry} held={ask.held} failed={ask.failed ?? problem} busy={busy}
          onRemove={onRemove} onKeep={() => onAsk(null)} />
      )}
      {ask === null || ask.kind === 'remove' ? null : ask.kind === 'move' ? (
        <Alert className={styles.ask}>
          <Input
            value={ask.to}
            placeholder={`Where it goes — beside the repository, e.g. ${folderOf(entry.path)}-2`}
            autoFocus
            aria-label="New folder for this worktree"
            onChange={(event) => onAsk({ kind: 'move', to: event.target.value })}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && ask.to.trim().length > 0) onMove(ask.to.trim())
            }}
          />
          <span className={styles.askDo}>
            <Button
              size="sm"
              variant="default"
              disabled={busy || ask.to.trim().length === 0}
              onClick={() => onMove(ask.to.trim())}
            >
              {busy ? 'Moving…' : 'Move'}
            </Button>
            <Button variant="secondary" size="sm" disabled={busy} onClick={() => onAsk(null)}>
              Cancel
            </Button>
          </span>
        </Alert>
      ) : (
        <Alert className={styles.ask}>
          <Input
            value={ask.reason}
            placeholder="Why it is pinned — optional, and git remembers it"
            autoFocus
            aria-label="Reason for locking"
            onChange={(event) => onAsk({ kind: 'lock', reason: event.target.value })}
            onKeyDown={(event) => {
              if (event.key === 'Enter') onLock(true, ask.reason)
            }}
          />
          <span className={styles.askDo}>
            <Button size="sm" variant="default" disabled={busy} onClick={() => onLock(true, ask.reason)}>
              {busy ? 'Locking…' : 'Lock'}
            </Button>
            <Button variant="secondary" size="sm" disabled={busy} onClick={() => onAsk(null)}>
              Cancel
            </Button>
          </span>
        </Alert>
      )}
    </div>
  )
}

// ------------------------------------------------------------ the new one

/**
 * What a new worktree needs: where it goes, and what it checks out. The
 * folder follows the branch name until someone types their own — which is
 * what every client does, and what makes the ordinary case one field.
 *
 * A branch another checkout already holds is offered greyed rather than
 * withdrawn: "why is my branch missing" is a worse question than a row that
 * says where it went.
 */
export const AddWorktreeDialog = ({
  root,
  refs,
  onDone,
}: {
  root: string
  /** The rail's refs, for the branch and base pickers. Null before they land. */
  refs: GitRefsSummary | null
  /** `made` is true when a worktree now exists — the pane re-reads on it. */
  onDone: (made: boolean) => void
}) => {
  const store = useStore()
  const [kind, setKind] = useState<GitWorktreeCheckout['kind']>('new')
  const [branch, setBranch] = useState('')
  const [folder, setFolder] = useState('')
  const [ownFolder, setOwnFolder] = useState(false)
  const [base, setBase] = useState('HEAD')
  const [existing, setExisting] = useState('')
  const [at, setAt] = useState('')
  const [andOpen, setAndOpen] = useState(true)
  const [held, setHeld] = useState<ReadonlyMap<string, string>>(new Map())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Which branches are spoken for. Asked of the same listing the manager
  // shows, because git will refuse a second checkout of one and saying so
  // before the attempt is the whole point of the picker.
  useEffect(() => {
    let cancelled = false
    void store.transport
      .request('git/worktrees', { root })
      .then((listed) => {
        if (cancelled) return
        setHeld(new Map(listed.filter((entry) => entry.branch).map((entry) => [entry.branch!, entry.path])))
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [root, store])

  const bases = useMemo(
    () => [
      'HEAD',
      ...(refs?.branches ?? []).map((entry) => entry.name),
      ...(refs?.remotes ?? []).map((entry) => `${entry.remote}/${entry.name}`),
      ...(refs?.tags ?? []).map((entry) => entry.name),
    ],
    [refs],
  )

  const branches = refs?.branches ?? []
  const pick = existing || branches.find((entry) => !held.has(entry.name))?.name || ''
  const taken = kind === 'existing' ? held.get(pick) : undefined
  const named = kind === 'new' ? branch.trim() : kind === 'existing' ? pick : at.trim()
  const where = (ownFolder ? folder : folder || slug(named)).trim()
  const ready = where.length > 0 && named.length > 0 && taken === undefined

  const create = (): void => {
    if (!ready || busy) return
    const checkout: GitWorktreeCheckout =
      kind === 'new'
        ? { kind: 'new', branch: branch.trim(), ...(base && base !== 'HEAD' ? { base } : {}) }
        : kind === 'existing'
          ? { kind: 'existing', branch: pick }
          : { kind: 'detach', at: at.trim() }
    setBusy(true)
    setError(null)
    void store.transport
      .request('git/worktreeAdd', { root, path: where, checkout })
      .then((made) => {
        store.notice('info', `Made ${folderOf(made.path)}${made.branch ? ` on ${made.branch}` : ''}.`)
        if (andOpen) void store.openCheckout(made.path)
        onDone(true)
      })
      .catch((raised: unknown) => {
        setError(reason(raised))
        setBusy(false)
      })
  }

  return (
    <Dialog
      title="New worktree"
      icon={<WorktreeIcon size={16} />}
      size="md"
      onClose={() => onDone(false)}
      footer={
        <>
          <Button variant="default" disabled={busy || !ready} onClick={create}>
            {busy ? 'Making…' : 'Create worktree'}
          </Button>
          <Button variant="secondary" disabled={busy} onClick={() => onDone(false)}>
            Cancel
          </Button>
        </>
      }
    >
      <div className={styles.body}>
        <div className={styles.modes} role="radiogroup" aria-label="What the worktree checks out">
          {(
            [
              ['new', 'New branch', 'Cut a branch for this checkout.'],
              ['existing', 'Existing branch', 'Take one no other checkout holds.'],
              ['detach', 'A commit', 'Read an old state, on no branch.'],
            ] as const
          ).map(([value, label, what]) => (
            <Button
              key={value}
              type="button"
              role="radio"
              aria-checked={kind === value}
              variant="choice" size="row" className={styles.mode}
              {...(kind === value ? { 'data-on': '' } : {})}
              onClick={() => setKind(value)}
            >
              <Text role="row">{label}</Text>
              <Text role="muted">{what}</Text>
            </Button>
          ))}
        </div>

        {kind === 'new' && (
          <>
            <label className={styles.field}>
              <Text role="row" className={styles.label}>Branch</Text>
              <Input
                value={branch}
                placeholder="feature/the-thing"
                autoFocus
                aria-label="New branch name"
                onChange={(event) => setBranch(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') create()
                }}
              />
            </label>
            <label className={styles.field}>
              <Text role="row" className={styles.label}>From</Text>
              <NativeSelect
                variant="filled" controlSize="compact"
                value={base}
                aria-label="Where the branch starts"
                onChange={(event) => setBase(event.target.value)}
              >
                {bases.map((choice) => (
                  <option key={choice} value={choice}>
                    {choice}
                  </option>
                ))}
              </NativeSelect>
            </label>
          </>
        )}

        {kind === 'existing' && (
          <Field
            label="Branch"
            error={
              taken
                ? `${pick} is already checked out in ${folderOf(taken)}; a branch lives in one worktree at a time.`
                : undefined
            }
          >
            {(control) => (
              <NativeSelect
                {...control}
                variant="filled" controlSize="compact"
                value={pick}
                aria-label="Which branch to check out"
                onChange={(event) => setExisting(event.target.value)}
              >
                {branches.length === 0 && <option value="">No branches yet</option>}
                {branches.map((entry) => {
                  const where = held.get(entry.name)
                  return (
                    <option key={entry.name} value={entry.name} disabled={where !== undefined}>
                      {where ? `${entry.name} — already in ${folderOf(where)}` : entry.name}
                    </option>
                  )
                })}
              </NativeSelect>
            )}
          </Field>
        )}

        {kind === 'detach' && (
          <label className={styles.field}>
            <Text role="row" className={styles.label}>Commit</Text>
            <Input
              value={at}
              placeholder="A commit id, a tag, or a branch to read from"
              autoFocus
              aria-label="Which commit to check out"
              onChange={(event) => setAt(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') create()
              }}
            />
          </label>
        )}

        <label className={styles.field}>
          <Text role="row" className={styles.label}>Folder</Text>
          <Input
            value={ownFolder ? folder : folder || slug(named)}
            placeholder="A name, beside the repository"
            aria-label="Folder for the worktree"
            onChange={(event) => {
              setOwnFolder(true)
              setFolder(event.target.value)
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') create()
            }}
          />
        </label>
        <Note>
          A worktree is made beside the repository: a plain name lands next to it, in a folder of its own so
          neither checkout shows up in the other’s status.
        </Note>

        <div className={styles.switchRow}>
          <Switch checked={andOpen} onCheckedChange={setAndOpen} aria-label="Open it as the workspace once it is made" />
          <Text role="muted">Open it here once it is made.</Text>
        </div>

        {error && (
          <ActionError>{error}</ActionError>
        )}
      </div>
    </Dialog>
  )
}
