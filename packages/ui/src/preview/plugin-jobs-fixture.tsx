import type { ArtifactFacts, BackgroundTask, PluginInstance, PluginJob } from '@harnessdesk/protocol'

import { BackgroundTasksView } from '../components/BackgroundTasks'
import { PluginJobsView } from '../components/PluginJobs'
import { PaneProvider, StoreProvider } from '../state/context'
import { PanelOwner } from '../slots/ArtifactBlocks'
import { Block } from '../slots/PanelBlocks'
import { PREVIEW_SESSION_KEY, previewStore } from './harness'
import { Frame } from './main'

/**
 * Plugin jobs and artifacts, in the three places a person meets them: the
 * card a job gets among its conversation's background tasks, the desk's Jobs
 * list in Activity, and a plugin panel showing a picture and a video it made.
 * Every name here is a placeholder plugin's; the picture is drawn below.
 */

const now = Date.now()
const PLUGIN = 'acme.builds'
const OWNER = `${PLUGIN}#1`

const plugin = { instanceId: OWNER, identity: { id: PLUGIN, name: 'Acme builds', version: '1.0.0' } } as unknown as PluginInstance

const tasks: readonly BackgroundTask[] = [
  {
    id: 'job-archive', label: 'Archive the app for the store', kind: 'other', state: 'running', startedAt: now - 3 * 60_000, stoppable: true,
    output: 'Resolving packages…\nCompiling 412 sources\nLinking App', outputTruncated: true, cwd: '/preview/code/project',
    job: { plugin: PLUGIN, kind: 'archive', state: 'running', progress: { fraction: 0.62, message: 'Linking App' } },
  },
  {
    id: 'job-shots', label: 'Export the store screenshots', kind: 'other', state: 'completed', startedAt: now - 12 * 60_000, endedAt: now - 9 * 60_000, stoppable: false,
    output: 'Rendered 6 screenshots.',
    job: { plugin: PLUGIN, kind: 'screenshots', state: 'succeeded', artifacts: [
      { reference: 'artifact:shot0001', name: 'home-6.9in.png', kind: 'image' },
      { reference: 'artifact:shot0002', name: 'lesson-6.9in.png', kind: 'image' },
    ] },
  },
]

const jobs: readonly PluginJob[] = [
  { id: 'job-archive', plugin: PLUGIN, kind: 'archive', title: 'Archive the app for the store', state: 'running', startedBy: 'agent', createdAt: now - 3 * 60_000, startedAt: now - 3 * 60_000, progress: { fraction: 0.62, message: 'Linking App' }, artifacts: [] },
  { id: 'job-film', plugin: PLUGIN, kind: 'render', title: 'Render the launch film', state: 'queued', startedBy: 'person', createdAt: now - 20_000, artifacts: [] },
  { id: 'job-step', plugin: PLUGIN, kind: 'daily', title: 'Daily step', state: 'interrupted', startedBy: 'flow', createdAt: now - 3 * 3600_000, startedAt: now - 3 * 3600_000, endedAt: now - 2 * 3600_000, error: 'The desk restarted while this job was running. Start it again to finish it.', artifacts: [] },
  { id: 'job-shots', plugin: PLUGIN, kind: 'screenshots', title: 'Export the store screenshots', state: 'succeeded', startedBy: 'agent', createdAt: now - 12 * 60_000, startedAt: now - 12 * 60_000, endedAt: now - 9 * 60_000, artifacts: ['artifact:shot0001', 'artifact:shot0002'] },
]

/** A made-up app screen as PNG bytes, painted here so the frame needs no file. */
const paintScreen = (): Uint8Array => {
  if (typeof document === 'undefined') return new Uint8Array()
  const canvas = document.createElement('canvas')
  canvas.width = 640
  canvas.height = 400
  const context = canvas.getContext('2d')
  if (!context) return new Uint8Array()
  const ground = context.createLinearGradient(0, 0, 640, 400)
  ground.addColorStop(0, '#5b7cfa')
  ground.addColorStop(1, '#9b5bfa')
  context.fillStyle = ground
  context.fillRect(0, 0, 640, 400)
  const block = (x: number, y: number, width: number, height: number, radius: number, fill: string): void => {
    context.fillStyle = fill
    context.beginPath()
    context.roundRect(x, y, width, height, radius)
    context.fill()
  }
  block(40, 40, 250, 320, 28, 'rgba(255, 255, 255, 0.94)')
  block(64, 72, 140, 16, 8, '#1f2937')
  block(64, 100, 200, 10, 5, '#9ca3af')
  block(64, 140, 202, 96, 16, '#eef2ff')
  block(84, 162, 52, 52, 26, '#5b7cfa')
  block(148, 172, 96, 12, 6, '#4b5563')
  block(148, 194, 70, 10, 5, '#9ca3af')
  block(64, 256, 202, 44, 22, '#5b7cfa')
  block(330, 88, 250, 20, 10, 'rgba(255, 255, 255, 0.9)')
  block(330, 124, 200, 12, 6, 'rgba(255, 255, 255, 0.7)')
  block(330, 148, 226, 12, 6, 'rgba(255, 255, 255, 0.7)')
  const binary = atob(canvas.toDataURL('image/png').split(',')[1] ?? '')
  return Uint8Array.from(binary, (char) => char.charCodeAt(0))
}
const SCREEN_BYTES = paintScreen()

const facts = (id: string, kind: ArtifactFacts['kind'], name: string, mimeType: string, size: number): ArtifactFacts => ({
  id, reference: `artifact:${id}`, kind, name, mimeType, size, sha256: '0'.repeat(64), plugin: PLUGIN, project: '/preview/code/project',
  job: 'job-shots', createdAt: now - 9 * 60_000, retention: { keep: 10 },
})
const kept = new Map<string, ArtifactFacts>([
  ['artifact:shot0001', facts('shot0001', 'image', 'home-6.9in.png', 'image/png', SCREEN_BYTES.byteLength)],
  ['artifact:film0001', facts('film0001', 'video', 'launch-film.mp4', 'video/mp4', 48 * 1024 * 1024)],
])

const jobStore = previewStore({ home: '/preview', tasks: new Map([[PREVIEW_SESSION_KEY, tasks]]), pluginJobs: jobs, plugins: [plugin] })
jobStore.refreshTasks = async () => 'loaded'
jobStore.readJob = async (id) => {
  const job = jobs.find(entry => entry.id === id)
  if (!job) throw new Error('Job not found.')
  const task = tasks.find(entry => entry.id === id)
  return {
    job, log: task?.output ?? '', logTruncated: task?.outputTruncated ?? false,
    artifacts: job.artifacts.flatMap(reference => kept.get(reference) ?? []),
  }
}
jobStore.readArtifact = async (_owner, reference, offset, length) => {
  const found = kept.get(reference)
  if (!found) throw new Error(`No artifact ${reference}.`)
  const piece = found.kind === 'image' ? SCREEN_BYTES.slice(offset, offset + length) : new Uint8Array()
  let binary = ''
  for (let at = 0; at < piece.length; at += 0x8000) binary += String.fromCharCode(...piece.subarray(at, at + 0x8000))
  return { facts: found, offset, data: btoa(binary) }
}

export const PluginJobFrames = () => (
  <>
    <Frame id="panel-job-card" title="Side panel — a plugin job among Background tasks">
      <div className="w-[280px] max-w-full">
        <StoreProvider store={jobStore}>
          <PaneProvider scope={{ paneId: 'job-tasks' as never, view: { kind: 'conversation', session: PREVIEW_SESSION_KEY } as never, sessionKey: PREVIEW_SESSION_KEY }}>
            <BackgroundTasksView card />
          </PaneProvider>
        </StoreProvider>
      </div>
    </Frame>
    <Frame id="activity-jobs" title="Activity — Jobs">
      <div className="w-[380px]">
        <StoreProvider store={jobStore}><PluginJobsView /></StoreProvider>
      </div>
    </Frame>
    <Frame id="plugin-panel-media" title="Plugin panel — Image, video and a job button">
      <div className="w-[380px] p-4">
        <StoreProvider store={jobStore}>
          <PanelOwner.Provider value={OWNER}>
            <div className="flex flex-col gap-3">
              <Block block={{ type: 'image', artifact: 'artifact:shot0001', alt: 'The home screen', caption: 'Home screen, 6.9-inch' }} />
              <Block block={{ type: 'video', artifact: 'artifact:film0001' }} />
              <Block block={{ type: 'actions', actions: [{ label: 'Render the film again', job: 'render' }, { label: 'Refresh', command: 'acme.refresh' }] }} />
            </div>
          </PanelOwner.Provider>
        </StoreProvider>
      </div>
    </Frame>
  </>
)
