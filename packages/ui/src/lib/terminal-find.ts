import { SearchAddon, type ISearchOptions } from '@xterm/addon-search'
import type { Terminal } from '@xterm/xterm'

export const terminalFindLimit = 1000

type Match = { row: number; col: number; size: number }
type SearchCache = {
  _resultTracker: {
    searchResults: readonly Match[]
    selectedDecoration?: { match: Match }
    findResultIndex: (match: Match) => number
    fireResultsChanged: (hasDecorations: boolean) => void
  }
  _selectResult: (match: Match, decorations: ISearchOptions['decorations']) => boolean
}

export class TerminalSearch extends SearchAddon {
  constructor() {
    super({ highlightLimit: terminalFindLimit })
  }

  step(terminal: Terminal, query: string, forward: boolean, options: ISearchOptions): boolean {
    // The pinned addon (0.16.0) starts stepping at the far edge of the
    // selection, which skips overlaps. Its ordered decoration cache already
    // contains the matches it counts, with wrapped and wide-cell coordinates.
    const cache = this as unknown as SearchCache
    const tracker = cache._resultTracker
    const active = tracker.selectedDecoration?.match
    const selection = terminal.getSelectionPosition()
    const index = active && selection
      && active.row === selection.start.y && active.col === selection.start.x
      && active.col + active.size === selection.end.x + (selection.end.y - active.row) * terminal.cols
      ? tracker.findResultIndex(active)
      : -1
    if (index >= 0) {
      const matches = tracker.searchResults
      const adjacent = index + (forward ? 1 : -1)
      // At a saturated edge the addon can still find hits outside its cache.
      const match = matches[adjacent] ?? (matches.length < terminalFindLimit
        ? matches[(adjacent + matches.length) % matches.length]
        : undefined)
      if (match) {
        const found = cache._selectResult(match, options.decorations)
        tracker.fireResultsChanged(true)
        return found
      }
    }
    // A reverse search on the last row can fail to wrap. It clears the
    // selection on failure, so the retry starts from the end of the buffer.
    return forward ? this.findNext(query, options)
      : this.findPrevious(query, options) || this.findPrevious(query, options)
  }
}
