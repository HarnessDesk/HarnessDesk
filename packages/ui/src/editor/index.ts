import { lazy } from 'react'

/** The editor's public boundary. CodeMirror loads only when a view mounts. */
export const CodeView = lazy(async () => ({ default: (await import('./CodeView')).CodeView }))
export type { CodeViewProps } from './CodeView'
export const MergeView = lazy(async () => ({ default: (await import('./MergeView')).MergeView }))
export type { MergeViewProps } from './MergeView'
export { MarkdownView, type MarkdownViewProps } from './MarkdownView'
export { CsvView, type CsvViewProps } from './CsvView'
export { parseDelimited, type ParsedTable } from './delimited'
export { countTextChanges, type ChangeCounts } from './counts'
export { readHead, reverseTextPatch, type HeadFile, type HeadRequest, type ReadHeadOptions } from './head'
export type { EditorLook } from './languages'
export {
  CANDIDATE_FACES,
  DEFAULT_EDITOR_PREFS,
  FONT_SIZES,
  INHERITED_CODE_FACE,
  TAB_SIZES,
  editorLook,
  installedFaces,
  readEditorPrefs,
  type EditorPrefs,
} from './prefs'

export { COLLAPSE_AFTER, DiffView, type DiffViewProps } from './DiffView'
export { DiffOptions, useDiffPreferences } from './DiffOptions'
export {
  asAdditions,
  asRemovals,
  countChanges,
  isBinaryDiff,
  countDrawn,
  countFileChange,
  changeLines,
  diffLines,
  diffSign,
  drawnWhole,
  linesIn,
  moreLines,
  parseDiff,
  presentedLines,
  firstChangedLine,
  splitByFile,
  splitHunks,
  drawsChange,
  wholeFileOf,
  wholeTextDiff,
  type DiffHunk,
  type DiffLine,
  type FileDiff,
  type LineKind,
  type WholeFile,
} from './diff'

export { quoteDiffLines } from './quote'
export { FileView, type FileSaveHandle, type FileViewProps, type FileViewMode, type FileBase, type FileDocumentState, type FileLiveDocumentState, type FileTransfer } from './FileView'
export {
  emptyEditorConversation, editorConversation, updateEditorConversation, effectiveWindowMode, effectiveExplorerFilter,
  defaultFileView, openEditorTab, keepEditorTab, closeEditorTab, setEditorTabView,
  readEditorState, persistEditorState,
  type WindowMode, type ExplorerFilter, type EditorTab, type EditorConversation,
  type EditorState, type EditorDocuments, type EditorLiveDocuments, type EditorLineTarget, type EditorLineTargets, type OpenEditorTabOptions,
} from './state'
export { explorerChanges, explorerRows, explorerPath, type ExplorerEntry, type ExplorerChange, type ExplorerTreeRow } from './explorer-tree'
export { Explorer, ExplorerFolder } from './Explorer'
export { FileTabs } from './FileTabs'
export { EditorMain } from './EditorMain'

export { requestAskInChat } from './ask'
export { QuoteReply } from './QuoteReply'

export { sameFileDocument, isDirtyDocument } from './document'

export { DEFAULT_DIFF_PREFS, readDiffPrefs, type DiffPrefs } from './diff-prefs'
export { DiffFilesView } from './DiffFilesView'
