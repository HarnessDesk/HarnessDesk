/**
 * Who and what appears in a screenshot.
 *
 * One file, because the same facts have to agree in four places — the agent
 * roster, the seeded conversation stores, the git history the repository pane
 * draws, and the account rows on the dashboard. When they drifted apart in the
 * site rig the sidebar said one thing and the board header another, which is
 * the kind of mistake that is invisible until it is published.
 *
 * Nothing here is real. The people are invented, the repositories are
 * generated, and every agent is the same fake ACP fixture wearing a different
 * brand. That is the point: a screenshot of the real app must not carry the
 * machine it was taken on.
 */

/** Rig identities are placeholders, never a desk owner or a real account. */
const person = (name, email) => ({ name, email })

export const SHANE = person('Jane Doe', 'dev@example.com')
export const OLIVIA = person('Alex Smith', 'alex@example.com')

/** Whose desk the reader is looking at. */
export const PRIMARY = SHANE

/**
 * A known vendor id opts into installed-CLI discovery and vendor disk stores.
 * Camera ACP seats must never do either. Codex stays the reserved id so the
 * camera row replaces the built-in adapter, except in the native terminal rig
 * where that adapter runs the repository's isolated fake app-server instead.
 */
export const rigRuntimeId = (id) => id === 'codex' ? id : `shots-${id}`

/**
 * The cast.
 *
 * Twelve agents rather than the three a working desk usually holds, because
 * the screenshot has one sentence to make and it is *this desk drives whatever
 * you installed*. Three rows read as a demo of three integrations; twelve rows
 * read as a property of the product.
 *
 * `brand` must be a member of `BRANDS` in `packages/protocol/src/brands.ts` or
 * the row falls back to reading the name, and a fallback mark in a hero image
 * is a bug nobody will report. Every one of these was checked against that
 * list.
 */
export const CAST = [
  { id: 'codex', name: 'Codex', brand: 'codex', tagline: "OpenAI's coding agent.", models: 'gpt-6.2-sol:GPT-6.2-Sol,gpt-6.3-astra:GPT-6.3-Astra' },
  { id: 'claude-code', name: 'Claude', brand: 'claudecode', tagline: "Anthropic's coding agent.", models: 'opus:Opus,sonnet:Sonnet,haiku:Haiku' },
  { id: 'cursor', name: 'Cursor', brand: 'cursor', tagline: "Cursor's CLI agent.", models: 'composer-2:Composer 2,gemini-3.8-flash:Gemini 3.8 Flash' },
  { id: 'gemini-cli', name: 'Gemini', brand: 'geminicli', tagline: "Google's CLI agent.", models: 'gemini-3.8-pro:Gemini 3.8 Pro,gemini-3.8-flash:Gemini 3.8 Flash' },
  { id: 'copilot', name: 'Copilot', brand: 'githubcopilot', tagline: "GitHub's coding agent.", models: 'gpt-6.2-sol:GPT-6.2-Sol,claude-opus:Claude Opus' },
  { id: 'antigravity', name: 'Antigravity', brand: 'antigravity', tagline: 'Antigravity, over ACP.', models: 'gemini-3.8-pro:Gemini 3.8 Pro' },
  { id: 'amp', name: 'Amp', brand: 'amp', tagline: "Sourcegraph's agent.", models: 'amp-default:Default' },
  { id: 'opencode', name: 'OpenCode', brand: 'opencode', tagline: 'OpenCode, over ACP.', models: 'qwen3-coder:Qwen3 Coder' },
  { id: 'goose', name: 'Goose', brand: 'goose', tagline: "Block's agent.", models: 'gpt-6.2-sol:GPT-6.2-Sol' },
  { id: 'cline', name: 'Cline', brand: 'cline', tagline: 'Cline, over ACP.', models: 'claude-sonnet:Claude Sonnet' },
  { id: 'windsurf', name: 'Windsurf', brand: 'windsurf', tagline: 'Windsurf, over ACP.', models: 'swe-2:SWE-2' },
  { id: 'openclaw', name: 'OpenClaw', brand: 'openclaw', tagline: 'OpenClaw, over ACP.', models: 'kimi-k2:Kimi K2' },
]

/**
 * The repositories on the desk.
 *
 * Three, so the sidebar's project grouping has something to group — a single
 * folder draws one heading and proves nothing about it. `storefront` is the
 * one every scene opens in.
 */
export const REPOS = [
  { dir: 'storefront', name: 'storefront', blurb: 'The shop.' },
  { dir: 'atlas-api', name: 'atlas-api', blurb: 'The public API.' },
  { dir: 'pricing-service', name: 'pricing-service', blurb: 'Pricing and promotions.' },
]

/**
 * Three more seats, only for the `ring-*` scenes (`HD_SHOTS_CONTEXT=1`,
 * `seed.mjs`): the camera fixture (`agent.mjs`) fed real ACP usage shapes
 * through `SHOT_USAGE`, so the composer's context ring has something to
 * photograph for `docs/context-usage.md`. Kept out of `CAST` — every other
 * scene's desk stays the twelve agents it has always been — but listed here,
 * not only in `seed.mjs`, so `audit.mjs`'s history check recognises them as
 * this rig's own rather than refusing the frame as an unstaged conversation.
 *
 * The numbers are the real adapters' own fixtures' first-turn answers, or
 * (DeepSeek Harness has no fake in this repository) the real bridge's own
 * documented shape — `claude-acp`'s `fake-claude.mjs` (`input_tokens: 12,
 * cache_creation_input_tokens: 3000, cache_read_input_tokens: 20000,
 * output_tokens: 40`, a 200K window, spend 0.0123), `cursor-acp`'s
 * `fake-cursor-agent.mjs` (`inputTokens: 1200, outputTokens: 80,
 * cacheReadTokens: 900`, no window ever sent), and
 * DeepSeek Harness's own `docs/context-usage.md` table row (`used: 4400`,
 * `size: 32000`, a composition from `@deepseek-ai/dsh-token-meter` of a
 * 700-token system prompt and 4.3K of 15 tool schemas) — so the panel's own
 * arithmetic (`describeContext`, `compositionOf`, both agent-agnostic)
 * produces the exact figures `docs/context-usage.md` already describes;
 * only the design around them is new. Never `'a fake meter'` — the estimator
 * name a reader sees has to be the one the real agent would give, not a test
 * fixture's own name for itself (`adapter-acp/test/fixtures/fake-acp-agent.mjs`).
 */
export const CONTEXT_CAST = [
  {
    id: 'context-claude-code',
    name: 'Claude',
    brand: 'claudecode',
    tagline: "Anthropic's coding agent.",
    models: 'sonnet:Sonnet,opus:Opus',
    conversation: ['Retry the checkout call on a 502', 'Only 503 and 504 were retried; 502 joins them, with a capped, jittered backoff.'],
    usage: {
      last: { totalTokens: 23052, inputTokens: 12, outputTokens: 40, cachedReadTokens: 20000, cachedWriteTokens: 3000 },
      used: 23012,
      size: 200000,
      cost: { amount: 0.0123, currency: 'USD' },
    },
  },
  {
    id: 'context-cursor',
    name: 'Cursor Agent',
    brand: 'cursor',
    tagline: "Cursor's CLI agent.",
    models: 'composer-2:Composer 2',
    conversation: ['Retry the checkout call on a 502', 'Added 502 to the retryable set and capped the backoff.'],
    usage: {
      last: { totalTokens: 1280, inputTokens: 1200, outputTokens: 80, cachedReadTokens: 900 },
      // No `used`/`size`: Cursor never sends a window, so the ring stays dashed.
      cost: null,
    },
  },
  {
    id: 'context-dsh',
    // Matches the real registry's own name for this agent
    // (packages/server/src/agent-registry.ts), not this rig's docs shorthand
    // "DeepSeek Harness" — the footer has to read as the app's own does.
    name: 'DeepSeek',
    brand: 'deepseek',
    tagline: "DeepSeek's agent harness, speaking ACP directly.",
    models: 'deepseek-chat:DeepSeek Chat',
    conversation: ['Retry the checkout call on a 502', 'Added 502 to the retryable set and capped the backoff.'],
    usage: {
      // No `last`, on purpose: `docs/context-usage.md`'s own table says the
      // real fake "sends none" for a turn's tokens or the session total —
      // DeepSeek Harness's ring is the composition alone.
      used: 4400,
      size: 32000,
      cost: null,
      // The real bridge's own estimator, not a fixture's name for itself —
      // `docs/context-usage.md`'s own table: "`contextBreakdown` projection
      // from `@deepseek-ai/dsh-token-meter`".
      breakdown: {
        source: '@deepseek-ai/dsh-token-meter',
        approximate: true,
        segments: [
          { id: 'system', label: 'System prompt', tokens: 700 },
          { id: 'tools', label: 'Tool schemas', tokens: 4300, count: 15 },
        ],
      },
    },
  },
]

/**
 * Seeded conversations, by agent id.
 *
 * Written as real work rather than as lorem: a reader who stops to read a
 * sidebar row should find a sentence an engineer would have typed. Ages are
 * minutes ago, spread so the list is not obviously generated — every row
 * saying "2 minutes ago" is the tell.
 */
export const CONVERSATIONS = {
  codex: [
    ['Make the webhook receiver idempotent', 14, 'storefront', 'Keyed on the delivery id with a 24h window, so a redelivery is a no-op rather than a second charge.'],
    ['Why does the cart total drift by a cent?', 96, 'storefront', 'The subtotal is summed as floats and rounded once at the end, so three items at 19.99 land a cent low. Totals are in minor units now, with the rounding test that found it.'],
    ['Port the rate limiter to the new clock', 340, 'atlas-api', 'The limiter took Date.now() directly, which made every test sleep. It takes a clock now, and the suite is 4s faster.'],
  ],
  'claude-code': [
    ['Migrate webhook signatures to v2', 38, 'atlas-api', 'v2 signatures are computed and sent alongside v1, and both are accepted for the grace window. The cutover is one constant when you are ready.'],
    ['Pin the flaky inventory test', 190, 'storefront', 'It shared a module-level cache with the reservation test, so order decided the result. The cache is per-test now and it passed 200 runs.'],
    ['Write the runbook for a failed payout', 620, 'pricing-service', 'Written, with the three states a payout can be stuck in and the one that needs finance rather than an engineer.'],
  ],
  cursor: [
    ['Split the payments spec into stages', 65, 'pricing-service', 'Split into capture, refund and dispute, each with its own state table. The dispute section had two contradictory paragraphs; I kept the one the code agrees with and flagged it.'],
    ['Rename Money to Amount across the tree', 410, 'pricing-service', 'Renamed in 34 files. The public export keeps a deprecated alias so downstream builds do not break on this release.'],
  ],
  'gemini-cli': [
    ['Audit the promo-code expiry rules', 120, 'pricing-service', 'Three rules disagree about whether expiry is inclusive of the last day. Two say yes, the checkout path says no, so a code expires a day early in practice.'],
    ['Summarise last week of API errors', 900, 'atlas-api', '61% are one client retrying a 400 without backing off. The rest is the known 502 during deploys.'],
  ],
  copilot: [['Add fixtures for the refund path', 260, 'storefront', 'Six fixtures: full, partial, over-refund, expired, already-refunded, and the one where the gateway times out mid-call.']],
  antigravity: [['Trace the slow cold start', 480, 'atlas-api', 'Two thirds of it is loading the currency table eagerly at import. Lazy, it is 1.9s to 640ms.']],
  amp: [['Find every unguarded parseFloat', 150, 'pricing-service', '11 of them, 4 on user input. Those four are the ones that turn a bad request into NaN and then into a zero charge.']],
  opencode: [['Draft the 2.5 migration notes', 720, 'storefront', 'Drafted. The breaking change worth leading with is Money to Amount; everything else is additive.']],
  goose: [['Bump the SDK and run the suite', 1_100, 'atlas-api', 'Bumped to 4.2. One snapshot moved because the SDK now sorts headers; the diff is only ordering.']],
  cline: [['Extract the address form', 300, 'storefront', 'Extracted with its validation intact. Checkout and account settings both use it now, which removes a copy that had drifted.']],
  windsurf: [['Cache the currency table', 540, 'pricing-service', 'Cached for an hour with a manual invalidate. It was being fetched on every price calculation.']],
  openclaw: [['Check the webhook retry budget', 1_400, 'atlas-api', 'Six attempts over 24h, but the backoff resets on any 2xx, so a flapping endpoint can be retried indefinitely. Worth a total cap.']],
}

/**
 * The git history the repository pane draws.
 *
 * Shaped for the graph rather than for the log, and for the *expanded* graph
 * the README's own "Repository history" still shows in particular: nine
 * branches off `main` (ten lanes, `main` included), most merged back with
 * `--no-ff` so the merge commit exists as an object the graph can draw a
 * join at, two still open so a long-lived branch has something to cross a
 * later, shorter one, and three tags so the graph has more to carry than
 * commits and merges alone. `feat/address-extract` branches off another
 * feature branch rather than off `main`, which is the one thing a straight
 * "every branch forks the trunk" history never has to draw. `{ tag }` marks
 * the ref the lane renderer reads it from — the current branch at the point
 * the entry runs, same as a commit's own placement.
 */
export const HISTORY = [
  { branch: 'main', message: 'storefront at 2.4.1' },
  { tag: 'v2.4.1' },
  { branch: 'main', message: 'checkout: split the retry policy out of the client' },
  { branch: 'main', message: 'deps: vitest 3.2, and the two snapshots it moved' },
  { branch: 'feat/promo-stacking', from: 'main', message: 'pricing: allow two promos to stack' },
  { branch: 'feat/promo-stacking', message: 'pricing: cap a stacked promo at the item price' },
  { branch: 'main', message: 'checkout: name the 502 path in the error' },
  { branch: 'fix/cart-drift', from: 'main', message: 'cart: total in minor units, not floats' },
  { branch: 'fix/cart-drift', message: 'cart: the rounding test that found it' },
  { merge: 'fix/cart-drift', into: 'main', message: 'Merge: cart totals in minor units' },
  { branch: 'main', message: 'checkout: retry on 502 with a capped backoff' },
  { branch: 'feat/webhook-v2', from: 'main', message: 'webhook: accept v2 signatures alongside v1' },
  { branch: 'main', message: 'docs: runbook for a failed payout' },
  { branch: 'fix/rate-limiter-clock', from: 'main', message: 'ratelimiter: take a clock instead of Date.now()' },
  { merge: 'fix/rate-limiter-clock', into: 'main', message: "Merge: inject the rate limiter's clock" },
  { branch: 'feat/webhook-v2', message: 'webhook: drop v1 after the grace window' },
  // Still open at the end of this history — the long-lived branch several
  // shorter ones (`chore/deps-bump`, `fix/webhook-retry-cap`) cross while it
  // waits.
  { branch: 'feat/currency-cache', from: 'main', message: 'pricing: cache the currency table for an hour' },
  { branch: 'main', message: "checkout: log the gateway's request id on every retry" },
  { merge: 'feat/webhook-v2', into: 'main', message: 'Merge: webhook v2 signatures' },
  { branch: 'chore/deps-bump', from: 'main', message: 'deps: bump the SDK to 4.2' },
  { merge: 'chore/deps-bump', into: 'main', message: 'Merge: SDK 4.2' },
  // Forks a feature branch, not `main` — the one crossing a straight
  // trunk-only history never has to draw.
  { branch: 'feat/address-extract', from: 'feat/promo-stacking', message: 'checkout: extract the shared address form' },
  { merge: 'feat/promo-stacking', into: 'main', message: 'Merge: promo stacking, capped at item price' },
  { branch: 'feat/address-extract', message: 'checkout: validate the extracted address form' },
  { branch: 'fix/webhook-retry-cap', from: 'main', message: 'webhook: cap the total retry budget' },
  { merge: 'fix/webhook-retry-cap', into: 'main', message: 'Merge: cap the webhook retry budget' },
  { branch: 'main', message: 'storefront at 2.5.0' },
  { tag: 'v2.5.0' },
  { merge: 'feat/address-extract', into: 'main', message: 'Merge: shared address form' },
  // Still open — the second long-lived branch, started late and never
  // merged in this history.
  { branch: 'feat/promo-audit', from: 'main', message: 'pricing: audit promo expiry rules' },
  { branch: 'main', message: 'checkout: name the 503/504 paths explicitly' },
  { merge: 'feat/currency-cache', into: 'main', message: 'Merge: cached currency table' },
  { branch: 'main', message: 'storefront at 2.5.1' },
  { tag: 'v2.5.1' },
]
