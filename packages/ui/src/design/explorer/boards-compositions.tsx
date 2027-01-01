import { PREVIEW_WAITING_FINDINGS } from '../../preview/findings-fixture'
import { LeadAgentPickerSpecimen, LeadAvatarSpecimen, LeadContractSpecimen, LeadPlanFlowSpecimen, LeadTurnSpecimen, LeadWorkCardsSpecimen } from '../../preview/frames-lead'
import { flowModel } from '../../lib/flow-model'
import { PagePreview } from '../../preview/page-preview'
import { CopyButton, DocumentTabStrip, FindBar, InfoCardBody, SubjectActionsMenu } from '..'
import { PlanMetersSpecimen, TerminalToggleSpecimen, MainWorkActionsSpecimen } from '../../preview/frames-supported-controls'
import { FRAME, FixedShell, SeatList, ToolBody, ToolBodySections, ToolBodyControls, ToolSection, ToolProse, ToolEntries, ToolFooterProvider, ToolFooterScope, ToolFooterPublisher, ToolFooterOutlet, SummaryList, SummaryItem, Checklist, ChecklistItem } from '../index'
import { Timeline, TimelineItem, type TimelineState } from '../ui/timeline'
import { TimelineCard, TimelineCardRow, TimelineCards, TimelineCardWords, TimelineDocument } from '../ui/timeline-cards'
import { LibrarySection } from '../../components/Library'
import { previewStore } from '../../preview/harness'
import { PluginPanelTableExample } from '../../preview/plugin-panel-table'
import { TablesFamily } from './tables-family'
import { TeamRecordBoard } from '../../preview/frames-team-record'
import { RunControlsBoard } from '../../preview/frames-run-controls'
import { StopRunBoard } from '../../preview/frames-stop-run'
import { RunInspectorBoard } from '../../preview/frames-run-inspector'
import { FlowOverlayBoard } from '../../preview/frames-flow-overlay'
import { ReviewPublicationBoard } from '../../preview/frames-review-publication'
import { FlowCanvasBoard } from '../../preview/frames-flow-canvas'
import { FlowGraphBoard } from '../../preview/frames-flow-graph'
import { AgentFlowBoard } from '../../preview/agent-flow-board'
import { ShapeGraphBoard } from '../../preview/frames-shape-graph'
import { RunViewBoard } from '../../preview/frames-run-view'
import { TeamsPageBoard } from '../../preview/frames-teams-page'
import { AgentCatalogueBoard } from '../../preview/frames-agent-catalogue'
import { BoardCardExample } from './board-card-example'
import { TeamOverviewBoard } from '../../preview/frames-team-overview'
import { TeamBarBoard } from '../../preview/frames-team-frame'
import { BarPlacesProvider, BarViews, MainDestination, DestinationBody, Page, SplitBody, SplitHead, SplitNames, SplitState, SplitWho, TopBar, TopBarToolButton, type BarPlaces } from '..'
import { FlowHostFacts, FlowHostPreview, FlowConsentFacts, FlowOutputFacts, FlowExample, FlowCard, FlowCardGrid, SelectedFlow, FlowCanvas, FlowCanvasToolbar, FlowCanvasWorkspace, FlowCanvasSurface, FlowCanvasContent } from '..'
import { GlobeIcon, SquareMenuIcon, FilePlusIcon, PencilIcon, StopIcon, ExpandIcon, ResetIcon } from '../../components/Icons'

const MAINDESTINATION_CATALOG_VARIANTS = ['light', 'dark'] as const
const MAINDESTINATION_CATALOG_SIZES = ['default'] as const
const MAINDESTINATION_CATALOG_STATES = ['default', 'open', 'closed'] as const
const PAGE_CATALOG_VARIANTS = ['light', 'dark'] as const
const PAGE_CATALOG_SIZES = ['default'] as const
const PAGE_CATALOG_STATES = ['default'] as const
const VIEWBAR_CATALOG_VARIANTS = ['light', 'dark'] as const
const VIEWBAR_CATALOG_SIZES = ['default'] as const
const VIEWBAR_CATALOG_STATES = ['default'] as const
import { useMemo, useState, type CSSProperties, type Dispatch, type SetStateAction } from 'react'

import {
  NO_CAPABILITIES,
  isBusy,
  runtimeId,
  type FindingRunView,
  type FlowPolicy,
  type PendingConsentAnswer,
  type LedgerDay,
  type LedgerReport,
  type LedgerRow,
  type PlanSuggestion,
  type RuntimeId,
  type RuntimeInfo,
  type UsageBilling,
  type UsageReport,
} from '@harnessdesk/protocol'
import { FindingDecision } from '../../components/FindingDecision'
import { WindowControls } from '../../components/WindowControls'
import { SideBySide, sideBySideTileEntry } from '../../components/SideBySide'
import { ChangeStats, Chip, HeaderStatusGroup, HeaderStatusReading, Menu, MenuItem } from '..'
import { OverviewStrip, type StripMetric } from '../../components/usage/OverviewStrip'

import {
  AgentIcon,
  BranchIcon,
  ClockIcon,
  CostIcon,
  ExtensionIcon,
  FolderIcon,
  PlusIcon,
  PlanIcon,
  CommentIcon,
  SearchIcon,
  ShieldAlertIcon,
  ShieldIcon,
  SideBySideIcon,
  TeamIcon,
  TerminalIcon,
  UsageIcon,
} from '../../components/Icons'
import {
  Attachment,
  AttachmentAction,
  AttachmentActions,
  AttachmentContent,
  AttachmentDescription,
  AttachmentGroup,
  AttachmentMedia,
  AttachmentTitle,
  Avatar,
  AvatarFallback,
  AvatarStack,
  Bar,
  Bars,
  Breadcrumb,
  BreadcrumbEllipsis,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
  Board,
  BoardCard,
  BoardColumn,
  BoardMenuButton,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  CardViewport,
  Checkbox,
  ChoiceRow,
  DataTableColumnHeader,
  DataTablePagination,
  DataTableSelectAll,
  Delta,
  Donut,
  EmptyState,
  Field,
  FieldError,
  FieldGroup,
  FieldLegend,
  FieldSet,
  FieldSeparator,
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
  Badge,
  IconTile,
  InputGroupAddon,
  InputGroupInput,
  InputGroup,
  KeyValue,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  KeyValueRow,
  ListRow,
  ListRows,
  Marker,
  MarkerContent,
  MarkerIcon,
  Progress,
  ProgressMark,
  ProgressStack,
  RadioGroup,
  RadioGroupItem,
  ResizeHandle,
  ScrollArea,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Section,
  SectionAction,
  SectionBody,
  SectionDescription,
  SectionFooter,
  SectionHeader,
  SectionTitle,
  BurnDown,
  ChartAxis,
  ChartCard,
  ChartFoot,
  ChartFrame,
  ChartHead,
  ChartHint,
  ChartKey,
  ChartKeys,
  ChartTitle,
  DayColumns,
  PaceBadge,
  SegmentMeter,
  Sparkline,
  Stat,
  Tick,
  StatRow,
  Stepper,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableRowActions,
  Textarea,
  ToolPane,
  ToolPaneBar,
  ToolPaneBody,
  ToolPaneDocumentTab,
  ToolPaneHeader,
  ToolPaneMessage,
  ToolPaneNotice,
  Toaster,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  TINTS,
  useTableSelection,
  useTableSort,
  TONES,
  Toolbar,
  ToolbarGap,
  toast,
} from '../ui'
import { ConversationEmptyAside, ConversationEmptyState } from '../patterns/ConversationEmptyState'
import { entriesFromSilent, NotReportingList } from '../../components/usage/NotReporting'
import { PlansTable, ShapeFilters } from '../../components/usage/PlansTable'
import type { SilentAgent } from '../../components/usage/shared'
import { StoreProvider } from '../../state/context'
import { emptySnapshot, type AppStore } from '../../state/store'
import { emptySideBySide, type SideBySideState } from '../../lib/side-by-side'
import { SIDE_BY_SIDE_KEYS, SIDE_BY_SIDE_MEMBERS, sideBySideStore } from '../../preview/side-by-side-fixture'
import { runtimeTint } from '../../lib/accounts'
import { seatCeilingOf } from '../../lib/ceilings'
import { planRows, shapeCountsOf, type PlanRow } from '../../lib/plans-table'
import {
  Counts,
  GroupLine,
  PanelBody,
  PanelFilter,
  PanelFilterBar,
  PanelFooter,
  PanelFrame,
  PanelRow,
  RunDot,
} from '../patterns/InspectorPanel'
import { PatchHeader } from '../patterns/Change'
import {
  DockDropEdge,
  DockDropTarget,
  PaneSurface,
  WorkbenchCanvas,
  WorkbenchRail,
  WorkbenchScrim,
} from '../patterns/DockPanel'
import { CodeText, Dot, Row, Rows, SectionHead, Spinner, Text } from '../patterns/Settings'
import { HeatGrid, HeatLegend, type HeatGridRow } from '../ui/heat-grid'
import { StateMark } from '../ui/state-mark'
import {
  agentLevels,
  buildAgentRows,
  buildHourGrid,
  buildYearGrid,
  toGridCell,
  toHourGridCell,
  yearLevels,
  WEEKDAY_NAMES,
  type HeatCell,
  type HeatMetric,
} from '@/lib/heat'
import { AGENTS, COLUMNS, SESSIONS_TREND, SETUP_STEPS, SPEND_BY_DAY } from '../showcase/fixtures'
import { DialogBoard, type Board as BoardSpec } from './boards'
import { IconBoard } from './icon-board'
import { Specimen } from './specimen'
import styles from './explorer.module.css'
import { PlanCard } from '../patterns/PlanCard'
import { UsageMeterRow } from '../patterns/UsageMeterRow'
import { ComposerStrip, StripRow, StripRows } from '../patterns/ComposerStrip'
import { DecisionCard } from '../patterns/DecisionCard'
import { ComparisonDecision } from '../patterns/ComparisonDecision'
import { ComparisonSummary } from '../patterns/ComparisonSummary'
import { ArrowLeftIcon, ArrowRightIcon, RetryIcon } from '../../components/Icons'
import { Input } from '../ui/input'
import { RoomComposer } from '../../components/RoomComposer'
import { MergeDialog, DiffRangeDialog } from '../patterns/GitComparisonDialogs'
import { comparisonVerdictStore } from '../../preview/comparison-verdict-fixture'
import { gitRefs } from '../../preview/git-fixture'

/**
 * The composition layer, board by board.
 *
 * These sit beside the primitive boards rather than replacing them, because
 * they answer a different question. A primitive board asks *is this component
 * right in all its states* — every variant, side by side, on a plain ground.
 * A composition board has to ask that too, and then one more thing: *does the
 * variant set make sense*. Three ways to draw a figure is a system; six is a
 * decision nobody made, and the only place that shows is a page like this with
 * all six on it.
 *
 * So each board below carries the states first and the rule last. Where a
 * component's variants encode a judgement — a stat's ground, a column's hue —
 * the board shows the wrong choice next to the right one, because the rule
 * only means something if the alternative is visible.
 */

/** A labelled cell in a state matrix, drawn the way the primitive boards draw one. */
const Case = ({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) => (
  <div className={className ? `${styles.case} ${className}` : styles.case}>
    <div className={styles.caseLabel}>{label}</div>
    <div className={styles.caseBody}>{children}</div>
  </div>
)

const TEXTAREA_CATALOG_VARIANTS = ['default', 'editor', 'code', 'inline', 'composer'] as const
const TEXTAREA_CATALOG_SIZES = ['default', 'compact', 'composer', 'note', 'paragraphs'] as const
const TEXTAREA_CATALOG_STATES = ['default', 'focus-visible', 'disabled', 'error'] as const
const ATTACHMENT_CATALOG_VARIANTS = ['default'] as const
const ATTACHMENT_CATALOG_SIZES = ['sm', 'default', 'lg'] as const
const ATTACHMENT_CATALOG_STATES = ['default', 'loading', 'error'] as const
const ATTACHMENT_CATALOG_ORIENTATION = ['horizontal', 'vertical', 'tile'] as const
const BADGE_CATALOG_VARIANTS = ['default', 'secondary', 'destructive', 'outline'] as const
const BADGE_CATALOG_SIZES = ['default'] as const
const BADGE_CATALOG_STATES = ['default', 'active', 'inactive'] as const

const TABS_CATALOG_VARIANTS = ['default', 'line', 'section'] as const
const TABS_CATALOG_SIZES = ['default'] as const
const TABS_CATALOG_STATES = ['unselected', 'selected', 'focus-visible', 'disabled'] as const

const ICON_TILE_CATALOG_VARIANTS = ['default', 'bare'] as const
const ICON_TILE_CATALOG_SIZES = ['navigation', 'stack', 'xs', 'sm', 'default', 'lg'] as const
const ICON_TILE_CATALOG_STATES = ['default', 'hover', 'selected'] as const
const ICON_TILE_CATALOG_SHAPE = ['square', 'round', 'face'] as const
const INPUT_GROUP_CATALOG_VARIANTS = ['default'] as const
const INPUT_GROUP_CATALOG_SIZES = ['default'] as const
const INPUT_GROUP_CATALOG_STATES = ['default', 'focus-visible', 'disabled', 'error'] as const
const INPUT_GROUP_CATALOG_ALIGN = ['inline-start', 'inline-end', 'block-start', 'block-end'] as const
const MARKER_CATALOG_VARIANTS = ['default', 'border', 'separator'] as const
const MARKER_CATALOG_SIZES = ['default'] as const
const MARKER_CATALOG_STATES = ['default', 'success', 'warning', 'error'] as const
const SECTION_CATALOG_VARIANTS = ['card', 'plain', 'quiet', 'panel', 'page', 'document'] as const
const SECTION_CATALOG_SIZES = ['default'] as const
const SECTION_CATALOG_STATES = ['expanded', 'collapsed'] as const
const KEY_VALUE_CATALOG_VARIANTS = ['default', 'panel', 'summary'] as const
const KEY_VALUE_CATALOG_SIZES = ['default'] as const
const KEY_VALUE_CATALOG_STATES = ['default', 'empty', 'populated'] as const
const TOOL_PANE_CATALOG_VARIANTS = ['default', 'integrated'] as const
const TOOL_PANE_CATALOG_SIZES = ['default'] as const
const TOOL_PANE_CATALOG_STATES = ['default', 'loading', 'empty', 'error'] as const
const STAT_CATALOG_VARIANTS = ['plain', 'bordered', 'tinted'] as const
const STAT_CATALOG_SIZES = ['default'] as const
const STAT_CATALOG_STATES = ['default', 'loading', 'error'] as const
const STAT_CATALOG_ALIGN = ['start', 'center'] as const

/** The rule this component holds, said under the states that demonstrate it. */
const Rule = ({ children }: { children: React.ReactNode }) => (
  <p className={styles.rule}>{children}</p>
)

// --- panel controls ----------------------------------------------------------

const panelControlsStore = (sidebarCollapsed: boolean, history: boolean): AppStore => {
  const snapshot = { ...emptySnapshot(), sidebarCollapsed, navCanBack: history, navCanForward: history }
  return { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
}

const PanelControlsBoard = () => {
  const shown = panelControlsStore(false, true)
  const putAway = panelControlsStore(true, true)
  const noHistory = panelControlsStore(true, false)
  return (
    <>
      <Specimen measure="page" caption="Sidebar and history navigation; work keeps Fill and close">
        <div className={styles.matrix}>
          <Case label="sidebar row — Hide sidebar and history">
            <StoreProvider store={shown}><WindowControls sidebarRow /></StoreProvider>
          </Case>
          <Case label="sidebar put away — navigation in the main bar">
            <StoreProvider store={putAway}><WindowControls /></StoreProvider>
          </Case>
          <Case label="sidebar put away — no history yet">
            <StoreProvider store={noHistory}><WindowControls /></StoreProvider>
          </Case>
        </div>
      </Specimen>
      <TerminalToggleSpecimen /><MainWorkActionsSpecimen />
      <Rule>
        Navigation lives in the sidebar row while it stands, then moves to the main bar when it is put away. Unavailable history arrows stay visible and disabled; the work specimen keeps its actual Fill and close controls.
      </Rule>
    </>
  )
}

// --- figures ----------------------------------------------------------------

const StatBoard = () => (
  <>
    <Specimen measure="wide" caption="Stat rows: variants, alignment, and a dashboard's own numbers">
    <div
      className={styles.stack}
      style={{ maxWidth: 'none' }}
      data-catalog-variants={STAT_CATALOG_VARIANTS.join(' ')}
      data-catalog-sizes={STAT_CATALOG_SIZES.join(' ')}
      data-catalog-states={STAT_CATALOG_STATES.join(' ')}
      data-catalog-align={STAT_CATALOG_ALIGN.join(' ')}
    >
      <StatRow>
        {STAT_CATALOG_VARIANTS.map((variant) => (
          <Stat key={variant} variant={variant} data-catalog-variant={variant} label={variant} value="12" caption="catalog case" />
        ))}
      </StatRow>
      <StatRow>
        {STAT_CATALOG_ALIGN.map((align) => (
          <Stat key={align} align={align} data-catalog-align={align} label={align} value="12" caption="catalog case" />
        ))}
      </StatRow>
      <StatRow>
        <Stat
          label="Sessions today"
          value="46"
          icon={<TerminalIcon />}
          tone="brand"
          trend={<Delta value={18} />}
          caption="vs. yesterday"
        />
        <Stat
          label="Tokens spent"
          value="8.4M"
          icon={<UsageIcon />}
          trend={<Delta value={6} />}
          caption="this week"
        />
        <Stat
          label="Waiting on you"
          value="3"
          icon={<ShieldAlertIcon />}
          tone="warning"
          trend={<Delta value={-2} better="down" />}
          caption="approvals"
        />
        <Stat
          label="Cost"
          value="$212.40"
          icon={<CostIcon />}
          tone="success"
          trend={<Delta value={-12} better="down" />}
          caption="vs. last week"
        />
      </StatRow>
      <StatRow>
        <Stat variant="tinted" tone="neutral" label="Total" value="8" caption="intents" align="center" />
        <Stat variant="tinted" tone="warning" label="Waiting" value="2" caption="on you" align="center" />
        <Stat variant="tinted" tone="info" label="Open" value="2" caption="unclaimed" align="center" />
        <Stat variant="tinted" tone="danger" label="Blocked" value="4" caption="need a decision" align="center" />
      </StatRow>
    </div>
    </Specimen>
    <div className={styles.matrix} style={{ marginTop: 'var(--hd-space-4)' }}>
      <Case label="variant=plain">
        <Stat variant="plain" label="Turns" value="1,284" caption="this month" />
      </Case>
      <Case label="no caption — the figure means less">
        <Stat label="Turns" value="1,284" />
      </Case>
      <Case label="down is good">
        <Stat
          label="Latency"
          value="612ms"
          trend={<Delta value={-9} better="down" format={(n) => `${n}%`} />}
          caption="p95"
        />
      </Case>
      <Case label="flat">
        <Stat label="Failures" value="0" trend={<Delta value={0} />} caption="seven days" />
      </Case>
    </div>
    <Rule>
      <code>tinted</code> is for a set that is read together — four counts over a queue, where
      &ldquo;4 blocked&rdquo; has to be red before it is read. One tinted tile among bordered ones
      reads as an alert nobody raised. And <code>caption</code> is not decoration: a figure with no
      period attached could be today, this month, or since install.
    </Rule>
  </>
)

const DeltaBoard = () => (
  <>
    <div className={styles.matrix}>
      <Case label="up is good (default)">
        <Delta value={18} />
        <Delta value={-5} />
        <Delta value={0} />
      </Case>
      <Case label="down is good">
        <Delta value={-12} better="down" />
        <Delta value={9} better="down" />
      </Case>
      <Case label="a fact, not a verdict">
        <Delta value={-5} tone="neutral" />
      </Case>
      <Case label="own format, with a basis">
        <Delta value={-40} better="down" format={(n) => `${n}ms`} caption="p95" />
      </Case>
    </div>
    <Rule>
      The sign picks the colour, so no call site can accidentally paint a regression green. Where
      down is the good news — cost, latency, failures — say <code>better=&quot;down&quot;</code>: the
      arrow keeps reporting the measurement while the colour reports the verdict.
    </Rule>
  </>
)

// --- surfaces ---------------------------------------------------------------

/**
 * The Agent page, before and after the page grammar.
 *
 * Before: five facts about one Agent, each a grey label over a card that
 * holds one row — the label 18px under the card above and 20px over its own,
 * so it named neither. After: one `Section` holding one `SummaryList`, the
 * facts read top to bottom like an inspector and every action in one column
 * at the end. The words are the page's own, so the comparison is the layout
 * and nothing else.
 */
const AGENT_FILE = '~/work/storefront/.harnessdesk/agents/code-reviewer/AGENT.md'
const AGENT_BRIEF = 'Read a change against the checkout rules before anyone merges it, and say what would break.'

const PageGrammar = () => (
  <>
    <div className="grid w-full items-start gap-(--hd-space-3) xl:grid-cols-2" data-catalog-example="page-grammar">
      <Case label="the Agent page, before: a label over a one-row card, five times">
        <div className="w-full">
          <SectionHead level="label" name="File" />
          <Rows>
            <Row
              title={<CodeText>{AGENT_FILE}</CodeText>}
              desc="Comes first over the one that ships"
              control={<><Button size="sm" variant="outline">Open file</Button><Button size="sm" variant="outline">Reveal</Button></>}
            />
          </Rows>
          <SectionHead level="label" name="Ceiling" />
          <Rows>
            <Row title="Edit" desc="May change files and commit in its own checkout, and never push." control={<Button size="sm" variant="outline">Update…</Button>} />
          </Rows>
          <SectionHead level="label" name="Skills" />
          <Rows><Row title="Runtime defaults" control={<Button size="sm" variant="outline">Edit…</Button>} /></Rows>
          <SectionHead level="label" name="Servers" />
          <Rows><Row title="Runtime defaults" control={<Button size="sm" variant="outline">Edit…</Button>} /></Rows>
          <SectionHead level="label" name="Brief" />
          <Rows><Row title={AGENT_BRIEF} control={<Button size="sm" variant="outline">Open in editor</Button>} /></Rows>
        </div>
      </Case>
      <Case label="after: one Section, one SummaryList">
        <div className="w-full">
          <Section title="Agent" description="Read from its file; the file is the truth.">
            <SummaryList>
              <SummaryItem label="File" kind="path" note="Comes first over the one that ships" action={<Button size="sm" variant="secondary">Open file</Button>}>
                {AGENT_FILE}
              </SummaryItem>
              <SummaryItem label="Ceiling" note="May change files and commit in its own checkout, and never push." action={<Button size="sm" variant="secondary">Update…</Button>}>
                Edit
              </SummaryItem>
              <SummaryItem label="Skills" action={<Button size="sm" variant="secondary">Edit…</Button>}>Runtime defaults</SummaryItem>
              <SummaryItem label="Servers" action={<Button size="sm" variant="secondary">Edit…</Button>}>Runtime defaults</SummaryItem>
              <SummaryItem label="Brief" action={<Button size="sm" variant="secondary">Open in editor</Button>}>{AGENT_BRIEF}</SummaryItem>
            </SummaryList>
          </Section>
          <Section title="Seats" action={<Button size="sm" variant="outline"><PlusIcon /> Add a seat…</Button>}>
            <Rows>
              <Row title="Claude · Opus" desc="The seat it takes here" />
              <Row title="Codex" desc="Free here" />
            </Rows>
          </Section>
        </div>
      </Case>
    </div>
    <Rule>
      A page is a head and a column of <code>Section</code>s, each a <code>GroupLabel</code> over one
      card. The section owns the space — 8px from label to card, 32px to the next section — so a
      screen writes no margin. Five facts about one thing are one <code>SummaryList</code>: a key
      column, a value that wraps, an optional note and an action at the row&rsquo;s end.
    </Rule>
  </>
)

const SectionBoard = () => (
  <>
    <SectionHead name="Page band" />
    <Rows><Row title="The cards and rows are the page’s content" /></Rows>
    <SectionHead level="label" name="Field group" />
    <Rows><Row title="The group names form controls or a rail card" /></Rows>
    <div
      className={styles.stack}
      style={{ maxWidth: 640 }}
      data-catalog-variants={SECTION_CATALOG_VARIANTS.join(' ')}
      data-catalog-sizes={SECTION_CATALOG_SIZES.join(' ')}
      data-catalog-states={SECTION_CATALOG_STATES.join(' ')}
    >
      {SECTION_CATALOG_VARIANTS.map((variant) =>
        variant === 'page' ? (
          /* The page form: a title makes it a section of a page — the label
             over its card, and the spacing owned. */
          <div key={variant}>
            <Section
              title="Rules"
              description="A rule answers a request before it reaches you."
              action={<Button variant="outline" size="sm"><PlusIcon /> Add rule</Button>}
              data-catalog-variant={variant}
            >
              <Rows>
                <Row title="Allow the test runner" desc="Approves commands containing “pnpm test”." />
                <Row title="Never push" desc="Denies commands containing “git push”." />
              </Rows>
            </Section>
          </div>
        ) : (
          <Section key={variant} variant={variant} data-catalog-variant={variant}
            header={variant === 'document' ? <><Text role="row">SKILL.md</Text><ToolbarGap /><Button variant="ghost" size="sm">Copy</Button></> : undefined}>
            {variant !== 'document' && <SectionHeader><SectionTitle>{variant}</SectionTitle></SectionHeader>}
            <SectionBody spacing={variant === 'document' ? 'document' : 'default'}>Canonical section variant.</SectionBody>
          </Section>
        ),
      )}
      <Section>
        <SectionHeader>
          <SectionTitle>Approvals</SectionTitle>
          <SectionDescription>What a runtime may do without asking you first.</SectionDescription>
          <SectionAction>
            <Button variant="outline" size="sm">
              Edit
            </Button>
          </SectionAction>
        </SectionHeader>
        <SectionBody>
          <KeyValue>
            <KeyValueRow label="Read files">Always</KeyValueRow>
            <KeyValueRow label="Write files">Ask</KeyValueRow>
            <KeyValueRow label="Run commands">Ask</KeyValueRow>
          </KeyValue>
        </SectionBody>
        <SectionFooter>
          <ToolbarGap />
          <Button variant="ghost" size="sm">
            Reset
          </Button>
          <Button size="sm">Save</Button>
        </SectionFooter>
      </Section>
      <Section variant="plain">
        <SectionFooter variant="facts"><Text role="meta">12 recorded events · 長い記録</Text><ToolbarGap /><Text role="meta">Read from this work</Text></SectionFooter>
        <SectionFooter variant="facts" ruled={false}><Text role="meta">1 Run of 2</Text><ToolbarGap /><Text role="meta">Recorded locally</Text></SectionFooter>
      </Section>
      <Section variant="quiet">
        <SectionHeader>
          <SectionTitle>Note</SectionTitle>
        </SectionHeader>
        <SectionBody>
          A quiet section is an aside inside a surface that already has an edge. A card inside a card
          is a box someone forgot to delete.
        </SectionBody>
      </Section>
      <Section variant="quiet">
        <SectionBody spacing="compact">Compact inset for a short grant or summary.</SectionBody>
      </Section>
      <Section variant="plain">
        <SectionHeader>
          <SectionTitle>Plain</SectionTitle>
          <SectionDescription>No ground and no edge — a titled region of a page.</SectionDescription>
        </SectionHeader>
        <SectionBody className="px-0">
          <Toolbar>
            <Button size="sm">
              <PlusIcon /> New
            </Button>
            <ToolbarGap />
            <InputGroup className="w-44">
              <InputGroupAddon align="inline-start">
                <SearchIcon />
              </InputGroupAddon>
              <InputGroupInput placeholder="Search…" aria-label="Search" />
            </InputGroup>
          </Toolbar>
        </SectionBody>
      </Section>
    </div>
    <PageGrammar />
    <Rule>
      The header lays out on a grid that grows a second column only when a{' '}
      <code>SectionAction</code> is really there — <code>has-data-[slot=…]</code> asks the DOM
      instead of making the caller pass a flag, so a conditionally rendered button cannot leave a
      dead column behind. <code>SectionBody inset={'{false}'}</code> is for rows that draw their own
      padding and need their hover ground to reach the card&rsquo;s edge.
    </Rule>
  </>
)


/**
 * Badge and Tabs — the two primitives that had no board.
 *
 * Both are shipped: `Badge` in the conversation, the composer controls, the
 * MCP detail and a channel; `Tabs` in the changes review, extensions and the
 * plugins section. Their only appearance in this catalogue used to be inside
 * `showcase/ToolsPage`, a drawing of the tool panes — so the one place a
 * reader could see a badge was a place where no badge the app ships had ever
 * been rendered. Deleting the drawing left two primitives undocumented, which
 * is how they came to be here.
 */
const BadgeTabsBoard = () => (
  <div className={styles.stack} data-catalog-sizes={[...BADGE_CATALOG_SIZES, ...TABS_CATALOG_SIZES].join(' ')}>
    <div className={styles.matrix} data-catalog-states={BADGE_CATALOG_STATES.join(' ')}>
      {BADGE_CATALOG_VARIANTS.map((variant) => (
        <Badge key={variant} variant={variant} data-catalog-variant={variant}>
          {variant}
        </Badge>
      ))}
    </div>

    {TABS_CATALOG_VARIANTS.map((variant) => (
      <Tabs key={variant} defaultValue="one" data-catalog-states={TABS_CATALOG_STATES.join(' ')}>
        <TabsList variant={variant} data-catalog-variant={variant}>
          <TabsTrigger value="one">One</TabsTrigger>
          <TabsTrigger value="two">Two</TabsTrigger>
        </TabsList>
        <TabsContent value="one">The first panel.</TabsContent>
        <TabsContent value="two">The second.</TabsContent>
      </Tabs>
    ))}
    <Tabs defaultValue="one" aria-label="Icon tabs">
      <TabsList><TabsTrigger value="one" data-catalog-size="icon" aria-label="Board · 2" icon={<PlanIcon />} iconOnly count={2}>Board</TabsTrigger><TabsTrigger value="two" aria-label="Chat" icon={<CommentIcon />} iconOnly>Chat</TabsTrigger></TabsList>
    </Tabs>
  </div>
)

const TileBoard = () => (
  <>
    <div
      className={styles.matrix}
      data-catalog-variants={ICON_TILE_CATALOG_VARIANTS.join(' ')}
      data-catalog-sizes={ICON_TILE_CATALOG_SIZES.join(' ')}
      data-catalog-states={ICON_TILE_CATALOG_STATES.join(' ')}
      data-catalog-shape={ICON_TILE_CATALOG_SHAPE.join(' ')}
    >
      <Case label="tone — a judgement">
        {TONES.map((tone) => (
          <IconTile key={tone} tone={tone} title={tone}>
            <ShieldAlertIcon />
          </IconTile>
        ))}
      </Case>
      <Case label="tint — an identity">
        {TINTS.map((tint) => (
          <IconTile key={tint} tint={tint} title={tint}>
            <AgentIcon />
          </IconTile>
        ))}
      </Case>
      <Case label="identity badge — bottom-right; attention reserves top-right">
        <IconTile variant="bare" shape="face" title="Plain runtime glyph"><AgentIcon /></IconTile>
        {ICON_TILE_CATALOG_SIZES.map(size => <IconTile key={size} size={size} shape="face" tint="blue" badge="↳"><AgentIcon /></IconTile>)}
        <IconTile size="sm" shape="face" tint="violet" badge="AL"><AgentIcon /></IconTile>
        <AvatarStack members={[{ id: 'writer', name: 'Writer', mark: <AgentIcon />, badge: '↳', tint: 'blue' }, { id: 'reviewer', name: 'Reviewer', mark: <AgentIcon />, badge: '↳', tint: 'rose' }]} />
      </Case>
      <Case label="size">
        {ICON_TILE_CATALOG_SIZES.map((size) => (
          <IconTile key={size} size={size} data-catalog-size={size} tint="blue">
            <FolderIcon />
          </IconTile>
        ))}
      </Case>
      <Case label="shape — a thing, an account's ring, a face (follows Faces)">
        {ICON_TILE_CATALOG_SHAPE.map((shape) => (
          <IconTile key={shape} shape={shape} data-catalog-shape={shape} tint="violet" size="lg">
            {shape === 'square' ? <ExtensionIcon /> : <AgentIcon />}
          </IconTile>
        ))}
      </Case>
    </div>
    <Rule>
      Tone and tint are different vocabularies and the type refuses both at once. A warning tile says
      the number beside it is bad news; a violet tile says nothing except &ldquo;Codex, not
      Claude&rdquo;. Collapsing the two is how a green badge comes to mean &ldquo;passing&rdquo; on
      one card and &ldquo;the Marketplace channel&rdquo; on the next.
    </Rule>
  </>
)

// --- lists ------------------------------------------------------------------

const ListBoard = () => (
  <>
    <div className={styles.stack} style={{ maxWidth: 560 }}>
      <Section>
        <SectionBody inset={false}>
          <ListRows>
            <ListRow
              interactive
              lead={<AvatarStack members={[AGENTS[0]!]} />}
              title="Migrate the auth callers"
              subtitle="harnessdesk / src/api"
              trail={<Delta value={12} />}
            />
            {/* One face on its own, the primitive the stack is made of — the
                catalogue's measured case for `avatar`. */}
            <ListRow
              lead={
                <Avatar data-catalog-size="default">
                  <AvatarFallback>SH</AvatarFallback>
                </Avatar>
              }
              title="Review the migration"
              subtitle="Jane Doe · asked 5m ago"
            />
            <ListRow
              interactive
              lead={
                <IconTile tint="teal">
                  <TerminalIcon />
                </IconTile>
              }
              title="Integration tests for the gateway"
              subtitle="packages/server · claimed 2h ago"
              meta={<Progress value={44} size="sm" className="max-w-56" />}
              trail={<span className="text-(--hd-muted-foreground)">Running</span>}
            />
            <ListRow
              lead={
                <IconTile tone="warning">
                  <ShieldAlertIcon />
                </IconTile>
              }
              title="Trace the flaky socket test"
              subtitle="Waiting on approval because the socket runner is still holding the port from its last failed attempt."
              wrapSubtitle
              trail={<Progress value={19} tone="warning" className="w-24" />}
            />
            <ListRow
              lead={<AvatarStack members={[AGENTS[0]!]} />}
              title="Review the changes"
              subtitle="Waiting for the workspace checks before the next review."
              wrapSubtitle
              subtitleLayout="below"
              trail={<Chip tone="neutral">Waiting</Chip>}
            />
            <ListRow
              data-catalog-case="compact-below-sparse"
              density="compact"
              subtitleLayout="below"
              lead={<Avatar><AvatarFallback>JD</AvatarFallback></Avatar>}
              title="Sparse compact row"
            />
            <ListRow size="sm" nav title="Board" />
            <ListRow size="sm" nav selected title="Chat" />
          </ListRows>
        </SectionBody>
      </Section>
    </div>
    <Rule>
      Rows are divided by hairlines, not gaps: a list separated by whitespace is a stack of cards,
      which claims each entry is its own object. <code>interactive</code> is a promise — the third
      row is a reading and does not light up, because teaching a reader to click things that ignore
      them is worse than a flat row.
    </Rule>
  </>
)

const KeyValueBoard = () => (
  <>
    <div
      className={styles.matrix}
      data-catalog-variants={KEY_VALUE_CATALOG_VARIANTS.join(' ')}
      data-catalog-sizes={KEY_VALUE_CATALOG_SIZES.join(' ')}
      data-catalog-states={KEY_VALUE_CATALOG_STATES.join(' ')}
    >
      <Case label="inspector: sentences wrap, a path gives up its middle">
        <KeyValue className="w-full" data-catalog-variant="default">
          <KeyValueRow label="Source" kind="path">~/work/storefront/.harnessdesk/triggers/review.json</KeyValueRow>
          <KeyValueRow label="Declares">When a pull request opens, open review-pr.</KeyValueRow>
          <KeyValueRow label="Repository">acme/widgets</KeyValueRow>
        </KeyValue>
      </Case>
      <Case label="numbers, with a total">
        <KeyValue className="w-full">
          <KeyValueRow label="Prompt" numeric>5.9M</KeyValueRow>
          <KeyValueRow label="Completion" numeric>2.5M</KeyValueRow>
          <KeyValueRow label="Cached" numeric>−1.8M</KeyValueRow>
          <KeyValueRow label="Charged" numeric emphasis note="Recorded usage · 4 files · 12 minutes since observation">
            $212.40
          </KeyValueRow>
        </KeyValue>
      </Case>
      <Case label="summary: facts about one object, as a card">
        <SummaryList className="w-full" data-catalog-variant="summary">
          <SummaryItem label="File" kind="path" action={<Button size="sm" variant="secondary">Open file</Button>}>
            ~/work/storefront/.harnessdesk/agents/code-reviewer/AGENT.md
          </SummaryItem>
          <SummaryItem label="Ceiling" note="May change files and commit in its own checkout, and never push.">Edit</SummaryItem>
          <SummaryItem label="Seats" numeric>3</SummaryItem>
        </SummaryList>
      </Case>
      <Case label="compact panel facts">
        <KeyValue variant="panel" className="w-full" data-catalog-variant="panel">
          <KeyValueRow label="Branch" kind="path">feature/a-long-checkout-name</KeyValueRow>
          <KeyValueRow label="Status">Ready</KeyValueRow>
        </KeyValue>
      </Case>
      <Case label="compact panel with a long identity">
        <KeyValue variant="panel" className="w-full">
          <KeyValueRow label="Agent" kind="name">Code reviewer with a long descriptive model selection</KeyValueRow>
          <KeyValueRow label="Branch" kind="path">feature/a-long-checkout-name</KeyValueRow>
          <KeyValueRow label="Status">Ready</KeyValueRow>
        </KeyValue>
      </Case>
      <Case label="progress, as a reading">
        <div className="flex w-full flex-col gap-2">
          <Progress value={82} tone="success" />
          <Progress value={44} />
          <Progress value={19} tone="warning" />
          <Progress value={96} tone="danger" label="96% of plan" />
          <Progress value={12} measure="remaining" label="12% left" />
        </div>
      </Case>
      <Case label="mark and composed reading">
        <div className="flex w-full items-start gap-4">
          <ProgressMark value={74} tone="brand" width="row" reading="74%" />
          <ProgressStack
            className="min-w-48 flex-1"
            label="What is in context"
            parts={[
              { id: 'instructions', label: 'Instructions', value: 62, reading: '62K', meta: '62%' },
              { id: 'tools', label: 'Tools', value: 38, reading: '38K', meta: '38%' },
            ]}
          />
        </div>
      </Case>
      <Case label="text roles">
        <div className="flex flex-col gap-1">
          <Text as="h2" role="section">What is left</Text>
          <Text role="subject">Account name</Text>
          <Text role="row">Weekly allowance</Text>
          <Text role="muted">Resets in four days</Text>
          <Text role="meta">Read 2m ago</Text>
          <Text role="meta" ink="secondary">Operation detail</Text>
          <Text role="figure">74%</Text>
        </div>
      </Case>
    </div>
    <Rule>
      Ordinary progress fills with what has <em>happened</em>. A remaining budget says so through
      <code>measure=&quot;remaining&quot;</code>, fills with the amount left, and takes its warning and danger
      tones from the same thresholds on every screen.
    </Rule>
  </>
)

const DOCUMENT_TABS = [
  { id: 'checkout', label: 'Checkout review' },
  { id: 'report', label: 'Regression report' },
  { id: 'notes', label: 'Release notes' },
  { id: 'confirmation', label: 'Payment confirmation' },
]

const ToolPaneBoard = () => {
  const [filter, setFilter] = useState('')
  const [document, setDocument] = useState(DOCUMENT_TABS[0]!.id)
  return (
    <>
      <div
        className={styles.matrix}
        data-catalog-variants={TOOL_PANE_CATALOG_VARIANTS.join(' ')}
        data-catalog-sizes={TOOL_PANE_CATALOG_SIZES.join(' ')}
        data-catalog-states={TOOL_PANE_CATALOG_STATES.join(' ')}
      >
        <Case label="standalone frame">
          <ToolPane className="h-56 w-full" data-catalog-variant="default">
            <ToolPaneHeader title="Terminal" subtitle="/work/project" />
            <ToolPaneBody>
              <CodeText>$ pnpm verify</CodeText>
            </ToolPaneBody>
          </ToolPane>
        </Case>
        <Case label="integrated tool">
          <ToolPane variant="integrated" className="@container/browser h-56 w-full" data-catalog-variant="integrated">
            <ToolPaneHeader variant="window" title="Browser" subtitle="https://example.com" />
            <ToolPaneBar variant="address">example.com</ToolPaneBar>
            <ToolPaneNotice tone="warning">The page is still loading.</ToolPaneNotice>
            <ToolPaneBody bleed>
              <ToolPaneMessage>Waiting for the page.</ToolPaneMessage>
            </ToolPaneBody>
            <Bar rule="top">
              <Text role="meta">Yours until you return control</Text>
              <ToolbarGap />
              <Text role="meta" className="hidden @[18rem]/browser:inline">Framed pages only — the desktop app runs a real browser</Text>
            </Bar>
          </ToolPane>
        </Case>
        <Case label="Document tabs">
          <div className="flex w-full max-w-xs items-center gap-(--hd-space-0-5)">
            <DocumentTabStrip tabs={DOCUMENT_TABS} value={document} onValueChange={setDocument} aria-label="Documents">
              {DOCUMENT_TABS.map(({ id, label }) => <ToolPaneDocumentTab
                key={id} role="tab" aria-selected={id === document} tabIndex={id === document ? 0 : -1}
                data-active={id === document ? '' : undefined} onClick={() => setDocument(id)}>
                <span className="truncate">{label}</span>
              </ToolPaneDocumentTab>)}
            </DocumentTabStrip>
          </div>
        </Case>
        <Case label="Seat browser — slim address bar">
          <ToolPane variant="integrated" className="h-56 w-full" data-catalog-case="seat-browser-slim">
            <ToolPaneBar variant="address-slim"><Button variant="ghost" size="icon-sm" aria-label="Back"><ArrowLeftIcon /></Button><Button variant="ghost" size="icon-sm" aria-label="Forward"><ArrowRightIcon /></Button><Button variant="ghost" size="icon-sm" aria-label="Reload"><RetryIcon /></Button><Input variant="chrome" aria-label="Address" value="https://example.com" readOnly /></ToolPaneBar>
            <ToolPaneBody bleed><ToolPaneMessage>Pages the runtime opens appear here.</ToolPaneMessage></ToolPaneBody>
          </ToolPane>
        </Case>
        <Case label="find bar — a query, a count, no results">
          <div className="flex w-full flex-col" data-catalog-case="find-bar">
            <FindBar label="Find in page" query="zebra" onQueryChange={() => {}} position={2} total={5} onStep={() => {}} onClose={() => {}} />
            <FindBar label="Find in page" query="" onQueryChange={() => {}} position={0} total={0} onStep={() => {}} onClose={() => {}} />
            <FindBar label="Find in page" query="giraffe" onQueryChange={() => {}} position={0} total={0} onStep={() => {}} onClose={() => {}} />
          </div>
        </Case>
        <Case label="integrated tool — page failed to load">
          <ToolPane variant="integrated" className="@container/browser h-56 w-full" data-catalog-case="tool-pane-failure">
            <ToolPaneBar variant="address">http://127.0.0.1:9/</ToolPaneBar>
            <ToolPaneBody bleed>
              <EmptyState
                title="Couldn't reach 127.0.0.1 — the connection was refused"
                description="http://127.0.0.1:9/"
                className="h-full justify-center py-0"
              >
                <Button variant="secondary" size="sm">Try again</Button>
              </EmptyState>
            </ToolPaneBody>
            <Bar rule="top">
              <Text role="meta">Page failed to load</Text>
              <ToolbarGap />
              <Text role="meta" className="hidden @[18rem]/browser:inline">Framed pages only — the desktop app runs a real browser</Text>
            </Bar>
          </ToolPane>
        </Case>
        <Case label="bar — focused pane among several">
          <div className="flex flex-col gap-3">
            <Bar rule="bottom" active><Text role="row">Alpha · Model A</Text></Bar>
            <Bar rule="bottom"><Text role="row">Beta · Model B</Text></Bar>
          </div>
        </Case>
        <Case label="bar — grows for a name that must not truncate">
          <div className="w-72">
            <Bar rule="bottom" grow>
              <Text role="row" className="min-w-0 [overflow-wrap:anywhere]">Alpha, the long-running reviewer of the checkout</Text>
            </Bar>
          </div>
        </Case>
        <Case label="inspector panel">
          <PanelFrame>
            <ToolBodyControls>
              <PanelFilter value={filter} placeholder="Filter changes" onChange={setFilter} />
            </ToolBodyControls>
            <PanelBody>
              <GroupLine left="Today" right="2" />
              <PanelRow title="src/app.ts" sub="Modified" selected trail={<Counts added={4} removed={2} />} />
              <PanelRow mark={<RunDot />} title="Run checks" sub="In progress" />
            </PanelBody>
            <PanelFooter left="2 changes" right="Running" />
          </PanelFrame>
        </Case>
        <Case label="filter bar — over a list">
          <PanelFilterBar filter={<PanelFilter value={filter} placeholder="Filter jobs" onChange={setFilter} />}
            end={<Button variant="ghost" size="icon-sm" aria-label="View"><MoreIcon /></Button>}>
            <Text role="meta">All 5</Text>
          </PanelFilterBar>
        </Case>
        <Case label="panel blocks">
          <Section variant="panel" className="w-full">
            <Card variant="flush">
              <CardViewport size="editor" className="h-24">
                <PatchHeader level="block"><CodeText>src/app.ts</CodeText></PatchHeader>
                <ToolPaneMessage>Block content reaches the card edge.</ToolPaneMessage>
              </CardViewport>
            </Card>
          </Section>
        </Case>
        <Case label="workbench chrome and drop target">
          <WorkbenchCanvas className="relative flex h-56 w-full overflow-hidden">
            <WorkbenchRail data-floating className="w-28 p-3">Rail</WorkbenchRail>
            <ResizeHandle appearance="line" orientation="vertical" value={0.35} onChange={() => {}} />
            <PaneSurface className="relative flex-1 p-3">
              Pane
              <DockDropEdge area="bottom" className="absolute inset-x-0 bottom-0">
                <DockDropTarget active label="Dock in Bottom" />
              </DockDropEdge>
            </PaneSurface>
            <WorkbenchScrim className="pointer-events-none absolute inset-0 opacity-20" />
          </WorkbenchCanvas>
        </Case>
      </div>
      <Rule>
        A tool owns one frame whether it is freestanding or fills a dock. Inspectors use the same
        row, filter, state and facts roles, so selection remains a fill and running remains a dot.
      </Rule>
    </>
  )
}

const sideBySideState = (count: 2 | 4): SideBySideState => {
  const tiles = SIDE_BY_SIDE_KEYS.slice(0, count)
  return { ...emptySideBySide(), tiles, focused: tiles[1] ?? tiles[0] ?? null, seen: tiles }
}

const SideBySideBoard = () => {
  const [barSideBySide,setBarSideBySide]=useState(true)
  const [two, setTwo] = useState(() => sideBySideState(2))
  const [four, setFour] = useState(() => sideBySideState(4))
  const [narrow, setNarrow] = useState(() => sideBySideState(4))
  const [waiting, setWaiting] = useState(() => sideBySideState(2))
  const [waitingTabs, setWaitingTabs] = useState(() => sideBySideState(4))
  const plainStore = useMemo(() => sideBySideStore({ noGoal: true }), [])
  const waitingStore = useMemo(() => sideBySideStore({ noGoal: true, waiting: true }), [])
  const statesStore = useMemo(() => sideBySideStore({ noGoal: true, working: true, stopped: true, ready: true }), [])
  const memberOf = (key: (typeof SIDE_BY_SIDE_KEYS)[number]) => {
    const member = SIDE_BY_SIDE_MEMBERS[SIDE_BY_SIDE_KEYS.indexOf(key)]
    return member ? { nickname: member.nickname, agent: member.agent, model: member.model } : undefined
  }
  const entryOf = (store: AppStore, key: (typeof SIDE_BY_SIDE_KEYS)[number]) => {
    const snapshot = store.getSnapshot()
    const session = snapshot.sessions.get(key)
    if (!session) return null
    return sideBySideTileEntry({
      tint: runtimeTint(snapshot.runtimes.find(info => info.id === session.runtime)),
      // Public catalogue frames keep agent marks neutral even when the staged
      // fixture uses runtime IDs internally to resolve the conversation.
      brand: null,
      busy: isBusy(session),
      waitingForYou: snapshot.approvals.some((approval) => approval.key === key),
      ceiling: seatCeilingOf(session.settings, [], session.runtime, session.id),
      lastTurnStatus: session.turns.at(-1)?.status,
    })
  }
  const grid = (
    state: SideBySideState,
    onChange: Dispatch<SetStateAction<SideBySideState>>,
    paneId: string,
    store: AppStore,
    widthClass = 'h-96 w-full min-w-0',
    sharedComposer = true,
  ) => (
    <StoreProvider store={store}>
      <div className={widthClass}>
        <SideBySide
          state={state}
          onChange={onChange}
          paneId={paneId}
          memberOf={memberOf}
          entryOf={(key) => entryOf(store, key)}
          onOpenMember={() => {}}
          composer={sharedComposer ? shown => <RoomComposer room="preview-room" members={SIDE_BY_SIDE_MEMBERS.map((member, index) => ({key:SIDE_BY_SIDE_KEYS[index]!, peer:{...member, sessionId:member.id, here:true, busy:index === 0, title:null, inbound:'accept' as const, canUseBoard:true, idleOnBoard:false, onTask:null}, busy:index === 0, brand:null, canUseBoard:true, title:null}))}
            defaultAudience={shown} tileLabels={new Map(state.tiles.map((key,index) => [key,String.fromCharCode(65+index)]))} messaging onMessaging={() => Promise.resolve()} onTrouble={() => {}} onPosted={() => {}} /> : undefined}
          conversationProps={{ onChooseProject: () => {}, onSignIn: () => {}, onOpenUsage: () => {}, onOpenRuntimes: () => {} }}
        />
      </div>
    </StoreProvider>
  )
  return (
    <>
      <div className={styles.matrix}>
        <Case label="Team bar — Side by side · pressed">
          <Button variant="ghost" size="icon-sm" aria-label="Side by side" aria-pressed={barSideBySide} onClick={()=>setBarSideBySide(value=>!value)}><SideBySideIcon /></Button>
        </Case>
        <Case label="Team bar — Side by side · disabled with its reason">
          <Button variant="ghost" size="icon-sm" aria-label="Side by side" aria-pressed={false} disabled title="Seat an Agent to show conversations side by side"><SideBySideIcon /></Button>
        </Case>
        <Case className="col-span-full" label="room — Side by side · two members, grid without a composer">{grid(two, setTwo, 'catalog-side-by-side-two', plainStore, undefined, false)}</Case>
        <Case className="col-span-full" label="room — Side by side · two members, waiting for you">{grid(waiting, setWaiting, 'catalog-side-by-side-waiting', waitingStore)}</Case>
        <Case className="col-span-full" label="room — Side by side · four members, tile states and ceiling">{grid(four, setFour, 'catalog-side-by-side-four', statesStore)}</Case>
        <Case label="room — Side by side · narrow tabs">
          {grid(narrow, setNarrow, 'catalog-side-by-side-narrow', plainStore, 'h-96 w-100 max-w-full')}
        </Case>
        <Case className="col-span-2" label="room — Side by side · narrow tabs with a waiting mark">
          {grid(waitingTabs, setWaitingTabs, 'catalog-side-by-side-waiting-tabs', waitingStore, 'h-144 w-80 max-w-full')}
        </Case>
      </div>
      <Rule>A room keeps the members you chose as tiles. Width changes the arrangement; focus stays visible in the tile header.</Rule>
    </>
  )
}

// --- input ------------------------------------------------------------------

const FieldBoard = () => (
  <>
    <Specimen measure="page" caption="InputGroup addons, and Field wiring a hint or an error to its control">
    <div
      className={styles.stack}
      style={{ maxWidth: 420 }}
      data-catalog-variants={INPUT_GROUP_CATALOG_VARIANTS.join(' ')}
      data-catalog-sizes={INPUT_GROUP_CATALOG_SIZES.join(' ')}
      data-catalog-states={INPUT_GROUP_CATALOG_STATES.join(' ')}
      data-catalog-align={INPUT_GROUP_CATALOG_ALIGN.join(' ')}
    >
      {INPUT_GROUP_CATALOG_ALIGN.map((align) => (
        <InputGroup key={align}>
          <InputGroupAddon align={align} data-catalog-align={align}>{align}</InputGroupAddon>
          <InputGroupInput aria-label={`${align} input group`} defaultValue="Value" />
        </InputGroup>
      ))}
      <Field label="Repository" required hint="A local checkout. Worktrees are fine.">
        {(control) => (
          <InputGroup>
            <InputGroupAddon align="inline-start">~/code</InputGroupAddon>
            <InputGroupInput {...control} defaultValue="harnessdesk" />
            <InputGroupAddon align="inline-end">
              Browse
            </InputGroupAddon>
          </InputGroup>
        )}
      </Field>
      <Field label="Branch" error="That branch has uncommitted changes in another worktree.">
        {(control) => (
          <InputGroup>
            <InputGroupAddon align="inline-start">
              <BranchIcon />
            </InputGroupAddon>
            <InputGroupInput {...control} defaultValue="main" />
          </InputGroup>
        )}
      </Field>
      <Field label="Idle timeout" layout="inline" hint="Zero never times out.">
        {(control) => (
          <InputGroup className="w-40">
            <InputGroupInput {...control} defaultValue="30" inputMode="numeric" />
            <InputGroupAddon align="inline-end">minutes</InputGroupAddon>
          </InputGroup>
        )}
      </Field>
      <Field label="Command" hint="Block affixes remain part of the same field contract.">
        {(control) => (
          <InputGroup>
            <InputGroupAddon align="block-start">Shell</InputGroupAddon>
            <InputGroupInput {...control} defaultValue="pnpm verify" />
            <InputGroupAddon align="block-end">Runs in the project root</InputGroupAddon>
          </InputGroup>
        )}
      </Field>
    </div>
    </Specimen>
    <Rule>
      The error replaces the hint rather than stacking under it — the hint said what to type, and the
      reader now knows, because they typed it and it was wrong. <code>Field</code> wires{' '}
      <code>aria-describedby</code> and <code>aria-invalid</code> itself, because that is exactly the
      attribute written on a project&rsquo;s first form and none of the next twelve.
    </Rule>
  </>
)

const StateMarkBoard = () => (
  <>
    <Specimen measure="page" caption="StateMark: one look for each state, on a row’s meta line">
      <div className="flex flex-wrap items-center gap-6">
        <StateMark state="working" details={['2m']}>Working</StateMark>
        <StateMark state="needs">Needs you</StateMark>
        <StateMark state="done" details={['11m']}>Done</StateMark>
        <StateMark state="failed">Failed</StateMark>
        <StateMark state="quiet">Not started</StateMark>
      </div>
    </Specimen>
    <Specimen caption="StateMark whole: a reason that has a card’s width is read, so it wraps">
      <StateMark state="needs" whole>Verify out of date: a commit landed after the last check</StateMark>
    </Specimen>
  </>
)

const StepperBoard = () => {
  const [current, setCurrent] = useState(1)
  return (
    <>
      <Specimen measure="page" caption="Stepper, horizontal and vertical, driven by one current step">
      <div className={styles.stack} style={{ maxWidth: 560 }}>
        <Stepper steps={SETUP_STEPS} current={current} />
        <div className={styles.caseBody}>
          <Button variant="outline" size="sm" onClick={() => setCurrent((n) => Math.max(0, n - 1))}>
            Back
          </Button>
          <Button
            size="sm"
            onClick={() => setCurrent((n) => Math.min(SETUP_STEPS.length, n + 1))}
          >
            Next
          </Button>
        </div>
        <Stepper steps={SETUP_STEPS} current={current} orientation="vertical" />
      </div>
      </Specimen>
      <Rule>
        Worth drawing only when the steps are ordered, cannot be skipped, and the number remaining
        changes whether someone starts. Done steps show a tick rather than their number: once a step
        is behind you, its position is not the fact you want.
      </Rule>
    </>
  )
}

const EmptyBoard = () => (
  <>
    <div className={styles.stack} style={{ maxWidth: 560 }}>
      <Section>
        <SectionBody>
          <EmptyState
            icon={<AgentIcon />}
            title="No runtime on this workspace"
            description="Pick where the first session should run. You can add the rest later."
            footer="Nothing is written to the repo until you approve it."
          >
            <ChoiceRow
              icon={
                <IconTile tint="blue" size="lg" shape="round">
                  <AgentIcon />
                </IconTile>
              }
              title="Claude Code"
              description="Signed in · Opus 5 · 3 workspaces"
            />
            <ChoiceRow
              icon={
                <IconTile tint="violet" size="lg" shape="round">
                  <ExtensionIcon />
                </IconTile>
              }
              title="Add from the registry"
              description="Eleven runtimes speak ACP"
            />
          </EmptyState>
        </SectionBody>
      </Section>
      <Section>
        <SectionBody>
          <EmptyState tight icon={<SearchIcon />} title="No sessions match" description="Try a shorter query." />
        </SectionBody>
      </Section>
      <div className="flex flex-col gap-1">
        <Text role="meta">inline — inside a list, a column or a pane</Text>
        <div className="flex min-h-24 flex-col rounded-(--hd-radius-lg) bg-(--hd-muted) p-3">
          <EmptyState variant="inline" className="mt-auto" title="Nothing here" />
        </div>
      </div>
      <div className="flex flex-col gap-1">
        <Text role="meta">row — one row of a Rows card</Text>
        <Rows>
          <EmptyState variant="row" title="No presets yet" description="Set a session up the way you like, then save it here." />
        </Rows>
        <Rows>
          <EmptyState
            variant="row"
            icon={<SearchIcon size={15} />}
            title="Nothing here matches “retry”"
            description="Search covers the name, the opening message and the folder."
          />
        </Rows>
      </div>
      {/* The conversation pane's three shapes: a pane-filling column, a
          content-height column beside an early notice, and the loading row. */}
      <div className="flex flex-col gap-1">
        <Text role="meta">conversation pane — full height, beside a notice, and loading</Text>
        <div className="flex h-48 rounded-(--hd-radius-lg) border border-(--hd-border)">
          <ConversationEmptyState data-catalog-variant="column">
            <Text as="div" role="page" weight="medium">What should we build?</Text>
            <Text as="p" role="prose" className="m-0">
              Describe a task.
            </Text>
            <ConversationEmptyAside><Text as="span" role="meta">A line that arrives late hangs below</Text></ConversationEmptyAside>
          </ConversationEmptyState>
        </div>
        <div className="flex h-64 flex-col rounded-(--hd-radius-lg) border border-(--hd-border)">
          <ConversationEmptyState height="content" data-catalog-variant="content">
            <Text as="div" role="page" weight="medium">What should we build?</Text>
            <Text as="p" role="prose" className="m-0">
              Describe a task.
            </Text>
          </ConversationEmptyState>
          <ToolPaneNotice tone="warning">A tool was unavailable when this conversation opened.</ToolPaneNotice>
        </div>
        <div className="flex h-32 rounded-(--hd-radius-lg) border border-(--hd-border)">
          <ConversationEmptyState row data-catalog-variant="row">
            <Spinner size="sm" tone="brand" />
            <Text role="prose" ink="muted">Loading transcript…</Text>
          </ConversationEmptyState>
        </div>
      </div>
    </div>
    <Rule>
      An empty state is a menu, not an apology: it takes the space the missing content would have
      occupied and spends it saying what could fill it. On a <code>ChoiceRow</code> the second line
      is always earned — the reader is choosing between options whose names cannot tell them apart.
      Three shapes, one per place: <code>panel</code> owns a page or pane, <code>inline</code> is one
      muted line in a list or column, <code>row</code> is a quiet row in a card. A navigation tree
      never carries one under a node, and when the header already holds the primary action the empty
      state&apos;s own action is secondary.
    </Rule>
  </>
)

// --- the board --------------------------------------------------------------

const KanbanBoard = () => (
    <>
      <Board>
        {COLUMNS.map((column) => (
          <BoardColumn
            key={column.id}
            title={column.title}
            count={column.tasks.length}
            onAdd={() => undefined}
            addLabel="Add intent"
            actions={<BoardMenuButton />}
          >
            {column.tasks.map((task) => (
              <BoardCard
                key={task.id}
                title={task.title}
                assignees={task.assignees}
                priority={task.priority}
                tag={task.tag}
                attachments={task.attachments}
                comments={task.comments}
                actions={<BoardMenuButton />}
              />
            ))}
          </BoardColumn>
        ))}
      </Board>
      <Board derived className="mt-3">
        <BoardColumn title="Needs you" count={1}>
          <BoardCard title="Confirm the retry budget" aside="#2" attention={<StateMark state="needs" whole>Changes the public setting</StateMark>}
            owner={<Text role="muted">Unassigned</Text>} standing={<StateMark state="quiet">4m</StateMark>} actions={<BoardMenuButton />} />
        </BoardColumn>
        <BoardColumn title="Working" count={1}>
          <BoardCard title="Ship the retry coverage" aside="#1"
            owner={<Text role="muted">Writer</Text>} standing={<StateMark state="working">2m</StateMark>} actions={<BoardMenuButton />} />
        </BoardColumn>
        <BoardColumn title="In review" count={0} />
      </Board>
      <Rule>
        A card&rsquo;s column is its state, so no card repeats it — every card says who has it, how
        urgent it is and how much conversation it has collected, and none of them says &ldquo;in
        progress&rdquo;. A column takes no colour: a red &ldquo;Blocked&rdquo; column pushes every
        card in it into a verdict it has not earned, and a card sitting there three days starts to
        read as an incident. Only a card says what it needs, through <code>attention</code> or{' '}
        <code>priority</code>. Unassigned is
        said out loud, because an unassigned card and a card whose avatars failed to load look
        identical otherwise. A derived board reports facts and therefore offers no way to add or
        move one; a column of it with nothing in it is its name and its count, with no box under
        them.
      </Rule>
    </>
)

// --- charts -----------------------------------------------------------------

const SparkBoard = () => (
  <>
    <div className={styles.matrix}>
      <Case label="sparkline, with area">
        <Sparkline values={SESSIONS_TREND} tint="blue" />
      </Case>
      <Case label="two series share a frame — no area">
        <div className="relative w-full">
          <Sparkline values={SESSIONS_TREND} tint="blue" area={false} />
          <Sparkline
            values={SPEND_BY_DAY}
            tint="orange"
            area={false}
            className="absolute inset-0"
          />
        </div>
      </Case>
      <Case label="bars, one highlighted">
        <Bars values={SPEND_BY_DAY} tint="teal" highlight={8} />
      </Case>
      <Case label="donut, with the total in the hole">
        <Donut
          slices={[
            { label: 'Claude Code', value: 46, tint: 'blue' },
            { label: 'Codex', value: 28, tint: 'teal' },
            { label: 'Cursor', value: 17, tint: 'violet' },
            { label: 'DSH', value: 9, tint: 'orange' },
          ]}
          size={104}
        >
          <div className="text-base font-semibold tabular-nums">100</div>
        </Donut>
      </Case>
      <Case label="ticks — a strip index, the asked and the answered">
        <div className="flex w-10 flex-col gap-2">
          <Tick emphasis="strong" className="w-3" />
          <Tick className="w-2" />
          <Tick emphasis="strong" className="w-5" />
          <Tick className="w-2" />
        </div>
      </Case>
    </div>
    <Rule>
      Not a charting library and not trying to be one: no axes, no legend, no dependency. The job is
      the one a full chart does badly — sitting next to a figure and showing its shape, so a number
      gains &ldquo;and it dipped in March&rdquo; without costing a second card. Series take a tint,
      because a line is not green because things are going well.
    </Rule>
  </>
)


const CHART_SERIES = [
  { key: 'claude', label: 'Claude Code', tint: 'blue' as const },
  { key: 'codex', label: 'Codex', tint: 'teal' as const },
]

const CHART_DAYS = [18, 24, 0, 0, 31, 44, 29, 52, 38, 0, 41, 63, 47, 35].map((total, index) => ({
  label: `Day ${index + 1}`,
  total,
  parts: [total * 0.72, total * 0.28],
}))

/**
 * The same fourteen days, with the first two before the ledger's own
 * coverage — hatched rather than a priced zero — and a dashed ghost line for
 * the fourteen days before that, aligned by day index rather than calendar
 * day (`lib/ledger.ts`'s `alignGhost`).
 */
const CHART_DAYS_WITH_GAP = CHART_DAYS.map((bucket, index) => ({
  ...bucket,
  unknown: index < 2,
}))
const CHART_GHOST = [12, 19, 9, 6, 27, 39, 24, 46, 33, 8, 36, 55, 41, 30]
const CHART_TICKS: readonly [number, number, number] = [0, 32, 63]

/**
 * "When it ran"'s own board — the same `HeatGrid`/`HeatLegend` the Dashboard
 * mounts, fed hand-built ledgers rather than a live store: this page loads
 * with no store at all (`main.tsx`), the same boundary that keeps every
 * whole-screen surface behind a lazy split. The Dashboard's own board is
 * `surface.dashboard`, which mounts the real `Usage` (and so the real
 * `UsageActivity` band, live) once opened — this board exists for the piece
 * that band is built from.
 */
const HEAT_NOW = new Date('2026-09-20T12:00:00').getTime()
const HEAT_CLAUDE = runtimeId('claude')
const HEAT_CODEX = runtimeId('codex')

const heatLedger = ({ days, notScanned = 0, unpricedDay = false }: { days: number; notScanned?: number; unpricedDay?: boolean }): LedgerReport => {
  const midnight = new Date(HEAT_NOW)
  midnight.setHours(0, 0, 0, 0)
  const start = midnight.getTime()
  const daily: LedgerDay[] = []
  for (let index = days - 1; index >= 0; index -= 1) {
    if (index >= days - notScanned) continue
    const date = new Date(start)
    date.setDate(date.getDate() - index)
    const day = date.getTime()
    const weekend = [0, 6].includes(date.getDay())
    if (weekend && index % 3 !== 0) continue
    const wobble = 0.5 + ((index * 37) % 100) / 100
    const swell = index === 4 ? 3 : 1
    daily.push({ day, runtime: HEAT_CLAUDE, cost: unpricedDay && index === 2 ? 0 : 6 * wobble * swell, tokens: 520_000 * wobble * swell })
    if (index % 2 === 0 && !(unpricedDay && index === 2)) daily.push({ day, runtime: HEAT_CODEX, cost: 1.6 * wobble, tokens: 140_000 * wobble })
  }
  return {
    days,
    currency: 'USD',
    totalCost: daily.reduce((sum, entry) => sum + entry.cost, 0),
    totalTokens: daily.reduce((sum, entry) => sum + entry.tokens, 0),
    provenance: 'listPrice',
    coverage: { priced: daily.length, unpriced: unpricedDay ? 1 : 0, unmetered: 0, estimated: 0, daysCovered: days - notScanned, daysRequested: days },
    rows: [],
    daily,
    scannedAt: HEAT_NOW,
  } as LedgerReport
}

/** The year grid, transposed from `buildYearGrid`'s weeks-of-weekdays into `HeatGrid`'s rows-of-weeks. */
const heatYearRows = (ledger: LedgerReport | null, metric: HeatMetric): { rows: HeatGridRow[]; columns: number } => {
  const grid = buildYearGrid(ledger, HEAT_NOW)
  const levelOf = yearLevels(grid.weeks.flatMap((week) => week.filter((cell): cell is HeatCell => cell !== null)), metric)
  const rows = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((name, weekday) => ({
    key: name,
    cells: grid.weeks.map((week) => {
      const cell = week[weekday]
      return cell ? toGridCell(cell, metric, levelOf) : null
    }),
  }))
  return { rows, columns: grid.weeks.length }
}

const heatAgentRows = (ledger: LedgerReport | null, metric: HeatMetric, byId: Readonly<Record<string, string>>): { rows: HeatGridRow[]; columns: number } => {
  const cells = buildYearGrid(ledger, HEAT_NOW).weeks.slice(-13).flatMap((week) => week.filter((cell): cell is HeatCell => cell !== null))
  const agentRows = buildAgentRows(cells, metric)
  const levelOf = agentLevels(agentRows, metric)
  const rows = agentRows.map((row) => ({
    key: String(row.runtime),
    header: <Text role="meta">{byId[String(row.runtime)] ?? String(row.runtime)}</Text>,
    cells: row.cells.map((cell) => toGridCell(cell, metric, levelOf, { rowKey: String(row.runtime) })),
  }))
  return { rows, columns: cells.length }
}

const heatHourRows = (ledger: LedgerReport): { rows: HeatGridRow[]; columns: number; columnLabels: { index: number; label: string }[] } => {
  const grid = buildHourGrid(ledger, 'tokens')
  return {
    rows: grid.cells.map((cells, weekday) => ({
      key: WEEKDAY_NAMES[weekday] ?? String(weekday),
      header: [0, 2, 4].includes(weekday) ? <Text role="meta">{WEEKDAY_NAMES[weekday]?.slice(0, 3)}</Text> : undefined,
      cells: cells.map((cell) => toHourGridCell(cell, grid.levelOf)),
    })),
    columns: 24,
    columnLabels: [
      { index: 0, label: '12a' },
      { index: 6, label: '6a' },
      { index: 12, label: '12p' },
      { index: 18, label: '6p' },
    ],
  }
}

const heatHourLedger = (): LedgerReport => ({
  ...heatLedger({ days: 365, notScanned: 40 }),
  hourly: Array.from({ length: 7 * 24 }, (_, index) => {
    const weekday = Math.floor(index / 24)
    const hour = index % 24
    const daytime = hour >= 9 && hour < 19
    const weekend = weekday === 0 || weekday === 6
    const factor = (weekend ? 0.25 : 1) * (daytime ? 1 : 0.22) * (0.65 + ((index * 31) % 35) / 100)
    return [
      { runtime: HEAT_CLAUDE, weekday, hour, requests: Math.round(36 * factor), tokens: Math.round(2_100_000 * factor) },
      { runtime: HEAT_CODEX, weekday, hour, requests: Math.round(19 * factor), tokens: Math.round(1_050_000 * factor) },
    ]
  }).flat(),
  coverage: {
    ...heatLedger({ days: 365, notScanned: 40 }).coverage,
    hoursKnownFor: [HEAT_CLAUDE, HEAT_CODEX],
  },
})

const HEAT_AGENT_NAMES: Readonly<Record<string, string>> = { [String(HEAT_CLAUDE)]: 'Claude Code', [String(HEAT_CODEX)]: 'Codex' }

const heatLevelTitle = (level: 0 | 1 | 2 | 3 | 4): string => (level === 0 ? 'Nothing' : `Level ${level} of 4`)

const ChartKitBoard = () => {
  const heatNoData = heatYearRows(null, 'tokens')
  const heatOneDay = heatYearRows(heatLedger({ days: 30, notScanned: 29 }), 'tokens')
  const heatFullYear = heatYearRows(heatLedger({ days: 365, notScanned: 40 }), 'tokens')
  const heatByAgent = heatAgentRows(heatLedger({ days: 365, notScanned: 40 }), 'tokens', HEAT_AGENT_NAMES)
  const heatByHour = heatHourRows(heatHourLedger())
  const heatCostUnpriced = heatYearRows(heatLedger({ days: 60, unpricedDay: true }), 'cost')

  return (
  <>
    <div className={styles.matrix}>
      <Case label="what is left — a countable budget">
        <div className="flex w-full flex-col gap-2">
          <SegmentMeter percent={64} label="Weekly" />
          <SegmentMeter percent={12} tone="warning" label="Weekly, low" />
          <SegmentMeter percent={0} tone="danger" label="Weekly, spent" />
          <SegmentMeter percent={null} label="Never reported" />
        </div>
      </Case>
      <Case label="a distribution — one continuous share, not a budget">
        <div className="w-full">
          <SegmentMeter
            label="Where it went, by share"
            parts={[
              { key: 'claude', tint: 'blue', value: 46 },
              { key: 'codex', tint: 'teal', value: 28 },
              { key: 'cursor', tint: 'violet', value: 17 },
              { key: 'other', tint: 'orange', value: 9 },
            ]}
          />
        </div>
      </Case>
      <Case label="will it last — actual against an even burn">
        <div className="w-full">
          <BurnDown
            elapsed={0.55}
            left={12}
            projectedAt={0.61}
            projectedLeft={0}
            tone="warning"
            label="Weekly: 12% left with 45% of the window to go"
          />
          <ChartAxis start="Sep 2" end="Sep 9" now={0.55} />
        </div>
      </Case>
      <Case label="a pace, as a standing rather than a sentence">
        <div className="flex flex-wrap items-center gap-2">
          <PaceBadge status="conserving" margin={14} word="conserving" />
          <PaceBadge status="onPace" margin={1} word="on pace" />
          <PaceBadge status="overPace" margin={-33} word="overspending" tone="warning" />
          <PaceBadge status="spent" word="spent" tone="danger" />
        </div>
      </Case>
    </div>
    <div className={styles.matrix}>
      <Case label="a quantity per day, split by whoever spent it">
        <ChartFrame className="w-full">
          <ChartCard>
            <ChartHead>
              <div>
                <ChartTitle>$1,450</ChartTitle>
                <ChartHint>Last 14 days — hover or use ← → to read a day.</ChartHint>
              </div>
            </ChartHead>
            <div className="mt-3">
              <DayColumns
                buckets={CHART_DAYS}
                series={CHART_SERIES}
                format={(value) => `$${value.toFixed(2)}`}
                label="Spend per day"
              />
              <ChartAxis start="Aug 24" end="Sep 6" />
              <ChartKeys>
                {CHART_SERIES.map((entry) => (
                  <ChartKey key={entry.key} tint={entry.tint} label={entry.label} />
                ))}
              </ChartKeys>
            </div>
          </ChartCard>
          <ChartFoot>List-price equivalent · 146.6M tokens · 22 of 30 days scanned</ChartFoot>
        </ChartFrame>
      </Case>
    </div>
    <div className={styles.matrix}>
      <Case label="bars — a ghost line for the previous period, and two days before coverage">
        <ChartFrame className="w-full">
          <ChartCard>
            <ChartHead>
              <div>
                <ChartTitle>$465</ChartTitle>
                <ChartHint>Last 14 days — hover or use ← → to read a day.</ChartHint>
              </div>
            </ChartHead>
            <div className="mt-3">
              <DayColumns
                buckets={CHART_DAYS_WITH_GAP}
                series={CHART_SERIES}
                format={(value) => `$${value.toFixed(2)}`}
                label="Spend per day"
                ghost={CHART_GHOST}
                today={CHART_DAYS_WITH_GAP.length - 1}
                axisTicks={CHART_TICKS}
              />
              <ChartAxis start="Aug 24" end="Sep 6" />
              <ChartKeys>
                {CHART_SERIES.map((entry) => (
                  <ChartKey key={entry.key} tint={entry.tint} label={entry.label} />
                ))}
              </ChartKeys>
            </div>
          </ChartCard>
        </ChartFrame>
      </Case>
      <Case label="line — the same window, one area line and its ghost">
        <ChartFrame className="w-full">
          <ChartCard>
            <ChartHead>
              <div>
                <ChartTitle>$465</ChartTitle>
                <ChartHint>Last 14 days, as a line rather than stacked columns.</ChartHint>
              </div>
            </ChartHead>
            <div className="mt-3">
              <DayColumns
                buckets={CHART_DAYS_WITH_GAP}
                series={CHART_SERIES}
                format={(value) => `$${value.toFixed(2)}`}
                label="Spend per day"
                mode="line"
                ghost={CHART_GHOST}
                today={CHART_DAYS_WITH_GAP.length - 1}
                axisTicks={CHART_TICKS}
              />
              <ChartAxis start="Aug 24" end="Sep 6" />
            </div>
          </ChartCard>
        </ChartFrame>
      </Case>
    </div>
    <div className={styles.matrix}>
      <Case label="a calendar heatmap — no data, one day, a not-scanned stretch">
        <div className="flex flex-col gap-3">
          <HeatGrid label="No data" rows={heatNoData.rows} columns={heatNoData.columns} minCellPx={5} />
          <HeatGrid label="One day" rows={heatOneDay.rows} columns={heatOneDay.columns} minCellPx={5} />
        </div>
      </Case>
      <Case label="a full year">
        <div className="w-full">
          <HeatGrid label="A year" rows={heatFullYear.rows} columns={heatFullYear.columns} minCellPx={5} />
          <div className="mt-2">
            <HeatLegend levelTitle={heatLevelTitle} />
          </div>
        </div>
      </Case>
    </div>
    <div className={styles.matrix}>
      <Case label="by runtime — one row each, sorted by total">
        <HeatGrid label="By runtime" rows={heatByAgent.rows} columns={heatByAgent.columns} minCellPx={7} />
      </Case>
      <Case label="cost, with a day the ledger can't price">
        <HeatGrid label="Cost, unpriced day included" rows={heatCostUnpriced.rows} columns={heatCostUnpriced.columns} minCellPx={5} />
      </Case>
    </div>
    <div className={styles.matrix}>
      <Case label="by hour — local weekday and hour">
        <div className="flex w-full flex-col gap-3">
          <HeatGrid
            label="Tokens by local weekday and hour"
            rows={heatByHour.rows}
            columns={heatByHour.columns}
            columnLabels={heatByHour.columnLabels}
            minCellPx={7}
          />
          <HeatLegend levelTitle={heatLevelTitle} showNotScanned={false} />
        </div>
      </Case>
      <Case label="no hourly data">
        <EmptyState tight title="No hours recorded yet" />
      </Case>
    </div>
    <Rule>
      The other size of chart: the one that is the subject of its own panel. The frame is a hairline
      round a 3px gutter of the muted ground, so the header and the axis sit visibly outside the
      plotting area rather than on one continuous surface. Every mark takes plain numbers — the
      arithmetic lives in <code>lib/</code> and is tested without a browser. A meter takes a{' '}
      <em>tone</em> because &ldquo;12% left&rdquo; is a claim about condition; a series takes a{' '}
      <em>tint</em> because &ldquo;which runtime&rdquo; identifies and does not judge. Two rules the
      marks hold that no token can: a meter fills with what is <em>left</em>, and a figure nobody
      reported is drawn hollow rather than as zero.
    </Rule>
    <Rule>
      <code>DayColumns</code> draws either shape from the same props: stacked bars, or one accent
      area line, both able to carry a dashed ghost line for the previous period (index-aligned,
      broken rather than bridged across a gap the ledger cannot answer for), an emphasised marker
      on today, and the same hatch the calendar heatmap uses for a day before its own coverage —
      never an empty, priced day. An optional three-tick y-axis scales either mode to a round
      ceiling instead of the tallest bar, so a bar is never drawn touching the frame as though it
      were clipped. <code>SegmentMeter</code>'s <code>parts</code> mode is the same 10px bar drawn
      as a continuous <em>distribution</em> — &ldquo;which slice is biggest&rdquo; — rather than a
      countable budget: the Dashboard's &ldquo;Where it went&rdquo; reading, in place of a doughnut
      whose slice count this kit's own rule already limits.
    </Rule>
    <Rule>
      The calendar heatmap — <code>design/ui/heat-grid.tsx</code>, mounted as the Dashboard's
      &ldquo;When it ran&rdquo; band (<code>components/UsageActivity.tsx</code>, live on the Dashboard
      surface board) — levels its cells from the data's own quartiles rather than a fixed scale, so
      one outlier day cannot wash out the rest of the grid. Not-scanned and zero are drawn
      separately. A hatch marks a date with no record. An outlined cell marks activity with an unavailable price.
    </Rule>
  </>
  )
}

/**
 * The Overview strip (`components/usage/OverviewStrip.tsx`) — Paid, Value,
 * Turns and Tokens for the same 7/30/90-day window the Spend chart draws.
 * Mounted here as the production component, fed hand-built reports and a
 * ledger rather than a live store — the same boundary `ChartKitBoard`'s own
 * doc comment names: this page loads with no store at all (`main.tsx`), and
 * `OverviewStrip` never reaches for one, so the real component is the
 * fixture. `docs/usage-dashboard.md`, "The Overview strip".
 */
const STRIP_NOW = new Date('2026-09-20T18:00:00').getTime()
const STRIP_CLAUDE = runtimeId('claude')
const STRIP_CODEX = runtimeId('codex')

const stripLedger = ({
  range,
  turnsPartial = false,
}: {
  range: number
  turnsPartial?: boolean
}): LedgerReport => {
  const midnight = new Date(STRIP_NOW)
  midnight.setHours(0, 0, 0, 0)
  const daily: LedgerDay[] = []
  for (let index = 0; index < range; index += 1) {
    const day = midnight.getTime() - index * 86_400_000
    const claudeTurns = 3 + (index % 3)
    const codexTurns = 2 + (index % 2)
    daily.push({
      day,
      runtime: STRIP_CLAUDE,
      cost: 8 + (index % 5),
      tokens: 12_400 + index * 41,
      turns: turnsPartial ? undefined : claudeTurns,
      input: 6_200,
      output: 5_800,
      cacheRead: 14_100,
      cacheWrite: 240,
      requests: 6,
    })
    daily.push({
      day,
      runtime: STRIP_CODEX,
      cost: 5 + (index % 3),
      tokens: 9_100 + index * 29,
      turns: codexTurns,
      input: 4_300,
      output: 4_900,
      cacheRead: 9_050,
      cacheWrite: 110,
      requests: 4,
    })
  }
  const sum = (pick: (entry: LedgerDay) => number | undefined): number =>
    daily.reduce((total, entry) => total + (pick(entry) ?? 0), 0)
  const sumFor = (runtime: RuntimeId, pick: (entry: LedgerDay) => number | undefined): number =>
    daily
      .filter((entry) => entry.runtime === runtime)
      .reduce((total, entry) => total + (pick(entry) ?? 0), 0)
  // One row per runtime — real ledger rows, not `[]`, so `ledgerRuntimeIds`
  // (`lib/overview-strip.ts`) has something to name: the Turns and Tokens
  // captions both read the runtimes the ledger has *rows* for, not the
  // accounts in scope.
  const rows: LedgerRow[] = [STRIP_CLAUDE, STRIP_CODEX].map((runtime) => ({
    key: String(runtime),
    label: String(runtime),
    runtime,
    tokens: sumFor(runtime, (entry) => entry.tokens),
    cost: sumFor(runtime, (entry) => entry.cost),
    hasUnpriced: false,
  }))
  return {
    days: range,
    currency: 'USD',
    totalCost: sum((entry) => entry.cost),
    totalTokens: sum((entry) => entry.tokens),
    provenance: 'listPrice',
    coverage: {
      priced: daily.length,
      unpriced: 0,
      unmetered: 0,
      estimated: 0,
      daysCovered: range,
      daysRequested: range,
      earliestDay: midnight.getTime() - (range + 60) * 86_400_000,
      turnsKnownFor: turnsPartial ? [STRIP_CLAUDE] : [STRIP_CLAUDE, STRIP_CODEX],
    },
    rows,
    daily,
    scannedAt: STRIP_NOW,
    totals: {
      input: sum((entry) => entry.input),
      output: sum((entry) => entry.output),
      cacheRead: sum((entry) => entry.cacheRead),
      cacheWrite: sum((entry) => entry.cacheWrite),
      reasoning: 0,
      requests: sum((entry) => entry.requests),
      turns: turnsPartial ? undefined : sum((entry) => entry.turns),
    },
  }
}

const stripReport = (runtime: RuntimeId, account: string, billing?: UsageBilling): UsageReport => ({
  runtime,
  account,
  plan: 'Pro',
  lanes: [],
  credits: null,
  spend: null,
  reached: null,
  source: { kind: 'runtime', label: 'from its own cache' },
  fetchedAt: STRIP_NOW,
  staleAfterMs: 300_000,
  error: null,
  billing,
})

const MONTHLY_FEE = (amount: number, currency = 'USD'): UsageBilling => ({
  kinds: ['windows'],
  fee: { amount, currency, period: 'month', source: 'user' },
})

/** One case's own reports, ledger and (twice-as-wide) previous-period ledger. */
const StripCase = ({
  reports,
  ledger,
  range = 30,
}: {
  reports: readonly UsageReport[]
  ledger: LedgerReport | null
  range?: number
}) => {
  const [metric, setMetric] = useState<StripMetric>('value')
  const wideLedger = ledger ? stripLedger({ range: range * 2, turnsPartial: ledger.totals?.turns === undefined }) : null
  return (
    <OverviewStrip
      reports={reports}
      ledger={ledger}
      wideLedger={wideLedger}
      range={range}
      now={STRIP_NOW}
      metric={metric}
      onMetricChange={setMetric}
      onOpenPlan={() => {}}
    />
  )
}

const OverviewStripBoard = () => (
  <>
    <div className={styles.matrix}>
      <Case label="every account priced — Paid, Value, Turns and Tokens all known">
        <StripCase
          reports={[
            stripReport(STRIP_CLAUDE, 'work', {
              ...MONTHLY_FEE(20),
              overage: { enabled: true, spent: 4.2, currency: 'USD' },
            }),
            stripReport(STRIP_CODEX, 'work', MONTHLY_FEE(20)),
          ]}
          ledger={stripLedger({ range: 30 })}
        />
      </Case>
      <Case label="fee not set for one of two accounts">
        <StripCase
          reports={[
            stripReport(STRIP_CLAUDE, 'work', MONTHLY_FEE(20)),
            stripReport(STRIP_CODEX, 'work', { kinds: ['windows'] }),
          ]}
          ledger={stripLedger({ range: 30 })}
        />
      </Case>
    </div>
    <div className={styles.matrix}>
      <Case label="no account has a fee set — Paid reads “—”">
        <StripCase
          reports={[
            stripReport(STRIP_CLAUDE, 'work', { kinds: ['windows'] }),
            stripReport(STRIP_CODEX, 'work', { kinds: ['windows'] }),
          ]}
          ledger={stripLedger({ range: 30 })}
        />
      </Case>
      <Case label="turns known for only one of two runtimes">
        <StripCase
          reports={[
            stripReport(STRIP_CLAUDE, 'work', MONTHLY_FEE(20)),
            stripReport(STRIP_CODEX, 'work', MONTHLY_FEE(20)),
          ]}
          ledger={stripLedger({ range: 30, turnsPartial: true })}
        />
      </Case>
    </div>
    <div className={styles.matrix}>
      <Case label="two accounts, two currencies — the main one leads, the other is named">
        <StripCase
          reports={[
            stripReport(STRIP_CLAUDE, 'work', MONTHLY_FEE(20, 'USD')),
            stripReport(STRIP_CODEX, 'eu', MONTHLY_FEE(18, 'EUR')),
          ]}
          ledger={stripLedger({ range: 30 })}
        />
      </Case>
      <Case label="nothing scanned yet — every figure is “—”, never $0">
        <StripCase
          reports={[stripReport(STRIP_CLAUDE, 'work', MONTHLY_FEE(20)), stripReport(STRIP_CODEX, 'work', MONTHLY_FEE(20))]}
          ledger={null}
        />
      </Case>
    </div>
    <div className={styles.matrix}>
      <Case label="Value costs less than Paid — the ×paid chip is amber, never green">
        <StripCase
          reports={[
            stripReport(STRIP_CLAUDE, 'work', MONTHLY_FEE(260)),
            stripReport(STRIP_CODEX, 'work', MONTHLY_FEE(260)),
          ]}
          ledger={stripLedger({ range: 30 })}
        />
      </Case>
      <Case label="overage spent this cycle, shown beside Paid rather than folded in">
        <StripCase
          reports={[
            stripReport(STRIP_CLAUDE, 'work', {
              ...MONTHLY_FEE(20),
              overage: { enabled: true, spent: 50, currency: 'USD' },
            }),
            stripReport(STRIP_CODEX, 'work', MONTHLY_FEE(20)),
          ]}
          ledger={stripLedger({ range: 30 })}
        />
      </Case>
    </div>
    <Rule>
      Every figure here comes from the real <code>OverviewStrip</code>, fed the same
      <code>LedgerReport</code>/<code>UsageReport</code> shapes <code>Usage.tsx</code> loads — nothing on this board
      is redrawn by hand. Paid is never $0 for an account with no fee set: it is left out of the sum and
      counted in the caption instead (&ldquo;fee not set for N&rdquo;, linking to that account's own Plan
      card), and the figure itself reads &ldquo;—&rdquo; only when <em>no</em> account in scope has one. Paid
      carries no delta of its own — there is no billing history yet to compare a past Paid against — and
      overage spent this cycle is folded into the figure only when its own cycle started at or after the
      window opened; otherwise it is named beside the figure (&ldquo;+ $50 overage this cycle&rdquo;),
      never dropped. Value's ratio and Turns' per-turn price against Paid only appear when every account
      in scope has a fee, in one currency, matching the ledger's own — otherwise Value falls back to a
      plain per-day average and Turns to its own coverage caption, and the ratio chip is neutral at 1× or
      above and amber below it, never green (there is no state this figure calls good news). Value, Turns
      and Tokens are also a <code>ToggleGroup</code>: clicking one switches the Spend chart below between
      cost, turns and tokens per day (<code>lib/ledger.ts</code>'s <code>stackDailyMetric</code>).
    </Rule>
  </>
)

// --- what the registry brought ---------------------------------------------

const AdoptedBoard = () => {
  const [ratio, setRatio] = useState(0.55)
  const rows = [
    { id: 'a', session: 'Migrate the auth callers', agent: 'Claude Code', spend: 84 },
    { id: 'b', session: 'Integration tests', agent: 'Codex', spend: 41 },
    { id: 'c', session: 'Release notes', agent: 'Cursor', spend: 12 },
  ]
  const compare = {
    session: (x: (typeof rows)[number], y: (typeof rows)[number]) => x.session.localeCompare(y.session),
    spend: (x: (typeof rows)[number], y: (typeof rows)[number]) => x.spend - y.spend,
  }
  const { sort, toggle, sorted } = useTableSort(rows, compare)
  const pick = useTableSelection(rows.map((one) => one.id))
  const [theme, setTheme] = useState('system')

  return (
    <>
      <div
        className={styles.matrix}
        data-marker-catalog-variants={MARKER_CATALOG_VARIANTS.join(' ')}
        data-marker-catalog-sizes={MARKER_CATALOG_SIZES.join(' ')}
        data-marker-catalog-states={MARKER_CATALOG_STATES.join(' ')}
      >
        <Case label="marker &mdash; three variants, was one">
          <div className="flex w-full flex-col">
            {MARKER_CATALOG_VARIANTS.map((variant) => (
              <Marker key={variant} variant={variant} data-catalog-variant={variant}>
                <MarkerIcon>{variant === 'border' ? <FolderIcon /> : <BranchIcon />}</MarkerIcon>
                <MarkerContent>{variant === 'separator' ? 'Context compacted' : 'Explored 4 files'}</MarkerContent>
              </Marker>
            ))}
          </div>
        </Case>

        <Case label="breadcrumb">
          <Breadcrumb>
            <BreadcrumbList>
              <BreadcrumbItem>
                <BreadcrumbLink href="#">harnessdesk</BreadcrumbLink>
              </BreadcrumbItem>
              <BreadcrumbSeparator />
              <BreadcrumbItem>
                <BreadcrumbEllipsis />
              </BreadcrumbItem>
              <BreadcrumbSeparator />
              <BreadcrumbItem>
                <BreadcrumbPage>tone.ts</BreadcrumbPage>
              </BreadcrumbItem>
            </BreadcrumbList>
          </Breadcrumb>
        </Case>

        <Case label="radio-group &mdash; arrows move between these">
          <RadioGroup value={theme} onValueChange={(next) => setTheme(String(next))} aria-label="Theme">
            {['system', 'light', 'dark'].map((one) => (
              <label key={one} className="flex items-center gap-2 text-base">
                <RadioGroupItem value={one} />
                {one}
              </label>
            ))}
          </RadioGroup>
        </Case>

        <Case label="resize handle &mdash; focus it, then arrow">
          <div className="flex h-16 w-full overflow-hidden rounded-(--hd-radius-sm) border border-(--hd-border)">
            <div
              className="grid place-items-center bg-(--hd-muted) text-xs text-(--hd-muted-foreground)"
              style={{ flexBasis: `${ratio * 100}%` }}
            >
              {Math.round(ratio * 100)}%
            </div>
            <ResizeHandle orientation="vertical" value={ratio} onChange={setRatio} />
            <div className="grid flex-1 place-items-center bg-(--hd-muted) text-xs text-(--hd-muted-foreground)">
              {Math.round((1 - ratio) * 100)}%
            </div>
          </div>
        </Case>

        <Case label="card &mdash; grouped content">
          <Card className="w-full" data-catalog-size="default">
            <CardHeader>
              <CardTitle>Catalog source</CardTitle>
              <CardDescription>The production card primitive, not copied markup.</CardDescription>
            </CardHeader>
            <CardContent>One border, one ground, one spacing contract.</CardContent>
          </Card>
          <Card variant="muted" className="w-full">
            <CardHeader>
              <CardTitle>No reading yet</CardTitle>
              <CardDescription>The object remains present without claiming a figure.</CardDescription>
            </CardHeader>
          </Card>
          <Card variant="flush" className="w-full">
            <CardHeader>
              <CardTitle>Content-owned rhythm</CardTitle>
              <CardDescription>A flush card lets a table or diff reach its edge.</CardDescription>
            </CardHeader>
          </Card>
          <Card variant="flush" radius="sm" className="w-full">
            <CardContent className="py-2">Small-radius code or diff plate.</CardContent>
          </Card>
          <Card spacing="compact" radius="sm" className="w-full" data-catalog-size="compact">
            A dense report keeps one inset and one rhythm.
          </Card>
          <Card variant="plate" spacing="compact" className="w-full">
            The app&rsquo;s own card: it follows the interface&rsquo;s card family, as the files card under an answer does.
          </Card>
          <Card variant="plate" spacing="flush" className="w-full">
            <div className="flex items-center gap-2 px-3 py-1.5 text-xs">A dense transcript row: the plate&rsquo;s own surface, its gap and padding zeroed.</div>
          </Card>
        </Case>

        <Case label="select &mdash; open with pointer or keyboard">
          <Select defaultValue="desk">
            <SelectTrigger aria-label="Interface">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="desk">Desk</SelectItem>
              <SelectItem value="studio">Studio</SelectItem>
            </SelectContent>
          </Select>
          <SuggestionsExample />
          <SelectExample />
        </Case>

        <Case label="scroll area &mdash; real overflow">
          <ScrollArea className="h-20 w-full rounded-(--hd-radius-sm) border border-(--hd-border) p-2">
            {Array.from({ length: 8 }, (_, index) => (
              <div key={index}>Recorded line {index + 1}</div>
            ))}
          </ScrollArea>
        </Case>

        <Case label="textarea &mdash; supported roles">
          <div className="grid w-full gap-2" data-catalog-states={TEXTAREA_CATALOG_STATES.join(' ')}>
            {TEXTAREA_CATALOG_VARIANTS.map((variant) => (
              <Textarea key={variant} variant={variant} data-catalog-variant={variant} controlSize={variant === 'composer' ? 'composer' : 'compact'} defaultValue={variant} aria-label={`${variant} textarea`} />
            ))}
            {TEXTAREA_CATALOG_SIZES.map((controlSize) => (
              <Textarea key={controlSize} controlSize={controlSize} data-catalog-size={controlSize} defaultValue={controlSize} aria-label={`${controlSize} textarea size`} />
            ))}
            <Textarea disabled defaultValue="disabled" aria-label="Disabled textarea" />
            <Textarea aria-invalid defaultValue="invalid" aria-label="Invalid textarea" />
          </div>
        </Case>

        <Case label="tooltip and toast &mdash; focusable help and transient status">
          <div className="flex flex-wrap gap-2">
            <HoverCard>
              <HoverCardTrigger render={<Button variant="outline">Preview details</Button>} />
              <HoverCardContent><InfoCardBody title="Workspace facts" rows={[{ id: 'folder', label: 'Folder', value: 'workspace/storefront', kind: 'path' }]} /></HoverCardContent>
            </HoverCard>
            <Tooltip>
              <TooltipTrigger render={<Button variant="outline">Rest or focus</Button>} />
              <TooltipContent>This help is the real portal-backed tooltip.</TooltipContent>
            </Tooltip>
            <Button variant="secondary" onClick={() => toast.success('Catalog event delivered')}>Show toast</Button>
            <Toaster />
          </div>
        </Case>
      </div>

      <div
        className={styles.stack}
        style={{ maxWidth: 560, marginTop: 'var(--hd-space-4)' }}
        data-attachment-catalog-variants={ATTACHMENT_CATALOG_VARIANTS.join(' ')}
        data-attachment-catalog-sizes={ATTACHMENT_CATALOG_SIZES.join(' ')}
        data-attachment-catalog-states={ATTACHMENT_CATALOG_STATES.join(' ')}
        data-attachment-catalog-orientation={ATTACHMENT_CATALOG_ORIENTATION.join(' ')}
      >
        <div className={styles.caseLabel}>attachment &mdash; the states ours never had</div>
        <AttachmentGroup>
          {(
            [
              { state: 'done', title: 'review.png', note: 'PNG · 184 KB' },
              { state: 'uploading', title: 'trace.har', note: 'Uploading · 54%' },
              { state: 'processing', title: 'session.jsonl', note: 'Processing' },
              { state: 'error', title: 'legacy.ts', note: 'Too large — 24 MB of 8 MB' },
            ] as const
          ).map((one) => (
            <Attachment key={one.title} state={one.state} progress={54}>
              <AttachmentMedia />
              <AttachmentContent>
                <AttachmentTitle>{one.title}</AttachmentTitle>
                <AttachmentDescription>{one.note}</AttachmentDescription>
              </AttachmentContent>
              <AttachmentActions>
                <AttachmentAction aria-label={`Remove ${one.title}`} />
              </AttachmentActions>
            </Attachment>
          ))}
        </AttachmentGroup>
        <Attachment orientation="vertical" size="lg" state="done">
          <AttachmentMedia />
          <AttachmentContent>
            <AttachmentTitle>portrait.png</AttachmentTitle>
            <AttachmentDescription>Vertical orientation</AttachmentDescription>
          </AttachmentContent>
          <AttachmentActions>
            <AttachmentAction aria-label="Remove portrait.png" />
          </AttachmentActions>
        </Attachment>
        <AttachmentGroup>
          {ATTACHMENT_CATALOG_SIZES.map((size) => (
            <Attachment key={size} size={size} data-catalog-size={size} state="done">
              <AttachmentMedia />
              <AttachmentContent><AttachmentTitle>{size}</AttachmentTitle></AttachmentContent>
            </Attachment>
          ))}
        </AttachmentGroup>
        <AttachmentGroup>
          {ATTACHMENT_CATALOG_ORIENTATION.map((orientation) => (
            <Attachment key={orientation} orientation={orientation} data-catalog-orientation={orientation} state="done">
              <AttachmentMedia />
              {orientation !== 'tile' && (
                <AttachmentContent><AttachmentTitle>{orientation}</AttachmentTitle></AttachmentContent>
              )}
            </Attachment>
          ))}
        </AttachmentGroup>

        {/* AttachmentMedia `picture`: the img itself, no frame of its own, as
            the transcript and a draft draw an attached image. A lone picture
            taller than the cap stops at --hd-image-max-height; in a tile, it
            covers the tile. */}
        <div className={styles.caseLabel} style={{ marginTop: 'var(--hd-space-3)' }}>
          attachment media &mdash; picture, a lone one contained under --hd-image-max-height
        </div>
        <AttachmentMedia
          variant="picture"
          data-catalog-variant="picture"
          src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='600' height='900'%3E%3Crect width='600' height='900' fill='%23888'/%3E%3C/svg%3E"
          alt="Sample photo, taller than the cap"
        />
        <div className={styles.caseLabel} style={{ marginTop: 'var(--hd-space-3)' }}>
          attachment media &mdash; picture, fill: covering its tile, one of several
        </div>
        <div className="flex h-24 gap-(--hd-space-2)">
          {['%23888', '%23aaa'].map((fill, index) => (
            <div key={fill} className="w-32 overflow-hidden rounded-(--hd-radius-md)">
              <AttachmentMedia
                variant="picture"
                fill
                {...(index === 0 ? { 'data-catalog-variant': 'picture-fill' } : {})}
                src={`data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='400' height='300'%3E%3Crect width='400' height='300' fill='${fill}'/%3E%3C/svg%3E`}
                alt="Sample photo in a grid"
              />
            </div>
          ))}
        </div>

        {/* AttachmentMedia `video`: the video itself with the platform's
            controls, under the same ceiling as a lone picture. */}
        <div className={styles.caseLabel} style={{ marginTop: 'var(--hd-space-3)' }}>
          attachment media &mdash; video, with the platform&rsquo;s controls, under the same cap
        </div>
        <AttachmentMedia variant="video" data-catalog-variant="video" aria-label="Sample video" />

        <div className={styles.caseLabel} style={{ marginTop: 'var(--hd-space-3)' }}>
          data-table &mdash; press a heading, tick a row
        </div>
        <Section>
          <SectionBody inset={false} className="py-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-8">
                    <DataTableSelectAll all={pick.all} some={pick.some} onCheckedChange={pick.toggleAll} />
                  </TableHead>
                  <TableHead>
                    <DataTableColumnHeader
                      direction={sort?.key === 'session' ? sort.direction : null}
                      onClick={() => toggle('session')}
                    >
                      Session
                    </DataTableColumnHeader>
                  </TableHead>
                  <TableHead>Runtime</TableHead>
                  <TableHead numeric>
                    <DataTableColumnHeader
                      direction={sort?.key === 'spend' ? sort.direction : null}
                      onClick={() => toggle('spend')}
                    >
                      Spend
                    </DataTableColumnHeader>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sorted.map((one) => (
                  <TableRow key={one.id}>
                    <TableCell>
                      <Checkbox
                        aria-label={`Select ${one.session}`}
                        checked={pick.selected.has(one.id)}
                        onCheckedChange={() => pick.toggle(one.id)}
                      />
                    </TableCell>
                    <TableCell>{one.session}</TableCell>
                    <TableCell className="text-(--hd-muted-foreground)">{one.agent}</TableCell>
                    <TableCell numeric>${one.spend}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <Table variant="framed" data-catalog-variant="framed">
              <TableHeader>
                <TableRow variant="matrix">
                  <TableHead variant="matrix" pinned>Name</TableHead>
                  <TableHead variant="matrix" align="center">Runtime</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                <TableRow variant="matrix" interactive data-state="selected">
                  <TableHead variant="row" pinned>code-review</TableHead>
                  <TableCell variant="matrix">Loaded</TableCell>
                </TableRow>
              </TableBody>
            </Table>
            <Table variant="panel" density="compact" data-catalog-variant="panel">
              <TableHeader>
                <TableRow variant="panel">
                  <TableHead variant="panel">Name</TableHead>
                  <TableHead variant="panel" align="end">Runs</TableHead>
                  <TableHead variant="panel" align="end">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                <TableRow variant="panel">
                  <TableCell variant="panel">Review</TableCell>
                  <TableCell variant="panel" align="end">12</TableCell>
                  <TableCell variant="panel" align="end">
                    <TableRowActions><CopyButton text="Review" label="Copy name" /></TableRowActions>
                  </TableCell>
                </TableRow>
              </TableBody>
            </Table>
            <PluginPanelTableExample />
          </SectionBody>
          <DataTablePagination
            className="border-t-0"
            selected={pick.count}
            total={rows.length}
            page={1}
            pages={1}
          />
        </Section>

        <div className={styles.caseLabel} style={{ marginTop: 'var(--hd-space-3)' }}>
          field &mdash; the grouping layer, which neither side had
        </div>
        <FieldSet>
          <FieldLegend>Where sessions run</FieldLegend>
          <FieldGroup>
            <Field label="Repository" required hint="A local checkout. Worktrees are fine.">
              {(control) => (
                <InputGroup>
                  <InputGroupAddon align="inline-start">~/code</InputGroupAddon>
                  <InputGroupInput {...control} defaultValue="harnessdesk" />
                </InputGroup>
              )}
            </Field>
            <FieldSeparator>or</FieldSeparator>
            <Field label="Clone from" hint="An https or ssh remote.">
              {(control) => (
                <InputGroup>
                  <InputGroupInput {...control} placeholder="git@github.com:…" />
                </InputGroup>
              )}
            </Field>
            <FieldError errors={[{ message: 'That remote is unreachable from this network.' }]} />
          </FieldGroup>
        </FieldSet>
      </div>

      <Rule>
        Seven components taken from the registry rather than written here. Four were outright gaps
        &mdash; <code>marker</code> had one variant of three, <code>attachment</code> had no upload
        state at all, <code>breadcrumb</code> existed only in the mock pages, and{' '}
        <code>field</code> had no grouping layer. <code>radio-group</code> replaced the behaviour
        under the canonical <code>RadioGroup</code>, which keeps the product look and supplies arrow keys. The last two
        were taken as capability rather than code: <code>data-table</code>&rsquo;s recipe wants
        TanStack, and <code>resizable</code>&rsquo;s wants to own the sizes the layout store owns
        &mdash; so the sortable heading, the selection and the pagination are here, and the resize
        handle is here with the keyboard support that was the point, and neither library came with
        them.
      </Rule>
    </>
  )
}

/**
 * `PlanCard` (`design/patterns/PlanCard.tsx`) directly, no store and no
 * screen: it is pure props, so the board is exactly what a person editing
 * this file would expect — no `SettingsAgents` import, no preview harness,
 * no fake `AppStore`. Five states, the ones the pattern actually has: a
 * suggestion a click away, a plan with nothing to suggest, a price already
 * set, a key account's own budget, and `plans.json`'s own read failure shown
 * as a `Note`.
 */
const PLAN_CLAUDE_SUGGESTION: PlanSuggestion = {
  runtime: runtimeId('claude'),
  planMatch: 'Pro',
  amount: 20,
  currency: 'USD',
  period: 'month',
  sourceUrl: 'https://claude.com/pricing',
  checkedAt: '2026-09-26',
}

const inertPlanCallbacks = {
  onSetFee: async () => {},
  onClearFee: async () => {},
  onSetBudget: async () => {},
  onClearBudget: async () => {},
}

const PlanCardBoard = () => (
  <>
    <Specimen
      measure="page"
      caption="The Plan card: a suggested price, a plan nothing suggests, a price you set, a key account's own budget, and plans.json's own refusal"
    >
      <div className={styles.stack} data-catalog-states="not-set-suggested not-set-plain set budget refusal">
        <div data-catalog-case="not-set-suggested">
          <div className={styles.caseLabel}>Not set — a suggestion is offered</div>
          <PlanCard
            entry={null}
            suggestion={PLAN_CLAUDE_SUGGESTION}
            refusal={null}
            showBudget={false}
            {...inertPlanCallbacks}
          />
        </div>
        <div data-catalog-case="not-set-plain">
          <div className={styles.caseLabel}>Not set — no suggestion for this plan</div>
          <PlanCard entry={null} suggestion={null} refusal={null} showBudget={false} {...inertPlanCallbacks} />
        </div>
        <div data-catalog-case="set">
          <div className={styles.caseLabel}>Set — &ldquo;you set this&rdquo;</div>
          <PlanCard
            entry={{ fee: { amount: 200, currency: 'USD', period: 'month', source: 'user', setAt: Date.now() } }}
            suggestion={null}
            refusal={null}
            showBudget={false}
            {...inertPlanCallbacks}
          />
        </div>
        <div data-catalog-case="budget">
          <div className={styles.caseLabel}>A key account&rsquo;s monthly budget</div>
          <PlanCard
            entry={{ budget: { amount: 50, currency: 'USD', period: 'month', setAt: Date.now() } }}
            suggestion={null}
            refusal={null}
            showBudget
            {...inertPlanCallbacks}
          />
        </div>
        <div data-catalog-case="refusal">
          <div className={styles.caseLabel}>plans.json could not be read</div>
          <PlanCard
            entry={null}
            suggestion={null}
            refusal="~/.harnessdesk/plans.json was not read: it is not JSON"
            showBudget={false}
            {...inertPlanCallbacks}
          />
        </div>
      </div>
    </Specimen>
    <Rule>
      Five states, one card: a suggestion is a click away when the vendor&rsquo;s own page gave an
      unambiguous number; otherwise the row asks for one. A stored fee reads &ldquo;you set
      this&rdquo; and a vendor-reported fee never would. A key or metered account gets a second row
      for its own spending cap, unrelated to any plan limit &mdash; never bundled, never guessed.
      A <code>plans.json</code> that fails to read shows its own refusal rather than going blank.
    </Rule>
  </>
)

const USAGEMETERROW_CATALOG_VARIANTS = ['default', 'barless'] as const
const USAGEMETERROW_CATALOG_SIZES = ['default'] as const
const USAGEMETERROW_CATALOG_STATES = ['default', 'warning', 'error', 'unknown'] as const
const UsageMeterRowBoard = () => (
  <><PlanMetersSpecimen /><Specimen measure="page" caption="Remaining usage, standing alone or inside a What is left list">
    {USAGEMETERROW_CATALOG_VARIANTS.map(variant => USAGEMETERROW_CATALOG_SIZES.map(size => (
      <div key={`${variant}:${size}`} className="grid gap-4" data-catalog-variant={variant} data-catalog-size={size}>
        {USAGEMETERROW_CATALOG_STATES.map(state => (
          <div key={state} data-catalog-state={state}>
            <UsageMeterRow name={state === 'unknown' ? 'Unreported window' : 'Weekly'}
              percent={state === 'unknown' ? null : state === 'error' ? 0 : state === 'warning' ? 12 : 79}
              countdown={state === 'unknown' ? '—' : state === 'error' ? 'blocked 3d' : 'in 2 h 14 m'}
              tone={state === 'warning' ? 'warning' : state === 'error' ? 'danger' : 'neutral'}
              standalone={state === 'warning' || state === 'error'} barless={variant === 'barless'}
              countdownTitle={state === 'unknown' ? undefined : state === 'error' ? 'blocked until Thu 12:00 PM' : 'resets 2:14 PM'} />
          </div>
        ))}
      </div>
    )))}
  </Specimen></>
)

/**
 * The Plans table (`claude/plans-table`): the real `ShapeFilters`, `PlansTable`
 * and `NotReportingList` against hand-built `UsageReport`s, with inert
 * callbacks — no store, the way `PlanCardBoard` above reads pure props. Each
 * shape's own case opens its row (`initialExpanded`), which is how the five
 * shape bodies (`AllowanceBody`, `BalanceBody`, `KeyBody`, `FreeBody`, and
 * `Card` for Windows) actually get mounted here, through `PlansTable`'s own
 * `ExpandedBody` switch — never redrawn a second way for the catalogue.
 */
const PLANS_NOW = new Date('2026-09-26T12:00:00').getTime()
const PLANS_DAY = 86_400_000

const plansInfo = (id: string, name: string): RuntimeInfo =>
  ({ id: runtimeId(id), name, capabilities: { ...NO_CAPABILITIES }, presentation: { name } }) as unknown as RuntimeInfo

const PLANS_CLAUDE = plansInfo('claude', 'Claude Code')
const PLANS_CODEX = plansInfo('codex', 'Codex')
const PLANS_CURSOR = plansInfo('cursor', 'Cursor')
const PLANS_GEMINI = plansInfo('gemini', 'Antigravity')

const plansReport = (over: Partial<UsageReport>): UsageReport =>
  ({
    runtime: PLANS_CLAUDE.id,
    account: null,
    plan: null,
    lanes: [],
    credits: null,
    spend: null,
    reached: null,
    source: { kind: 'runtime', label: 'from its own API' },
    fetchedAt: PLANS_NOW - 60_000,
    staleAfterMs: 600_000,
    error: null,
    ...over,
  }) as UsageReport

/** One report per catalogue case — the smallest fixture that puts a row in exactly the state its case name says. */
const PLANS_CASES = {
  windows: plansReport({
    runtime: PLANS_CLAUDE.id,
    account: 'windows@harnessdesk.app',
    plan: 'Max 20x',
    lanes: [{ id: 'weekly', label: 'Weekly', usedPercent: 42, windowMinutes: 10_080, resetsAt: PLANS_NOW + 2 * PLANS_DAY }],
    accountActivity: {
      days: [
        { day: new Date(2026, 8, 24).getTime(), tokens: 320_000 },
        { day: new Date(2026, 8, 26).getTime(), tokens: 510_000 },
      ],
      lifetimeTokens: 82_000_000,
      peakDailyTokens: 1_400_000,
      currentStreakDays: 6,
      longestStreakDays: 18,
    },
    spend: {
      currency: 'USD', todayCost: null, windowCost: 50, windowDays: 30,
      todayTokens: null, windowTokens: null, provenance: 'listPrice', coverage: null,
    },
    billing: { kinds: ['windows'], fee: { amount: 30, currency: 'USD', period: 'month', source: 'user' } },
  }),
  allowance: plansReport({
    runtime: PLANS_CURSOR.id,
    account: 'allowance@harnessdesk.app',
    plan: 'Pro',
    lanes: [
      {
        id: 'monthly',
        label: 'Requests',
        usedPercent: 62.4,
        windowMinutes: 30 * 24 * 60,
        resetsAt: PLANS_NOW + 12 * PLANS_DAY,
        unit: 'requests',
        used: 312,
        limit: 500,
        layer: 'plan',
      },
    ],
    billing: { kinds: ['allowance'] },
    turns: { count: 80, unitsPerTurn: 3.2, since: PLANS_NOW - 14 * PLANS_DAY },
  }),
  balance: plansReport({
    runtime: PLANS_CODEX.id,
    account: 'balance@harnessdesk.app',
    credits: { remaining: 8.8, unit: 'USD' },
    balanceHistory: {
      unit: 'USD',
      points: Array.from({ length: 22 }, (_, index) => ({
        at: new Date(2026, 8, 5 + index, 12).getTime(),
        remaining: Number((21 - index * 0.58).toFixed(2)),
      })),
    },
    spend: {
      currency: 'USD',
      todayCost: null,
      windowCost: null,
      windowDays: 7,
      todayTokens: null,
      windowTokens: null,
      provenance: 'vendorMetered',
      coverage: { priced: 3, unpriced: 0, unmetered: 0, estimated: 0, daysCovered: 3, daysRequested: 3 },
      daily: [
        { day: PLANS_NOW - 2 * PLANS_DAY, cost: 1.1, tokens: null },
        { day: PLANS_NOW - PLANS_DAY, cost: 0.9, tokens: null },
        { day: PLANS_NOW, cost: 1.2, tokens: null },
      ],
    },
    billing: { kinds: ['balance'] },
  }),
  key: plansReport({
    runtime: PLANS_CLAUDE.id,
    account: 'key@harnessdesk.app',
    spend: {
      currency: 'USD',
      todayCost: 1.4,
      windowCost: 22.4,
      windowDays: 30,
      todayTokens: 180_000,
      windowTokens: 2_400_000,
      provenance: 'listPrice',
      coverage: null,
    },
    billing: { kinds: ['metered'], budget: { amount: 50, currency: 'USD', period: 'month' } },
  }),
  free: plansReport({
    runtime: PLANS_CURSOR.id,
    account: 'free@harnessdesk.app',
    plan: 'Hobby',
    spend: {
      currency: 'USD',
      todayCost: null,
      windowCost: null,
      windowDays: 30,
      todayTokens: null,
      windowTokens: 1_140_000,
      provenance: 'listPrice',
      coverage: null,
    },
    turns: { count: 64, unitsPerTurn: null, since: PLANS_NOW - 14 * PLANS_DAY },
    billing: { kinds: ['free'] },
  }),
  low: plansReport({
    runtime: PLANS_CLAUDE.id,
    account: 'low@harnessdesk.app',
    plan: 'Pro',
    lanes: [{ id: 'weekly', label: 'Weekly', usedPercent: 88, windowMinutes: 10_080, resetsAt: PLANS_NOW + PLANS_DAY }],
    billing: { kinds: ['windows'] },
  }),
  out: plansReport({
    runtime: PLANS_CLAUDE.id,
    account: 'out@harnessdesk.app',
    plan: 'Pro',
    lanes: [{ id: 'weekly', label: 'Weekly', usedPercent: 100, windowMinutes: 10_080, resetsAt: PLANS_NOW + PLANS_DAY }],
    billing: { kinds: ['windows'] },
  }),
  overage: plansReport({
    runtime: PLANS_CURSOR.id,
    account: 'overage@harnessdesk.app',
    plan: 'Pro',
    lanes: [
      {
        id: 'requests',
        label: 'Requests',
        usedPercent: 62.6,
        windowMinutes: 30 * 24 * 60,
        resetsAt: PLANS_NOW + 12 * PLANS_DAY,
        unit: 'requests',
        used: 313,
        limit: 500,
        layer: 'plan',
      },
      {
        id: 'overage',
        label: 'On-demand usage',
        usedPercent: 25,
        windowMinutes: 60 * 24 * 60,
        resetsAt: PLANS_NOW + 30 * PLANS_DAY,
        unit: 'usd',
        used: 5,
        limit: 20,
        layer: 'overage',
      },
    ],
    spend: {
      currency: 'USD', todayCost: null, windowCost: 10, windowDays: 30,
      todayTokens: null, windowTokens: null, provenance: 'listPrice', coverage: null,
    },
    billing: {
      kinds: ['allowance', 'metered'],
      fee: { amount: 30, currency: 'USD', period: 'month', source: 'user' },
      overage: { enabled: true, spent: 5, currency: 'USD' },
    },
  }),
  'key-no-budget': plansReport({
    runtime: PLANS_GEMINI.id,
    account: 'key-no-budget@harnessdesk.app',
    spend: {
      currency: 'USD',
      todayCost: 0.6,
      windowCost: 9.2,
      windowDays: 30,
      todayTokens: 90_000,
      windowTokens: 980_000,
      provenance: 'listPrice',
      coverage: null,
    },
    billing: { kinds: ['metered'] },
  }),
  'balance-negative': plansReport({
    runtime: PLANS_CODEX.id,
    account: 'balance-negative@harnessdesk.app',
    credits: { remaining: -2.15, unit: 'USD' },
    balanceHistory: {
      unit: 'USD',
      points: [
        { at: new Date(2026, 8, 5, 12).getTime(), remaining: 4.2 },
        { at: new Date(2026, 8, 14, 12).getTime(), remaining: 0 },
        { at: new Date(2026, 8, 26, 12).getTime(), remaining: -2.15 },
      ],
    },
    billing: { kinds: ['balance'] },
  }),
  'balance-no-draw': plansReport({
    runtime: PLANS_CODEX.id,
    account: 'balance-no-draw@harnessdesk.app',
    credits: { remaining: 15, unit: 'USD' },
    billing: { kinds: ['balance'] },
  }),
  // A report the table has a row for — an agent that answered but whose own
  // `primaryShapeOf` is `'none'` (no billing, no lanes, no balance) — distinct
  // from `PLANS_NOT_REPORTING_AGENT` below, which never sent one at all.
  // "Not reporting" reads on the row itself now, never "No limit".
  'not-reporting-row': plansReport({
    runtime: PLANS_GEMINI.id,
    account: 'not-reporting-row@harnessdesk.app',
  }),
} satisfies Readonly<Record<string, UsageReport>>

type PlansCaseKey = keyof typeof PLANS_CASES

const PLANS_BY_ID = new Map<RuntimeInfo['id'], RuntimeInfo>([
  [PLANS_CLAUDE.id, PLANS_CLAUDE],
  [PLANS_CODEX.id, PLANS_CODEX],
  [PLANS_CURSOR.id, PLANS_CURSOR],
  [PLANS_GEMINI.id, PLANS_GEMINI],
])

const PLANS_NOT_REPORTING_AGENT: SilentAgent = {
  info: plansInfo('gemini-cli', 'Gemini CLI'),
  reason: 'It reports its plan once an account is connected.',
}

const plansInertCallbacks = {
  onRefreshAccount: () => {},
  onStopTracking: () => {},
  onOpenPlanSettings: () => {},
}

const PlansCase = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div>
    <div className={styles.caseLabel}>{label}</div>
    {children}
  </div>
)

/* No fake `AppStore`: this dialog's own actions are never taken from the board, only opened and read. */
const findingDecisionSnapshot = emptySnapshot()
const findingDecisionStore = { subscribe: () => () => {}, getSnapshot: () => findingDecisionSnapshot } as unknown as AppStore
const FINDING_DECISION_CEILING_VIEW: FindingRunView = {
  run: 'run-catalogue', goal: 'goal-catalogue', round: 4, finished: 3, total: 4, embargoed: false, open: 0, blocking: 0,
  reason: 'Round 4 ended with 0 open findings. To let it continue, choose Decide this run, then Authorise another round.',
  ceilingStop: true, stamp: 'catalogue-stamp-ceiling', publication: 'posted', rounds: [],
  reviewersFinished: null, reviewersTotal: null, pendingExceptions: [], repair: null,
  boundPr: { repo: 'acme/widgets', pr: 42 }, unbound: null, undecidable: null,
}
/* A pending security finding — never the round ceiling, so a count past one round buys nothing here (#1083). */
const FINDING_DECISION_EXCEPTION_VIEW: FindingRunView = {
  ...FINDING_DECISION_CEILING_VIEW,
  round: 3, reason: 'Review the new regression or security finding before continuing.',
  ceilingStop: false, stamp: 'catalogue-stamp-exception', pendingExceptions: PREVIEW_WAITING_FINDINGS.map(one => one.id), waitingFindings: PREVIEW_WAITING_FINDINGS,
}

const FindingDecisionBoard = () => {
  const [open, setOpen] = useState<'ceiling' | 'exception' | null>(null)
  return (
    <div className={styles.matrix}>
      <Case label="stopped at its round ceiling — the number beside the button chooses how many rounds it authorizes">
        <Button variant="secondary" onClick={() => setOpen('ceiling')}>Decide this run</Button>
        {open === 'ceiling' && (
          <StoreProvider store={findingDecisionStore}>
            <FindingDecision goal={FINDING_DECISION_CEILING_VIEW.goal} view={FINDING_DECISION_CEILING_VIEW} onClose={() => setOpen(null)} />
          </StoreProvider>
        )}
      </Case>
      <Case label="stopped on a pending exception — not the ceiling, so the count field never shows">
        <Button variant="secondary" onClick={() => setOpen('exception')}>Decide this run</Button>
        {open === 'exception' && (
          <StoreProvider store={findingDecisionStore}>
            <FindingDecision goal={FINDING_DECISION_EXCEPTION_VIEW.goal} view={FINDING_DECISION_EXCEPTION_VIEW} onClose={() => setOpen(null)} />
          </StoreProvider>
        )}
      </Case>
    </div>
  )
}

const PlansTableBoard = () => {
  const allRows: readonly PlanRow[] = planRows(Object.values(PLANS_CASES), PLANS_NOW)
  const rowFor = (key: PlansCaseKey): PlanRow => allRows.find((row) => row.report.account === PLANS_CASES[key].account)!
  const oneUp = (key: PlansCaseKey, expanded = true) => {
    const row = rowFor(key)
    return (
      <PlansTable
        rows={[row]}
        byId={PLANS_BY_ID}
        now={PLANS_NOW}
        filter="all"
        preferenceFor={() => ({})}
        initialExpanded={expanded ? row.key : null}
        {...plansInertCallbacks}
      />
    )
  }
  return (
    <>
      <Specimen
        measure="page"
        caption="Every account, least left first, and the shape body each row opens into, in every state"
      >
        <div
          className={styles.stack}
          data-catalog-states="windows allowance balance key free not-reporting not-reporting-row low out overage key-no-budget balance-negative balance-no-draw filter-applied row-expanded"
        >
          <PlansCase label="Windows — a plan lane">
            <div data-catalog-case="windows">{oneUp('windows')}</div>
          </PlansCase>
          <PlansCase label="Allowance — a request-metered plan">
            <div data-catalog-case="allowance">{oneUp('allowance')}</div>
          </PlansCase>
          <PlansCase label="Balance — a prepaid account with a draw rate">
            <div data-catalog-case="balance">{oneUp('balance')}</div>
          </PlansCase>
          <PlansCase label="Key — a metered account with its own budget">
            <div data-catalog-case="key">{oneUp('key')}</div>
          </PlansCase>
          <PlansCase label="Free — local, nothing to run out of">
            <div data-catalog-case="free">{oneUp('free')}</div>
          </PlansCase>
          <PlansCase label="Not reporting — never answered runtime/account">
            <div data-catalog-case="not-reporting">
              <NotReportingList entries={entriesFromSilent([PLANS_NOT_REPORTING_AGENT])} />
            </div>
          </PlansCase>
          <PlansCase label='Not reporting — a report with no shape at all, its own row reads "Not reporting," never "No limit"'>
            <div data-catalog-case="not-reporting-row">{oneUp('not-reporting-row')}</div>
          </PlansCase>
          <PlansCase label="Low — an amber row">
            <div data-catalog-case="low">{oneUp('low')}</div>
          </PlansCase>
          <PlansCase label="Out — a spent window">
            <div data-catalog-case="out">{oneUp('out')}</div>
          </PlansCase>
          <PlansCase label="On overage — metered spend already in use">
            <div data-catalog-case="overage">{oneUp('overage')}</div>
          </PlansCase>
          <PlansCase label="Key, no budget — &ldquo;No limit&rdquo; in Left">
            <div data-catalog-case="key-no-budget">{oneUp('key-no-budget')}</div>
          </PlansCase>
          <PlansCase label="Balance, spent — Out, never a reset">
            <div data-catalog-case="balance-negative">{oneUp('balance-negative')}</div>
          </PlansCase>
          <PlansCase label='Balance, no draw yet — runway reads "—"'>
            <div data-catalog-case="balance-no-draw">{oneUp('balance-no-draw')}</div>
          </PlansCase>
          <PlansCase label="Filtered to Balances">
            <div data-catalog-case="filter-applied">
              <ShapeFilters counts={shapeCountsOf(allRows.map((row) => row.shape))} value="balance" onChange={() => {}} />
              <PlansTable
                rows={allRows}
                byId={PLANS_BY_ID}
                now={PLANS_NOW}
                filter="balance"
                preferenceFor={() => ({})}
                {...plansInertCallbacks}
              />
            </div>
          </PlansCase>
          <PlansCase label="A row already open">
            <div data-catalog-case="row-expanded">
              <PlansTable
                rows={allRows}
                byId={PLANS_BY_ID}
                now={PLANS_NOW}
                filter="all"
                preferenceFor={() => ({})}
                initialExpanded={rowFor('allowance').key}
                {...plansInertCallbacks}
              />
            </div>
          </PlansCase>
        </div>
      </Specimen>
      <Rule>
        A row has one reading per shape: face, account and window, a status chip, one Left reading and the reset. The account&rsquo;s own
        story &mdash; the lanes, the pace, the money &mdash; belongs to the shape body a row expands
        into, one of five plus the existing Windows card. <code>reportNeedsAttention</code> decides
        Low, not a second reading of the headline&rsquo;s own tone, so a healthy headline pinned over
        a low account-wide lane still turns the row amber.
      </Rule>
    </>
  )
}

const LibraryBoard = () => {
  const [store] = useState(previewStore)
  return <div className="flex flex-col gap-6">{(['skill', 'mcp'] as const).map(section =>
    <Case key={section} label={section === 'skill' ? 'Skills — cards and chips' : 'MCP servers — list and matrix'}>
      <div className="h-screen w-full"><PagePreview fixture={store} page={{kind:'library',section}} /></div>
    </Case>)}</div>
}

const HeaderStatusBoard = () => (
  <div className="flex flex-col items-start gap-6" data-catalog="header-status">
    <Text role="subject">At rest</Text>
    <HeaderStatusGroup>
      <HeaderStatusReading label="Status" detail="Working"><Chip tone="neutral" variant="quiet" dotTone="neutral" dotPulse dotShape="square">Working</Chip></HeaderStatusReading>
      <HeaderStatusReading label="Ceiling" detail="Read only · Held by the runtime"><Text role="meta">Read only</Text></HeaderStatusReading>
      <HeaderStatusReading label="Branch" detail="main"><Button variant="ghost" size="chip"><BranchIcon size={13} />main</Button></HeaderStatusReading>
      <HeaderStatusReading label="Plan usage" detail="Weekly allowance · 78% left"><Text role="meta" numeric>78%</Text></HeaderStatusReading>
      <HeaderStatusReading label="Other runtimes" detail="1 other runtime · out of quota for 6h"><Text role="meta">1 out</Text></HeaderStatusReading>
    </HeaderStatusGroup>
    <Text role="subject">Needs you</Text>
    <HeaderStatusGroup>
      <HeaderStatusReading label="Status" detail="Waiting for you to answer an approval"><Chip tone="warning" variant="quiet" dotTone="warning">Waiting for you</Chip></HeaderStatusReading>
      <HeaderStatusReading label="Branch" detail="main"><Button variant="ghost" size="chip"><BranchIcon size={13} />main</Button></HeaderStatusReading>
    </HeaderStatusGroup>
  </div>
)

const GITCOMPARISONDIALOGS_CATALOG_VARIANTS = ['default'] as const
const GITCOMPARISONDIALOGS_CATALOG_SIZES = ['default'] as const
const GITCOMPARISONDIALOGS_CATALOG_STATES = ['default'] as const
const GitComparisonDialogsBoard = () => {
  const store = useMemo(() => comparisonVerdictStore('picked'), [])
  const [dialog, setDialog] = useState<'merge' | 'compare' | null>(null)
  return <StoreProvider store={store}>
    <Specimen measure="wide" caption="The same recorded-revision questions in Changes and Side by side">
      {GITCOMPARISONDIALOGS_CATALOG_VARIANTS.map(variant => <div key={variant} data-catalog-variant={variant}>
        {GITCOMPARISONDIALOGS_CATALOG_SIZES.map(size => <div key={size} data-catalog-size={size}>
          {GITCOMPARISONDIALOGS_CATALOG_STATES.map(state => <div key={state} data-catalog-state={state} className="flex gap-2">
            <Button onClick={() => setDialog('merge')}>Merge a recorded revision</Button>
            <Button onClick={() => setDialog('compare')}>Compare two revisions</Button>
            {dialog === 'merge' && <MergeDialog root="/workspace/demo-client" refs={{...gitRefs(), branch:'main'}} fixedRef={'a'.repeat(40)} expectedBranch="main" onDone={() => setDialog(null)} />}
            {dialog === 'compare' && <DiffRangeDialog root="/workspace/demo-client" from={'a'.repeat(40)} to={'b'.repeat(40)} onDone={() => setDialog(null)} />}
          </div>)}
        </div>)}
      </div>)}
    </Specimen>
  </StoreProvider>
}

const DECISIONCARD_CATALOG_VARIANTS = ['default'] as const
const DECISIONCARD_CATALOG_SIZES = ['default'] as const
const DECISIONCARD_CATALOG_STATES = ['default'] as const
const DecisionCardBoard = () => <Specimen measure="wide" caption="Review a completed change">
  {DECISIONCARD_CATALOG_VARIANTS.map(variant => <div key={variant} data-catalog-variant={variant}>
    {DECISIONCARD_CATALOG_SIZES.map(size => <div key={size} data-catalog-size={size}>
      {DECISIONCARD_CATALOG_STATES.map(state => <div key={state} data-catalog-state={state}>
        <DecisionCard heading="Accept these changes?" actions={<><Button size="sm">Open changes</Button><Button size="sm" variant="outline">Accept</Button><Button size="sm" variant="quiet">Decline</Button></>}>
          <Text role="muted">Checks passed · Review passed</Text>
        </DecisionCard>
      </div>)}
    </div>)}
  </div>)}
</Specimen>
const COMPARISONDECISION_CATALOG_VARIANTS = ['default'] as const
const COMPARISONDECISION_CATALOG_SIZES = ['default'] as const
const COMPARISONDECISION_CATALOG_STATES = ['default', 'disabled'] as const
const ComparisonDecisionBoard = () => <Specimen measure="wide" caption="Recorded pick and unavailable merge">
  <div className="grid gap-4">
    {COMPARISONDECISION_CATALOG_STATES.map(state => <div key={state} data-catalog-state={state} data-catalog-case={state}>
      <ComparisonDecision title="The judge picked A" reason="“A keeps the retry inside the client.”" primaryLabel="Merge A into main"
        primaryRefusal={state === 'disabled' ? 'This Run has no pending person merge step.' : undefined}
        onPrimary={() => {}} compare={[{ label: 'A with B', run: () => {} }]} keep={[{ label: 'Keep B', run: () => {} }]} />
    </div>)}
    <ComparisonDecision title="Accept the picked answer" reason="Attempt A made no changes." primaryLabel="Accept" onPrimary={() => {}} />
    {COMPARISONDECISION_CATALOG_VARIANTS.map(variant => <div key={variant} data-catalog-variant={variant}>
      {COMPARISONDECISION_CATALOG_SIZES.map(size => <div key={size} data-catalog-size={size} data-catalog-case="person-pick">
        <ComparisonDecision title="You picked B" reason="Judge picked A: “A keeps the retry inside the client.”" primaryLabel="Merge B into main" onPrimary={() => {}} compare={[{ label: 'B with A', run: () => {} }]} keep={[{ label: 'Keep A', run: () => {} }]} />
      </div>)}
    </div>)}
    <ComparisonDecision title="The judge picked A" primaryLabel="Merge A into main" onPrimary={() => {}}
      compare={['B', 'C', 'D'].map(one => ({ label: `A with ${one}`, refusal: one === 'D' ? 'D has no recorded commit.' : undefined, run: () => {} }))} keep={['B', 'C'].map(one => ({ label: `Keep ${one}`, run: () => {} }))} />
  </div>
</Specimen>
const COMPARISONSUMMARY_CATALOG_VARIANTS = ['default'] as const
const COMPARISONSUMMARY_CATALOG_SIZES = ['default'] as const
const COMPARISONSUMMARY_CATALOG_STATES = ['default'] as const
const ComparisonSummaryBoard = () => <Specimen measure="wide" caption="Confirmed merge receipt">
  {COMPARISONSUMMARY_CATALOG_VARIANTS.map(variant => <div key={variant} data-catalog-variant={variant}>
    {COMPARISONSUMMARY_CATALOG_SIZES.map(size => <div key={size} data-catalog-size={size}>
      {COMPARISONSUMMARY_CATALOG_STATES.map(state => <div key={state} data-catalog-state={state} data-catalog-case="merged" className="h-96">
        <ComparisonSummary title="A is in main" meta="4m 12s · 3 agents · $0.40" attempts={<Text role="prose">A · merged into main · abc1234 · 2 files · +42<br />B · not kept · The attempt stays in this Run</Text>}
          checks={<Text role="prose">Checks passed on both</Text>} judge={<Text role="prose">“A keeps the retry inside the client.”</Text>} onShowAttempts={() => {}} onRaceAgain={() => {}} />
      </div>)}
    </div>)}
  </div>)}
</Specimen>

const COMPOSERSTRIP_CATALOG_VARIANTS = ['default'] as const
const COMPOSERSTRIP_CATALOG_SIZES = ['default'] as const
const COMPOSERSTRIP_CATALOG_STATES = ['default', 'needs-you', 'long-title', 'expanded'] as const
const ComposerStripBoard = () => {
  const [open, setOpen] = useState(true)
  return <Specimen measure="wide" caption="One shell, one line or more">
  <div className="grid gap-2" data-catalog-variants={COMPOSERSTRIP_CATALOG_VARIANTS.join(' ')} data-catalog-sizes={COMPOSERSTRIP_CATALOG_SIZES.join(' ')} data-catalog-states={COMPOSERSTRIP_CATALOG_STATES.join(' ')}>
    <ComposerStrip mark={<Spinner size="sm" aria-hidden />} name="2 running" words="pnpm test --filter server"
      fold={{ open, show: 'Show the 2 running commands', hide: 'Hide the running commands', onToggle: () => setOpen(was => !was) }}
      rows={<StripRows label="Running in this turn"><StripRow name="pnpm test --filter server"><Text role="muted" ink="muted" numeric>1m 12s</Text></StripRow><StripRow name="pnpm typecheck"><Text role="muted" ink="muted" numeric>42s</Text></StripRow></StripRows>}>
      <Text role="muted" ink="muted" numeric>1m 12s</Text></ComposerStrip>
    <ComposerStrip mark={<Dot tone="warning" />} name="Your pick is next"><Button variant="secondary" size="xs">Pick an attempt…</Button></ComposerStrip>
    <ComposerStrip name="Goal" words="Retry the checkout call on a 502, keep the original error for the person who reads it, and leave every other status alone until the budget is spent" />
    <ComposerStrip whole name="Message not sent." words="The agent is signed out, so nothing was sent and your words are still in the box. Sign in again, then press Send." ><Button variant="secondary" size="xs">Sign in</Button></ComposerStrip>
  </div>
</Specimen>
}

const TOPBAR_CATALOG_VARIANTS = ['light', 'dark'] as const
const TOPBAR_CATALOG_SIZES = ['default'] as const
const TOPBAR_CATALOG_STATES = ['default', 'disabled', 'filtered', 'folded-state', 'long-title'] as const
export const MainDestinationBoard = () => {
  const [page, setPage] = useState(false)
  return <><Button onClick={() => setPage(value => !value)}>Switch main destination</Button>
    <MainDestination page={page} work={<Page width="reading"><Textarea aria-label="Retained draft" defaultValue="Review the checkout" /></Page>}
      pages={<DestinationBody id="library" active={page}><Page width="reading"><Text role="prose">Library · a long reusable project name · チェックアウトのレビュー</Text><Input aria-label="Library search" /></Page></DestinationBody>} />
  </>
}

export const TopBarBoard = () => {
  const [tab, setTab] = useState('findings')
  const [filter, setFilter] = useState('all')
  const [railOpen, setRailOpen] = useState(true)
  const [tool, setTool] = useState<string | null>(null)
  const tabs = ['Overview', 'Run', 'Board', 'Chat', 'Findings', 'Runs'].map(label => ({
    value: label.toLowerCase(), label, count: label === 'Findings' ? 12 : undefined,
  }))
  const doors = [
    { value: 'terminal', label: 'Terminal', Icon: TerminalIcon },
    { value: 'changes', label: 'Changes', Icon: FilePlusIcon },
    { value: 'browser', label: 'Browser', Icon: GlobeIcon },
    { value: 'files', label: 'Files', Icon: FolderIcon },
  ]
  return <div data-catalog-variants={TOPBAR_CATALOG_VARIANTS.join(' ')} data-catalog-sizes={TOPBAR_CATALOG_SIZES.join(' ')} data-catalog-states={TOPBAR_CATALOG_STATES.join(' ')}>{[1440, 720].map(width => <section key={width} style={{ width, maxWidth: '100%' }}>
    <TopBar place="Checkout retry · 長いチーム名" state={<Dot tone="warning" title="Needs you" aria-label="Needs you" />}
      placeMenu={close => <>
        <MenuItem icon={<PencilIcon />} label="Rename" onSelect={close} />
        <MenuItem icon={<RetryIcon />} label="Run again…" onSelect={close} />
        <MenuItem icon={<CommentIcon />} label="Wrap…" onSelect={close} />
        <MenuItem icon={<StopIcon />} label="Stop run…" onSelect={close} />
      </>}
      tools={<>
        <TopBarToolButton data-work-rail-toggle aria-label="Toggle rail" title="Toggle rail" aria-expanded={railOpen} aria-pressed={railOpen} onClick={() => setRailOpen(value => !value)}><SquareMenuIcon /></TopBarToolButton>
        <span data-work-tools-divider aria-hidden="true" />
        {doors.map(({ value, label, Icon }) => <TopBarToolButton key={value} data-work-tool={value} aria-label={label} title={label} aria-pressed={tool === value} onClick={() => setTool(current => current === value ? null : value)}><Icon /></TopBarToolButton>)}
      </>}
      more={close => <MenuItem icon={<ExpandIcon />} label="Fill the window" onSelect={close} />} />
    <Page width="reading"><PageOptions action={{ label: 'Decide this run', quiet: true, run: () => {} }} choices={[
      { id: 'page', label: 'Team views', value: tab, mode: 'menu', showCount: true, items: tabs, change: setTab },
      { id: 'filter', label: 'Findings filter', value: filter, mode: 'menu', items: ['All', 'Open', 'Blocking'].map(label => ({ value: label.toLowerCase(), label })), change: setFilter },
    ]} /></Page>
    <TopBar place="Teams" more={close => <MenuItem icon={<ResetIcon />} label="Refresh Teams" onSelect={close} />} />
    <Page width="wide"><PageOptions action={{ label: 'New Team', icon: <PlusIcon />, disabled: 'Open a project folder first.', run: () => {} }} /></Page>
  </section>)}</div>
}

const BARPLACES_CATALOG_VARIANTS = ['default'] as const
const BARPLACES_CATALOG_SIZES = ['default'] as const
const BARPLACES_CATALOG_STATES = ['default', 'selected', 'folded-state', 'long-title'] as const
/** One page under its own bar, at one width: the page fills the bar's places and draws no head of its own. */
const HeadedPage = ({ width, title }: { readonly width: number; readonly title: string }) => {
  const [places, setPlaces] = useState<BarPlaces | null>(null)
  const [view, setView] = useState('overview'), [words, setWords] = useState('')
  return <section style={{ width, maxWidth: '100%' }}>
    <TopBar place={null} places={setPlaces} tools={<TopBarToolButton aria-label="Files" title="Files"><FolderIcon /></TopBarToolButton>}
      compact={{ more: close => <MenuItem icon={<FolderIcon />} label="Files" onSelect={close} /> }} more={close => <MenuItem icon={<ResetIcon />} label="Refresh" onSelect={close} />} />
    <BarPlacesProvider value={places}><Page width="wide">
      <PageOptions title={title} about="What this page is for" search={{ label: 'Search', value: words, change: setWords }}
        choices={[{ id: 'project', label: 'Project', value: '', mode: 'menu', items: [{ value: '', label: 'All projects' }], change: () => {} }]}
        action={{ label: 'New item', icon: <PlusIcon />, run: () => {} }} />
      <BarViews label={`Views at ${width}`} value={view} onChange={setView}
        items={[{ value: 'overview', label: 'Overview' }, { value: 'items', label: 'Items', count: 12 }, { value: 'chat', label: 'Chat', waiting: true }]} />
      <Text role="prose">The page starts here, 16 under the bar, and its name stands over this word.</Text>
    </Page></BarPlacesProvider>
  </section>
}
export const BarPlacesBoard = () => <div data-catalog-variants={BARPLACES_CATALOG_VARIANTS.join(' ')} data-catalog-sizes={BARPLACES_CATALOG_SIZES.join(' ')} data-catalog-states={BARPLACES_CATALOG_STATES.join(' ')}>
  {[1180, 720, 420].map(width => <HeadedPage key={width} width={width} title={width === 420 ? 'Checkout retry · 長いチーム名' : 'Library'} />)}
</div>

const SPLIT_CATALOG_VARIANTS = ['default'] as const
const SPLIT_CATALOG_SIZES = ['default'] as const
const SPLIT_CATALOG_STATES = ['default', 'selected', 'needs-you', 'long-title'] as const
export const SplitBoard = () => {
  const face = <IconTile size="sm" shape="face" tint="violet"><AgentIcon /></IconTile>
  const doors = <><Button variant="ghost" size="icon-sm" aria-label="Show the browser"><GlobeIcon /></Button><Button variant="ghost" size="icon-sm" aria-label="Actions"><MoreIcon /></Button></>
  return <div data-catalog-variants={SPLIT_CATALOG_VARIANTS.join(' ')} data-catalog-sizes={SPLIT_CATALOG_SIZES.join(' ')} data-catalog-states={SPLIT_CATALOG_STATES.join(' ')}>
    {[true, false].map(active => <section key={String(active)} style={{ width: 460, maxWidth: '100%' }}>
      <SplitHead letter={active ? 'A' : 'B'} active={active} doors={doors} facts={<><SplitState tone={active ? 'success' : 'warning'} pulse={active}>{active ? 'Working' : 'Waiting'}</SplitState>{active && <Chip size="sm" tone="success">Picked</Chip>}</>}
        who={<SplitWho face={face} name={active ? 'Assistant A' : 'Implementer with a very long name that gives way'} title="Assistant" model="Model A" />} />
      <SplitBody mode="conversation" clears={false}><Text role="prose">Its words start under its name.</Text></SplitBody>
    </section>)}
    <section style={{ width: 420, maxWidth: '100%' }}>
      <SplitNames shown="a" facts={<SplitState tone="success" pulse>Working</SplitState>} doors={doors}><Tabs value="a"><TabsList aria-label="Chats" data-look="quiet"><TabsTrigger value="a">Assistant A</TabsTrigger><TabsTrigger value="b">Assistant B</TabsTrigger></TabsList></Tabs></SplitNames>
    </section>
  </div>
}

const FIXEDSHELL_CATALOG_VARIANTS = ['light', 'dark'] as const
const FIXEDSHELL_CATALOG_SIZES = ['default'] as const
const FIXEDSHELL_CATALOG_STATES = ['default', 'open', 'closed', 'folded-state'] as const
export const FixedShellBoard = () => <div data-catalog-variants={FIXEDSHELL_CATALOG_VARIANTS.join(' ')} data-catalog-sizes={FIXEDSHELL_CATALOG_SIZES.join(' ')} data-catalog-states={FIXEDSHELL_CATALOG_STATES.join(' ')}>
  {[FRAME.fold.panelFloats, 720].map(width => <section key={width} style={{ width, maxWidth: '100%', height: 900 }}>
    <FixedShell viewportWidth={width} leftFloating={width < FRAME.fold.sidebarFloats} panelFloating={width < FRAME.fold.panelFloats}
      leftOpen rightOpen bottomOpen={false}
      style={{ '--frame-left': width < FRAME.fold.sidebarFloats ? '0px' : `${FRAME.sidebar.width}px`,
        '--frame-left-open': `${FRAME.sidebar.width}px`, '--frame-right': `${FRAME.rightPanel.width}px`,
        '--frame-right-open': `${FRAME.rightPanel.width}px`, '--frame-right-retained': `${FRAME.rightPanel.width}px`,
        '--frame-bottom': '0px', '--frame-bottom-retained': `${FRAME.bottomPanel.height}px` } as CSSProperties}
      left={<Text role="row">Sessions</Text>} top={<TopBar place="Checkout retry · 長いタイトル" more={() => null} />}
      main={<Text role="prose">The current work stays mounted.</Text>} right={<ToolBody><ToolSection label="Run"><ToolProse>No Run recorded.</ToolProse></ToolSection></ToolBody>}
      bottom={null} />
  </section>)}
</div>

const TOOLBODY_CATALOG_VARIANTS = ['light', 'dark'] as const
const TOOLBODY_CATALOG_SIZES = ['default'] as const
const TOOLBODY_CATALOG_STATES = ['default', 'empty', 'populated', 'editing'] as const
export const ToolBodyBoard = () => <div data-catalog-variants={TOOLBODY_CATALOG_VARIANTS.join(' ')} data-catalog-sizes={TOOLBODY_CATALOG_SIZES.join(' ')} data-catalog-states={TOOLBODY_CATALOG_STATES.join(' ')}>
  <ToolBody><ToolSection label="Run" value={<Chip tone="info">Running</Chip>}><SummaryList surface="panel" keys="icon" aria-label="Icon rows">
    <SummaryItem label="Agent" kind="name" icon={<AgentIcon />}>Writer 1</SummaryItem>
    <SummaryItem label="Ceiling" icon={<ShieldIcon />}><Chip tone="neutral">Read · Held</Chip></SummaryItem>
    <SummaryItem label="Branch" kind="path" icon={<BranchIcon />}>feature/長いブランチ名</SummaryItem>
    <SummaryItem label="Elapsed" icon={<ClockIcon />}>Time not recorded</SummaryItem>
  </SummaryList></ToolSection></ToolBody>
  <ToolBody><ToolSection label="#5 · Approve the reviewed change, or send it back with what is missing" wrapLabel fold value="Needs you"><ToolProse>A card named by a sentence wraps it, and its state stays whole.</ToolProse></ToolSection></ToolBody>
  <ToolBody><ToolSection label="Findings"><SectionBody spacing="inline"><ToolEntries entries={[
    { key: 'one', content: <><Text role="prose">The last failure is not shown</Text><Text role="meta">Open</Text></> },
    { key: 'two', content: <><Text role="prose">A retry can send the same order twice</Text><Text role="meta">Repaired, not confirmed</Text></> },
  ]} /></SectionBody></ToolSection></ToolBody>
  <ToolBody><ToolSection label="Conversation"><SummaryList surface="panel">
    <SummaryItem label="Folder" kind="path">/work/storefront/packages/interface-with-a-long-name</SummaryItem>
    <SummaryItem label="Branch" kind="path">feature/長いブランチ名</SummaryItem>
    <SummaryItem label="Context" note="The last completed turn recorded this value.">12,480 tokens</SummaryItem>
  </SummaryList><ToolBodyControls><Button variant="outline" size="sm">Save file</Button></ToolBodyControls></ToolSection><ToolSection label="Plan"><Checklist label="Plan" surface="panel"><ChecklistItem state="active">Review the checkout and the recorded changes</ChecklistItem></Checklist></ToolSection></ToolBody>
  <ToolBody><ToolBodySections><ToolBody><ToolSection label="Plan"><ToolProse>No plan recorded.</ToolProse></ToolSection></ToolBody><ToolBody><ToolSection label="Plugin"><ToolProse>Plugin facts join the same scroll.</ToolProse></ToolSection></ToolBody></ToolBodySections></ToolBody>
</div>

const TOOLFOOTER_CATALOG_VARIANTS = ['light', 'dark'] as const
const TOOLFOOTER_CATALOG_SIZES = ['default'] as const
const TOOLFOOTER_CATALOG_STATES = ['default', 'empty', 'populated'] as const
export const ToolFooterBoard = () => <div data-catalog-variants={TOOLFOOTER_CATALOG_VARIANTS.join(' ')} data-catalog-sizes={TOOLFOOTER_CATALOG_SIZES.join(' ')} data-catalog-states={TOOLFOOTER_CATALOG_STATES.join(' ')}>
  <ToolFooterProvider><ToolFooterScope id="recorded"><ToolFooterPublisher left="12 recorded events · 長い記録" right="Read from this work" /></ToolFooterScope>
    <ToolFooterOutlet id="recorded" /><ToolFooterOutlet id="absent" /></ToolFooterProvider>
</div>

const SEATLIST_CATALOG_VARIANTS = ['light', 'dark'] as const
const SEATLIST_CATALOG_SIZES = ['default'] as const
const SEATLIST_CATALOG_STATES = ['default', 'populated', 'disabled', 'long-title'] as const
export const SeatListBoard = () => {
  const [inbound, setInbound] = useState<'accept' | 'hold' | 'refuse'>('accept')
  const base = { detail: 'Runtime · Review model · Read only', state: 'Idle', inbound, setInbound,
    open: () => {}, watch: () => {}, message: () => {}, stop: () => {}, remove: () => {} }
  return <div data-catalog-variants={SEATLIST_CATALOG_VARIANTS.join(' ')} data-catalog-sizes={SEATLIST_CATALOG_SIZES.join(' ')} data-catalog-states={SEATLIST_CATALOG_STATES.join(' ')}>
    <SeatList rows={[{ ...base, id: 'review', name: 'Checkout review · 長い席の名前' },
      { ...base, id: 'recorded', name: 'Recorded review Seat', refusal: 'The conversation was not kept in this record.' }]} />
  </div>
}

const FLOWCARDS_CATALOG_VARIANTS = ['default'] as const
const FLOWCARDS_CATALOG_SIZES = ['compact', 'large'] as const
const FLOWCARDS_CATALOG_STATES = ['default', 'selected', 'disabled', 'empty', 'long-title', 'unknown', 'loading'] as const
const FLOWCANVASTOOLBAR_CATALOG_VARIANTS = ['default', 'bar'] as const
const FLOWCANVASTOOLBAR_CATALOG_SIZES = ['default'] as const
const FLOWCANVASTOOLBAR_CATALOG_STATES = ['default', 'disabled'] as const
const FLOW_CARD_EXAMPLE_POLICY: FlowPolicy = {
  version: 2, name: 'Review and fix', inputs: [], messaging: 'board-only', wait: 240,
  roles: [
    { id: 'review', kind: 'agent', uses: ['reviewer'], seats: [], grant: 'read', isolate: false, independentOf: [] },
    { id: 'fix', kind: 'agent', uses: ['builder'], seats: [], grant: 'edit', isolate: false, independentOf: [] },
    { id: 'report', kind: 'person', outcomes: ['done'] },
  ],
  seed: { role: 'review', title: 'Review the change' },
  rules: [
    { id: 'fix', on: 'review', when: { every: ['changes'] }, then: { role: 'fix', title: 'Fix the change' } },
    { id: 'retry', on: 'fix', then: { role: 'review', title: 'Review again' } },
    { id: 'report', on: 'review', when: { every: ['approve'] }, then: { role: 'report', title: 'Report the result' } },
  ],
}
const FlowCardsBoard = () => {
  const [selected, setSelected] = useState('review')
  return <div data-catalog-variants={FLOWCARDS_CATALOG_VARIANTS.join(' ')} data-catalog-sizes={FLOWCARDS_CATALOG_SIZES.join(' ')} data-catalog-states={FLOWCARDS_CATALOG_STATES.join(' ')}>
    <Specimen measure="wide" caption="Destination and picker: actual rules, a loop, a long name and no fixed steps">
      <FlowCardGrid>
        <FlowCard name="Review and fix" origin="Built in" policy={FLOW_CARD_EXAMPLE_POLICY} summary="Review and Fix repeat up to three rounds." runs={4} selected={selected === 'review'} onClick={() => setSelected('review')} />
        <FlowCard name="Just a Team" origin="Built in" empty summary="Agents take jobs from the shared board." runs={0} selected={selected === 'plain'} onClick={() => setSelected('plain')} />
        <FlowCard name="Review the storefront accessibility and keyboard navigation changes" origin="Storefront documentation and accessibility" policy={FLOW_CARD_EXAMPLE_POLICY} summary="Runs after a new issue is accepted, then asks the person to confirm the result before closing." disabled onClick={() => {}} />
        <FlowCard name="Earlier format" origin="Yours" summary="Open the source to inspect its steps." runs={null} onClick={() => {}} />
      </FlowCardGrid>
    </Specimen>
    <Specimen measure="wide" caption="Gallery: larger role marks and more room around the policy poster">
      <FlowCardGrid size="large">
        <FlowCard previewSize="large" name="Review and fix" origin="Built in" policy={FLOW_CARD_EXAMPLE_POLICY} summary="Review and Fix repeat up to three rounds." runs={4} onClick={() => setSelected('review')} />
        <FlowCard previewSize="large" name="Just a Team" origin="Built in" empty summary="Agents take jobs from the shared board." runs={0} onClick={() => setSelected('plain')} />
      </FlowCardGrid>
    </Specimen>
    <Rule>A thumbnail reads the policy's roles and rules. A Team with no policy has no steps; its card never invents a path.</Rule>
    <Specimen measure="wide" caption="Selected Flow: the actual policy remains visible while the catalog is folded away">
      <SelectedFlow name="Review and fix" origin="Built in" policy={FLOW_CARD_EXAMPLE_POLICY} onChange={() => setSelected('review')} />
    </Specimen>
    <Specimen measure="wide" caption="Selected Flow: reading the policy keeps the thumbnail space and announces progress">
      <SelectedFlow name="Review and fix" origin="Built in" loading onChange={() => setSelected('review')} />
    </Specimen>
  </div>
}
const FlowCanvasToolbarBoard = () => {
  const [view, setView] = useState('Graph')
  const [notice, setNotice] = useState('Ready to edit')
  return <div data-catalog-variants={FLOWCANVASTOOLBAR_CATALOG_VARIANTS.join(' ')} data-catalog-sizes={FLOWCANVASTOOLBAR_CATALOG_SIZES.join(' ')} data-catalog-states={FLOWCANVASTOOLBAR_CATALOG_STATES.join(' ')}>
    <Specimen measure="wide" caption="Tools at left and Run actions at right, above the shared canvas">
      <div className="relative h-80 w-full">
        <FlowCanvas nodes={[
          { id: 'review', position: { x: 32, y: 104 }, data: { name: 'Review', kind: 'agent', roleLine: 'Read' } },
          { id: 'fix', position: { x: 328, y: 104 }, data: { name: 'Fix', kind: 'agent', roleLine: 'Edit' } },
        ]} edges={[{ id: 'changes', source: 'review', target: 'fix', label: 'changes' }, { id: 'retry', source: 'fix', target: 'review', loop: true }]} readOnly showControls={false} />
        <FlowCanvasToolbar actions={<><Button variant="ghost" size="sm" onClick={() => setNotice('Dry run requested')}>Dry run</Button><Button size="sm" onClick={() => setNotice('Team start requested')}>Start a Team</Button></>}>
          <Button variant="ghost" size="sm" onClick={() => setNotice('Step requested')}><PlusIcon />Step</Button>
          <Button variant="ghost" size="sm" onClick={() => setNotice('Rule requested')}><PlusIcon />Rule</Button>
          <Button variant="ghost" size="sm" disabled>Undo</Button>
          {['Graph', 'Steps', 'File'].map(choice => <Button key={choice} variant="ghost" size="sm" aria-pressed={view === choice} onClick={() => setView(choice)}>{choice}</Button>)}
        </FlowCanvasToolbar>
      </div>
    </Specimen>
    <Text role="meta" aria-live="polite">{view} · {notice}</Text>
    <Specimen measure="wide" caption="The editor bar stays above the canvas and wraps as one surface">
      <FlowCanvasToolbar placement="bar" actions={<><Button size="sm" variant="outline" onClick={() => setNotice('Save preview requested')}>Save…</Button><Button size="sm" onClick={() => setNotice('Team start requested')}>Start a Team</Button></>}>
        <Button variant="ghost" size="sm" onClick={() => setNotice('Back requested')}>Back to Flows</Button>
        <Button variant="outline" size="sm" onClick={() => setNotice('Step requested')}><PlusIcon />Step</Button>
      </FlowCanvasToolbar>
    </Specimen>
    <Rule>The gap between plates passes pointer input to the canvas. At narrow widths the plates wrap and actions stay at the right edge.</Rule>
  </div>
}

const FLOWCANVASWORKSPACE_CATALOG_VARIANTS = ['default'] as const
const FLOWCANVASWORKSPACE_CATALOG_SIZES = ['default'] as const
const FLOWCANVASWORKSPACE_CATALOG_STATES = ['default', 'disabled'] as const
const FlowCanvasWorkspaceBoard = () => {
  const [rail, setRail] = useState(true)
  return <div data-catalog-variants={FLOWCANVASWORKSPACE_CATALOG_VARIANTS.join(' ')} data-catalog-sizes={FLOWCANVASWORKSPACE_CATALOG_SIZES.join(' ')} data-catalog-states={FLOWCANVASWORKSPACE_CATALOG_STATES.join(' ')}>
    <Specimen measure="wide" caption="The card rail stands beside the canvas and floats when the pane narrows">
      <div className="h-96 w-full">
        <FlowCanvasWorkspace onCloseRail={() => setRail(false)} toolbar={<FlowCanvasToolbar><Button variant="outline" size="sm" onClick={() => setRail(value => !value)}>Details</Button></FlowCanvasToolbar>}
          main={<FlowCanvasSurface><FlowCanvas nodes={[{ id: 'review', position: { x: 40, y: 100 }, data: { name: 'Review', kind: 'person' } }]} edges={[]} readOnly /></FlowCanvasSurface>}
          rail={rail ? <ToolBody><ToolSection label="Selected step"><FlowCanvasContent><ToolProse>Review the result and choose what happens next.</ToolProse></FlowCanvasContent></ToolSection></ToolBody> : undefined} />
      </div>
    </Specimen>
  </div>
}

const FLOWHOSTFACTS_CATALOG_VARIANTS = ['default'] as const
const FLOWHOSTFACTS_CATALOG_SIZES = ['default'] as const
const FLOWHOSTFACTS_CATALOG_STATES = ['default', 'needs-you', 'success'] as const

const FlowHostFactsBoard = () => {
  const plugin = 'acme-release', input = { build: 42 }, action = 'upload-testing'
  const flow: FlowPolicy = {
    ...FLOW_CARD_EXAMPLE_POLICY, name: 'Test release', seed: { role: 'ask', title: 'Approve upload' },
    roles: [
      { id: 'ask', kind: 'consent', consent: { plugin, action, for: 'upload', details: input, timeout: 86400 } },
      { id: 'upload', kind: 'job', job: { plugin, kind: 'upload', input, timeout: 3600 } },
    ],
    rules: [{ id: 'upload', on: 'ask', when: { every: ['yes'] }, then: { role: 'upload', title: 'Upload' } }],
  }
  const common = { plugin, input, version: '1.0', available: true, unresolved: [] }
  const sentence = 'Upload build “42” for testing'
  const pending = {
    plugin, action, target: 'upload', job: 'upload', input, sentence, parts: [{ text: sentence }],
    details: [], undoable: true, deadlineAt: Date.UTC(2027, 0, 10, 12), createdAt: Date.UTC(2027, 0, 10, 10),
    id: 'a'.repeat(64), revision: 2, run: 'release', role: 'ask', card: 1, pluginName: 'Acme Release', fromNowOn: true,
  }
  const [choice, answer] = useState<PendingConsentAnswer>()
  return <div data-catalog-variants={FLOWHOSTFACTS_CATALOG_VARIANTS.join(' ')} data-catalog-sizes={FLOWHOSTFACTS_CATALOG_SIZES.join(' ')} data-catalog-states={FLOWHOSTFACTS_CATALOG_STATES.join(' ')}>
    <Specimen measure="wide" caption="Preview the job and the project’s policy">
      <FlowHostPreview preview={{ token: null, compiled: { document: { format: 'agents', flow }, bindings: [], problems: [] },
        seats: [], commands: [], guards: [], problems: [], messaging: 'board-only', hostSteps: [
          { ...common, role: 'ask', kind: 'consent', target: 'upload', description: sentence, timeout: 86400, mode: 'ask' },
          { ...common, role: 'upload', kind: 'job', description: 'Upload for testing', timeout: 3600 },
        ] }} />
    </Specimen>
    <Specimen measure="wide" caption="Try a decision">
      <FlowHostFacts>
        <FlowConsentFacts fact={pending} pending={choice ? undefined : pending} answer={answer} />
        {choice && <>
          <FlowOutputFacts output={{ run: pending.run, role: pending.role, card: pending.card, operation: 'ask', kind: 'consent',
            outcome: choice.answer === 'allow' ? 'yes' : 'no', fromNowOn: choice.answer === 'allow' ? !!choice.fromNowOn : undefined,
            artifacts: [], endedAt: Date.UTC(2027, 0, 10, 11) }} />
          <Button onClick={() => answer(undefined)}>Reset example</Button>
        </>}
      </FlowHostFacts>
    </Specimen>
    <Specimen measure="wide" caption="A completed job and its receipt">
      <FlowHostFacts>
        <FlowOutputFacts output={{ run: 'release', role: 'upload', card: 2, operation: 'upload', kind: 'job',
          outcome: 'succeeded', artifacts: [], result: { receipt: 'testing-42' }, endedAt: Date.UTC(2027, 0, 10, 11) }} />
      </FlowHostFacts>
    </Specimen>
  </div>
}

export const COMPOSITION_BOARDS: BoardSpec[] = [
  { id: 'flow-host-facts', title: 'Flow job and consent', about: 'The project policy, the action it guards and the finished job.', render: () => <FlowHostFactsBoard /> },
  { id: 'flow-canvas-workspace', title: 'Flow canvas workspace', about: 'The shared canvas and its responsive card rail, below the shell bar.', render: () => <FlowCanvasWorkspaceBoard /> },
  { id: 'agent-flow', title: 'Agent flow', about: 'Sub-agents a conversation started: the transcript card with each phase, the fan-in line, and lanes on one clock.', render: () => <AgentFlowBoard /> },
  { id: 'flow-example', title: 'Flow example', about: 'Local finite playback of declared routes; no host work starts.', render: () => <Specimen measure="wide" caption="A repair loop and person handoff, with manual or automatic stepping"><FlowExample model={flowModel(FLOW_CARD_EXAMPLE_POLICY)} rounds={7} /></Specimen> },
  { id: 'flow-cards', title: 'Flow cards', about: 'Policy thumbnails, source chips, complete summaries and selection in the destination and picker.', render: () => <FlowCardsBoard /> },
  { id: 'flow-canvas-toolbar', title: 'Flow canvas toolbar', about: 'Two floating groups leave the canvas available between controls.', render: () => <FlowCanvasToolbarBoard /> },
  {id:'sign-in-rail',title:'Sign-in rail',about:'The first-run navigation boundary.',render:() => <SignInRailBoard />},
  {id:'app-screen',title:'A plugin\u2019s own screen',about:'The desk\u2019s mark, its notice above the page and a state drawn in the page\u2019s place.',render:() => <AppScreenBoard />},
  {id:'dashboard-bands',title:'Dashboard bands',about:'Long labels, unavailable values and empty source bands in both themes.',render:DashboardBandsBoard},
  {id:'page-records',title:'Page records',about:'Content-width table and list rows, complete reasons and isolated actions.',render:() => <PageRecordsBoard />},
  {id:'page-controls',title:'Page controls',about:'Labelled fields, complete prose and semantic input measures.',render:() => <PageControlsBoard />},
  {id:'library-matrix',title:'Library matrix',about:'Populated, empty, long-name and overflowing availability records.',render:() => <LibraryMatrixBoard />},
  {id:'page-options',title:'Page options',about:'Current values, pending scope and long choices folded in the body.',render:() => <PageOptionsBoard />},
  {id:'settings-choices',title:'Settings choices',about:'Selected and unknown pictures, accent and account ring choices.',render:() => <SettingsChoicesBoard />},

  { id: 'popup-inbox', title: 'Inbox menu', about: 'Kept notifications, complete expanded facts and actions.', render: () => <PopupInboxBoard /> },
  { id: 'subject-actions', title: 'Subject actions', about: 'Verbs and Messages choices retain their callbacks outside facts.', render: () => <PopupSubjectBoard /> },
  { id: 'info-card', title: 'Info card', about: 'Complete facts on hover and focus, without actions or menu overlap.', render: () => <PopupInfoBoard /> },
  { id: 'wide-menu', title: 'Wide menu', about: 'Search, long names, aligned usage and footer in one bounded surface.', render: () => <PopupWideBoard /> },
  { id: 'seat-list', title: 'SeatList', about: 'Real-length content in both themes.', render: SeatListBoard },
  { id: 'fixed-shell', title: 'FixedShell', about: 'Real-length content in both themes.', render: FixedShellBoard },
  { id: 'tool-body', title: 'ToolBody', about: 'Real-length content in both themes.', render: ToolBodyBoard },
  { id: 'tool-footer', title: 'ToolFooter', about: 'Real-length content in both themes.', render: ToolFooterBoard },
  { id: 'main-destination', title: 'Retained main destinations', about: 'Work and page inputs survive switching the active main region.', render: MainDestinationBoard },
  { id: 'top-bar', title: 'The top bar', about: 'Subject and page bars keep one shape, with body choices, long names and CJK.', render: TopBarBoard },
  { id:'git-comparison-dialogs', title:'Git comparison questions', about:'Merge or compare recorded revisions through the shared Git dialogs.', render:GitComparisonDialogsBoard },
  { id: 'decision-card', title: 'Decision card', about: 'The question, its evidence and the next action.', render: DecisionCardBoard },
  { id: 'comparison-decision', title:'Comparison decision', about:'A recommendation and the person decision above the composer.', render:ComparisonDecisionBoard },
  { id: 'comparison-summary', title:'Comparison summary', about:'The merged receipt in the same Side by side body.', render:ComparisonSummaryBoard },
  { id: 'bar-places', title: 'A page’s head', about: 'One page under its bar at three widths: name, views, search, choice and act, and what a narrow bar gives back to the page.', render: BarPlacesBoard },
  { id: 'split', title: 'Chats side by side', about: 'The low heads of several chats, and the names as the head where only one fits.', render: SplitBoard },
  { id: 'composer-strip', title: 'Over the message box', about: 'The one shell of what stands over the box: a line that is cut and whole on hover, or a sentence that is never cut.', render: ComposerStripBoard },
  { id: 'header-status', title: 'Header status group', about: 'One chip ground, neutral at rest. Hover or focus names every reading; only a condition needing attention takes a tone.', render: HeaderStatusBoard },
  { id: 'library', title: 'Library', about: 'Skills cards and the MCP server list: state, runtime reach, wrapping descriptions and the Matrix switch.', render: LibraryBoard },
  {
    id: 'tables',
    title: 'Tables',
    about: 'One row anatomy, in comfortable and compact: tables, lists, settings, matrices and key-value facts.',
    render: TablesFamily,
  },
  {
    id: 'panel-controls',
    title: 'Window · panel controls',
    about: 'Sidebar and history navigation in the title row, with terminal and panel actions.',
    render: PanelControlsBoard,
  },
  {
    id: 'stat',
    title: 'Stat',
    about:
      'A figure, and everything the reader needs to trust it: what it counts, what period it covers, which way it is moving.',
    render: StatBoard,
  },
  {
    id: 'delta',
    title: 'Delta',
    about: 'A change, with its sign said in colour as well as in punctuation.',
    render: DeltaBoard,
  },
  { id: 'lead-turn', title: 'Lead turn', about: 'A face centred on the first line, across prose, labels, headings and pending replies.', render: LeadTurnSpecimen },
  { id: 'lead-avatar', title: 'Lead avatar', about: 'Dex and Lex at each place they are drawn: sidebar, turn, bar, popover, picker.', render: LeadAvatarSpecimen },
  {
    id: 'lead-plan-flow', title: 'Lead plan flow', about: 'The plan in reading order, with responsible roles and approval before work.', render: LeadPlanFlowSpecimen,
  },
  {
    id: 'lead-contract',
    title: 'Lead contract',
    about: 'Assistant prose and the shared docked approval surface.',
    render: LeadContractSpecimen,
  },
  { id: 'lead-work-cards', title: 'Lead work cards', about: 'Finished work, read back against what was asked for, and the jobs a reply handed out. Without actions a card only shows.', render: LeadWorkCardsSpecimen },
  { id: 'lead-agent-picker', title: 'Lead agent picker', about: 'What runs the Lead, with and without a choice, and the one question about working while nobody is there.', render: LeadAgentPickerSpecimen },
  {
    id: 'plan-card',
    title: 'Plan card',
    about:
      'A plan\'s price and a key or metered account\'s monthly budget, in every state the card can be in.',
    render: PlanCardBoard,
  },
  {
    id: 'usage-meter-row',
    title: 'Usage meter row',
    about: 'The same reading in a plan card, a quota popover and an account menu.',
    render: UsageMeterRowBoard,
  },
  {
    id: 'section',
    title: 'Section · Toolbar',
    about: 'A titled region of a page — the shell almost every screen wants on top of a card.',
    render: SectionBoard,
  },
  {
    id: 'badge',
    title: 'Badge · Tabs',
    about:
      'A small standing label, and the two ways a set of panels names itself — a track with a raised active tab, and an underline with no track at all.',
    render: BadgeTabsBoard,
  },
  {
    id: 'icons',
    title: 'The icon set',
    about:
      'Every glyph the app has, enumerated from the module rather than listed here — so the board cannot fall behind the set. The tile board beside this one judges the container; this one judges the set: one weight, no duplicates, no two arrows meaning the same thing.',
    render: IconBoard,
  },
  {
    id: 'tile',
    title: 'IconTile',
    about: 'A glyph on its own ground: soft for things and categories, solid for faces, with tone and tint kept distinct.',
    render: TileBoard,
  },
  {
    id: 'list',
    title: 'ListRow',
    about: 'A line in a list of things, each of which has a face, a name and a reading.',
    render: ListBoard,
  },
  {
    id: 'readings',
    title: 'KeyValue · Progress',
    about: 'Facts about one thing, and how far along it is.',
    render: KeyValueBoard,
  },
  {
    id: 'tool-pane',
    title: 'ToolPane · InspectorPanel',
    about: 'The shared frame, bars, messages and inspector anatomy around live tools.',
    render: ToolPaneBoard,
  },
  {
    id: 'field',
    title: 'Field · InputGroup',
    about: 'A control and the three things that can be said around it — wired up, not just placed.',
    render: FieldBoard,
  },
  {
    id: 'state-mark',
    title: 'StateMark',
    about: 'What a piece of Team work is doing, said the same way on a row, a card, a drawing and a receipt.',
    render: StateMarkBoard,
  },
  {
    id: 'stepper',
    title: 'Stepper',
    about: 'A journey with a known length, drawn only when the length changes the decision.',
    render: StepperBoard,
  },
  {
    id: 'empty',
    title: 'EmptyState · ChoiceRow',
    about: 'The screen with nothing on it yet, doing something useful anyway.',
    render: EmptyBoard,
  },
  {
    id: 'kanban',
    title: 'Board',
    about: 'Work in columns: what is waiting, what is being done, and who has it.',
    render: KanbanBoard,
  },
  {
    id: 'run-inspector',
    title: 'Run inspector',
    about: 'Recorded detail for a Run, card, check or person’s step, beside the timeline or pushed at narrow widths.',
    render: RunInspectorBoard,
  },
  {
    id: 'review-publication',
    title: 'Review publication',
    about: 'The Run’s publication and each review round, with the host’s reason and its copy and posting doors.',
    render: ReviewPublicationBoard,
  },
  {
    id: 'run-controls',
    title: 'Run controls',
    about: 'Abandoning a card, with the question that says first what the rule after its role will do, answering a person’s step from the inspector, and the branch a finished Team’s work is still on — the production components.',
    render: RunControlsBoard,
  },
  {
    id: 'stop-run',
    title: 'Stop a Run',
    about: 'The Run and Overview doors, each Seat’s ability to stop, an optional note, cleanup failure and the stopped record.',
    render: StopRunBoard,
  },
  {
    id: 'timeline',
    title: 'Timeline',
    about: 'One continuous rail with finished, active, pending, attention and failed rings. Known times precede the title; child records keep its content edge.',
    render: () => <div data-catalog-state="default" className="max-w-xl">
      <Timeline aria-label="Recorded progress">
        <TimelineItem section state="pending" title="Taken" />
        {(['done', 'active', 'warning', 'danger', 'pending'] as const).map((state: TimelineState, index) =>
          <TimelineItem key={state} state={state} data-catalog-state={state === 'done' ? 'success' : state === 'pending' ? 'inactive' : state === 'danger' ? 'error' : state}
            meta={state === 'pending' ? undefined : `12:0${index} · 2m`} title={['Start', 'Build the change', 'Review the result', 'Check failed', 'End'][index]}
            detail={state === 'pending' ? undefined : 'Recorded detail stays in the title’s content column.'}>
            {state === 'active' ? <Text role="muted">Editing the retry</Text> : undefined}
          </TimelineItem>)}
      </Timeline>
    </div>,
  },
  {
    id: 'timeline-cards',
    title: 'Timeline cards',
    about: 'One round as cards. Two or three sit side by side while each keeps room to read; a round of more than three, or a narrow column, is a list. A card names who, says what they said, and lists what they left; a document it committed shows inline.',
    render: () => <div className="flex max-w-3xl flex-col gap-4">
      <div data-catalog-state="default" className="flex flex-col gap-2">
        <TimelineCards count={2} aria-label="Two attempts">
          {['Attempt A', 'Attempt B'].map((name, index) => <TimelineCard key={name} name={name} meta="Seat label · High"
            lead={<IconTile shape="face" size="sm" tint="violet"><AgentIcon /></IconTile>}
            footer={<><ChangeStats added={index ? 97 : 142} removed={index ? 41 : 60} /><Text role="meta" numeric>{index ? '22m' : '18m'}</Text></>}>
            <TimelineCardWords>{index ? 'Moves the ranking into one SQL query.' : 'Caches the ranked results per query for 30 seconds.'}</TimelineCardWords>
          </TimelineCard>)}
        </TimelineCards>
      </div>
      <div data-catalog-state="selected">
        <TimelineCards count={1}>
          <TimelineCard name="Judge" meta="Seat label · High" selected onSelect={() => {}} lead={<IconTile shape="face" size="sm" tint="violet"><AgentIcon /></IconTile>}
            rows={<>
              <TimelineCardRow trail={<Chip tone="success">Picked</Chip>}>Attempt A at 4be21c0</TimelineCardRow>
              <TimelineCardRow dim trail={<Chip tone="neutral">Not kept</Chip>}>Attempt B at 91d3a7e</TimelineCardRow>
            </>}>
            <TimelineCardWords>A keeps the old ordering and meets the budget in every run.</TimelineCardWords>
          </TimelineCard>
        </TimelineCards>
      </div>
      <div data-catalog-state="populated">
        <TimelineCards count={1}>
          <TimelineCard name="Researcher" meta="Seat label · High" lead={<IconTile shape="face" size="sm" tint="violet"><AgentIcon /></IconTile>}>
            <TimelineCardWords>Friday’s batch export holds a lock that checkout waits on.</TimelineCardWords>
            <TimelineDocument path="docs/findings/checkout-fridays.md" meta="committed at 9e1f2aa · +84">
              <Text role="prose">The export runs at 02:00 UTC on Fridays and holds a lock on the orders table for about 40 seconds.</Text>
            </TimelineDocument>
          </TimelineCard>
        </TimelineCards>
      </div>
    </div>,
  },
  {
    id: 'run-view',
    title: 'Run timeline',
    about: 'The recorded rounds, cards, checks, findings and ending doors, with a selectable row and the frozen Flow in the header.',
    render: RunViewBoard,
  },
  {
    id: 'flow-canvas',
    title: 'FlowCanvas',
    about: 'Five steps, six rules and one attachment: editable and read-only, followed by a Run with auto-layout positions and state slots.',
    render: () => <><FlowCanvasBoard /><ShapeGraphBoard /></>,
  },
  {
    id: 'flow-graph',
    title: 'FlowGraph',
    about: 'The frozen Flow laid out at the width there is: recorded state on each step, the words a choice needs, and an accessible Steps list.',
    render: () => <><FlowGraphBoard /><FlowOverlayBoard /></>,
  },
  {
    id: 'flow-overlay',
    title: 'The Run on its Flow',
    about: 'The recorded route, current work and waiting person, with repeated checks and unknown history.',
    render: FlowOverlayBoard,
  },
  {
    id: 'teams-page',
    title: 'Teams on the desk',
    about: 'Attention first, settled work folded, and recorded usage in its own unit.',
    render: TeamsPageBoard,
  },
  {
    id: 'agent-catalogue',
    title: 'Agent catalogue',
    about: 'Reusable roles with their purpose and observed seats, source precedence, and the production catalogue in its loading, empty and failed states.',
    render: AgentCatalogueBoard,
  },
  {
    id: 'board-card',
    title: 'BoardCard',
    about: 'A compact opening card with optional attention, middle and footer content.',
    render: BoardCardExample,
  },
  {
    id: 'team-record',
    title: 'The wrapped Team',
    about: 'The wrapped Team’s reading column: summary, titled work, prose answers and Record, with its retained conversations and Run.',
    render: TeamRecordBoard,
  },
  {
    id: 'team-overview',
    title: 'The Team overview',
    about: 'Every Seat, its state and recorded cost, with finished Seats folded.',
    render: TeamOverviewBoard,
  },
  {
    id: 'app-frame',
    title: 'The page measures',
    about: 'Reading, wide and canvas pages share one gutter and keep long content inside their measure.',
    render: () => <>{(['reading', 'wide', 'canvas'] as const).map((width) => <div key={width}>
      <Page width={width}><Text role="prose">Checkout review · a long project name · チェックアウトのレビュー</Text></Page>
    </div>)}</>,
  },
  {
    id: 'team-bar',
    title: 'The Team bar',
    about: 'One subject title and tools row above Team views in the body, with an independent card rail, narrow panes and Side by side.',
    render: TeamBarBoard,
  },
  {
    id: 'room-side-by-side',
    title: 'Room — Side by side',
    about: 'Two or four member conversations, with one focused tile and the room’s real conversations.',
    render: SideBySideBoard,
  },
  {
    id: 'adopted',
    title: 'Adopted from the registry',
    about:
      'Seven components taken from shadcn/ui rather than written here, and what each one brought that the app did not have.',
    render: AdoptedBoard,
  },
  {
    id: 'spark',
    title: 'Sparkline · Bars · Donut',
    about: 'Charts small enough to live inside a sentence.',
    render: SparkBoard,
  },
  {
    id: 'chart',
    title: 'The chart kit',
    about: 'The other size: a figure that is the subject of its own panel.',
    render: ChartKitBoard,
  },
  {
    id: 'overview-strip',
    title: 'The Overview strip',
    about: 'Paid, Value, Turns and Tokens for the Overview\'s own spend window — the real component, every state.',
    render: OverviewStripBoard,
  },
  {
    id: 'dialog',
    title: 'Dialog · ConfirmDialog',
    about: 'A surface that takes the window until it is answered.',
    render: DialogBoard,
  },
  {
    id: 'plans-table',
    title: 'Plans table',
    about: 'Every account, least left first, with Paid, Value, the paid ratio, fee state and overage aside in the shape body.',
    render: PlansTableBoard,
  },
  {
    id: 'finding-decision',
    title: 'FindingDecision · Decide this run',
    about: 'The round-ceiling dialog authorises more rounds. Waiting findings show their kind, file and what the reviewer wrote, with a decision for each.',
    render: FindingDecisionBoard,
  },
  { id: 'popup-menu', title: 'Menu rows', about: 'One row renderer, with both whole-level icon policies.', render: () => <PopupMenuBoard /> },
  { id: 'left-column', title: 'Left column', about: 'Aligned rows with one trailing slot and long titles.', render: LeftColumnBoard },
]

import { DisclosureDivider, FileChangeChip, LeftColumnBulkBar, LeftColumnSeats, LeftColumn, LeftColumnTop, LeftColumnBody, LeftColumnRow, LeftColumnGroup, LeftColumnSeat, LeftColumnExplorerHead, LeftColumnExplorerFoot } from ".."
import { BellIcon, UserIcon, FileIcon } from '../../components/Icons'

export const DISCLOSUREDIVIDER_CATALOG_VARIANTS = ['default'] as const
export const DISCLOSUREDIVIDER_CATALOG_SIZES = ['default'] as const
export const DISCLOSUREDIVIDER_CATALOG_STATES = ['collapsed', 'expanded'] as const

export const LEFTCOLUMN_CATALOG_VARIANTS = ['light', 'dark'] as const
export const LEFTCOLUMN_CATALOG_SIZES = ['default'] as const
export const LEFTCOLUMN_CATALOG_STATES = ['default', 'selected', 'disabled', 'long-title'] as const

export function LeftColumnBoard() {
  const [mode, setMode] = useState<'conversation' | 'editor'>('conversation')
  const [teamOpen, setTeamOpen] = useState(true)
  return <LeftColumn
  top={<LeftColumnTop shown settings={false} back={false} forward={false} toggle={() => {}} goBack={() => {}} goForward={() => {}}
    search={<Button variant="ghost" size="icon-sm" aria-label="Search everything"><SearchIcon size={16} /></Button>}
    modeSwitch={{ value: mode, onChange: setMode, disabled: false, disabledTitle: "Editor mode opens a conversation's files" }} />}
  head={mode === 'editor' ? <LeftColumnExplorerHead name="storefront" path="/work/storefront" filter="changed" changes={3} onFilter={() => {}} /> : null} body={<LeftColumnBody>
  {mode === 'editor' && <>
    <LeftColumnRow label="src" icon={<FolderIcon size={16} />} tree={{ depth: 0, expanded: true }} onClick={() => {}} />
    <LeftColumnRow label="checkout.ts" icon={<FileIcon size={16} />} tree={{ depth: 1 }} badge={<FileChangeChip status="modified" />} selected onClick={() => {}} />
    <LeftColumnRow label="receipt.ts" icon={<FileIcon size={16} />} tree={{ depth: 1 }} badge={<FileChangeChip status="untracked" />} onClick={() => {}} />
    <LeftColumnRow label="payment.ts" icon={<FileIcon size={16} />} tree={{ depth: 1 }} badge={<FileChangeChip status="conflicted" />} onClick={() => {}} />
  </>}
  {mode === 'conversation' && <LeftColumnGroup label="Conversations" heading={false}><DisclosureDivider label="Page navigation" defaultOpen><LeftColumnRow label="Teams" icon={<TeamIcon size={16} />} onClick={() => {}} /></DisclosureDivider>
  <LeftColumnGroup label="Projects">
    <LeftColumnRow label="Release notes for checkout retry · 長い会話名" icon={<FolderIcon size={16} />}
      title={'Release notes for checkout retry\nThe folder is gone; the transcript remains readable.'}
      selected trailing={{ kind: 'count', value: 12, label: '12 held messages' }}
      action={{ label: 'Actions for Release notes', onClick: () => {} }} />
    <LeftColumnRow label="Conversation with no leading mark" onClick={() => {}} />
    <LeftColumnRow label="Unavailable conversation" disabled title="Conversation not kept" />
    <LeftColumnRow label="Writer" icon={<TeamIcon size={16} />} disclosure={{ open: teamOpen, onToggle: () => setTeamOpen(!teamOpen) }} />
    {teamOpen && <LeftColumnSeats>
      <li><LeftColumnRow nested label="Agent 2" icon={<AgentIcon size={16} />} trailing={{ kind: 'mark', label: 'Working', prefix: '#4', icon: <Spinner aria-hidden /> }} /></li>
      <li><LeftColumnRow nested label="Agent with a long seat label" icon={<AgentIcon size={16} />} title="Agent · Idle" /></li>
    </LeftColumnSeats>}
  </LeftColumnGroup><LeftColumnBulkBar count={2} onCancel={() => {}}><Button variant="ghost" size="sm">Pin</Button><Button variant="ghost" size="sm">Archive</Button><Button variant="ghost" size="sm">Delete</Button></LeftColumnBulkBar></LeftColumnGroup>}
</LeftColumnBody>}
  footer={<>{mode === 'editor' && <LeftColumnExplorerFoot onClick={() => {}} />}<LeftColumnSeat notifications={<Button variant="ghost" size="icon-sm" aria-label="Inbox"><BellIcon size={16} /></Button>} settingsOpen={false} onSettings={() => {}}
    menu={<Button variant="navigation" size="navigation" data-catalog-size="default"><UserIcon size={16} />Jane Doe</Button>} /></>} />
}


import { LeftColumnList, LeftColumnRename, LeftColumnNavigation, LeftColumnProjectsHead, LeftColumnListOptions, LeftColumnEmpty } from ".."
export function LeftColumnWorkBoard() {
  const [filter, setFilter] = useState('')
  const [focused, setFocused] = useState(false)
  return <LeftColumn head={<LeftColumnNavigation><LeftColumnRow label="New session" icon={<PlusIcon size={16} />} onClick={() => {}} /></LeftColumnNavigation>} body={<LeftColumnBody>
    <LeftColumnProjectsHead value={filter} onChange={setFilter} focused={focused} onFocusChange={setFocused}
      onBrowseFolders={() => {}} options={<LeftColumnListOptions filtered={false}><Button variant="muted" size="icon-xs" aria-label="List options"><MoreIcon /></Button></LeftColumnListOptions>} />
    <LeftColumnGroup label="Conversations" heading={false}><LeftColumnList before={30} after={30} labels="Release plan|Rename">
      <LeftColumnRow label="Release plan" icon={<FolderIcon size={16} />} project current expanded
        action={{ kind: 'new', label: 'New session in Release plan', onClick: () => {} }} />
      <LeftColumnRename input={<Input aria-label="Rename example" defaultValue="Release plan" />} />
      <LeftColumnEmpty>No conversations yet — ⌘N starts one here.</LeftColumnEmpty>
    </LeftColumnList></LeftColumnGroup>
  </LeftColumnBody>} top={null} footer={null} />
}
COMPOSITION_BOARDS.push({ id: 'left-column-work', title: 'Left column work rows', about: 'Fixed rows, rename, virtual spacers and the existing project controls.', render: LeftColumnWorkBoard })

import { MoreIcon } from '../../components/Icons'

import { SettingsNavigation } from '../../components/SettingsNavigation'
import type { Section as SettingsSection } from '../../components/Settings'
export const SettingsNavigationBoard = () => {
  const store = useMemo(() => previewStore(), [])
  const [section, setSection] = useState<SettingsSection>('general')
  return <StoreProvider store={store}><LeftColumn top={null} head={null} footer={null}
    body={<SettingsNavigation section={section} onSection={setSection} onBack={() => setSection('general')} />} /></StoreProvider>
}
COMPOSITION_BOARDS.push({ id: 'settings-navigation', title: 'Settings navigation', about: 'Controlled preferences with Back and search.', render: SettingsNavigationBoard })

import { MenuExample, SuggestionsExample, SelectExample } from '../catalog/popup-examples'
const MENU_ROW_CATALOG_VARIANTS = ['default'] as const
const MENU_ROW_CATALOG_SIZES = ['default'] as const
const MENU_ROW_CATALOG_STATES = ['default'] as const
const PopupMenuBoard = () => <>{MENU_ROW_CATALOG_VARIANTS.map(variant => MENU_ROW_CATALOG_SIZES.map(size => MENU_ROW_CATALOG_STATES.map(state => <div key={`${variant}-${size}-${state}`} data-catalog-variant={variant} data-catalog-size={size} data-catalog-state={state}><MenuExample /><MenuExample icons="none" /></div>)))}</>


import { WideMenuExample, MeteredMenuExample, InfoCardExample } from '../catalog/popup-examples'
const WIDEMENU_CATALOG_VARIANTS = ['default'] as const
const WIDEMENU_CATALOG_SIZES = ['default'] as const
const WIDEMENU_CATALOG_STATES = ['default'] as const
const PopupWideBoard = () => <>{WIDEMENU_CATALOG_VARIANTS.map(variant => WIDEMENU_CATALOG_SIZES.map(size => WIDEMENU_CATALOG_STATES.map(state => <div key={`${variant}-${size}-${state}`} data-catalog-variant={variant} data-catalog-size={size} data-catalog-state={state}><WideMenuExample /><MeteredMenuExample /></div>)))}</>

const INFOCARD_CATALOG_VARIANTS = ['default'] as const
const INFOCARD_CATALOG_SIZES = ['default'] as const
const INFOCARD_CATALOG_STATES = ['default'] as const
const PopupInfoBoard = () => <>{INFOCARD_CATALOG_VARIANTS.map(variant => INFOCARD_CATALOG_SIZES.map(size => INFOCARD_CATALOG_STATES.map(state => <div key={`${variant}-${size}-${state}`} data-catalog-variant={variant} data-catalog-size={size} data-catalog-state={state}><InfoCardExample /></div>)))}</>

const SUBJECTACTIONSMENU_CATALOG_VARIANTS = ['default'] as const
const SUBJECTACTIONSMENU_CATALOG_SIZES = ['default'] as const
const SUBJECTACTIONSMENU_CATALOG_STATES = ['default'] as const
const PopupSubjectBoard = () => <>{SUBJECTACTIONSMENU_CATALOG_VARIANTS.map(variant => SUBJECTACTIONSMENU_CATALOG_SIZES.map(size => SUBJECTACTIONSMENU_CATALOG_STATES.map(state => <div key={`${variant}-${size}-${state}`} data-catalog-variant={variant} data-catalog-size={size} data-catalog-state={state}><SubjectActionsMenu label="Scout" actions={[{ label: 'Open', onSelect: () => {} }, { label: 'Message', onSelect: () => {} }]} choice={{ label: 'Messages', value: 'hold', options: [{ value: 'accept', label: 'Accept' }, { value: 'hold', label: 'Hold' }, { value: 'refuse', label: 'Refuse' }], onChange: () => {} }} /></div>)))}</>

import { InboxExample } from '../catalog/popup-examples'
const INBOXMENU_CATALOG_VARIANTS = ['default'] as const
const INBOXMENU_CATALOG_SIZES = ['default'] as const
const INBOXMENU_CATALOG_STATES = ['default'] as const
const PopupInboxBoard = () => <>{INBOXMENU_CATALOG_VARIANTS.map(variant => INBOXMENU_CATALOG_SIZES.map(size => INBOXMENU_CATALOG_STATES.map(state => <div key={`${variant}-${size}-${state}`} data-catalog-variant={variant} data-catalog-size={size} data-catalog-state={state}><InboxExample /></div>)))}</>

import { PageControls, ShortcutKeys, PageExplanation, PreservedText, InlineQualifier, PageNotes, PageOptions, PictureChoices, AccentChoices, RingChoices } from '..'
import { AVATARS, type AvatarId } from '../../lib/avatars'

const PAGECONTROLS_CATALOG_VARIANTS = ['default'] as const
const PAGECONTROLS_CATALOG_SIZES = ['default'] as const
const PAGECONTROLS_CATALOG_STATES = ['default', 'disabled'] as const
export const PageControlsBoard = () => {
  const [scope, setScope] = useState('all'), [query, setQuery] = useState('')
  return <div data-catalog-variants={PAGECONTROLS_CATALOG_VARIANTS.join(' ')} data-catalog-sizes={PAGECONTROLS_CATALOG_SIZES.join(' ')} data-catalog-states={PAGECONTROLS_CATALOG_STATES.join(' ')}>
    <Page width="reading"><PageControls search={{label:'Search records',placeholder:'Search records…',value:query,change:setQuery}}
      choices={[{id:'scope',title:'Runtime scope',description:'The selected scope applies to the records below. 長い説明もすべて表示します。',value:scope,
        options:[{value:'all',label:'All runtimes · チェックアウトのレビュー'},{value:'pending',label:'Pending runtime read',disabled:true}],change:setScope}]} />
      <PageExplanation>A complete explanation keeps its lines within the page.</PageExplanation>
      <PreservedText value={'First line\nSecond line · チェックアウト'} />
      <Text>Read just now<InlineQualifier value="local" /></Text>
      <ShortcutKeys keys={['⌘', '[']} />
      <PageNotes notes={[{id:'read',text:'The records are read from their current source.'}]} />
      <Input measure="name" aria-label="Example name" defaultValue="Jane Doe" />
      <Input measure="path" aria-label="Example path" defaultValue="/repo/storefront" />
    </Page>
  </div>
}
const PAGEOPTIONS_CATALOG_VARIANTS = ['default'] as const
const PAGEOPTIONS_CATALOG_SIZES = ['default'] as const
const PAGEOPTIONS_CATALOG_STATES = ['default', 'loading', 'folded-state'] as const
export const PageOptionsBoard = () => {
  const [scope,setScope] = useState('all'), [query,setQuery] = useState('')
  const items = [{value:'all',label:'All runtimes · long reusable checkout review · チェックアウトのレビュー'},
    {value:'local',label:'Local',count:3},{value:'pending',label:'Pending runtime read',disabled:'Reading the current scope…'}]
  return <div data-catalog-variants={PAGEOPTIONS_CATALOG_VARIANTS.join(' ')} data-catalog-sizes={PAGEOPTIONS_CATALOG_SIZES.join(' ')} data-catalog-states={PAGEOPTIONS_CATALOG_STATES.join(' ')}>
    {[736,320].map(width => <div key={width} style={{width,maxWidth:'100%'}}>
      <Page width="reading"><PageOptions choices={[{id:'scope',label:'Runtime scope',value:scope,items,change:setScope,mode:'menu'},
        {id:'layout',label:'Library layout',value:'list',items:[{value:'list',label:'List · 長いチェックアウトのレビュー'},{value:'matrix',label:'Matrix'}],change:()=>{}}]}
        search={{label:'Search records',value:query,change:setQuery}} read="Read just now" action={{label:'Refresh',quiet:true,run:()=>{}}} />
        <PageOptions choices={[{id:'pending',label:'Pending scope',value:'pending',items,change:()=>{}}]}
          read="Reading current scope…" action={{label:'Refresh',quiet:true,disabled:true,run:()=>{}}} />
      </Page>
    </div>)}
  </div>
}
const SETTINGSCHOICES_CATALOG_VARIANTS = ['default'] as const
const SETTINGSCHOICES_CATALOG_SIZES = ['default'] as const
const SETTINGSCHOICES_CATALOG_STATES = ['populated', 'unknown', 'selected'] as const
export const SettingsChoicesBoard = () => {
  const [picture,setPicture] = useState<AvatarId | null>('wizard'), [accent,setAccent] = useState('default'), [ring,setRing] = useState<'blue' | 'green' | 'amber' | 'rose' | 'violet'>('blue')
  const pictures = [{id:null,label:'Default',about:'The HarnessDesk mark'},...AVATARS]
  return <div data-catalog-variants={SETTINGSCHOICES_CATALOG_VARIANTS.join(' ')} data-catalog-sizes={SETTINGSCHOICES_CATALOG_SIZES.join(' ')} data-catalog-states={SETTINGSCHOICES_CATALOG_STATES.join(' ')}>
    <Page width="reading"><SectionHead level="label" name="Selected picture" /><PictureChoices value={picture} items={pictures} change={setPicture} />
      <SectionHead level="label" name="Unknown picture" /><PictureChoices value="unavailable-picture" items={pictures} change={setPicture} />
      <Rows><Row title="Accent" control={<AccentChoices value={accent} items={[{value:'default',label:'Default',swatch:'var(--hd-accent)'},{value:'green',label:'Green',swatch:'var(--hd-success)'}]} change={setAccent} />} />
        <Row title="Ring colour" control={<RingChoices value={ring} values={['blue','green','amber','rose','violet']} mark={<AgentIcon size={14} />} change={setRing} />} /></Rows>
    </Page>
  </div>
}

import { DashboardBands, DashboardStats } from '..'
const DASHBOARDBANDS_CATALOG_VARIANTS = ['light', 'dark'] as const
const DASHBOARDBANDS_CATALOG_SIZES = ['default'] as const
const DASHBOARDBANDS_CATALOG_STATES = ['default', 'empty', 'unknown', 'long-title'] as const
export function DashboardBandsBoard() { return <div data-catalog-variants={DASHBOARDBANDS_CATALOG_VARIANTS.join(' ')} data-catalog-sizes={DASHBOARDBANDS_CATALOG_SIZES.join(' ')} data-catalog-states={DASHBOARDBANDS_CATALOG_STATES.join(' ')}>
  <Case label="known, empty and unknown">
    <Page width="wide"><DashboardBands bands={[
      {id:'recorded',title:'Recorded readings',rows:[{id:'known',title:'Long account name · 記録された利用状況',description:'One source on this machine.',value:'42%'},{id:'missing',title:'Unavailable account',value:'—'}]},
      {id:'empty',title:'No records yet',explanation:'No measured value is available.',rows:[]},
    ]} /><DashboardStats facts={[{id:'known',label:'Known reading',value:'42%'},{id:'unknown',label:'Unknown reading',value:'—'}]} /></Page>
  </Case>
</div> }

import { PageRecords } from '..'
const PAGERECORDS_CATALOG_VARIANTS = ['default'] as const
const PAGERECORDS_CATALOG_SIZES = ['default'] as const
const PAGERECORDS_CATALOG_STATES = ['default','populated','long-title','folded-state'] as const
export const PageRecordsBoard = () => <div data-catalog-variants={PAGERECORDS_CATALOG_VARIANTS.join(' ')} data-catalog-sizes={PAGERECORDS_CATALOG_SIZES.join(' ')} data-catalog-states={PAGERECORDS_CATALOG_STATES.join(' ')}>
 <Specimen measure="wide" caption="Grouped records and whole waiting reasons"><PageRecords label="Team" columns={[{id:'time',label:'Time',numeric:true},{id:'turns',label:'Turns',numeric:true}]}
  groups={[{id:'/work/storefront',label:'Storefront · 2',rows:[{id:'review',title:'Review the checkout recovery with a long recorded title · 長い記録',description:'Waiting for a decision on whether to keep the original payment method.',values:{time:'47m',turns:'137'},state:<Chip tone="warning">Needs you</Chip>,open:()=>{},actions:<Button variant="quiet" size="sm">Hide</Button>},
   {id:'cache',title:'Finish the usage cache',values:{time:'5h',turns:'92'},state:<Text role="meta">Ready to wrap</Text>,open:()=>{}}]}]}/></Specimen>
 <Specimen measure="fit" caption="The same record below the content threshold"><div className="max-w-sm"><PageRecords label="Team" columns={[{id:'time',label:'Time',numeric:true}]} groups={[{id:'/work/billing',label:'Billing · 1',rows:[{id:'invoice',title:'Keep the invoice rounding change',compact:'Review accepted the invoice rounding change · 5h in this state · 46 turns',values:{time:'5h'},state:<Text role="meta">Settled</Text>,open:()=>{}}]}]}/></div></Specimen>
</div>

import { LibraryMatrix } from '..'
const LIBRARYMATRIX_CATALOG_VARIANTS = ['default'] as const
const LIBRARYMATRIX_CATALOG_SIZES = ['default'] as const
const LIBRARYMATRIX_CATALOG_STATES = ['populated', 'empty', 'long-title'] as const
export const LibraryMatrixBoard = () => {
  const columns = Array.from({length: 12}, (_, index) => ({id:`agent-${index}`,label:`Agent ${index + 1}`}))
  const row = (name: string) => ({id:name,name,description:'A complete declaration compared against the current scan.',open:()=>{},
    cells:columns.map(column=>({id:column.id,state:'reaches',label:`${name} — ${column.label}: Reaches`,mark:<Dot state="ready"/>}))})
  return <div data-catalog-variants={LIBRARYMATRIX_CATALOG_VARIANTS.join(' ')} data-catalog-sizes={LIBRARYMATRIX_CATALOG_SIZES.join(' ')} data-catalog-states={LIBRARYMATRIX_CATALOG_STATES.join(' ')}>
    <Page width="wide">
      <LibraryMatrix columns={columns.slice(0,2)} rows={[row('sample-skill')].map(entry=>({...entry,cells:entry.cells.slice(0,2)}))}/>
      <LibraryMatrix columns={[]} rows={[]}/>
      <LibraryMatrix columns={columns} rows={[row('Reusable checkout review · 長いチェックアウトのレビュー'),row('sample-skill')]}/>
    </Page>
  </div>
}

import { AppCover, AppMark, AppStage, Banner } from '..'
import { CameraIcon, PluginIcon } from '../../components/Icons'
const APPSCREEN_CATALOG_VARIANTS = ['default'] as const
const APPSCREEN_CATALOG_SIZES = ['default'] as const
const APPSCREEN_CATALOG_STATES = ['default', 'warning', 'failed'] as const
/** A plugin's own screen, with the page not drawn: the desk's notice above, and a state in the page's place. */
export const AppScreenBoard = () => <div data-catalog-variants={APPSCREEN_CATALOG_VARIANTS.join(' ')} data-catalog-sizes={APPSCREEN_CATALOG_SIZES.join(' ')} data-catalog-states={APPSCREEN_CATALOG_STATES.join(' ')}>
  <Specimen measure="wide" caption="The desk's mark: a manifest icon in the desk's ink, or the plugin glyph without one">
    <AppMark icon={null} fallback={<CameraIcon size={16} />} /> <AppMark icon={null} fallback={<PluginIcon size={16} />} />
  </Specimen>
  <Specimen measure="wide" caption="Offline notice above the page, and a stopped state in its place">
    <div className="h-72"><AppStage notice={<Banner tone="warning" title="You're offline.">Video Studio keeps what it has on this Mac; anything it needs the network for waits until you're back.</Banner>}>
      <AppCover><EmptyState fill childrenInRow title="Video Studio stopped" description="Its process quit at 2:31 PM (exit code 1).">
        <Button>Restart</Button><Button variant="secondary">Show its log</Button>
      </EmptyState></AppCover>
    </AppStage></div>
  </Specimen>
</div>

import { SignInRail, RailSection } from '..'
const SIGNINRAIL_CATALOG_VARIANTS = ['default'] as const
const SIGNINRAIL_CATALOG_SIZES = ['default'] as const
const SIGNINRAIL_CATALOG_STATES = ['default'] as const
export const SignInRailBoard = () => <div data-catalog-variants={SIGNINRAIL_CATALOG_VARIANTS.join(' ')} data-catalog-sizes={SIGNINRAIL_CATALOG_SIZES.join(' ')} data-catalog-states={SIGNINRAIL_CATALOG_STATES.join(' ')}><SignInRail aria-label="Sign in"><RailSection stretch="list" density="comfortable">Choose a runtime</RailSection></SignInRail></div>
