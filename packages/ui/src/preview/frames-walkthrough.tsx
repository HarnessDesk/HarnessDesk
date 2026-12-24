import type { WalkthroughFile, WalkthroughView } from '@harnessdesk/protocol'

import { ReviewViews, WalkthroughPanel } from '../components/ChangesWalkthrough'
import { Button, Card, Page, PageOptions, PageStack, PatchHeader, Text, ToolbarGap } from '../design'
import { DiffView } from '../editor'
import { useTheme } from '../state/theme'

const files: readonly WalkthroughFile[] = [
  { part: 'working', path: 'src/checkout/retry.ts', status: 'modified', diff: [
    'diff --git a/src/checkout/retry.ts b/src/checkout/retry.ts',
    '--- a/src/checkout/retry.ts',
    '+++ b/src/checkout/retry.ts',
    '@@ -10,4 +10,6 @@',
    ' export async function checkout() {',
    '-  return await submitOrder()',
    '+  const first = await submitOrder()',
    '+  if (first.timedOut) return await submitOrder()',
    '+  return first',
    ' }',
    ' ',
  ].join('\n') },
  { part: 'working', path: 'src/checkout/retry.test.ts', status: 'modified', diff: [
    '@@ -27,2 +27,3 @@',
    ' test("returns the order after a timeout", async () => {',
    '+  expect(requests).toHaveLength(2)',
    ' })',
  ].join('\n') },
  { part: 'working', path: 'docs/checkout.md', status: 'modified', diff: [
    '@@ -8,2 +8,3 @@', ' ## Checkout', '+Checkout retries once after a timeout.', ' ',
  ].join('\n') },
]

const idle: WalkthroughView = { change: 'checkout', files, state: 'idle', uncovered: [], result: null }
export const written: WalkthroughView = { ...idle, uncovered: [
  { part: 'working', path: 'docs/checkout.md', side: 'after', start: 9, end: 9 },
], result: { outOfDate: false, omitted: 0, stops: [
  { title: 'Follow the retry', text: 'A timed-out checkout is tried once more. Every other result returns from the first call.',
    places: [{ part: 'working', path: files[0]!.path, side: 'after', start: 11, end: 13, available: true }] },
  { title: 'Read the timeout test', text: 'The test checks that the second request is the last one.',
    places: [{ part: 'working', path: files[1]!.path, side: 'after', start: 28, end: 28, available: true }] },
] } }
const stale: WalkthroughView = { ...written, change: 'checkout-updated', result: {
  ...written.result!, outOfDate: true, stops: written.result!.stops.map((stop, index) => index === 1
    ? stop : { ...stop, places: stop.places.map(place => ({ ...place, available: false })) }),
} }

const frames = [
  ['not-written', 'Before a request', idle],
  ['waiting', 'Waiting behind a turn', { ...idle, state: 'queued', queuedId: 'waiting' }],
  ['written', 'An ordered walkthrough', written],
  ['out-of-date', 'The change has moved', stale],
  ['failed', 'The answer could not be read', { ...idle, state: 'failed' }],
] as const

const noop = () => {}

/** The production panel over the same diff cards the review pane draws. */
export const PreviewWalkthrough = ({ view, active }: { readonly view: WalkthroughView; readonly active: boolean }) =>
  <WalkthroughPanel view={view} active={active} write={noop} cancel={noop} renderFile={(file, place, reveal) =>
    <Card as="article" variant="flush">
      <PatchHeader>
        <Text role="row" truncate title={file.path}>{file.path}</Text>
        <ToolbarGap />
        <Button variant="quiet" size="content">Open</Button>
      </PatchHeader>
      <DiffView diff={file.diff} unfolded options={false} reveal={reveal}
        {...(place.side && place.start !== undefined && place.end !== undefined
          ? { highlight: { side: place.side, start: place.start, end: place.end } } : {})} />
    </Card>} />

export const WalkthroughFrames = ({ selected, narrow }: { readonly selected: string | null; readonly narrow: boolean }) => {
  useTheme()
  return <Page width="canvas" topInset="compact">
    {frames.filter(([id]) => !selected || id === selected).map(([id, title, view]) => (
      <section key={id} data-frame-id={`walkthrough-${id}`} className={narrow ? 'w-full max-w-[390px]' : undefined}>
        <Card variant="flush">
          <Page width="canvas" topInset="compact">
            <PageStack spacing="compact">
              <Text role="section" as="h2">{title}</Text>
              <PageOptions action={{ label: 'Back to the conversation', quiet: true, run: noop }}>
                <ReviewViews value="walkthrough" change={noop} />
              </PageOptions>
              <PreviewWalkthrough view={view} active={!!selected} />
            </PageStack>
          </Page>
        </Card>
      </section>
    ))}
  </Page>
}
