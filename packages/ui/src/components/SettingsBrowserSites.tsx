import { useEffect, useRef, useState } from 'react'

import {
  browserSiteFromInput,
  type BrowserAccessKind,
  type BrowserSiteRule,
  type BrowserSitesChange,
  type BrowserSitesView,
} from '@harnessdesk/protocol'

import { Banner, Button, Chip, InlineParts, Input, Row, Rows, SectionHead, Switch } from '../design'
import { useDestinationActive } from '../panels/destination-page'
import { sanitizeText } from '../lib/sanitize'
import { useStore } from '../state/context'

const LOCAL_LABEL = 'Allow local sites without asking'
const ADD_LABEL = 'Site to always allow or block'

/** A rule's state, in the word or two a chip holds. */
const ruleWords = (decision: BrowserSiteRule['decision'], kind: BrowserAccessKind): string => {
  const what = { site: '', download: 'Downloads ', upload: 'Uploads ', devtools: 'Developer access ' }[kind]
  if (decision === 'block') return kind === 'site' ? 'Blocked' : `${what}blocked`
  return kind === 'site' ? 'Always allowed' : `${what}allowed`
}

/**
 * Settings › Browser › Sites. The first time an agent's browser tool acts on
 * a site, the person is asked once; "Always allow this site" lands here, and
 * so does a site the person blocks. The host keeps these, so every window and
 * every conversation reads the same list (`docs/browser-control.md`).
 */
export const BrowserSitesSection = () => {
  const active = useDestinationActive()
  const store = useStore()
  const offered = typeof store.loadBrowserSites === 'function' && typeof store.changeBrowserSites === 'function'
  const [view, setView] = useState<BrowserSitesView | null>(null)
  const [busy, setBusy] = useState(false)
  const [draft, setDraft] = useState('')
  const reads = useRef(0)

  useEffect(() => {
    if (!active || !offered) return
    const read = ++reads.current
    let live = true
    void store.loadBrowserSites().then((next) => {
      if (live && read === reads.current) setView(next)
    })
    return () => { live = false }
  }, [active, offered, store])

  const change = async (next: BrowserSitesChange): Promise<boolean> => {
    if (!offered || busy) return false
    reads.current++
    setBusy(true)
    try {
      const saved = await store.changeBrowserSites(next)
      if (saved) setView(saved)
      return saved !== null
    } finally {
      setBusy(false)
    }
  }

  const site = browserSiteFromInput(draft)
  const add = async (decision: 'allow' | 'block'): Promise<void> => {
    if (!site) return
    if (await change({ add: { site: site.key, kind: 'site', decision } })) setDraft('')
  }

  return (
    <>
      <SectionHead level="label" name="Sites" />
      {view?.reset && (
        <Banner tone="warning" title="The standing answers were reset" onDismiss={() => void change({ dismissReset: true })}>
          {`The list of sites could not be read, so every site will be asked about again, local ones included. The old file was kept as ${sanitizeText(view.reset.file)}.`}
        </Banner>
      )}
      <Rows aria-label="Sites">
        <Row
          title={LOCAL_LABEL}
          desc="localhost, 127.0.0.1, *.localhost and *.test. Files on this computer, uploads, downloads and every other site are asked about."
          control={
            <Switch
              aria-label={LOCAL_LABEL}
              checked={view?.allowLocal ?? true}
              disabled={view === null || busy}
              onCheckedChange={(next) => void change({ allowLocal: next })}
            />
          }
        />
        {view?.rules.map((rule) => {
          const label = sanitizeText(rule.label)
          return (
            <Row
              key={`${rule.kind}\n${rule.site}`}
              title={label}
              tooltip={label}
              titleChip={<Chip tone="neutral">{ruleWords(rule.decision, rule.kind)}</Chip>}
              control={
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  aria-label={`Remove ${label}`}
                  onClick={() => void change({ remove: { site: rule.site, kind: rule.kind } })}
                >
                  Remove
                </Button>
              }
            />
          )
        })}
        <Row
          title="Add a site"
          control={
            <form
              aria-label="Add a site"
              onSubmit={(event) => {
                event.preventDefault()
                void add('allow')
              }}
            >
              <InlineParts>
                <Input
                  measure="name"
                  value={draft}
                  placeholder="example.com"
                  aria-label={ADD_LABEL}
                  aria-invalid={draft.trim() !== '' && site === null ? true : undefined}
                  onChange={(event) => setDraft(event.target.value)}
                />
                <Button type="submit" variant="secondary" size="sm" disabled={busy || site === null}>
                  Allow
                </Button>
                <Button type="button" variant="secondary" size="sm" disabled={busy || site === null} onClick={() => void add('block')}>
                  Block
                </Button>
              </InlineParts>
            </form>
          }
        />
      </Rows>
    </>
  )
}
