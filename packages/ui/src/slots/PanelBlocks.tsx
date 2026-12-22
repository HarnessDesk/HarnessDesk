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
  ConfirmDialog,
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
import { Suspense, useContext, useEffect, useMemo, useState, type ReactNode, type ComponentProps } from 'react'

import { actionLabel, pluginIdOfOwner, type PluginAction, type SessionKey, type UiBlock, type UiPanelData, type UiTreeNode } from '@harnessdesk/protocol'

import { commandScope, contributionsHere } from '../lib/contributions'
import { useSnapshot, useStore } from '../state/context'
import { useTheme } from '../state/theme'
import { CodeView, editorLook, DiffView } from '../editor'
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

const isPanelData = (value: unknown): value is UiPanelData =>
  typeof value === 'object' && value !== null && Array.isArray((value as UiPanelData).blocks)


/**
 * The declared action a panel button's command performs, when it has one:
 * the desk asks the person first, with the action's own sentence, and the
 * command runs only after a yes. The phone app asks the same question.
 */
interface DeclaredStep { readonly action: PluginAction; readonly plugin: string }

const useDeclaredAction = (): ((command: string) => DeclaredStep | null) => {
  const { contributions, plugins, activeSessionKey } = useSnapshot()
  const owner = useContext(PanelOwner)
  return (command) => {
    if (!owner) return null
    // The command that will run: the plugin's first of that name whose scope applies where the desk runs it.
    const found = contributionsHere(contributions, commandScope(activeSessionKey))
      .find((entry) => entry.kind === 'command' && String(entry.owner) === owner && entry.name === command)
    const id = found?.kind === 'command' ? found.action : undefined
    if (!id) return null
    const plugin = plugins.find((one) => String(one.instanceId) === owner)
    const declared = plugin?.actions?.find((one) => one.id === id)
    // An action the manifest does not declare still asks, in the desk's own words.
    return {
      plugin: plugin?.identity.name ?? 'This plugin',
      action: declared ?? { id, sentence: `Run /${command}`, undoable: false, audience: 'public', defaultMode: 'ask', fromNowOn: false },
    }
  }
}

/** Whether a question still shows the step a command performs now: its action, its sentence, whether it can be undone, and who asks. */
const sameStep = (shown: DeclaredStep, now: DeclaredStep | null): boolean =>
  now !== null && shown.action.id === now.action.id && shown.plugin === now.plugin
  && actionLabel(shown.action.sentence) === actionLabel(now.action.sentence) && shown.action.undoable === now.action.undoable

/** A question as it was opened: the command, the step it showed, and the conversation the desk addressed, where the command would run. */
interface Asking { readonly command: string; readonly argument: string; readonly label: string; readonly step: DeclaredStep; readonly at: SessionKey | null }

/**
 * Runs a panel control's command; every control that names one (a button, a
 * tree row, a code block's save) comes through here. A command that performs
 * one of the plugin's declared steps asks first, in the step's own sentence,
 * and runs, as the panel's own plugin's, only after a yes. The question is to
 * the step it showed, from the control that showed it, in the conversation it
 * was opened in: a plugin that changes the step or takes the control away
 * (or gives it another command or argument), or the desk moving to another
 * conversation, while the question is open withdraws it, and a yes is checked
 * against all three again before anything runs, since the command runs in
 * the conversation the desk addresses then. `offered` says whether the
 * control still offers a command and argument, from the block as it is now.
 * Any other command runs at once. In a plugin's panel every control runs that
 * plugin's command, never another's of the same name, so the command it asks
 * about is the command that runs.
 */
const useCommandPress = (offered: (command: string, argument: string) => boolean): {
  readonly press: (command: string, argument: string, label: string) => void
  readonly question: ReactNode
} => {
  const store = useStore()
  const owner = useContext(PanelOwner)
  const { activeSessionKey } = useSnapshot()
  const stepOf = useDeclaredAction()
  const [asking, setAsking] = useState<Asking | null>(null)
  const stale = asking !== null
    && (asking.at !== activeSessionKey || !offered(asking.command, asking.argument) || !sameStep(asking.step, stepOf(asking.command)))
  useEffect(() => { if (stale) setAsking(null) }, [stale])
  const press = (command: string, argument: string, label: string): void => {
    const step = stepOf(command)
    if (step) { setAsking({ command, argument, label, step, at: activeSessionKey }); return }
    // A panel's control runs its own plugin's command, the one `stepOf` read; a block outside a panel has no plugin to pin it to.
    void (owner ? store.runCommand(command, argument, owner) : store.runCommand(command, argument))
  }
  const question = asking && !stale ? (
    <ConfirmDialog
      title={`${actionLabel(asking.step.action.sentence)}?`}
      confirmLabel={asking.label}
      cancelLabel="Don't"
      onConfirm={() => {
        const held = asking
        setAsking(null)
        // The store's own address, read at the click: the command runs where the desk is then, so that must be where it was asked.
        if (owner && held.at === store.getSnapshot().activeSessionKey && offered(held.command, held.argument) && sameStep(held.step, stepOf(held.command))) {
          void store.runCommand(held.command, held.argument, owner)
        }
      }}
      onCancel={() => setAsking(null)}
    >
      {`Asked by ${asking.step.plugin}, from its panel. ${asking.step.action.undoable ? 'It can be undone.' : 'It cannot be undone.'}`}
    </ConfirmDialog>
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
  const inTool = useMount()?.area === 'right'
  return inTool ? <RowEdge>{children}</RowEdge> : <Card {...props}>{children}</Card>
}

/** In a rail card a block with no edge of its own stands on the card's row edge, as the card's rows do. */
const RowEdge = ({ children }: { children: ReactNode }) => useMount()?.area === 'right' ? <SectionBody spacing="inline" className="min-w-0">{children}</SectionBody> : <>{children}</>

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
  const inTool = useMount()?.area === 'right'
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
  sidebarPanelOpen,
  legacyId,
  hasUnsavedEdit = false,
  children,
}: {
  id: string
  title: string | undefined
  sidebarPanelOpen?: boolean
  legacyId?: string
  hasUnsavedEdit?: boolean
  children: ReactNode
}) => {
  const inTool = useMount()?.area === 'right'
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
    <Section variant="panel" className={styles.section} aria-label={title}
      data-inline-folded={sidebarPanelOpen !== undefined && !open ? '' : undefined}>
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

const Panel = ({ contribution, sidebarPanelOpen }: SlotProps) => {
  const data = contribution?.kind === 'ui' && isPanelData(contribution.data) ? contribution.data : undefined
  const [drafts, setDrafts] = useState<ReadonlyMap<string, string>>(() => new Map())
  const blocks = useMemo(() => data?.blocks.map((block, index) => {
    const editorKey = block.type === 'code' && block.editable === true && block.onSave
      ? JSON.stringify([index, block.path, block.onSave.command]) : null
    return { block, editorKey }
  }) ?? [], [data])

  useEffect(() => {
    // A plugin can publish the saved text or replace a block in a new revision.
    setDrafts(current => {
      if (current.size === 0) return current
      const pending = new Map<string, string>()
      for (const { block, editorKey } of blocks) {
        if (editorKey === null || block.type !== 'code') continue
        const draft = current.get(editorKey)
        if (draft !== undefined && draft !== block.text) pending.set(editorKey, draft)
      }
      return pending.size === current.size ? current : pending
    })
  }, [blocks])

  if (!data || contribution?.kind !== 'ui') return null
  const { label, owner } = contribution
  const legacyId = `${owner}:${label}`
  const hasUnsavedEdit = blocks.some(({ block, editorKey }) =>
    block.type === 'code' && editorKey !== null && drafts.has(editorKey) && drafts.get(editorKey) !== block.text)
  return (
    <PanelOwner.Provider value={String(owner)}>
      <PanelSection
        id={sidebarPanelOpen === undefined ? legacyId : `${pluginIdOfOwner(String(owner))}:${label}`}
        legacyId={legacyId}
        title={data.title || (sidebarPanelOpen !== undefined ? label : undefined)}
        sidebarPanelOpen={sidebarPanelOpen}
        hasUnsavedEdit={hasUnsavedEdit}
      >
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
      </PanelSection>
    </PanelOwner.Provider>
  )
}

/** Called once at startup; the id is what plugin manifests reference. */
export const installPanelComponent = (): void => {
  publishComponent('hd.panel', Panel)
}
