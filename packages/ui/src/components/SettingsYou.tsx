import { HarnessDeskNameSection } from './HarnessDeskAccount'
import { UpdatesSection } from './SettingsUpdates'
import { PageExplanation, PageOptions, ShortcutKeys } from '../design'
import { useInboxMessages } from './Notices'
import { useId, useMemo, useState, type ReactNode } from 'react'

import { useSnapshot, useStore } from '../state/context'
import { chordParts, SHORTCUTS, type Shortcut } from '../lib/shortcuts'
import { emptyNoticePolicy, NOTICE_KINDS, NOTICE_USES, surfaceFor, SURFACE_LABEL, type NoticeSurface } from '../lib/notice-policy'
import { unreadCount } from '../lib/inbox'
import { desktop, hasCommandKey } from '../lib/desktop'
import { SYSTEM_NOTIFICATION_KINDS, systemNotificationOn } from '../lib/system-notifications'
import { FONT_SIZES, installedFaces, TAB_SIZES } from '../editor'
import { formatAge } from '../lib/usage'
import { isTextSize, TEXT_SIZES, textSizeLabel } from '../lib/text-size'
import { AVATARS, isAvatarId, type AvatarId } from '../lib/avatars'
import { EditorSample, ThemeCards, useResolvedDark } from './AppearancePreview'
import {
  Button,
  DisclosureChevron,
  PictureChoices,
  AccentChoices,
  AppIcon,
  Dialog,
  InboxPanel,
  Note,
  RowValue,
  Row,
  RowButton,
  Rows,
  Section,
  SectionHead,
  NativeSelect,
  Switch,
  Text,
} from '../design'

/**
 * The pages about the person rather than the agents.
 *
 * They sit at the top of the nav because that is the order a new window is
 * read in: who am I, what does this look like, what does it say to me, how do
 * I drive it — and only then, what can it do.
 */

/** The system pattern owns the grid and its keyboard navigation. */
const FACE_CHOICES: readonly { readonly id: AvatarId | null; readonly label: string; readonly about: string }[] = [
  { id: null, label: 'Default', about: 'The HarnessDesk mark' },
  ...AVATARS,
]

/**
 * Every face you could wear, as one radio group.
 *
 * Tab lands on the face you wear,
 * and the arrow keys walk the grid — across, and down a row of eight — the
 * way a radio group has always moved, choosing as they go. Home and End are
 * left out on purpose: in a group that chooses as it moves, a stray Home
 * would be a silent reset. For the same reason an arrow with nowhere to go —
 * Left on the first face, Right on the last, Up on the top row, Down on the
 * bottom one — does nothing, and keeps the key from the page: on the first
 * tile, holding a face this build keeps with nothing checked, a Left that
 * chose would be that same silent reset. Otherwise Left and Right run on
 * across the rows, in reading order. A face's name is its label and its description the
 * hover, because captions under every picture would turn a
 * glance into a read.
 *
 * A face this build cannot draw — one a later build stored — checks no tile at
 * all. Default is not what you have, and checking it would make pressing it
 * look like nothing while erasing what is kept; with nothing checked, the
 * first tile holds the tab stop, whatever you choose is a visible choice, and
 * the note that says why is the group's description.
 */
const FacePicker = ({
  value,
  describedBy,
  onChange,
}: {
  /** Whatever the profile stores; anything but a shipped id or nothing checks no tile. */
  value: unknown
  /** The note that explains the group, while there is one. */
  describedBy?: string | undefined
  onChange: (next: AvatarId | null) => void
}) => {
  return <PictureChoices value={value} items={FACE_CHOICES} describedBy={describedBy} change={onChange} />
}

/**
 * Quit with agents still working: off, Quit stops them as it always has; on,
 * the window closes and HarnessDesk stays in the menu bar until they finish.
 * The shell reads the same preference (`keep-running.mjs`).
 */
export const KeepAgentsRunningRow = () => {
  const store = useStore()
  const snapshot = useSnapshot()
  return (
    <Rows>
      <Row
        title="Keep agents running after HarnessDesk quits"
        desc="When you quit while agents are working, the window closes and HarnessDesk stays in the menu bar until they finish, then quits. Nothing runs while your Mac sleeps."
        control={
          <Switch
            aria-label="Keep agents running after HarnessDesk quits"
            checked={snapshot.keepAgentsRunning}
            onCheckedChange={(next) => store.setKeepAgentsRunning(next)}
          />
        }
      />
    </Rows>
  )
}

/**
 * Where a runtime's credentials are. A sign-in is the runtime's own; a pasted
 * key goes into HarnessDesk's store, so the row says that too, and under what.
 */
const RuntimeSignInsRow = () => {
  const { credentialProtection } = useSnapshot()
  return (
    <Row
      title="Runtime sign-ins belong to the runtimes"
      desc={`Each sign-in stays with its own runtime. A key you paste is kept by HarnessDesk on this Mac, under ${credentialProtection}.`}
    />
  )
}

/**
 * This copy of HarnessDesk.
 *
 * The local data page remains separate from the HarnessDesk account. It
 * says where preferences, conversations and work records are — on this
 * Mac — and how to take them along. The backup and support rows are the settings window's,
 * passed in, so the page that owns the wire also owns the buttons.
 */
export const GeneralSection = ({ rows }: { rows: ReactNode }) => (
  <>
    <HarnessDeskNameSection />

    {desktop()?.platform === 'darwin' && <KeepAgentsRunningRow />}
    <UpdatesSection />

    {rows}

    <Section title="Your data">
    <Rows>
      <Row
        title="HarnessDesk’s data stays on this Mac"
        desc="HarnessDesk keeps its preferences, conversations and work records on this Mac. Runtimes connect to their own services."
        control={<RowValue>Local</RowValue>}
      />
      <RuntimeSignInsRow />
    </Rows>

    </Section>
  </>
)

/*
 * The accents, as the colours they are — read from styles/shadcn-themes.css,
 * whose `body[data-hd-accent=…]` blocks are the source. A swatch cannot read
 * them live: the token is switched on `body`, so a descendant sees only the
 * accent that is on. "Default" is the palette's own, drawn from the live
 * token when it is the one in use and from the palette's value otherwise.
 *
 * Each carries both faces, because the sheet does and because one of them is
 * unusable without it: Mono in the dark theme is #e5e5e5, and a swatch row
 * that showed its light value drew a near-black circle on a near-black page —
 * an option you could select and could not see. The other four are lighter in
 * the dark face for the same reason the sheet lifts them, so showing the
 * light value there was merely wrong rather than invisible.
 */
const ACCENTS = [
  { value: 'default', label: 'Default', colour: null, dark: null },
  { value: 'violet', label: 'Violet', colour: '#7c3aed', dark: '#8b5cf6' },
  { value: 'green', label: 'Green', colour: '#16a34a', dark: '#22c55e' },
  { value: 'rose', label: 'Rose', colour: '#e11d48', dark: '#f43f5e' },
  { value: 'orange', label: 'Orange', colour: '#ea580c', dark: '#f97316' },
  { value: 'mono', label: 'Mono', colour: '#171717', dark: '#e5e5e5' },
] as const

/* Each palette's own accent, in both faces — the answer the Default swatch
   shows while some other accent is the one that is on. Neutral's is #171717
   in the light face and #e5e5e5 in the dark, which is the same invisibility
   the Mono swatch had and for the same reason. */
const PALETTE_ACCENT: Readonly<Record<string, readonly [light: string, dark: string]>> = {
  harnessdesk: ['rgb(86, 118, 232)', 'rgb(86, 118, 232)'],
  editorial: ['#c96442', '#d97757'],
  shadcn: ['#171717', '#e5e5e5'],
}

/** The accent as a row of colours, one of them ringed. */
const AccentSwatches = () => {
  const store = useStore()
  const { accent, palette } = useSnapshot()
  const dark = useResolvedDark()
  return <AccentChoices value={accent} items={ACCENTS.map(entry => ({ value: entry.value, label: entry.label,
    swatch: (dark ? entry.dark : entry.colour) ?? (accent === 'default' ? 'var(--hd-accent)' : (PALETTE_ACCENT[palette]?.[dark ? 1 : 0] ?? 'var(--hd-accent)')),
  }))} change={value => store.setAccent(value)} />
}

/**
 * How the window looks — with the effect on the page, not in a sentence.
 *
 * The theme cards and the code sample come first because they are the
 * preview: every row under them changes something in them, so no row needs
 * a paragraph saying what it would do. The descriptions that are left are
 * the ones the second-line rule keeps — a consequence the label cannot carry.
 */
export const AppearanceSection = () => {
  const store = useStore()
  const snapshot = useSnapshot()
  const [choosingIcon, setChoosingIcon] = useState(false)
  const iconNoteId = useId()
  const unknownIcon = snapshot.appIcon != null && !isAvatarId(snapshot.appIcon)
  // Asked of the machine once: the answer cannot change while the page is
  // open, and `document.fonts.check` is a layout read.
  const faces = useMemo(() => installedFaces(), [])
  const current = snapshot.editorPrefs.fontFamily
  const faceOptions = [
    { value: '', label: 'Default' },
    ...faces.map((face) => ({ value: face.stack, label: face.name })),
    // A face chosen on another machine and missing on this one stays
    // selectable by name, rather than silently becoming "Default".
    ...(current.trim() !== '' && !faces.some((face) => face.stack === current)
      ? [{ value: current, label: current.split(',')[0]?.replace(/['"]/g, '').trim() ?? current }]
      : []),
  ]

  return (
    <>
      <Rows><Row title="App icon" face={<AppIcon avatar={snapshot.appIcon} size={32} />} control={<Button variant="outline" onClick={() => setChoosingIcon(true)}>Change…</Button>} /></Rows>
      {choosingIcon && <Dialog title="App icon" size="lg" onClose={() => setChoosingIcon(false)} footer={<>
        <Button onClick={() => setChoosingIcon(false)}>Done</Button>
        <Button variant="secondary" onClick={() => store.setAppIcon(null)}>Restore default</Button>
      </>}>
        <FacePicker value={snapshot.appIcon} describedBy={unknownIcon ? iconNoteId : undefined} onChange={icon => store.setAppIcon(icon)} />
        {unknownIcon && <Note id={iconNoteId}>This version cannot draw your saved app icon. It is kept until you choose one here.</Note>}
      </Dialog>}

      <SectionHead level="label" name="Theme" />
      <ThemeCards />
      <Rows>
        {/* The menu form every other Settings choice uses: a native select's
          * popup is drawn by the OS, outside the page, so it looked like it
          * never opened in a capture and behaved unlike its neighbours. */}
        <Row title="Typography" desc="System uses your device’s interface font throughout the app."
          control={<PageOptions choices={[{ id: 'typography', label: 'Typography theme', mode: 'menu', value: snapshot.typography,
            items: [{ value: 'default', label: 'Default' }, { value: 'system', label: 'System' }],
            change: next => store.setTypography(next === 'system' ? 'system' : 'default') }]} />} />
        <Row title="Text size" desc="Scales everything in the window. ⌘= and ⌘− step it; ⌘0 resets it."
          control={<PageOptions choices={[{ id: 'text-size', label: 'Text size', mode: 'menu', value: String(snapshot.textSize),
            items: TEXT_SIZES.map(size => ({ value: String(size), label: textSizeLabel(size) })),
            change: next => { const size = Number(next); if (isTextSize(size)) store.setTextSize(size) } }]} />} />
        <Row
          title="Accent"
          desc="Focus rings and primary action highlights."
          control={<AccentSwatches />}
        />
        <Row
          title="Surface"
          /* Earned: the label cannot say what the two shapes are. */
          desc="Cards box each group; Sheet lays groups flat with lines between."
          control={
            <PageOptions choices={[{id:"Surface",label:"Surface",mode:"menu",value:snapshot.surface,items:[
                { value: 'cards', label: 'Cards' },
                { value: 'sheet', label: 'Sheet' },
              ],change:next => store.setSurface((next as typeof snapshot.surface))}]}/>
          }
        />
        <Row
          title="Corners"
          control={
            <PageOptions choices={[{id:"Corners",label:"Corners",mode:"menu",value:snapshot.corners,items:[
                { value: 'square', label: 'Square' },
                { value: 'default', label: 'Default' },
                { value: 'round', label: 'Round' },
              ],change:next => store.setCorners((next as typeof snapshot.corners))}]}/>
          }
        />
        <Row
          title="Faces"
          /* Earned: the label cannot say which marks follow it. An account's
             ring and a thing's tile keep their own shape. */
          desc="Agents and people, wherever they appear. Accounts keep their ring."
          control={
            <PageOptions choices={[{id:"Faces",label:"Faces",mode:"menu",value:snapshot.faces,items:[
                { value: 'round', label: 'Round' },
                { value: 'square', label: 'Square' },
              ],change:next => store.setFaces((next as typeof snapshot.faces))}]}/>
          }
        />
      </Rows>

      <SectionHead level="label" name="Code" />
      <EditorSample />
      <Rows>
        <Row
          title="Font"
          desc={faces.length === 0 ? 'No coding fonts were found on this Mac.' : 'Only fonts installed on this Mac are listed.'}
          control={
            <PageOptions choices={[{ id: 'code-font', label: 'Code font', mode: 'menu', value: current,
              items: faceOptions, change: next => store.setEditorPrefs({ fontFamily: next }) }]} />
          }
        />
        <Row
          title="Size"
          control={
            <PageOptions choices={[{id:"Code text size",label:"Code text size",mode:"menu",value:String(snapshot.editorPrefs.fontSize),items:FONT_SIZES.map((size) => ({ value: String(size), label: `${size}` })),change:next => store.setEditorPrefs({ fontSize: Number(next) })}]}/>
          }
        />
        <Row
          title="Line numbers"
          control={
            <Switch
              aria-label="Line numbers"
              checked={snapshot.editorPrefs.lineNumbers}
              onCheckedChange={(lineNumbers) => store.setEditorPrefs({ lineNumbers })}
            />
          }
        />
        <Row
          title="Wrap long lines"
          control={
            <Switch
              aria-label="Wrap long lines"
              checked={snapshot.editorPrefs.wrap}
              onCheckedChange={(wrap) => store.setEditorPrefs({ wrap })}
            />
          }
        />
        <Row
          title="Indent"
          desc="Spaces per level."
          control={
            <PageOptions choices={[{id:"Indent width",label:"Indent width",mode:"menu",value:String(snapshot.editorPrefs.tabSize),items:TAB_SIZES.map((size) => ({ value: String(size), label: `${size}` })),change:next => store.setEditorPrefs({ tabSize: Number(next) })}]}/>
          }
        />
        <Row
          title="Minimap"
          control={
            <Switch
              aria-label="Minimap"
              checked={snapshot.editorPrefs.minimap}
              onCheckedChange={(minimap) => store.setEditorPrefs({ minimap })}
            />
          }
        />
      </Rows>

      <SectionHead level="label" name="Session list" />
      <Rows>
        <Row
          title="Density"
          control={
            <PageOptions choices={[{id:"Density",label:"Density",mode:"menu",value:snapshot.listPrefs.density,items:[
                { value: 'compact', label: 'Compact' },
                { value: 'comfortable', label: 'Comfortable' },
              ],change:next => store.setListPrefs({ density: (next as typeof snapshot.listPrefs.density), densityPicked: true })}]}/>
          }
        />
        <Row
          title="Sort by"
          control={
            <PageOptions choices={[{id:"Sort",label:"Sort",mode:"menu",value:snapshot.listPrefs.sort,items:[
                { value: 'recency', label: 'Recent' },
                { value: 'name', label: 'Name' },
              ],change:next => store.setListPrefs({ sort: (next as typeof snapshot.listPrefs.sort) })}]}/>
          }
        />
      </Rows>
    </>
  )
}

/**
 * What the app is allowed to interrupt you about.
 *
 * This page exists because a banner needed somewhere to be turned back on. A
 * message you can silence and never restore is worse than one that nags: the
 * app has quietly stopped telling you something and there is no way to find
 * out what. So every kind that can be silenced is listed here whether or not
 * it has ever been shown, in the same words the banner uses, with the switch
 * beside it and the way back always in the same place.
 *
 * Each kind's one control says *where* it is shown, with Off as the last
 * choice: a place is the question a person actually has ("why is this over my
 * conversation?"), and a switch could only answer half of it. The folded
 * guide maps purpose to place when an explanation is needed.
 *
 * What is not on this page is as deliberate as what is. A dropped connection
 * has no row, because it is the one thing the app must always be able to say —
 * it is put away for the moment and comes back the next time it is true. And
 * nothing here hides a *state*: silencing "out of quota" stops the banner, not
 * the meter, not the agent's row, and not what happens when a session is
 * started against a spent plan.
 */
export const NotificationsSection = () => {
  const store = useStore()
  const snapshot = useSnapshot()
  const [guideOpen, setGuideOpen] = useState(false)
  const [routingOpen, setRoutingOpen] = useState(false)
  const policy = snapshot.noticePolicy
  const now = Date.now()
  const silenced = NOTICE_KINDS.filter((entry) => policy.muted.includes(entry.kind))
  const inboxUnread = unreadCount(snapshot.inbox)
  const inboxMessages = useInboxMessages()

  return (
    <>
      <SectionHead level="label" name="On your Mac" />
      <Rows>
        <Row
          title="System notifications"
          desc="Through macOS, when the window is not in front."
          control={
            <Switch
              aria-label="System notifications"
              checked={snapshot.systemNotifications['enabled'] !== false}
              onCheckedChange={(next) => store.setSystemNotification('enabled', next)}
            />
          }
        />
        {snapshot.systemNotifications['enabled'] !== false &&
          SYSTEM_NOTIFICATION_KINDS.map((entry) => (
            <Row
              key={entry.kind}
              title={entry.title}
              desc={entry.detail}
              control={
                <Switch
                  aria-label={`Notify for ${entry.title}`}
                  checked={systemNotificationOn(snapshot.systemNotifications, entry.kind)}
                  onCheckedChange={(next) => store.setSystemNotification(entry.kind, next)}
                />
              }
            />
          ))}
      </Rows>

<Rows><Row title="Muted messages" desc={silenced.length === 0 ? 'None muted' : `${silenced.length} muted`} control={silenced.length > 0 ? (
            <Button
              variant="outline"
              onClick={() => {
                for (const entry of silenced) store.setNoticeSurface(entry.kind, surfaceFor(emptyNoticePolicy(), entry.kind))
              }}
            >
              Turn all back on
            </Button>
          ) : undefined}/></Rows>

      {/* The guide stays available without putting seven explanatory rows
          between the person and the notification controls. */}
      <Rows>
        <RowButton title="How messages reach you" chevron={false} aria-expanded={guideOpen}
          control={<DisclosureChevron open={guideOpen} placement="trailing" />}
          onClick={() => setGuideOpen(open => !open)} />
        {guideOpen && <>
          <Row title="Something stops a turn" desc="Shown on the composer of the conversation it stops, and nowhere else." />
          <Row title="Something to do later" desc="Waits at the foot of the sidebar, one at a time, until you act or dismiss it." />
          <Row title="About one conversation" desc="A quiet line in that conversation, with no toast or Inbox entry." />
          <Row title="Worth keeping" desc="Goes to the inbox in your seat menu and stays until you clear it." />
          <Row title="An Agent writes to you" desc="Kept in the inbox, or on its own conversation when it is waiting on your decision." />
          <Row title="The result of what you did" desc="A toast in the corner. Success leaves on its own; failure leaves after about a minute, or when closed, and stays in the Inbox. Always on." />
          <Row title="The connection drops" desc="Shown in the strip above the composer, or under a pane's bar, until it is back. Always on." />
        </>}
      </Rows>

      <Rows><RowButton title="Message routing" chevron={false} aria-expanded={routingOpen}
        control={<DisclosureChevron open={routingOpen} placement="trailing" />}
        onClick={() => setRoutingOpen(open => !open)} /></Rows>
      {routingOpen && <>
      {NOTICE_USES.map((use) => {
        const kinds = NOTICE_KINDS.filter((entry) => entry.use === use.use)
        if (kinds.length === 0) return null
        return (
          <section key={use.use}>
            <SectionHead level="label" name={use.title} />
            <Rows>
              {kinds.map((entry) => {
                const record = policy.records[entry.kind]
                const surface = surfaceFor(policy, entry.kind)
                return (
                  <Row
                    key={entry.kind}
                    title={entry.title}
                    desc={
                      <>
                        {entry.detail}
                        {/* The count is why the row is worth reading twice: it
                            is the evidence for turning something off, and
                            afterwards the only record that it ever spoke. */}
                        {record ? (
                          <>
                            {' '}
                            <Text role="meta">
                              Put away {record.count === 1 ? 'once' : `${record.count} times`}
                              {record.at > 0 ? `, last ${formatAge(record.at, now)}` : ''}.
                            </Text>
                          </>
                        ) : null}
                      </>
                    }
                    control={
                      <NativeSelect
                        aria-label={`Where "${entry.title}" is shown`}
                        value={surface ?? 'off'}
                        onChange={(event) =>
                          store.setNoticeSurface(entry.kind, event.target.value === 'off' ? null : (event.target.value as NoticeSurface))
                        }
                      >
                        {entry.surfaces.map((option) => (
                          <option key={option} value={option}>
                            {entry.labels?.[option] ?? SURFACE_LABEL[option]}
                          </option>
                        ))}
                        <option value="off">Off</option>
                      </NativeSelect>
                    }
                  />
                )
              })}
            </Rows>
          </section>
        )
      })}
      </>}

      {snapshot.features?.mobile && !snapshot.features.problem && <>
        <SectionHead level="label" name="On your phone" />
        <Rows>
          <Row
            title="Finished chats"
            desc="When a chat you wrote to from your phone answers."
            control={
              <Switch
                aria-label="Alert your phone when a chat answers"
                checked={snapshot.systemNotifications['phoneChats'] !== false}
                onCheckedChange={(next) => store.setSystemNotification('phoneChats', next)}
              />
            }
          />
        </Rows>
      </>}

      <SectionHead level="label"
        name="Inbox"
        action={
          snapshot.inbox.length > 0 ? (
            <Button variant="outline" size="sm" onClick={() => store.clearInbox()}>
              Clear
            </Button>
          ) : undefined
        }
      />
      {/* How much is kept, and the same bell that sits beside the seat. */}
      <Rows>
        <Row
          title="Kept messages"
          desc={
            snapshot.inbox.length === 0
              ? 'Nothing kept.'
              : `${snapshot.inbox.length} kept${inboxUnread > 0 ? `, ${inboxUnread} unread` : ''}.`
          }
          control={
            <InboxPanel
              side="bottom"
              messages={inboxMessages}
              onOpen={(id) => store.markInboxRead(id)}
              onMarkAllRead={() => store.markInboxRead(null)}
              onClear={() => store.clearInbox()}
            />
          }
        />
      </Rows>


    </>
  )
}

/**
 * Read off the table rather than repeated here.
 *
 * The page promises "every key the window answers to", and a hard-coded list
 * quietly breaks that promise the first time a shortcut is filed under a new
 * group: the chord works, and the only place that documents it does not
 * mention it. Insertion order keeps the grouping the table already implies,
 * except that Finding things comes first.
 */
const GROUPS: readonly Shortcut['group'][] = [...new Set(SHORTCUTS.map((s) => s.group))]
  // Finding things leads: ⌘K reaches every other action, and filed last it
  // sat below the fold, where a reader took the page to say it did not exist
  // (blind test round 6, G15).
  .sort((a, b) => Number(b === 'Finding things') - Number(a === 'Finding things'))

const ChordRow = ({ shortcut }: { shortcut: Shortcut }) => (
  <Row
    title={shortcut.label}
    control={
      <ShortcutKeys keys={chordParts(shortcut)}/>
    }
  />
)

/**
 * Rows that come in a run of consecutive keys — the four focus tiles, the nine
 * conversation jumps — print as one row, "Focus tile 1 – 4", with the
 * modifiers and the range read from the table rather than written here.
 */
const RUNS: readonly { readonly pattern: RegExp; readonly title: string }[] = [
  { pattern: /^tile-\d+$/, title: 'Focus tile' },
  { pattern: /^conversation-\d+$/, title: 'Go to conversation' },
]

const shortcutRun = (group: Shortcut['group'], run: (typeof RUNS)[number]) => {
  const members = SHORTCUTS.filter(shortcut => shortcut.group === group && run.pattern.test(shortcut.action))
  const first = members[0]
  const last = members.at(-1)
  if (!first || !last || members.length < 2) return null
  const modifiers = chordParts(first).slice(0, -1)
  // Different modifiers or nonconsecutive keys remain individual chords.
  const consecutive = members.every((member, index) =>
    chordParts(member).slice(0, -1).join('') === modifiers.join('') && Number(member.key) === Number(first.key) + index)
  if (!consecutive) return null
  return { title: run.title, members, modifiers, range: `${chordParts(first).at(-1)} – ${chordParts(last).at(-1)}` }
}

/**
 * Every key the window answers to, read from the same table the handler
 * dispatches from — so a chord printed here is a chord that works.
 */
export const ShortcutsSection = () => (
  <>
    {GROUPS.map((group) => {
      const runs = RUNS.map((run) => shortcutRun(group, run))
      const rows = SHORTCUTS.filter(shortcut => shortcut.group === group
        && !runs.some(run => run && run.members.includes(shortcut) && shortcut !== run.members[0]))
      if (rows.length === 0) return null
      return (
        <div key={group}>
          <SectionHead level="label" name={group} />
          <Rows>
            {rows.map((shortcut) => {
              const run = runs.find(one => one?.members[0] === shortcut)
              return run ? (
                <Row key={shortcut.action} title={`${run.title} ${run.range}`} control={
                  <ShortcutKeys keys={[...run.modifiers, run.range]}/>
                } />
              ) : <ChordRow key={shortcut.action} shortcut={shortcut} />
            })}
          </Rows>
        </div>
      )
    })}

    <SectionHead level="label" name="In the composer" />
    <Rows>
      <Row title="Send" control={<ShortcutKeys keys={['↵']} />} />
      <Row title="New line" control={<ShortcutKeys keys={['⇧','↵']}/>} />
      <Row title="Commands" control={<ShortcutKeys keys={['/']} />} />
      <Row title="Mention a file" control={<ShortcutKeys keys={['@']} />} />
    </Rows>

    <SectionHead level="label" name="In the terminal" />
    <Rows>
      <Row title="Find in terminal" control={<ShortcutKeys keys={hasCommandKey() ? ['⌘','F'] : ['Ctrl','⇧','F']}/>} />
    </Rows>

    {/* A row's menu holds what its hover buttons do, so the key that opens it is listed (#2397). */}
    <SectionHead level="label" name="In the sidebar" />
    <Rows>
      <Row title="Open the focused row's menu" control={<ShortcutKeys keys={['⌘','.']}/>} />
      <Row title="Open the focused row's menu, on a PC keyboard" control={<ShortcutKeys keys={['⇧','F10']}/>} />
    </Rows>
  </>
)
