import { useMount } from '../panels/mount'
import {
  DisclosureChevron,
  Bars,
  Button,
  Card,
  ChartCard,
  ChartFrame,
  ChartHead,
  ChartTitle,
  ToolSection,
  ToolProse,
  CardViewport,
  CodeText,
  KeyValue,
  KeyValueRow,
  PatchHeader,
  PopoverGroupLabel,
  Progress,
  Section,
  SectionBody,
  Separator,
  Sparkline,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Text,
  TextMark,
} from '../design'
import { createContext, Fragment, Suspense, useContext, useEffect, useMemo, useRef, useState, type ReactNode, type ComponentProps } from 'react'

import { pluginIdOfOwner, type CapabilityContribution, type PhoneCardAsk, type SessionKey, type UiBlock, type UiPanelData, type UiTreeNode } from '@harnessdesk/protocol'

import { commandScope, contributionsHere } from '../lib/contributions'
import { isPanelData } from '../lib/plugin-panels'
import type { AppSnapshot } from '../state/store'
import { useSnapshot, useStore } from '../state/context'
import { useTheme } from '../state/theme'
import { CodeView, editorLook, DiffView } from '../editor'
import { CommandQuestion } from '../components/CommandQuestion'
import { Markdown } from '../components/Markdown'
import { BulletIcon, ChevronIcon, TodoDoneIcon, TodoPendingIcon } from '../components/Icons'
import { publishComponent, type SlotProps } from './registry'
import { ImageBlock, PanelOwner, VideoBlock } from './ArtifactBlocks'
import styles from './PanelBlocks.module.css'

/**
 * `hd.panel` — the component plugins reference for a data-driven panel.
 *
 * It renders `UiPanelData` from the contribution and nothing else: no plugin
 * code runs here, and an action button dispatches a plugin *command* over the
 * wire, which executes in the plugin host under the plugin's permissions. The
 * renderer stays untrusted-code-free by construction, not by review.
 *
 * That property is what shapes every block below. `code` is a real CodeMirror
 * view and `diff` is the same view a turn's patch is drawn with — but a
 * plugin supplies only text, a language and a list of line numbers. It cannot
 * reach the editor, register an extension, or hand over a component. Where a
 * block needs to do something, it does it by naming a command, exactly as a
 * button does; there is no second mechanism, because a second mechanism is
 * where the code would eventually get in.
 *
 * The editor is lazy for the same reason `FilePane` loads it lazily: a panel
 * with a `code` block is uncommon, and CodeMirror is a 355 kB chunk that
 * should not be in the paint of a window that usually opens on a
 * conversation.
 */

/** Tracks changes to a control while the host's question is open. The host decides whether to ask. */
const commandVersion = (snapshot: AppSnapshot, owner: string | null, name: string): string => {
  const command = contributionsHere(snapshot.contributions, commandScope(snapshot.activeSessionKey))
    .find(entry => entry.kind === 'command' && String(entry.owner) === owner && entry.name === name)
  const plugin = snapshot.plugins.find(entry => String(entry.instanceId) === owner)
  const action = command?.kind === 'command' ? plugin?.actions?.find(action => action.id === command.action) : undefined
  return JSON.stringify([command, plugin?.identity.name, action])
}

interface Asking {
  readonly ask: PhoneCardAsk
  readonly owner: string | null
  readonly command: string
  readonly argument: string
  readonly label: string
  readonly at: SessionKey | null
  readonly version: string
}

const useCommandPress = (offered: (command: string, argument: string) => boolean): {
  readonly press: (command: string, argument: string, label: string) => void
  readonly question: ReactNode
} => {
  const store = useStore()
  const owner = useContext(PanelOwner)
  const snapshot = useSnapshot()
  const [asking, setAsking] = useState<Asking | null>(null)
  const latest = useRef({ offered, owner, request: 0 })
  latest.current.offered = offered
  latest.current.owner = owner
  useEffect(() => () => { latest.current.request++ }, [])
  const current = (held: Asking, state = store.getSnapshot()): boolean =>
    !state.commandWithdrawals.has(held.ask.ask) && held.at === state.activeSessionKey && latest.current.owner === held.owner
    && latest.current.offered(held.command, held.argument)
    && held.version === commandVersion(state, owner, held.command)

  const stale = asking !== null && !current(asking, snapshot)
  useEffect(() => { if (stale) setAsking(null) }, [stale])

  const press = (command: string, argument: string, label: string): void => {
    const request = ++latest.current.request
    const before = store.getSnapshot()
    const version = commandVersion(before, owner, command)
    void store.runCommand(command, argument, owner ?? undefined, ask => {
      const held = { ask, owner, command, argument, label, at: before.activeSessionKey, version }
      if (latest.current.request === request && current(held)) setAsking(held)
    })
  }
  const question = asking && !stale ? (
    <CommandQuestion ask={asking.ask} label={asking.label} panel answer={yes => {
      setAsking(null)
      if (current(asking)) void store.answerCommand(asking.ask.ask, yes)
    }} />
  ) : null
  return { press, question }
}

/**
 * An actions block's button: a command runs in the plugin host, a job is
 * started by the desk as the person's, for the panel's own plugin. A job
 * button outside a plugin's panel has no plugin to start it for, and does
 * nothing.
 */
const ActionsBlock = ({ block }: { block: Extract<UiBlock, { type: 'actions' }> }) => {
  const store = useStore()
  const owner = useContext(PanelOwner)
  const { press, question } = useCommandPress((command, argument) =>
    block.actions.some((action) => 'command' in action && action.command === command && (action.argument ?? '') === argument))
  return (
    <RowEdge><div className={styles.actions}>
      {block.actions.map((action, index) => (
        <Button
          key={index}
          type="button"
          variant="ghost" size="sm"
          onClick={() => {
            if ('command' in action) press(action.command, action.argument ?? '', action.label)
            else if (owner) void store.startJob(owner, action.job, action.input)
          }}
        >
          {action.label}
        </Button>
      ))}
      {question}
    </div></RowEdge>
  )
}

// --------------------------------------------------------------------- code

const FlatBlock = ({ children, ...props }: ComponentProps<typeof Card>) => {
  const inTool = useInTool()
  return inTool ? <RowEdge>{children}</RowEdge> : <Card {...props}>{children}</Card>
}

/** In a rail card a block with no edge of its own stands on the card's row edge, as the card's rows do. */
/** Set where blocks stand in a card of Details, which is a tool surface without being a dock. */
const ToolSurface = createContext(false)
const useInTool = (): boolean => {
  const card = useContext(ToolSurface)
  return useMount()?.area === 'right' || card
}

const RowEdge = ({ children }: { children: ReactNode }) => useInTool() ? <SectionBody spacing="inline" className="min-w-0">{children}</SectionBody> : <>{children}</>

/** A finite number, or null for anything a plugin sent that is not one. */
const finite = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null)

const ProgressBlock = ({ block }: { block: Extract<UiBlock, { type: 'progress' }> }) => {
  const fraction = finite(block.fraction)
  const share = fraction === null ? null : Math.min(1, Math.max(0, fraction))
  return (
    <div>
      <Text as="div" role="navigation" truncate>{block.label}</Text>
      <Progress
        value={share === null ? null : share * 100}
        size="sm"
        aria-label={block.label}
        {...(typeof block.value === 'string' && block.value ? { label: block.value } : {})}
      />
    </div>
  )
}

/**
 * One series, drawn by the design system's own marks: a line by `Sparkline`,
 * bars by `Bars`. Data geometry in the series tint, never a picture a plugin
 * supplies; a point that is not a number is left out.
 */
const ChartBlock = ({ block }: { block: Extract<UiBlock, { type: 'chart' }> }) => {
  const points = (Array.isArray(block.points) ? block.points : []).flatMap((point) => {
    const value = finite((point as { value?: unknown } | null)?.value)
    return value === null ? [] : [{ value, label: typeof point.label === 'string' ? point.label : undefined }]
  })
  const values = points.map((point) => point.value)
  const said = values.length === 0 ? 'no points'
    : `${values.length} ${values.length === 1 ? 'point' : 'points'}, from ${values[0]} to ${values[values.length - 1]}`
  const labels = points.every((point) => point.label !== undefined) ? points.map((point) => point.label as string) : undefined
  return (
    <ChartFrame surface="plain">
      <ChartCard>
        <ChartHead>
          <ChartTitle>{block.label}</ChartTitle>
          {typeof block.value === 'string' && block.value && <Text role="value" numeric>{block.value}</Text>}
        </ChartHead>
      </ChartCard>
      <ChartCard>
        {block.kind === 'bar'
          ? <Bars values={values} {...(labels ? { labels } : {})} height={64} role="img" aria-label={`${block.label}: ${said}`} />
          : <Sparkline values={values} height={48} aria-label={`${block.label}: ${said}`} />}
      </ChartCard>
    </ChartFrame>
  )
}

interface CodeDraft {
  readonly text: string | undefined
  readonly change: (text: string) => void
}

const CodeBlock = ({ block, heldDraft }: { block: Extract<UiBlock, { type: 'code' }>; heldDraft?: CodeDraft }) => {
  const theme = useTheme()
  const { editorPrefs } = useSnapshot()
  const appearance = useMemo(() => editorLook(editorPrefs), [editorPrefs])
  // What a save carries is the person's own text; the block has to go on offering the save itself.
  const { press, question } = useCommandPress((command) => block.editable === true && block.onSave?.command === command)
  const [localDraft, setLocalDraft] = useState<string>()
  const draft = heldDraft ? heldDraft.text : localDraft

  // A block that says it is editable but names nothing to run on save would
  // take a person's typing and drop it. Reading the intent as read-only is
  // the honest failure: nothing is lost, and the block still shows its text.
  const editable = block.editable === true && block.onSave !== undefined
  const text = draft ?? block.text
  const maxLines = Math.max(4, Math.trunc(block.maxLines ?? 24))

  return (
    <FlatBlock variant="flush" radius="sm" className={styles.code}>
      {(block.path || editable) && (
        <PatchHeader level="block">
          {block.path && <CodeText size="inherit" className="min-w-0 truncate">{block.path}</CodeText>}
          {editable && draft !== undefined && draft !== block.text && (
            <Text role="meta" ink="secondary" className={styles.codeDirty}>Unsaved — ⌘S</Text>
          )}
        </PatchHeader>
      )}
      <CardViewport size="lines" maxHeight={Math.round(maxLines * appearance.fontSize * appearance.lineHeight)}>
        {/* The text itself while the editor's chunk is in flight, so the
            panel shows the code rather than a blank. */}
        <Suspense fallback={<CodeText as="pre" block>{text}</CodeText>}>
          <CodeView
            value={text}
            path={block.path ?? null}
            language={block.language ?? null}
            readOnly={!editable}
            dark={theme === 'dark'}
            look={appearance}
            lineNumbers={editorPrefs.lineNumbers}
            wrap={editorPrefs.wrap}
            minimap={editorPrefs.minimap}
            tabSize={editorPrefs.tabSize}
            {...(block.decorations ? { decorations: block.decorations } : {})}
            {...(editable
              ? {
                  onChange: heldDraft?.change ?? setLocalDraft,
                  onSave: () => {
                    const onSave = block.onSave
                    if (!onSave) return
                    // The whole text is the argument: a command contribution
                    // takes one string, and a patch would need the plugin to
                    // know what it had already been sent.
                    press(onSave.command, text, 'Save')
                  },
                }
              : {})}
            ariaLabel={block.path ?? 'Code'}
          />
        </Suspense>
      </CardViewport>
      {question}
    </FlatBlock>
  )
}

// ----------------------------------------------------------------- document

const DocumentSection = ({
  heading,
  text,
  collapsed,
}: {
  heading: string
  text: string
  collapsed?: boolean
}) => {
  const [open, setOpen] = useState(collapsed !== true)
  return (
    <section>
<Button
        type="button"
        variant="row" size="row" className={styles.documentHeading}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <DisclosureChevron open={open} size="sm" className={styles.documentChevron} />
        {heading}
      </Button>
      {open && (
        <Text as="div" role="navigation" className={styles.documentBody}>
          <Markdown text={text} />
        </Text>
      )}
    </section>
  )
}

// --------------------------------------------------------------------- tree

/** A node's label, and its hint at the row's end with a gap before it only when there is one. */
const TreeText = ({ node }: { node: UiTreeNode }) => (
  <span className={styles.treeText}>
    <Text role="navigation" truncate className={styles.treeLabel}>{node.label}</Text>
    {node.hint && <Text role="meta" className={styles.treeHint}>{node.hint}</Text>}
  </span>
)

const TreeNode = ({ node }: { node: UiTreeNode }) => {
  const { press, question } = useCommandPress((command, argument) => node.action?.command === command && (node.action.argument ?? '') === argument)
  const children = node.children ?? []
  const [open, setOpen] = useState(node.expanded === true)
  const hasChildren = children.length > 0
  const actionable = node.action !== undefined

  return (
    <li>
      <div className={styles.treeRow}>
        {hasChildren ? (
<Button
            type="button"
            variant="ghost" size="icon-sm" className={styles.treeTwisty}
            aria-expanded={open}
            aria-label={open ? `Collapse ${node.label}` : `Expand ${node.label}`}
            // A node that both folds and acts has two controls in one row, so
            // the twisty must not also fire the action underneath it.
            onClick={(event) => {
              event.stopPropagation()
              setOpen((value) => !value)
            }}
          >
            <DisclosureChevron open={open} size="sm" />
          </Button>
        ) : (
          <span className={styles.treeSpacer} aria-hidden="true" />
        )}
        {actionable ? (
          <Button type="button" variant="row" size="row" className={styles.treeRow} onClick={() => { if (node.action) press(node.action.command, node.action.argument ?? '', node.label) }}>
            <TreeText node={node} />
          </Button>
        ) : (
          <TreeText node={node} />
        )}
      </div>
      {question}
      {hasChildren && open && (
        <ul className={styles.treeChildren}>
          {children.map((child, index) => (
            <TreeNode key={index} node={child} />
          ))}
        </ul>
      )}
    </li>
  )
}

// -------------------------------------------------------------------- block

export const Block = ({ block, draft }: { block: UiBlock; draft?: CodeDraft }) => {
  const inTool = useInTool()
  switch (block.type) {
    case 'markdown':
      if (inTool) return <ToolProse><Markdown text={block.text} /></ToolProse>
      return (
        <Text as="div" role="navigation">
          <Markdown text={block.text} />
        </Text>
      )
    case 'keyValue':
      return (
        <KeyValue variant="panel" inset={inTool ? 'row' : undefined} className={styles.keyValue}>
          {block.entries.map((entry, index) => (
            <KeyValueRow key={index} variant="panel" label={entry.label}>{entry.value}</KeyValueRow>
          ))}
        </KeyValue>
      )
    case 'list':
      return (
        <RowEdge><ul className={styles.list}>
          {block.items.map((item, index) => (
            <li key={index} className={styles.listItem}>
              <TextMark>
                {item.done === true ? (
                  <TodoDoneIcon size={12} />
                ) : item.done === false ? (
                  <TodoPendingIcon size={12} />
                ) : (
                  <BulletIcon size={16} />
                )}
              </TextMark>
              <Text role="navigation" done={item.done === true} className={styles.listLabel}>
                {item.label}
                {item.hint && <Text role="meta" className="ml-1.5">{item.hint}</Text>}
              </Text>
            </li>
          ))}
        </ul></RowEdge>
      )
    case 'actions':
      return <ActionsBlock block={block} />
    case 'code':
      return <CodeBlock block={block} heldDraft={draft} />
    case 'document':
      return (
        <RowEdge><div className={styles.document}>
          {block.title && <Text as="div" role="row" className="mb-1">{block.title}</Text>}
          {block.sections.map((section, index) => (
            <div key={index}>
              {index > 0 && <Separator />}
              <DocumentSection
                heading={section.heading}
                text={section.text}
                {...(section.collapsed !== undefined ? { collapsed: section.collapsed } : {})}
              />
            </div>
          ))}
        </div></RowEdge>
      )
    case 'table':
      return (
        // Wide tables scroll inside the panel; the panel itself never grows a
        // horizontal scrollbar, because the sidebar it sits in cannot.
        <RowEdge><Table variant="panel" density="compact" containerClassName={styles.tableScroll}>
            {block.caption && <TableCaption variant="panel">{block.caption}</TableCaption>}
            <TableHeader>
              <TableRow variant="panel">
                {block.columns.map((column) => (
                  <TableHead
                    key={column.key}
                    scope="col"
                    variant="panel"
                    align={column.align === 'end' ? 'end' : 'start'}
                  >
                    {column.label}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {block.rows.map((row, index) => (
                <TableRow key={index} variant="panel">
                  {block.columns.map((column) => {
                    const cell = row[column.key]
                    const text = typeof cell === 'string' ? cell
                      : typeof cell === 'number' || typeof cell === 'boolean' || typeof cell === 'bigint' ? String(cell) : ''
                    return <TableCell
                      key={column.key}
                      variant="panel"
                      align={column.align === 'end' ? 'end' : 'start'}
                    >
                      {/* Keyed, not positional: a missing or unsupported cell gets the empty reading, never the next column's. */}
                      {text.trim() ? text : <Text role="meta">—</Text>}
                    </TableCell>
                  })}
                </TableRow>
              ))}
            </TableBody>
        </Table></RowEdge>
      )
    case 'tree':
      return (
        <RowEdge><ul className={styles.tree}>
          {block.nodes.map((node, index) => (
            <TreeNode key={index} node={node} />
          ))}
        </ul></RowEdge>
      )
    case 'diff':
      return (
        <FlatBlock variant="flush" radius="sm" className={styles.diff}>
          {block.path && <PatchHeader level="block"><CodeText size="inherit" className="min-w-0 truncate">{block.path}</CodeText></PatchHeader>}
          <DiffView diff={block.patch} {...(block.wholeFile ? { wholeFile: true } : {})} />
        </FlatBlock>
      )
    case 'image':
      return <RowEdge><ImageBlock block={block} /></RowEdge>
    case 'video':
      return <RowEdge><VideoBlock block={block} /></RowEdge>
    case 'progress':
      return <RowEdge><ProgressBlock block={block} /></RowEdge>
    case 'chart':
      return <RowEdge><ChartBlock block={block} /></RowEdge>
    default:
      return null
  }
}

/**
 * The chrome around a panel in a fixed slot. Its title folds it away, and
 * the sidebar allots a shared scroll area to all its inline panels.
 *
 * `id` is what the fold is remembered under, so it must be stable across the
 * panel's own updates: a plugin re-registers its panel to change the data,
 * and a fold keyed on the contribution id would spring open every time the
 * agent ticked a task off.
 */
export const PanelSection = ({
  id,
  title,
  variant = 'panel',
  sidebarPanelOpen,
  legacyId,
  hasUnsavedEdit = false,
  children,
}: {
  id: string
  title: string | undefined
  variant?: 'panel' | 'plain'
  sidebarPanelOpen?: boolean
  legacyId?: string
  hasUnsavedEdit?: boolean
  children: ReactNode
}) => {
  const inTool = useInTool()
  const store = useStore()
  const [bodyFocused, setBodyFocused] = useState(false)
  const { panelsCollapsed, panelsExpanded } = useSnapshot().listPrefs
  const isCollapsed = (entry: string) => entry === id || entry === legacyId
  const open = !panelsCollapsed.some(isCollapsed) &&
    ((sidebarPanelOpen ?? true) || panelsExpanded.includes(id) || bodyFocused || hasUnsavedEdit)
  const toggle = (): void => {
    if (open) setBodyFocused(false)
    store.setListPrefs({
      panelsCollapsed: open ? [...panelsCollapsed, id] : panelsCollapsed.filter(entry => !isCollapsed(entry)),
      ...(sidebarPanelOpen !== undefined ? {
        panelsExpanded: open ? panelsExpanded.filter(entry => entry !== id) : [...panelsExpanded, id],
      } : {}),
    })
  }

  if (inTool) return <ToolSection label={title ?? 'Plugin'}>{children}</ToolSection>
  return (
    <Section variant={variant} className={styles.section} aria-label={title}
      data-inline-folded={sidebarPanelOpen !== undefined && !open ? '' : undefined}
      data-inline-open={sidebarPanelOpen !== undefined && open ? '' : undefined}>
      {title && (
        <Button
          type="button"
          variant="row" size="row" className={styles.sectionTitle}
          aria-label={title}
          aria-expanded={open}
          title={open ? `Hide ${title}` : `Show ${title}`}
          onClick={toggle}
        >
          <span className={styles.sectionChevron} data-chevron data-open={open ? '' : undefined} aria-hidden="true">
            <ChevronIcon size={11} />
          </span>
          <PopoverGroupLabel inset={false}>{title}</PopoverGroupLabel>
        </Button>
      )}
      {/* A title-less panel has no way to unfold itself, so it never folds. */}
      {(open || !title) && <div className={styles.sectionBody}
        onFocusCapture={sidebarPanelOpen === undefined ? undefined : () => setBodyFocused(true)}
        onBlurCapture={sidebarPanelOpen === undefined ? undefined : event => {
          if (!event.currentTarget.contains(event.relatedTarget)) setBodyFocused(false)
        }}>{children}</div>}
    </Section>
  )
}

/**
 * What was being typed in a conversation's plugin cards, for as long as the
 * window is open: going to another conversation takes the card off the
 * screen, and must neither lose the text nor show it there.
 */
const draftsByStore = new WeakMap<object, Map<string, ReadonlyMap<string, string>>>()
const keptDrafts = (store: object): Map<string, ReadonlyMap<string, string>> => {
  const known = draftsByStore.get(store)
  if (known) return known
  const drafts = new Map<string, ReadonlyMap<string, string>>()
  draftsByStore.set(store, drafts)
  return drafts
}

type UiPanel = Extract<CapabilityContribution, { kind: 'ui' }>

/**
 * One plugin's panels as the rows of one section, with the drafts of their
 * editors. The drafts live here, above the fold, and are keyed by panel: a
 * second panel arriving, or a panel reissued with new data, must not take
 * what the person was typing in the first.
 */
const usePanelBlocks = (panels: readonly UiPanel[], kept?: string): { readonly body: ReactNode; readonly hasUnsavedEdit: boolean } => {
  const store = useStore()
  const [drafts, setDrafts] = useState<ReadonlyMap<string, string>>(() => (kept === undefined ? undefined : keptDrafts(store).get(kept)) ?? new Map())
  useEffect(() => {
    if (kept === undefined) return
    if (drafts.size > 0) keptDrafts(store).set(kept, drafts)
    else keptDrafts(store).delete(kept)
  }, [drafts, kept, store])
  const shown = useMemo(() => {
    const identity = (panel: UiPanel) => JSON.stringify([panel.owner, panel.label, panel.scope])
    const seen = new Map<string, number>()
    for (const panel of panels) seen.set(identity(panel), (seen.get(identity(panel)) ?? 0) + 1)
    return panels.map(panel => {
      const key = seen.get(identity(panel)) === 1 ? identity(panel) : String(panel.id)
      const data = panel.data as UiPanelData
      return { key, title: data.title || panel.label, blocks: data.blocks.map((block, index) => ({
        block,
        editorKey: block.type === 'code' && block.editable === true && block.onSave
          ? JSON.stringify([key, index, block.path, block.onSave.command]) : null,
      })) }
    })
  }, [panels])

  useEffect(() => {
    // A plugin can publish the saved text or replace a block in a new revision.
    setDrafts(current => {
      if (current.size === 0) return current
      const pending = new Map<string, string>()
      for (const { block, editorKey } of shown.flatMap(panel => panel.blocks)) {
        if (editorKey === null || block.type !== 'code') continue
        const draft = current.get(editorKey)
        if (draft !== undefined && draft !== block.text) pending.set(editorKey, draft)
      }
      return pending.size === current.size ? current : pending
    })
  }, [shown])

  const hasUnsavedEdit = shown.some(({ blocks }) => blocks.some(({ block, editorKey }) =>
    block.type === 'code' && editorKey !== null && drafts.has(editorKey) && drafts.get(editorKey) !== block.text))
  return { hasUnsavedEdit, body: shown.map(({ key, title, blocks }) => <Fragment key={key}>
    {shown.length > 1 && <RowEdge><Text role="meta">{title}</Text></RowEdge>}
    {blocks.map(({ block, editorKey }, index) => {
      if (editorKey === null || block.type !== 'code') return <Block key={index} block={block} />
      return <Block key={editorKey} block={block} draft={{
        text: drafts.get(editorKey),
        change: text => setDrafts(current => {
          const next = new Map(current)
          if (text === block.text) next.delete(editorKey)
          else next.set(editorKey, text)
          return next
        }),
      }} />
    })}
  </Fragment>) }
}

/** What a panel's own actions run as: the plugin that contributed it. */
const PanelOwnerProvider = ({ owner, children }: { readonly owner: string; readonly children: ReactNode }) =>
  <PanelOwner.Provider value={owner}>{children}</PanelOwner.Provider>

/** A plugin's panels in a card of Details: on the card's row edge, acting as that plugin. */
export const PanelCard = ({ owner, panels, conversation }: { readonly owner: string; readonly panels: readonly UiPanel[]; readonly conversation: SessionKey }) => {
  const { body } = usePanelBlocks(panels, `${conversation}\n${owner}`)
  return <ToolSurface.Provider value><PanelOwnerProvider owner={owner}>{body}</PanelOwnerProvider></ToolSurface.Provider>
}

const Panel = ({ contribution, contributions, sidebarPanelOpen }: SlotProps) => {
  const plugins = useSnapshot().plugins
  const panels = useMemo(() => (contributions ?? (contribution ? [contribution] : []))
    .filter((entry): entry is UiPanel => entry.kind === 'ui' && isPanelData(entry.data)), [contribution, contributions])
  const { body, hasUnsavedEdit } = usePanelBlocks(panels)
  const [first] = panels
  if (!first) return null
  const owner = String(first.owner)
  const plugin = pluginIdOfOwner(owner)
  const several = panels.length > 1
  const legacyId = `${owner}:${first.label}`
  const title = several
    ? plugins.find(entry => entry.instanceId === first.owner)?.identity.name ?? plugin
    : (first.data as UiPanelData).title || (sidebarPanelOpen !== undefined ? first.label : undefined)
  return (
    <PanelOwnerProvider owner={owner}>
      <PanelSection
        id={several ? plugin : sidebarPanelOpen === undefined ? legacyId : `${plugin}:${first.label}`}
        legacyId={several ? plugin : legacyId}
        title={title}
        /* The reply toolbar has its own edge and inset; a panel's would make the reply box taller. */
        variant={first.slot === 'composer.action' && !first.mounts?.length ? 'plain' : 'panel'}
        sidebarPanelOpen={sidebarPanelOpen}
        hasUnsavedEdit={hasUnsavedEdit}
      >{body}</PanelSection>
    </PanelOwnerProvider>
  )
}

/** Called once at startup; the id is what plugin manifests reference. */
export const installPanelComponent = (): void => {
  publishComponent('hd.panel', Panel)
}
