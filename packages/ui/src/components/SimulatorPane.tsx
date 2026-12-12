import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { bareToolName, type AgentItem, type IosFrame, type ToolCallItem, type Turn } from '@harnessdesk/protocol'
import { Banner, Button, Lightbox, Row, SectionFooter, Text, ToolPane, ToolPaneEmptyState, ToolPaneGuest, ToolPaneStage, type LightboxImage } from '../design'
import { isRenderableImageUrl } from '../lib/images'
import { sanitizeText } from '../lib/sanitize'
import { frameTapPoint } from '../lib/simulator-frame'
import { useActiveSession, useSessionKey, useStore } from '../state/context'
import { DownloadIcon, MobileIcon, RefreshIcon, ZoomInIcon } from './Icons'

export const isSimulatorCall = (item: AgentItem): item is ToolCallItem => item.type === 'toolCall'
  && bareToolName(item.tool).startsWith('ios_')
  && (item.source.kind === 'dynamic' && item.source.namespace === 'hd_simulator'
    || item.source.kind === 'mcp' && item.source.server === 'harnessdesk'
    // ACP transcripts preserve the tool's wire name even when the source is generic.
    || item.source.kind === 'builtin' && item.tool.startsWith('mcp__harnessdesk__ios_'))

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
      udid: udid!,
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
  const store = useStore()
  const { latest, frame } = useMemo(() => simulatorPreview(turns), [turns])
  const [preview, setPreview] = useState<LightboxImage | null>(null)
  // A frame read from the host for this person. Without one (no host engine, device not booted) the pane shows the
  // agent's last capture and cannot be tapped, as before.
  const [live, setLive] = useState<IosFrame | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [tapping, setTapping] = useState(false)
  const udid = frame?.udid
  const capture = frame?.url
  const working = latest?.status === 'inProgress'
  // Every host read and tap takes a number; only the newest may change what is shown, so a slow read started before
  // a tap cannot put its older screen over the tap's result.
  const request = useRef(0)
  const read = (onError?: (message: string) => void) => {
    if (!udid) return
    const mine = ++request.current
    void (async () => store.readSimulatorFrame(udid))().then(
      next => { if (mine === request.current) { setLive(next); setNote(null) } },
      cause => {
        if (mine !== request.current) return
        if (onError) onError(sanitizeText(cause instanceof Error ? cause.message : String(cause)))
        else setLive(null)
      })
  }
  // Not while the agent is acting (its own screenshots and taps would race this read); once when it settles, and when
  // its capture changes.
  useEffect(() => {
    if (!udid) { request.current++; setLive(null); return }
    if (working) return
    read()
    return () => { request.current++ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store, udid, capture, working])
  const refresh = () => {
    if (!udid || tapping) return
    read(setNote)
  }
  const tap = (event: MouseEvent<HTMLElement>) => {
    if (!live || tapping || working) return
    const box = event.currentTarget.getBoundingClientRect()
    const point = frameTapPoint(box, live, event.clientX, event.clientY)
    if (!point) return
    const mine = ++request.current
    setTapping(true)
    void (async () => store.tapSimulator(live.udid, point.x, point.y, live.frameId))().then(
      result => {
        if (mine !== request.current) return
        setLive(result.frame)
        setNote(result.outcome === 'stale' ? 'The screen had changed, so nothing was tapped. Showing it now.' : null)
      },
      cause => { if (mine === request.current) setNote(sanitizeText(cause instanceof Error ? cause.message : String(cause))) },
    ).finally(() => setTapping(false))
  }
  const shown = live?.url ?? frame?.url
  const dimensions = live ? `${live.width} × ${live.height}` : frame?.dimensions
  const failed = latest?.status === 'failed'

  return <ToolPane variant="integrated" aria-label="Simulator preview">
    {failed && <Banner tone="warning">{sanitizeText(latest.error ?? 'The last Simulator action failed. See the conversation for details.')}</Banner>}
    {frame ? <>
      <Row density="compact" title={frame.device} tooltip={frame.device} desc={[frame.runtime, dimensions].filter(Boolean).join(' · ')}
        control={<>
          {live && <Button variant="ghost" size="icon-sm" aria-label="Refresh simulator screen" title="Refresh simulator screen" disabled={tapping} onClick={refresh}><RefreshIcon size={15} /></Button>}
          <Button variant="ghost" size="icon-sm" aria-label="Open simulator screenshot" title="Open simulator screenshot" onClick={() => setPreview({ url: shown!, name: frame.device })}><ZoomInIcon size={15} /></Button>
          <Button variant="ghost" size="icon-sm" aria-label="Save simulator screenshot" title="Save simulator screenshot"
            render={<a href={shown} download="simulator.png" />} nativeButton={false}><DownloadIcon size={15} /></Button>
        </>} />
      <ToolPaneStage framed inset>
        <ToolPaneGuest as="img" framed src={shown} alt={live ? 'iOS Simulator screen. Click to tap.' : 'Latest iOS Simulator screenshot'}
          draggable={false} {...(live ? { onClick: tap, className: tapping ? 'cursor-progress' : 'cursor-pointer' } : {})} />
      </ToolPaneStage>
      <SectionFooter variant="facts" role="status">
        <Text role="meta">{note ?? (working ? 'Simulator working…' : live ? 'Click the screen to tap it' : 'Latest capture')}</Text>
      </SectionFooter>
    </> : <ToolPaneEmptyState icon={<MobileIcon />} title={working ? 'Simulator working…' : 'Waiting for the first capture'}
      description="Ask the agent to run or screenshot an iOS simulator in this conversation." />}
    {preview && <Lightbox images={[preview]} index={0} onClose={() => setPreview(null)} />}
  </ToolPane>
}
