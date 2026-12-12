import { useEffect } from 'react'

import type { RuntimeId } from '@harnessdesk/protocol'

import { accountsOnRuntime, hasCompletedTurn, readinessOf, statedLimitUntil, type Readiness } from '../lib/readiness'
import { useStatedLimitClock } from '../lib/use-stated-limit-clock'
import { useSnapshot, useStore } from '../state/context'
import { Button, Card, Chip, ListRow, ListRows, Text } from '../design'
import { RuntimeFace } from './RuntimeFace'
import styles from './SetupDesk.module.css'

/**
 * The whole desk, surveyed — shown by the empty pane when the selected agent
 * cannot start, and the first-run answer to "now what?".
 *
 * One row per agent on this machine, each with its state and its one next
 * move: a dead agent carries the real error and the fix, a signed-out one a
 * sign-in button, a healthy one the offer to use it instead, and one that has
 * not answered `runtime/account` yet says so plainly and offers nothing —
 * there is nothing to press until it does. The last line opens the
 * add-agent page, because "install an agent HarnessDesk can see" used to
 * require knowing that `agents.json` exists.
 */
export const SetupDesk = ({
  onSignIn,
  onOpenRuntimes,
}: {
  onSignIn: (runtime?: RuntimeId) => void
  onOpenRuntimes: () => void
}) => {
  const store = useStore()
  const snapshot = useSnapshot()
  const now = useStatedLimitClock(snapshot)

  // A registry can hold more than one entry for the same agent. Until account
  // data arrives their shared brand and tagline are identical, so the entry's
  // registry name is the only stable way to keep the actions distinguishable.
  // Show it only for duplicate brands, and never repeat the brand itself.
  const brandCount = new Map<string, number>()
  for (const info of snapshot.runtimes) {
    brandCount.set(info.presentation.name, (brandCount.get(info.presentation.name) ?? 0) + 1)
  }
  const whichOf = (info: (typeof snapshot.runtimes)[number]): string | null =>
    (brandCount.get(info.presentation.name) ?? 0) > 1 && info.name !== info.presentation.name
      ? info.name
      : null

  // Sign-in state per agent comes from the same read the settings page uses;
  // without it every agent here would look signed out.
  useEffect(() => {
    void store.loadAccounts({ background: true })
  }, [store])

  return (
    <>
      <Card variant="flush" className={styles.list}>
        <ListRows>
        {snapshot.runtimes.map((info) => {
          const health = snapshot.healthByRuntime[info.id] ?? null
          const account = snapshot.accountsByRuntime[info.id] ?? null
          const state: Readiness = readinessOf({
            registered: true,
            health,
            account,
            accounts: info.capabilities.account,
            usage: snapshot.usage.filter((report) => report.runtime === info.id),
            completedTurn: hasCompletedTurn(snapshot.sessions, info.id, accountsOnRuntime(account, snapshot.usage, info.id)),
            statedLimitUntil: statedLimitUntil(snapshot.sessions, info.id, snapshot.usage, now, accountsOnRuntime(account, snapshot.usage, info.id)),
          })
          const sentence =
            state === 'broken' && health?.state === 'unavailable'
              ? `${health.message}${health.remediation ? ` ${health.remediation}` : ''}`
              : state === 'signin'
                ? 'Signed out. Sign in to start a session.'
                : state === 'limit'
                  ? 'Its plan window is spent; it comes back when the window resets.'
                  : state === 'unknown'
                    ? 'Has not answered yet whether it needs a sign-in.'
                    : info.presentation.tagline
          const which = whichOf(info)
          return (
            <ListRow
              key={info.id}
              lead={<RuntimeFace runtime={info} />}
              title={<span className={styles.rowName}>
                <span className="truncate">{info.presentation.name}</span>
                {info.presentation.alias && <Chip tone="neutral" size="sm" title={`Also known as ${info.presentation.alias}`}>{info.presentation.alias}</Chip>}
                {which && <Chip tone="neutral" size="sm">{which}</Chip>}
              </span>}
              subtitle={sentence ? <Text role="meta" ink="muted">{sentence}</Text> : undefined}
              wrapSubtitle
              trail={state === 'signin' ? (
                  <Button size="sm" variant="outline" onClick={() => onSignIn(info.id)}>
                    Sign in
                  </Button>
                ) : state === 'ready' && info.id !== snapshot.activeRuntime ? (
                  <Button variant="outline" size="sm" onClick={() => void store.selectRuntime(info.id)}>
                    Use this runtime
                  </Button>
                ) : null}
            />
          )
        })}
        </ListRows>
      </Card>
      <Text as="p" role="muted">
        Another runtime program on this Mac?{' '}
        <Button variant="link" size="inline-link" onClick={onOpenRuntimes}>
          Add a runtime…
        </Button>
      </Text>
    </>
  )
}
