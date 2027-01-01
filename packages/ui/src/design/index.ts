/**
 * The design system.
 *
 * Import UI from here, not from a sibling screen's stylesheet. Everything
 * exported is unaware of the app — no store, no session, no context — so it
 * works on the sign-in screen, in a dialog, and in the design explorer alike.
 *
 *   Foundation   ./foundation/tokens.css — every editable design decision
 *   Primitives   ./ui — the only generic control vocabulary, on Base UI
 *   Patterns     ./patterns — typed HarnessDesk presentation contracts
 *   Screens      product code, which composes these and adds nothing shared
 *
 * Active goals use ComposerTrack name="send", with Send inboard of Stop when a message is typed.
 * Stop occupies the session's composer corner and opens the same ConfirmDialog.
 * Terminal predecessor waits use a Banner with a Stop goal action in ComposerNoticeStack.
 * Its sentence explains whether the previous result was not accepted or cannot
 * be confirmed, and names the Lead to message to change the plan or stop the goal.
 * Stop goal uses ConfirmDialog, explaining that files and worktrees are left as they are.
 *
 * Changes flow down and never up. A screen may not reach sideways into
 * another screen; that is what `pnpm design:audit` checks.
 *
 * There is one answer per generic UI question. `./ui` is shadcn-authored
 * component source backed only by Base UI, styled through semantic utilities
 * that resolve to the foundation. `./patterns` preserves product-specific
 * contracts such as SettingsRow, Menu, Composer, and ApprovalDialog without
 * creating a second Button, Input, Switch, or overlay engine. The retired Kit,
 * local Menu/Popover, and hand-built Dialog APIs have no production consumers
 * and the architecture gate rejects their return.
 *
 * One rule the system holds that no token can hold: **a row's second line is
 * earned, not default**. That small grey line under a label costs height on
 * every screen forever, and a menu where every row explains itself has
 * explained nothing — the one row warning about a real consequence looks like
 * the five around it saying nothing. Three things earn a visible line: a
 * consequence the label cannot carry, a fact that varies (a path, a count, a
 * reason), and a name that carries no meaning of its own. Everything else goes
 * on hover, as `title` — same string, later. The tests, the exceptions (a
 * refused row keeps its reason on screen; Settings is a document, not a menu)
 * and the ledger of what moved are docs/design.md.
 *
 * Menus fit their rows within 200–340px: a 6px plate inset, shared 16px
 * content edges, and 12px between row text and a one-line trailing value.
 * Action menus give every row an icon, including destructive rows in danger
 * ink; choice menus have no row icons and put the selected check at the end.
 * Agent/account lists show each entry's mark. Labels are unique and group
 * labels have no icons. Permission levels are names with their sentence on
 * hover, and the widest ones (`risk: 'high'`, such as Full access and Never
 * ask) wear a Risky chip; a model update is one row with its command in the
 * title.
 * The popup-wall contract enforces the full rule in docs/design.md.
 */
import './foundation/focus-input'

export {
  Dot,
  OutcomeMark,
  Spinner,
  type SpinnerProps,
  Chip,
  type ChipProps,
  Search,
  NavigationList,
  Keycap,
  NavigationGroupHeader,
  Field,
  type FieldControl,
  FormStack,
  Note,
  NoteList,
  SettingsBack,
  Segmented,
  SegmentedReadout,
  SectionHead,
  Rows,
  Row,
  CheckRow,
  RowAction,
  RowButton,
  RowChoice,
  Clipped,
  Face,
  PersonFace,
  AppIcon,
  FileButton,
  AccountMark,
  CodeText,
  Monogram,
  MetaList,
  DescLines,
  DescLine,
  InlineCommand,
  InlineName,
  InlineParts,
  DetailMark,
  RowInput,
  RowMark,
  RowValue,
  SubRows,
  ProcessResourcesTable,
  Text,
  TextMark,
  type TextProps,
  type TextRole,
} from './patterns/Settings'
export { SettingsRowMenu } from './patterns/SettingsRowMenu'
export { ROW_STATE_TITLE, SidebarMenuState, type SidebarMenuStateProps } from './patterns/SidebarMenuState'
export { AppCover, AppGuest, AppMark, AppStage, type AppGuestUnder } from './patterns/AppScreen'
export { MiddleTruncate } from './ui/key-value'
export { Button, buttonVariants, buttonEdge } from './ui/button'
export { Bar } from './ui/bar'
export {
  SidebarGroup, SidebarGroupContent, SidebarMenu,
  SidebarMenuAction, SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem,
} from './ui/sidebar'
export { DisclosureChevron } from './ui/disclosure-chevron'
export { DisclosureDivider } from './patterns/DisclosureDivider'
export { Input } from './ui/input'
export { Textarea } from './ui/textarea'
export { Switch } from './ui/switch'
export { NativeSelect } from './ui/native-select'
export { Dialog, DialogBody, DialogBoundary, DialogFooter as ModalDialogFooter, DialogHead, modalSurfaceClass } from './patterns/ModalDialog'
export { ChoiceList, Fieldset } from './patterns/DialogForm'
export {
  Dialog as DialogRoot,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPopup,
  DialogPortal,
  renderShellSlot,
  DialogTitle,
  DialogTrigger,
  DialogViewport,
} from './ui/dialog'
export { Notice, NoticeStatus, NoticeList, NoticeRow, NoticeHost, type NoticeProps, type NoticeAction } from './primitives/Notice'
export { Banner, BannerAction, BannerStack, type BannerTone } from './primitives/Banner'
export {
  ComposerNotice,
  ComposerNoticeStack,
  ComposerTail,
  DecisionNotice,
  dismissToast,
  InboxList,
  InboxPanel,
  NoticeCard,
  NoticeStrip,
  showProgress,
  showToast,
  type DecisionAlternative,
  type DecisionChoice,
  type InboxMessage,
  type InboxWaiting,
  type InboxRunning,
  type NoticeAct,
  type NoticeMessage,
  type NoticeSurface,
  type NoticeTone,
} from './patterns/Notices'

export { ConfirmDialog } from './patterns/ConfirmDialog'
export { ConversationEmptyState, ConversationEmptyAside, ConversationEmptySection } from './patterns/ConversationEmptyState'
export { CodeBlock, exitLine, type CodeBlockProps } from './patterns/CodeBlock'
// Only for their stylesheets, which stand here: where two rules are as strong as each other the later one wins.
import './ui/flow-step'
import '../components/TurnTail'
export { FlowExample, type FlowExampleProps } from './patterns/FlowExample'
export { FlowDrawing, type FlowDrawingLine } from './patterns/FlowDrawing'
export { FlowGraph, FlowStepRow } from './patterns/DesktopFlow'
export { FlowRoleConfiguration, type FlowGraphProps } from './patterns/FlowGraph'
export { FlowCard, FlowMiniGraph, FlowCardGrid, SelectedFlow, type FlowCardProps } from './patterns/FlowCards'
export { FlowCanvasToolbar } from './patterns/FlowCanvasToolbar'
export { FlowCanvasWorkspace, FlowCanvasSurface, FlowCanvasContent } from './patterns/FlowCanvasWorkspace'
export { RunStateChip } from './patterns/FlowStepRow'
export { AgentFlowCard, AgentLanes, AGENT_FLOW_TONE, type AgentFlowChild, type AgentFlowPhase, type AgentLane } from './patterns/AgentFlow'
export { CopyButton, copyButtonIconMarkup } from './patterns/CopyButton'
export { ActionError } from './patterns/ActionError'
export { FaultBoundary, faultRootOptions, type Fault, type FaultSize } from './patterns/FaultBoundary'
export { FindBar } from './patterns/FindBar'
export * from './patterns/InspectorPanel'
export { Page, PageStack, PageColumns, type PageWidth } from './patterns/Page'
export { FRAME, FRAME_TOKENS } from './frame'
export { ChangeStats, FileState, PatchHeader, type FileStateValue } from './patterns/Change'
export { ChangeDiff, type ChangeDiffFile } from './patterns/ChangeDiff'
export { RefusedAction } from './patterns/RefusedAction'
export { Lightbox, type LightboxImage } from './patterns/Lightbox'
export { ComposerNoteChip, ImageAttachmentDropHint, ImageAttachmentPreview, ImageAttachmentTiles } from './patterns/ImageAttachmentStrip'
export {
  TurnItem,
  TurnWorkHeader,
  TurnWorkHeaderLabel,
  TurnWorkBody,
  TurnWorkLive,
  type TurnWorkState,
} from './patterns/TurnWork'
export { PaneColumn, ReadingMeasure, useComposerHeightVar, type PaneColumnProps, type PaneColumnInset } from './patterns/PaneColumn'
export { ComposerFact, ComposerTrack, type ComposerTrackName } from './patterns/ComposerTrack'
export {
  ApprovalChoiceHint,
  ApprovalCode,
  ApprovalDialog,
  ApprovalFilePath,
  ApprovalMeta,
  ApprovalPermissionList,
  ApprovalQuestionText,
  ApprovalReason,
  type ApprovalDialogAction,
} from './patterns/ApprovalDialog'
export {
  ContextMenu,
  IssueMark,
  Menu,
  MenuItem,
  MenuAccountGroup,
  MenuAccountRow,
  MenuGroup,
  MenuLabel,
  MenuNote,
  MenuSeparator,
  MenuToggle,
  Submenu,
  useContextMenu,
  useMenuClose,
  type MenuAccountFigure,
  type MenuItemProps,
  type MenuPoint,
} from './patterns/Menu'
export {
  DISMISS_OVERLAYS,
  Popover,
  PopoverColumn,
  PopoverColumns,
  PopoverColumnsFoot,
  dismissOverlays,
  PopoverGroupLabel,
  PopoverSurface,
  useDismissOverlays,
  useEscapeSurface,
  type DismissDetail,
} from './patterns/Popover'
export {
  CommandPalettePanel,
  CommandPaletteSearch,
  CommandPaletteControls,
  CommandPaletteDivider,
  CommandPaletteResults,
  CommandPaletteResult,
  CommandPaletteEmpty,
  CommandPaletteFooter,
  CommandPaletteKeyHint,
} from './patterns/CommandPalette'
export * from './ui'
export {
  ChannelDayDivider,
  ChannelMessage,
  ChannelNotice,
  ChannelSignal,
  type ChannelMessageProps,
  type ChannelState,
} from './patterns/ChannelMessage'
export { AgentCard, MemberName, CardBand, CardCrest, CardCrestBody, CardShell, type AgentCardAction, type AgentCardCaution, type AgentCardSubject } from './patterns/AgentCard'
export * from './patterns/DockPanel'
export { WorkToolTabBar } from './patterns/WorkToolTabBar'
export { DocumentTabStrip, type DocumentTab } from './patterns/DocumentTabStrip'
export { TerminalShellTabs, type TerminalShellTab } from './patterns/TerminalShellTabs'
export { Checklist, ChecklistItem, type ChecklistState } from './patterns/Checklist'
export { QrCode } from './patterns/QrCode'
export { KindGlyph, StatePill, publicationVerb, stateTone, type StateToneState } from './patterns/PublicationCard'
export { PlanCard, type PlanCardProps } from './patterns/PlanCard'

export { UsageMeterRow } from './patterns/UsageMeterRow'

export { FlowCanvas, FLOW_CANVAS_CARD_WIDTH, FLOW_CANVAS_RUN_CARD_HEIGHT, type FlowCanvasStep, type FlowCanvasNode, type FlowCanvasEdge, type FlowCanvasNodeChange, type FlowCanvasEdgeChange, type FlowCanvasNodeProps, type FlowCanvasProps } from './patterns/FlowCanvas'

export { HeaderStatusGroup, HeaderStatusReading, useHeaderStatusGroup } from './patterns/HeaderStatusGroup'
export { ComposerStrip, StripRow, StripRows } from './patterns/ComposerStrip'
export { DecisionActionGroup, DecisionCard, DecisionCardContent } from './patterns/DecisionCard'
export { hasStood, useAnswerPress } from './ui/answer-press'
export { TYPING, backToWords, composes, goesOn, holdDigit, mayAnswer, startsWithDigit, takeBack, types } from './ui/typed-words'
export { ComparisonDecision } from './patterns/ComparisonDecision'
export { ComparisonSummary } from './patterns/ComparisonSummary'

export { MergeDialog, DiffRangeDialog } from './patterns/GitComparisonDialogs'

export { SplitBody, SplitHead, SplitNames, SplitState, SplitWho } from './patterns/Split'
export { TopBar, TopBarToolButton, type TopBarProps, type TopBarAction } from './patterns/TopBar'
export { ActInPage, BarAct, BarMark, BarPart, BarPlacesProvider, BarViews, ViewRow, useBarPlaces, type BarPlaces, type BarView } from './patterns/BarPlaces'

export { ToolBody, ToolBodySections, ToolBodyControls, ToolBodyControlsName, ToolBodyPinnedFoot, ToolSection, ToolGroup, ToolProse, ToolEntries, ToolFold, ToolRow } from './patterns/ToolBody'
export { ToolFooterProvider, ToolFooterScope, ToolFooterPublisher, ToolFooterOutlet, ToolFooterSuppressed, type ToolFoot } from './patterns/ToolFooter'

export { SeatList, type SeatListRow } from './patterns/SeatList'
export { LeftColumnSettings, LeftColumnBulkBar, LeftColumn, LeftColumnBody, LeftColumnGroup, LeftColumnHead, LeftColumnRow, LeftColumnSeat, LeftColumnTop,
  type LeftColumnRowProps, type LeftColumnTrail, type LeftColumnAction, type LeftColumnTopProps } from './patterns/LeftColumn'

export type { LeftColumnMenu } from './patterns/LeftColumn'

export { LeftColumnSeats, LeftColumnList, LeftColumnRename, LeftColumnNavigation, LeftColumnSectionHead, LeftColumnProjectsHead, LeftColumnListOptions, LeftColumnEmpty } from './patterns/LeftColumn'
import './ui/popup.css'
export { MenuPresentation, MenuRowContent, MenuListboxOption, menuRowAttributes, useMenuPresentation, type MenuRowData, type MenuIcons } from './ui/menu-row'

export { FixedShell, ShellNoticeHost, type FixedShellProps } from './patterns/FixedShell'



export { LeftColumnModeHead } from './patterns/LeftColumn'
export { WideMenu, WideMenuRows, MenuSearch, MenuFacts, type WideMenuItem, type MenuMeterData, type MenuSearchProps } from './patterns/WideMenu'

export { InfoCard, InfoCardBody, type InfoFact, type InfoNote, type InfoCardData, type InfoComposition } from './patterns/InfoCard'
export { useMenusOpen } from './ui/popup-state'

export { AgentCardModeContext } from './patterns/AgentCard'
export { SubjectActionRows, SubjectActionsMenu } from './patterns/SubjectActionsMenu'

export { InboxMenu } from './patterns/InboxMenu'

export { MainDestination, DestinationBody } from './patterns/MainDestination'

export { PageControls, ShortcutKeys, PageExplanation, PreservedText, InlineQualifier, PageNotes, type PageChoice } from './patterns/PageControls'
export { PageName, PageOptions, PageOptionsMenus, type PageOption } from './patterns/PageOptions'
export { PictureChoices, AccentChoices, RingChoices } from './patterns/SettingsChoices'
export { RadioGroup, RadioGroupItem } from './ui/radio-group'

export { DashboardOverviewStats, DashboardBands, DashboardColumns, DashboardAccounts, DashboardAccountHead, DashboardAccountBody, DashboardAccountFoot, DashboardFigure, DashboardLanes, DashboardReadingNote, DashboardFact, DashboardMoney, DashboardTable, DashboardProjectName, DashboardProjectTokens, DashboardPlanName, DashboardPlanReading, DashboardAgentReading, DashboardStats, DashboardBurn, DashboardAccountActivity, type DashboardBand } from './patterns/DashboardBands'
export { PageRecords, PageRecordViews, type RecordColumn, type PageRecord, type RecordGroup } from './patterns/PageRecords'
export { TeamsBoard, TeamsBoardColumn, TeamsBoardCard, TeamsBoardToolbar, TeamsBoardWrapped } from './patterns/TeamsBoard'
export { AgentCatalogue, AgentCatalogueCard, AgentCatalogueSources, type AgentCatalogueCardProps } from './patterns/AgentCatalogue'
export { BoardCard as CompactBoardCard, BoardCardGrid as CompactBoardCardGrid } from './patterns/BoardCard'
export { LibraryMatrix, type LibraryMatrixColumn, type LibraryMatrixCell, type LibraryMatrixRow, type LibraryMatrixFooter } from './patterns/LibraryMatrix'
export { SignInRail } from './patterns/SignInRail'

export { LeftColumnLayout, LeftColumnExplorerHead, LeftColumnExplorerFoot } from './patterns/LeftColumn'

export { SelectionAction } from './patterns/SelectionAction'

export { CustomizeTabs, type CustomizeSection } from './patterns/CustomizeTabs'
export { LeadContract } from './patterns/lead-contract'
export { LeadPlanFlow } from './patterns/LeadPlanFlow'

export { ConversationShell, ConversationThread, ConversationDock, ConversationComposerFrame, TranscriptAssistantMessage, TurnBlock, TurnDivider, TurnFrame, TurnsWaiting, scrollThreadToEnd, threadFollowsEnd, type TurnRun } from './patterns/ConversationShell'
export { LeadAvatar, LeadGreeting, LeadIdentity, LeadLineNote, LeadNameChoice, LeadSlot, LeadTurn } from './patterns/LeadAvatar'

export { LeadAskOptions } from './patterns/LeadAskOptions'

export { LeadWorking } from './patterns/LeadWorking'

export { LeadJobList, LeadProof, LeadWorkMark, type LeadJob, type LeadProofLook, type LeadProofRow, type LeadWorkLook } from './patterns/LeadWorkCards'
export { LeadAgentPicker, LeadAwayAsk, type LeadAgentOption } from './patterns/LeadAgentPicker'

export { FileChangeChip } from './patterns/FileChangeChip'
export { FlowHostFacts, FlowHostPreview, FlowConsentFacts, FlowOutputFacts } from './patterns/FlowHostFacts'
