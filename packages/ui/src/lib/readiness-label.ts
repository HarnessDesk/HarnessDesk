/**
 * One readiness vocabulary, carried by every surface.
 *
 * Before this, each surface answered a different question about the same
 * agent: settings said who you were signed in as, the dashboard said what you
 * had spent, the header said what was left — and none of them said whether a
 * turn sent right now would start. These eight states say exactly that, and
 * they are the only states any surface may draw.
 *
 * `unknown` is not a guess at any of the others: an agent that has not
 * yet answered who is signed in — still loading, or a read that failed and
 * left no account behind — is not the same fact as one that answered "nobody
 * is signed in", and drawing it as `signin` before this claimed a sign-in was
 * needed for however long the read took. A surface draws `unknown` neutrally,
 * with no claim about sign-in one way or the other.
 *
 * `missing` and `broken` both mean the agent cannot start, and they are two
 * facts: `missing` is one whose program is not on this machine, so nothing has
 * failed and it is drawn neutrally; `broken` is one that is there and fails.
 * A new desk on a clean Mac used to open on a red "Not working" for an agent
 * nobody had installed yet.
 *
 * The order below is the order of urgency, and `worst` relies on it: an agent
 * that is both signed in and out of credit is out of credit. `unknown` sits
 * last — the state that asserts nothing outranks nothing.
 */
export type Readiness = 'ready' | 'signin' | 'limit' | 'broken' | 'missing' | 'available' | 'starting' | 'unknown'

/** What each state is called, everywhere it is named rather than drawn. */
export const READINESS_LABEL: Readonly<Record<Readiness, string>> = {
  ready: 'Ready',
  starting: 'Starting',
  signin: 'Sign in needed',
  limit: 'Limit reached',
  broken: 'Not working',
  missing: 'Not installed',
  available: 'Not added',
  unknown: 'Not checked yet',
}
