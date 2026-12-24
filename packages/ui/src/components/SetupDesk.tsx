import { Fragment, useEffect, type ReactNode } from 'react'

import type { RuntimeId } from '@harnessdesk/protocol'

import { addIncludedTitle, useInstalledAgents } from '../lib/first-run'
import { accountsOnRuntime, hasCompletedTurn, isBlocking, readinessOf, statedLimitUntil, type Readiness } from '../lib/readiness'
import { useStatedLimitClock } from '../lib/use-stated-limit-clock'
import { useSnapshot, useStore } from '../state/context'
import { Button, Card, Chip, ListRow, ListRows, Text } from '../design'
import { OfferFace } from './FirstRunWelcome'
import { RuntimeFace } from './RuntimeFace'
import { HealthWords, MoreRuntimes } from './RuntimeSetup'
import styles from './SetupDesk.module.css'

/** A runtime's name, cut when it is long, then the chips that qualify it. */
const RowName = ({ name, alias, children }: { name: string; alias?: string | undefined; children?: ReactNode }) => (
  <span className={styles.rowName}>
    <span className="truncate">{name}</span>
    {alias && <Chip tone="neutral" size="sm" title={`Also known as ${alias}`}>{alias}</Chip>}
    {children}
  </span>
)

/**
 * The whole desk, surveyed — shown by the empty pane when the selected runtime
 * cannot start, and the answer to "now what?" there.
 *
 * One row per runtime on the desk, each with its state and its one next move:
 * one that will not start carries the real error and the fix, one that is not
 * installed the command that installs it, a signed-out one a sign-in button, a
 * healthy one the offer to use it instead, and one that has not answered
 * `runtime/account` yet says so plainly and offers nothing — there is nothing
 * to press until it does. While none can take a task, a runtime HarnessDesk
 * carries a copy of is offered above the ones that need a command. The last
 * line opens the add-runtime page, because "install an agent HarnessDesk can
 * see" used to require knowing that `agents.json` exists.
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
  const installed = useInstalledAgents(store, snapshot.runtimes)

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

  const surveyed = snapshot.runtimes.map((info) => {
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
    return { info, health, state }
  })
  // Only while nothing here can take a task, and above the first one that needs a command in a terminal.
  const included = surveyed.every((one) => isBlocking(one.state)) ? installed.included : []
  const firstMissing = surveyed.findIndex((one) => one.state === 'missing')
  const includedAt = firstMissing === -1 ? surveyed.length : firstMissing
  const includedRows = included.map((offer) => (
    <ListRow
      key={`offer:${offer.key}`}
      lead={<OfferFace offer={offer} />}
      title={<RowName name={offer.name} alias={offer.alias}>
        <Chip tone="neutral" size="sm" title="HarnessDesk comes with a copy of it.">Nothing to install</Chip>
      </RowName>}
      trail={<Button size="sm" aria-label={`Add ${offer.name}`} title={addIncludedTitle(offer.name)}
        disabled={installed.busy !== null} onClick={() => void installed.add(offer.key)}>
        {installed.busy === offer.key ? 'Adding…' : 'Add and use'}
      </Button>}
    />
  ))

  // Sign-in state per agent comes from the same read the settings page uses;
  // without it every agent here would look signed out.
  useEffect(() => {
    void store.loadAccounts({ background: true })
  }, [store])

  return (
    <>
      <Card variant="flush" className={styles.list}>
        <ListRows>
        {surveyed.map(({ info, health, state }, index) => {
          const sentence =
            health?.state === 'unavailable'
              ? <HealthWords health={health} />
              : state === 'signin'
                ? 'Signed out. Sign in to start a session.'
                : state === 'limit'
                  ? 'Its plan window is spent; it comes back when the window resets.'
                  : state === 'unknown'
                    ? 'Has not answered yet whether it needs a sign-in.'
                    : info.presentation.tagline
          const which = whichOf(info)
          return (
            <Fragment key={info.id}>
            {index === includedAt && includedRows}
            <ListRow
              lead={<RuntimeFace runtime={info} />}
              title={<RowName name={info.presentation.name} alias={info.presentation.alias}>
                {which && <Chip tone="neutral" size="sm">{which}</Chip>}
                {(state === 'missing' || state === 'broken') && <Chip state={state} size="sm" />}
              </RowName>}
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
            </Fragment>
          )
        })}
        {includedAt === surveyed.length && includedRows}
        </ListRows>
      </Card>
      <Text as="p" role="muted">
        <MoreRuntimes onOpenRuntimes={onOpenRuntimes} />
      </Text>
    </>
  )
}
