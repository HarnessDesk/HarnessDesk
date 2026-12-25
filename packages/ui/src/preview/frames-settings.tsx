import { CurrentPagePreview } from './page-preview'
import { StoreProvider } from '../state/context'
import { capabilityListsStore } from './capability-lists-fixture'
import { useState } from 'react'

import { phoneAlertsOf, runtimeId, type AgentEntry, type PhoneLinkState, type PhonePairing, type PhoneStartsView, type ScreenState } from '@harnessdesk/protocol'

import { AgentNew } from '../components/AgentNew'
import { ArchiveSection } from '../components/Archive'
import { CeilingUpdate } from '../components/CeilingUpdate'
import { CeilingsSection } from '../components/SettingsCeilings'
import { ExtensionsSection } from '../components/Extensions'
import { ASSISTANT_INSTALL } from '../components/Assistants'
import { InstallPlugin } from '../components/InstallPlugin'
import { PluginsSection } from '../components/PluginsSection'
import { SchemaForm } from '../components/SchemaForm'
import { SetupDesk } from '../components/SetupDesk'
import { UsageSection } from '../components/SettingsAgents'
import { McpSheet } from '../components/McpSheet'
import { PhoneSettings, type PairingClock } from '../components/PhoneSettings'
import { Boundary } from './boundary'
import { Dial, Frame } from './main'
import { libraryColumnsFor, LIBRARY } from './harness'
import { PREVIEW_ROOT } from './sidebar-fixture'

/** Its own front matter names a legacy `permission:` line, so `CeilingUpdate`'s update flow has a real Agent to offer choices for — every other fixture Agent already writes a plain `ceiling:` and has nothing for this dialog to update. */
const LEGACY_PERMISSION_AGENT: AgentEntry = {
  id: 'legacy-reviewer',
  origin: 'user',
  path: '/home/u/.harnessdesk/agents/legacy-reviewer/AGENT.md',
  digest: 'digest-legacy-reviewer',
  shadows: [],
  problems: [],
  definition: {
    id: 'legacy-reviewer',
    name: 'Legacy reviewer',
    description: 'Still names its ceiling the old way.',
    ceiling: 'edit',
    ceilingFrom: 'permission',
    answers: [],
    produces: ['review'],
    skills: [],
    mcp: [],
    prefer: [{ runtime: 'claude' }],
    brief: 'You review a change somebody else wrote.',
  },
}

const LIBRARY_COLUMNS = libraryColumnsFor([runtimeId('codex'), runtimeId('claude'), runtimeId('cursor')])

const SCHEMA_FIXTURE = {
  type: 'object',
  properties: {
    verbose: { type: 'boolean', description: 'Print every step as it runs.', default: false },
    retries: { type: 'number', description: 'How many times to retry a failed check.', default: 2 },
    level: { type: 'string', enum: ['low', 'medium', 'high'], description: 'How thorough a pass this runs.' },
    signature: { type: 'string', title: 'Signature', description: 'Opens each comment. Blank adds none.', default: '**{role}** · via HarnessDesk' },
  },
  required: ['level'],
} as const

/** One paired phone and one waiting, with a code on screen; names are placeholders (AGENTS.md rule 13). */
const PHONE_LINK_FIXTURE = {
  enabled: true, deskName: 'Studio', deskId: 'desk-preview', port: 4455, relay: 'connected',
  devices: [
    { id: 'd1', name: 'Jane Doe’s phone', tiers: ['read', 'run', 'answer'], createdAt: 1, lastSeenAt: 3, route: 'account', alerts: phoneAlertsOf(null) },
    { id: 'd3', name: 'Jane Doe’s iPad', tiers: ['read'], createdAt: 1, lastSeenAt: 3, route: 'nearby', alerts: phoneAlertsOf('not-linked') },
  ],
  pending: [{ id: 'p1', name: 'Jane Doe’s tablet', deviceId: 'd2', requestedAt: 2 }],
  usedCodes: [],
  replacedCodes: [],
  refusals: [],
  refusalsMore: 0,
} as const satisfies PhoneLinkState
const PHONE_PAIRING_FIXTURE = { id: 'code-preview', url: 'harnessdesk://pair?c=preview-frame', expiresAt: Date.now() + 600_000, addresses: [], away: true } as const satisfies PhonePairing
/** A clock read eleven minutes after the code was shown: the row says the code expired, as a fact. */
const PHONE_CLOCK_EXPIRED: PairingClock = { now: () => PHONE_PAIRING_FIXTURE.expiresAt + 60_000, every: () => () => {}, after: () => () => {} }
/** The same page once the waiting tablet has used the code: the code goes, and the row says why. */
const PHONE_LINK_CODE_USED = { ...PHONE_LINK_FIXTURE, usedCodes: [PHONE_PAIRING_FIXTURE.id] } as const satisfies PhoneLinkState

/** The apps switch off and on, with phones paired: each phone's Use apps switch sits at the same height in both. */
/** The switch that lets a paired phone start a saved Flow: off as a new desk has it, and on with part of the day used. */
const PHONE_STARTS_OFF: PhoneStartsView = { version: 1, revision: 0, mayStart: false, dailyStarts: 10, day: '2026-12-23', started: 0, remaining: 10 }
const PHONE_STARTS_ON: PhoneStartsView = { version: 1, revision: 1, mayStart: true, dailyStarts: 10, day: '2026-12-23', started: 3, remaining: 7 }
const PHONE_APPS_OFF: ScreenState = { enabled: false, available: false, reason: 'off', permissions: { screenRecording: true, accessibility: true }, session: null }
const PHONE_APPS_ON: ScreenState = { enabled: true, available: true, permissions: { screenRecording: true, accessibility: true }, session: null }
/** A computer that cannot share its apps (Windows, Linux, macOS before 14): the reason, and nothing to turn on. */
const PHONE_APPS_UNSUPPORTED: ScreenState = { enabled: false, available: false, reason: 'macos', permissions: { screenRecording: false, accessibility: false }, session: null }
const PHONE_APPS_ACTIONS = { onEnable: () => {}, onAllowPermission: () => {}, onUseApps: () => {}, onStop: () => {} }
const PHONE_LINK_PAIRED = { ...PHONE_LINK_FIXTURE, pending: [] } as const satisfies PhoneLinkState

/** A browser's link on screen, with one browser already paired: the link's own row, and the Browsers list under Phones. */
const PHONE_LINK_BROWSER = {
  ...PHONE_LINK_PAIRED,
  devices: [...PHONE_LINK_PAIRED.devices, { id: 'b1', kind: 'browser', name: 'Jane Doe’s browser', tiers: ['read'], createdAt: 1, lastSeenAt: 3, route: 'account' }],
} as const satisfies PhoneLinkState
const PHONE_BROWSER_LINK = { id: 'link-preview', kind: 'browser', url: 'harnessdesk://pair?c=preview-browser-link', expiresAt: Date.now() + 600_000, addresses: [], away: true } as const satisfies PhonePairing

/** A phone that was turned away with no one paired: the notice, with a placeholder name. */
const PHONE_LINK_REFUSED = {
  ...PHONE_LINK_FIXTURE, devices: [], pending: [],
  refusals: [{ reason: 'not-paired', at: Date.now() - 120_000, name: 'Jane Doe’s phone' }],
} as const satisfies PhoneLinkState

const DIALOG_OPTIONS = ['off', 'new agent', 'update ceiling', 'install plugin', 'assistant install', 'MCP detail', 'plugins'] as const
type DialogOption = (typeof DIALOG_OPTIONS)[number]

/**
 * The settings-and-agents batch: sections that read the store on their own
 * (Archive, Extensions, Ceilings) sit as plain frames; the sheets and dialogs
 * among them (a new Agent, a ceiling update, installing a plugin, a server's
 * own detail) are off by default and chosen from one dial, the same pattern
 * the worktree dialogs above already use — a dialog covers the page, so two
 * of them can never both be open here. Plugins joins the dial for a
 * different reason: its own two tabs always read "Installed · N" and
 * "Capabilities · N", and Playwright's default substring name match reads
 * "All" inside "Installed" — open by default, it collided with the one
 * "All" tab findings.spec.ts reaches for on the Goal rail.
 */
export const SettingsFrames = () => {
  const [listsStore] = useState(capabilityListsStore)
  const [dialog, setDialog] = useState<DialogOption>('off')
  return (
    <>
      <div className="my-4 flex flex-wrap items-center gap-3">
        <Dial label="settings sheet" value={dialog} options={DIALOG_OPTIONS} onChange={setDialog} />
      </div>
      {/* Bare, position:fixed, and not inside a `Frame` (which carries its
          own `Boundary`) — without one here a throw would unmount every
          frame this page draws, not just this file's own. */}
      <Boundary>
        {dialog === 'new agent' && <AgentNew root={PREVIEW_ROOT} onCreated={() => setDialog('off')} onClose={() => setDialog('off')} />}
        {dialog === 'update ceiling' && <CeilingUpdate entry={LEGACY_PERMISSION_AGENT} onClose={() => setDialog('off')} />}
        {dialog === 'install plugin' && <InstallPlugin onClose={() => setDialog('off')} />}
        {dialog === 'assistant install' && <InstallPlugin suggested="@acme/word-count" reason={ASSISTANT_INSTALL} onClose={() => setDialog('off')} />}
        {dialog === 'MCP detail' && (
          <McpSheet
            entry={LIBRARY.entries.find(entry => entry.kind === 'mcp') as never}
            columns={LIBRARY_COLUMNS}
            hosts={{ mcp: new Set(LIBRARY.runtimes) }}
            cwd={PREVIEW_ROOT}
            home="/home/u"
            onFlow={() => {}}
            onChanged={() => {}}
            onClose={() => setDialog('off')}
          />
        )}
      </Boundary>
      {dialog === 'plugins' && (
        <Frame id="settings-plugins" title="Plugins">
          <div className="h-[560px]">
            <CurrentPagePreview page={{kind:'plugins',section:'installed',id:null}} />
          </div>
        </Frame>
      )}
      <Frame id="settings-phone" title="Settings › Phone">
        <div className="p-4">
          <PhoneSettings state={PHONE_LINK_FIXTURE} pairing={PHONE_PAIRING_FIXTURE} error={null} busy={false}
            onPair={() => {}} onRevoke={() => {}} />
        </div>
      </Frame>
      <Frame id="settings-phone-code-used" title="Settings › Phone — a used code">
        <div className="p-4">
          <PhoneSettings state={PHONE_LINK_CODE_USED} pairing={PHONE_PAIRING_FIXTURE} error={null} busy={false}
            onPair={() => {}} onRevoke={() => {}} />
        </div>
      </Frame>
      <Frame id="settings-phone-code-expired" title="Settings › Phone — an expired code">
        <div className="p-4">
          <PhoneSettings state={{ ...PHONE_LINK_FIXTURE, pending: [] }} pairing={PHONE_PAIRING_FIXTURE} error={null} busy={false}
            onPair={() => {}} onRevoke={() => {}} clock={PHONE_CLOCK_EXPIRED} />
        </div>
      </Frame>
      <Frame id="settings-phone-refused" title="Settings › Phone — a device was refused">
        <div className="p-4">
          <PhoneSettings state={PHONE_LINK_REFUSED} pairing={null} error={null} busy={false}
            onPair={() => {}} onRevoke={() => {}} />
        </div>
      </Frame>
      {([['off', PHONE_APPS_OFF], ['on', PHONE_APPS_ON], ['unsupported', PHONE_APPS_UNSUPPORTED]] as const).map(([state, screen]) => (
        <Frame key={state} id={`settings-phone-apps-${state}`} title={`Settings › Phone — this computer's apps, ${state}`}>
          <div className="p-4">
            <PhoneSettings state={PHONE_LINK_PAIRED} pairing={null} error={null} busy={false}
              onPair={() => {}} onRevoke={() => {}} screen={screen} screenActions={PHONE_APPS_ACTIONS} />
          </div>
        </Frame>
      ))}
      {([['off', PHONE_STARTS_OFF], ['on', PHONE_STARTS_ON]] as const).map(([state, starts]) => (
        <Frame key={state} id={`settings-phone-starts-${state}`} title={`Settings › Phone — start work from a phone, ${state}`}>
          <div className="p-4">
            <PhoneSettings state={PHONE_LINK_PAIRED} pairing={null} error={null} busy={false}
              onPair={() => {}} onRevoke={() => {}} starts={starts} onStarts={() => {}} />
          </div>
        </Frame>
      ))}
      <Frame id="settings-phone-sign-ins" title="Settings › Phone — sign agents in from a phone">
        <div className="p-4">
          <PhoneSettings state={PHONE_LINK_PAIRED} pairing={null} error={null} busy={false}
            onPair={() => {}} onRevoke={() => {}} onSignIns={() => {}} />
        </div>
      </Frame>
      <Frame id="settings-phone-browser" title="Settings › Phone — a browser link, and a paired browser">
        <div className="p-4">
          <PhoneSettings state={PHONE_LINK_BROWSER} pairing={PHONE_BROWSER_LINK} error={null} busy={false}
            onPair={() => {}} onRevoke={() => {}} />
        </div>
      </Frame>
      <Frame id="settings-archive" title="Settings › Archive">
        <div className="p-4">
          <ArchiveSection />
        </div>
      </Frame>
      <Frame id="settings-account-usage" title="Settings › Account › Usage">
        <div className="p-4" data-hd-density="comfortable">
          <UsageSection name="Preview" limits={{ hasCredits: true, balance: 5, windows: [
            { label: '5-hour', usedPercent: 10, windowMinutes: 300, resetsAt: Date.now() + 2 * 3_600_000 + 14 * 60_000 },
            { label: 'Weekly', usedPercent: 88, windowMinutes: 10080, resetsAt: Date.now() + 3 * 86_400_000 },
          ] }} />
        </div>
      </Frame>
      <Frame id="settings-extensions" title="Settings › Extensions">
        <div className="h-[560px]">
          <StoreProvider store={listsStore}><ExtensionsSection /></StoreProvider>
        </div>
      </Frame>
      <Frame id="settings-ceilings" title="Settings › Ceilings">
        <div className="h-[560px]">
          <CeilingsSection />
        </div>
      </Frame>
      <Frame id="setup-survey" title="Setup — the whole desk, surveyed">
        <div className="p-4">
          <SetupDesk onSignIn={() => {}} onOpenRuntimes={() => {}} />
        </div>
      </Frame>
      <Frame id="schema-form" title="Schema form — a plugin's own configuration">
        <div className="max-w-[420px] p-4">
          <SchemaForm schema={SCHEMA_FIXTURE} value={{ level: 'medium' }} onSubmit={() => {}} />
        </div>
      </Frame>
    </>
  )
}
