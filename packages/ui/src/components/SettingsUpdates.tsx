import { useState } from 'react'

import { ActionError, Button, ConfirmDialog, PageOptions, Row, Rows, Section, Text } from '../design'
import { useAppUpdate } from '../lib/app-update'
import { desktop, type UpdateLine } from '../lib/desktop'
import { formatAge } from '../lib/usage'

const LINES = [{ value: 'stable', label: 'Stable' }, { value: 'beta', label: 'Beta' }]
const IS_BETA = /-beta\.\d+$/

/** What following a line means for the version that is running. */
const lineWords = (line: UpdateLine, version: string): string =>
  line === 'beta' ? 'You get betas, and each finished release.'
    : IS_BETA.test(version) ? 'You keep this beta until a newer finished release comes out.'
      : 'Finished releases only. Betas bring new features earlier.'

/**
 * Which releases this app takes, and its own update. Only the desktop app updates itself, and only where a release
 * publishes a feed, so there is nothing here without its facts.
 */
export const UpdatesSection = () => {
  const update = useAppUpdate()
  const [joining, setJoining] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const { version, line, checkedAt, couldNotCheck, ready } = update ?? {}
  if (!update || !version || !line) return null
  // What is downloaded cannot be taken back, so a person who has just left the beta hears that it still arrives.
  const checked = [couldNotCheck && 'Could not check for updates.', checkedAt && `Up to date when checked ${formatAge(checkedAt, Date.now())}.`].filter(Boolean).join(' ')
  const about = ready ? `${ready} is downloaded and installs when you quit.` : checked
  const follow = async (next: UpdateLine) => {
    setBusy(true)
    setProblem(null)
    try {
      await desktop()?.setUpdateLine?.(next)
      setJoining(false)
    } catch {
      setJoining(false)
      setProblem('Could not save which updates to get. Try again.')
    } finally { setBusy(false) }
  }
  return (
    <Section title="Updates">
      <Rows>
        <Row title="Updates to get" desc={lineWords(line, version)}
          control={<PageOptions choices={[{ id: 'update-line', label: 'Updates to get', mode: 'menu', value: line, items: LINES,
            change: next => { if (next === 'beta' && line !== 'beta') setJoining(true); else if (next === 'stable' && line !== 'stable') void follow('stable') } }]} />} />
        <Row title={`HarnessDesk ${version}`} {...(about ? { desc: about } : {})}
          control={<Button variant="outline" size="sm" disabled={!update.enabled} onClick={() => desktop()?.appUpdateAction?.()}>{update.label}</Button>} />
      </Rows>
      {problem && <ActionError>{problem}</ActionError>}
      {joining && <ConfirmDialog title="Get beta updates?" confirmLabel="Get betas" cancelLabel="Stay on Stable" tone="default" busy={busy}
        onCancel={() => setJoining(false)} onConfirm={() => void follow('beta')}>
        <Text role="prose" as="p">Betas arrive earlier and may have faults.</Text>
        <Text role="prose" as="p">An older version cannot open conversations saved by a beta. If you leave the beta later, you keep the version you have until a newer finished release comes out.</Text>
      </ConfirmDialog>}
    </Section>
  )
}
