import { useDestinationActive } from '../panels/destination-page'
import { useEffect, useState } from 'react'

import type { ProjectChecks as Checks } from '@harnessdesk/protocol'

import { Button, Chip, CodeText, EmptyState, Note, Row, Rows, RowValue, Section } from '../design'
import { shortSha } from '../lib/evidence'
import { shortPath } from '../lib/paths'
import { retryWords } from '../lib/retry-words'
import { useSnapshot, useStore } from '../state/context'

export const ProjectChecks = ({ root }: { readonly root: string }) => {
  const destinationActive = useDestinationActive()

  const store = useStore()
  const [read, setRead] = useState<
    { readonly root: string; readonly checks: Checks }
    | { readonly root: string; readonly problem: string }
    | null
  >(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!destinationActive) return

    let live = true
    store.projectChecks(root).then(
      (checks) => {
        if (live) setRead({ root, checks })
      },
      (error: unknown) => {
        if (live) setRead({ root, problem: error instanceof Error ? error.message : String(error) })
      },
    )
    return () => {
      live = false
    }
  }, [destinationActive, store, root, attempt])

  if (!read || read.root !== root) return null
  if ('problem' in read) {
    return (
      <Section title="Checks">
        <Rows>
          <Row title="Its checks could not be read" desc={retryWords(read.problem).text} control={retryWords(read.problem).retry
            ? <Button variant="quiet" size="sm" onClick={() => setAttempt(value => value + 1)}>Try again</Button> : undefined} />
        </Rows>
      </Section>
    )
  }
  return read.checks.exists ? <ProjectChecksView checks={read.checks} /> : null
}

export const ProjectChecksView = ({ checks }: { readonly checks: Checks }) => {
  const snapshot = useSnapshot()
  return (
    <Section
      title="Checks"
      description={`Read from ${shortPath(checks.file, snapshot.home)}${checks.at ? `, as committed at ${shortSha(checks.at)}` : ''}. A card runs one only once this Mac has approved its command, and asks again whenever the file changes.`}
    >
      {checks.uncommitted && (
        <Note tone="warn">
          Your working copy of this file is not what is committed. A check runs only as it is committed, so commit the
          change for a card to offer it.
        </Note>
      )}
      <Rows>
        {checks.checks.length === 0 && checks.problems.length === 0 && <EmptyState variant="row" title="No checks" />}
        {checks.checks.map((check) => (
          <Row
            key={check.name}
            title={check.name}
            desc={<CodeText>{check.run}</CodeText>}
            control={check.seen === 'changed' ? <Chip tone="warning">Changed</Chip> : <RowValue>{check.seen === 'yes' ? 'Approved' : 'Not approved'}</RowValue>}
          />
        ))}
        {checks.problems.map((problem) => (
          <Row
            key={`${problem.at}:${problem.text}`}
            title={problem.at === '' ? 'The file' : problem.at}
            desc={problem.text}
            control={<Chip tone="danger">Not offered</Chip>}
          />
        ))}
      </Rows>
    </Section>
  )
}
