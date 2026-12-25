import { CARRY_ON_PREFERENCE } from '@harnessdesk/protocol'

/** The Inbox row that says a saved rule went; one row, however many agents held one. */
export const RETIRED_RULE_NOTICE = 'carry-on:account-rule'
/** As many rows as the Inbox keeps. */
const INBOX_ROWS = 100

const object = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null

/**
 * Saved settings, with a rule that no longer exists read safely.
 *
 * A desk could once be told to move a conversation to the next account of the same agent by itself (`onLimit: 'switch'`
 * for the desk, `whenOut: 'next'` for one agent). Which account carries on is the person's to pick each time now, so
 * such a rule becomes asking, and they are told in the Inbox. The value is rewritten together with the row: whatever
 * saves next, clearing the row included, saves both, so it is said once. A restored backup that holds one says it again.
 */
export const withoutAccountRules = (preferences: Record<string, unknown>, now = Date.now()): Record<string, unknown> => {
  const changed: Record<string, unknown> = {}
  const policy = object(preferences[CARRY_ON_PREFERENCE])
  if (policy?.['onLimit'] === 'switch') changed[CARRY_ON_PREFERENCE] = { ...policy, onLimit: 'ask' }
  const pools = object(preferences['accountPools'])
  if (pools && Object.values(pools).some(pool => object(pool)?.['whenOut'] === 'next')) {
    changed['accountPools'] = Object.fromEntries(Object.entries(pools).map(([agent, pool]) =>
      [agent, object(pool)?.['whenOut'] === 'next' ? { ...object(pool), whenOut: 'ask' } : pool]))
  }
  if (!Object.keys(changed).length) return preferences
  const inbox = Array.isArray(preferences['inbox']) ? preferences['inbox'] : []
  return { ...preferences, ...changed, inbox: [{
    id: RETIRED_RULE_NOTICE, tone: 'info', at: now, read: false,
    title: 'The desk now asks you at a usage limit',
    body: 'Your rule to switch to another account by itself is gone: you pick the account each time, on the card over the conversation. In Settings › Permissions you can let the desk continue with another agent instead.',
  }, ...inbox.filter(row => object(row)?.['id'] !== RETIRED_RULE_NOTICE)].slice(0, INBOX_ROWS) }
}
