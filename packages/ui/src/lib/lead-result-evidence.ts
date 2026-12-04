import type { LeadAcceptanceContract, LeadAssertionResult } from '@harnessdesk/protocol'

/** Only report evidence from the revision of the contract this result was judged against. */
export const leadResultEvidence = (scope: LeadAcceptanceContract | undefined | null, assertions: readonly LeadAssertionResult[]) =>
  (['check', 'review', 'blocking-findings', 'diff'] as const).flatMap(kind => {
    const expected = scope?.assertions.filter(assertion => assertion.kind === kind) ?? []
    if (!expected.length) return []
    const results = expected.map(assertion => assertions.find(result => result.assertionId === assertion.id))
    // No blocking finding is recorded as a pass with nothing to cite; every other kind needs evidence to be known.
    const known = results.every(result => result && result.contractRevision === scope?.revision && (result.evidence.length > 0 || kind === 'blocking-findings' && result.status === 'passed'))
    const unconfirmed = results.some(result => !result || ['pending', 'unknown', 'no-evidence', 'errored'].includes(result.status))
    const status = known ? results.some(result => result?.status === 'failed') ? 'failed' : !unconfirmed && results.every(result => result?.status === 'passed') ? 'passed' : 'unknown' : 'unknown'
    return [{ status, label: status === 'passed' && kind === 'blocking-findings' ? 'No blocking findings' : status === 'passed' && kind === 'diff' ? 'Changes ready' : `${{ check: 'Checks', review: 'Review', 'blocking-findings': 'Findings', diff: 'Changes' }[kind]} ${status === 'unknown' ? 'not confirmed' : status}` }]
  })
