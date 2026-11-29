import { useMemo, useState } from 'react'
import { bareToolName, type AgentItem, type ToolCallItem, type Turn } from '@harnessdesk/protocol'
import { Banner, Button, EmptyState, Lightbox, Text, type LightboxImage } from '../design'
import { isRenderableImageUrl } from '../lib/images'
import { sanitizeText } from '../lib/sanitize'
import { useActiveSession, useSessionKey } from '../state/context'
import { DownloadIcon, MobileIcon, ZoomInIcon } from './Icons'

export const isSimulatorCall = (item: AgentItem): item is ToolCallItem => item.type === 'toolCall'
  && bareToolName(item.tool).startsWith('ios_')
  && (item.source.kind === 'dynamic' && item.source.namespace === 'hd_simulator'
    || item.source.kind === 'mcp' && item.source.server === 'harnessdesk')

function simulatorPreview(turns: readonly Turn[]) {
  const calls = turns.flatMap(turn => turn.items.filter(isSimulatorCall)).reverse()
  const latest = calls.find(call => !['ios_devices', 'ios_diagnose'].includes(bareToolName(call.tool)))
  for (const call of calls) {
    if (call.status !== 'completed') continue
    const image = call.result?.find(part => part.type === 'image' && part.url.startsWith('data:image/png;base64,') && isRenderableImageUrl(part.url))
    const metadata = call.result?.find(part => part.type === 'text')
    if (image?.type !== 'image' || metadata?.type !== 'text') continue
    const match = metadata.text.match(/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}) · (\d+) × (\d+) pixels · /i)
    if (!match) continue
    const [, udid, width, height] = match
    const inventory = calls.find(candidate => bareToolName(candidate.tool) === 'ios_devices' && candidate.status === 'completed')
    const devices = inventory?.result?.find(part => part.type === 'text')
    const device = devices?.type === 'text' ? devices.text.split('\n').find(line => line.endsWith(` · ${udid}`)) : undefined
    const [name, runtime] = device?.slice(2).split(' · ') ?? []
    return { latest, frame: {
      url: image.url,
      device: name ? sanitizeText(name) : `Device ${udid!.slice(0, 8)}`,
      runtime: runtime ? sanitizeText(runtime.replace(/^iOS-(\d+)-(\d+)$/, 'iOS $1.$2')) : null,
      dimensions: `${width} × ${height}`,
    } }
  }
  return { latest, frame: null }
}

export const SimulatorPane = () => {
  const session = useActiveSession()
  const key = useSessionKey()
  return <SimulatorPreview key={key} turns={session?.turns ?? []} />
}

const SimulatorPreview = ({ turns }: { turns: readonly Turn[] }) => {
  const { latest, frame } = useMemo(() => simulatorPreview(turns), [turns])
  const [preview, setPreview] = useState<LightboxImage | null>(null)
  const working = latest?.status === 'inProgress'
  const failed = latest?.status === 'failed'

  return <section aria-label="Simulator preview" className="flex size-full min-h-0 flex-col bg-(--hd-background)">
    {failed && <Banner tone="warning">{sanitizeText(latest.error ?? 'The last Simulator action failed. See the conversation for details.')}</Banner>}
    {frame ? <>
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-(--hd-border) px-3 py-2">
        <div className="min-w-0">
          <Text as="div" role="subject" truncate title={frame.device}>{frame.device}</Text>
          <Text as="div" role="meta">{[frame.runtime, frame.dimensions].filter(Boolean).join(' · ')}</Text>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button variant="ghost" size="icon-sm" aria-label="Open simulator screenshot" title="Open simulator screenshot" onClick={() => setPreview({ url: frame.url, name: frame.device })}><ZoomInIcon size={15} /></Button>
          <Button variant="ghost" size="icon-sm" aria-label="Save simulator screenshot" title="Save simulator screenshot"
            render={<a href={frame.url} download="simulator.png" />} nativeButton={false}><DownloadIcon size={15} /></Button>
        </div>
      </header>
      <figure className="m-0 grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)] place-items-center overflow-hidden bg-(--hd-muted) p-3">
        <img className="min-h-0 max-h-full max-w-full rounded-(--hd-radius) border border-(--hd-border) object-contain" src={frame.url} alt="Latest iOS Simulator screenshot" />
      </figure>
      <footer className="shrink-0 border-t border-(--hd-border) px-3 py-2" role="status">
        <Text role="meta">{working ? 'Simulator working…' : 'Latest capture'}</Text>
      </footer>
    </> : <EmptyState fill icon={<MobileIcon />} title={working ? 'Simulator working…' : 'Waiting for the first capture'}
      description="Ask the agent to run or screenshot an iOS simulator in this conversation." />}
    {preview && <Lightbox images={[preview]} index={0} onClose={() => setPreview(null)} />}
  </section>
}
