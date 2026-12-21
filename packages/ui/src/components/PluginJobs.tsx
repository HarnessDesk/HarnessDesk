import { useEffect, useMemo, useState } from 'react'

import { isFinishedJobState, pluginIdOfOwner, type PluginJob, type PluginJobStatus } from '@harnessdesk/protocol'

import { ActionError, Button, CodeBlock, SectionBody, Spinner, Text, ToolSection } from '../design'
import { formatSpan, jobPercent, jobReason, jobStateWord, jobSub } from '../lib/tasks'
import { elapsedSince } from '../lib/clock'
import { sanitizeText } from '../lib/sanitize'
import { useSnapshot, useStore } from '../state/context'
import { AlertIcon, CheckIcon, ClockIcon, StopIcon } from './Icons'
import { TaskFrame, TaskLogNote, TaskStack } from './BackgroundTasks'
import { PanelRow } from './Panel'

/**
 * Plugin jobs: minutes of work a plugin runs in the background — a build, a
 * render, an export — that ends with a result and the files it made.
 *
 * A job an agent or a panel started in a conversation is that conversation's
 * background task, with its log, and shows on the Background tasks card. This
 * is the desk's whole list, for Activity: every job, whoever started it and
 * from wherever, with Stop on the live ones and the log one click away. The
 * host owns every job here; nothing in the list runs a plugin's code.
 */

const JobMark = ({ job }: { job: PluginJob }) => {
  if (job.state === 'queued') return <Text role="meta" title="Waiting for its turn: this plugin is running as many jobs as it may at once"><ClockIcon size={13} /></Text>
  if (!isFinishedJobState(job.state)) return <Spinner size="sm" tone="success" aria-hidden />
  if (job.state === 'succeeded') return <CheckIcon size={13} />
  if (job.state === 'cancelled') return <StopIcon size={13} />
  return <Text role="meta" tone="warning"><AlertIcon size={13} /></Text>
}

/** The plugin's name as the Plugins page shows it, or its id when it is not running. */
const usePluginNames = (): ((plugin: string) => string) => {
  const { plugins } = useSnapshot()
  return useMemo(() => {
    const names = new Map(plugins.map((entry) => [pluginIdOfOwner(String(entry.instanceId)), entry.identity.name]))
    return (plugin) => names.get(plugin) ?? plugin
  }, [plugins])
}

export const JobRow = ({ job, now }: { job: PluginJob; now: number }) => {
  const store = useStore()
  const pluginName = usePluginNames()
  const [log, setLog] = useState<{ state: 'closed' | 'reading' | 'failed' } | { state: 'open'; status: PluginJobStatus }>({ state: 'closed' })
  const done = isFinishedJobState(job.state)
  const end = done ? (job.endedAt ?? null) : now
  const elapsed = end === null ? '' : formatSpan(elapsedSince(job.startedAt ?? job.createdAt, end))
  const meta = [sanitizeText(pluginName(job.plugin)), jobStateWord(job.state), !done ? jobPercent(job.progress) : '', elapsed].filter(Boolean).join(' · ')
  const title = sanitizeText(job.title)
  const toggleLog = (): void => {
    if (log.state === 'open' || log.state === 'reading') { setLog({ state: 'closed' }); return }
    setLog({ state: 'reading' })
    void store.readJob(job.id).then((status) => setLog({ state: 'open', status }), () => setLog({ state: 'failed' }))
  }
  return (
    <TaskFrame slot="job-row" state={job.state}>
      <PanelRow
        mark={<JobMark job={job} />}
        wrapTitle
        title={<Text role="row" {...(done ? { ink: 'secondary' as const } : {})}>{title}</Text>}
        sub={jobSub({ plugin: job.plugin, kind: job.kind, state: job.state, ...(job.progress ? { progress: job.progress } : {}) }, done)}
        ask={jobReason(job, done, job.error)}
        askLines="all"
        meta={meta}
        tooltip={[title, job.error].filter(Boolean).join('\n')}
        trail={<>
          <Button variant="ghost" size="xs" aria-expanded={log.state === 'open'} title="Show what this job logged" onClick={toggleLog}>Log</Button>
          {!done && (
            <Button variant="destructive" size="xs" aria-label={`Stop ${title}`} title="Stop this job" onClick={() => void store.stopJob(job.id)}>
              <StopIcon size={11} />
            </Button>
          )}
        </>}
      />
      {log.state === 'reading' && <SectionBody spacing="inline"><Text role="meta">Reading the log…</Text></SectionBody>}
      {log.state === 'failed' && <SectionBody spacing="inline"><ActionError>The log could not be read.</ActionError></SectionBody>}
      {log.state === 'open' && (
        <SectionBody spacing="inline">
          <CodeBlock output={log.status.log ? sanitizeText(log.status.log) : '(nothing logged)'}>
            {log.status.logTruncated && <TaskLogNote>Showing the end of a longer log.</TaskLogNote>}
          </CodeBlock>
          {log.status.artifacts.length > 0 && (
            <TaskLogNote>Made {log.status.artifacts.map((facts) => sanitizeText(facts.name)).join(', ')}</TaskLogNote>
          )}
        </SectionBody>
      )}
    </TaskFrame>
  )
}

/** The desk's Jobs card, for Activity. Absent while there are none, as Background tasks is. */
export const PluginJobsView = () => {
  const store = useStore()
  const { pluginJobs } = useSnapshot()
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { if (pluginJobs === null) void store.refreshJobs() }, [pluginJobs, store])
  const jobs = pluginJobs ?? []
  const live = jobs.filter((job) => !isFinishedJobState(job.state)).length
  useEffect(() => {
    if (live === 0) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [live])
  if (jobs.length === 0) return null
  const attention = jobs.filter((job) => job.state === 'failed' || job.state === 'interrupted').length
  const finished = jobs.length - live
  const summary = [live ? `${live} running` : '', attention ? `${attention} need a look` : '', finished && !attention ? `${finished} finished` : ''].filter(Boolean).join(' · ')
  return (
    <ToolSection label="Jobs" fold defaultOpen={live > 0 || attention > 0} value={summary}>
      <TaskStack>
        {jobs.map((job) => <JobRow key={job.id} job={job} now={now} />)}
      </TaskStack>
    </ToolSection>
  )
}
