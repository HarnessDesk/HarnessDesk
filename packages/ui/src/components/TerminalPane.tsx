import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon } from '@xterm/addon-search'
import { Terminal } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'

import { useSnapshot, useStore } from '../state/context'
import type { TerminalView } from '../state/layout'
import { useMount } from '../panels/mount'
import { useTheme } from '../state/theme'
import { terminalAppearance } from '../design/adapters/terminal'
import { hasCommandKey } from '../lib/desktop'
import { shortcutFor } from '../lib/shortcuts'
import {
  Button,
  FindBar,
  Text,
  ToolPane,
  ToolPaneBody,
  ToolPaneNotice,
} from '../design'
import styles from './ToolPanes.module.css'

export { terminalName, terminalPathTitle } from '../lib/terminal-labels'

/**
 * One integrated terminal.
 *
 * It used to be a dock: a component that owned a strip along the bottom of the
 * pane area, its own tab bar, its own resize grip, its own collapse and close
 * buttons, and a height in the layout that nothing else could use. All of that
 * was a panel system for exactly one feature — so it is gone, and a terminal is
 * now a view like any other, mounted in the bottom panel by default because
 * that is where a shell belongs, and dockable anywhere its definition allows.
 *
 * What is left is the part that was always specific to a terminal: the process
 * runs inside the runtime's sandbox and the host holds it, so a renderer reload
 * — or a collapse and re-expand — re-attaches to the same shell and redraws
 * what it printed. xterm does the emulation; this ferries bytes both ways, fits
 * the grid to whatever box the panel gave it, and tells the host about resizes.
 *
 * Themed from the design tokens at mount and on theme change, because xterm
 * paints its own canvas and cannot read CSS variables.
 */

/**
 * Find, as the terminal takes it: ⌘F, and on a keyboard with no Command key
 * Control-Shift-F. Control-F alone is the shell's (readline's forward-char).
 */
export const isTerminalFindChord = (event: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }): boolean => {
  if (event.altKey || event.key.toLowerCase() !== 'f') return false
  if (event.metaKey) return !event.ctrlKey && !event.shiftKey
  return event.ctrlKey && event.shiftKey && !hasCommandKey()
}

/** What the terminal had selected, as a starting query: one line, not a page. */
const startingQuery = (selection: string): string => {
  const text = selection.trim()
  return text.length > 0 && text.length <= 200 && !text.includes('\n') ? text : ''
}

const decode = (b64: string): Uint8Array => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
const encode = (text: string): string => btoa(unescape(encodeURIComponent(text)))
const terminalFindLimit = 1000

/**
 * The terminal, as the panel system mounts it.
 *
 * Takes no props: which shell this is comes from the mount, the same way a file
 * panel learns its path and a repository panel its folder. The header carries
 * only what is this terminal's own — where it is running, and a way to open
 * another beside it. Collapse, close, zoom and the tab strip are the panel's,
 * because they are the same three controls whatever is inside.
 */
export const TerminalSurface = () => {
  const snapshot = useSnapshot()
  const mount = useMount()
  const view = mount?.view.kind === 'terminal' ? mount.view : null
  if (!view) return null
  const runtime = snapshot.runtimes.find((entry) => entry.id === view.runtime)
  return (
    <ToolPane
      variant="integrated"
      data-terminal-id={view.terminalId}
      aria-label={view.purpose === 'browser-run' ? 'Project server terminal running outside the sandbox' : runtime
        ? `Terminal running inside ${runtime.presentation.name}'s sandbox${view.session ? ', with this conversation’s permissions' : ''}`
        : 'Terminal'}
    >
      <TerminalScreen key={view.terminalId} view={view} />
    </ToolPane>
  )
}

/** The xterm surface for one terminal id; remounts when the id changes. */
const TerminalScreen = ({ view }: { view: TerminalView }) => {
  const store = useStore()
  const theme = useTheme()
  const host = useRef<HTMLDivElement>(null)
  const term = useRef<Terminal | null>(null)
  const search = useRef<SearchAddon | null>(null)
  /** Output parsed since the addon last searched. */
  const searchWatch = useRef<{ dispose: () => void } | null>(null)
  const searchStale = useRef(false)
  const matchedText = useRef('')
  /** The selection is the search's own, until the person selects with the pointer. */
  const searchOwned = useRef(false)
  const findBox = useRef<HTMLInputElement>(null)
  /** The find bar: open with a query, or shut. The counts come from xterm's search. */
  const [find, setFind] = useState<{ query: string; position: number | null; total: number } | null>(null)
  const findQuery = useRef('')
  const findOpen = useRef(false)
  findOpen.current = find !== null
  const [exitCode, setExitCode] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [stopError, setStopError] = useState<string | null>(null)
  const terminalId = view.terminalId
  const terminalHintId = useId()
  const escapeToTabDeadline = useRef(0)
  const restart = useRef<HTMLButtonElement>(null)
  const ended = exitCode !== null || error !== null

  /** Disposing also cancels the addon's queued refresh after output or resize. */
  const dropSearch = useCallback(() => {
    search.current?.dispose()
    search.current = null
    searchWatch.current?.dispose()
    searchWatch.current = null
    searchStale.current = false
  }, [])

  const clearFind = useCallback(() => {
    dropSearch()
    const terminal = term.current
    if (searchOwned.current && matchedText.current && terminal?.getSelection().toLowerCase() === matchedText.current) {
      terminal.clearSelection()
    }
    matchedText.current = ''
    searchOwned.current = false
  }, [dropSearch])

  /** Look for `query`, forward or back; an empty one clears what was painted. */
  const runFind = useCallback((query: string, forward: boolean, incremental: boolean) => {
    findQuery.current = query
    const terminal = term.current
    if (!terminal) return
    if (query === '') {
      clearFind()
      return
    }
    // The addon keeps the lines it read until the cursor moves, so output that
    // rewrites rows and puts the cursor back would be searched as it was. A
    // fresh addon reads the buffer again and starts from the selection.
    if (searchStale.current) dropSearch()
    let addon = search.current
    if (!addon) {
      addon = new SearchAddon({ highlightLimit: terminalFindLimit })
      terminal.loadAddon(addon)
      search.current = addon
      searchWatch.current = terminal.onWriteParsed(() => { searchStale.current = true })
      addon.onDidChangeResults(({ resultIndex, resultCount }) => {
        matchedText.current = terminal.getSelection().toLowerCase()
        searchOwned.current = true
        setFind((was) => was && { ...was, position: resultIndex >= 0 ? resultIndex + 1 : null, total: resultCount })
      })
    }
    const options = { incremental, caseSensitive: false, decorations: terminalAppearance().find }
    if (forward) {
      addon.findNext(query, options)
    } else if (!addon.findPrevious(query, options)) {
      // A reverse search on the last row can fail to wrap. It clears the
      // selection on failure, so the retry starts from the end of the buffer.
      addon.findPrevious(query, options)
    }
  }, [clearFind, dropSearch])

  const focusFind = useCallback(() => {
    findBox.current?.focus()
    findBox.current?.select()
  }, [])

  // Opening again keeps the query and the match it is on, unless there is a
  // selection to look for instead.
  const openFind = useCallback(() => {
    const starting = startingQuery(term.current?.getSelection() ?? '')
    const open = findOpen.current
    const query = starting || (open ? findQuery.current : '')
    if (!open || query !== findQuery.current) {
      setFind({ query, position: null, total: 0 })
      runFind(query, true, true)
    }
    window.setTimeout(focusFind, 0)
  }, [focusFind, runFind])

  const closeFind = useCallback(() => {
    findQuery.current = ''
    clearFind()
    setFind(null)
    term.current?.focus()
  }, [clearFind])

  // A find chord while the bar has the keyboard goes back to its query rather
  // than to the window, which would hand it to a conversation's find. With no
  // Command key that includes Control-F: no shell is listening in this box.
  const onFindKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (!isTerminalFindChord(event) && (hasCommandKey() || shortcutFor(event.nativeEvent)?.action !== 'find')) return
    event.preventDefault()
    event.stopPropagation()
    focusFind()
  }

  const onKeyDownCapture = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (isTerminalFindChord(event)) {
      // Taken before xterm and before the window's chord, so neither the shell
      // nor a conversation beside it sees this key.
      event.preventDefault()
      event.stopPropagation()
      openFind()
      return
    }
    // An ended terminal has no shell to take a Tab: it goes to the notice's New shell.
    if (ended && event.key === 'Tab' && !event.shiftKey && restart.current) {
      event.preventDefault()
      event.stopPropagation()
      restart.current.focus()
      return
    }
    if (event.key === 'Escape') {
      escapeToTabDeadline.current = Date.now() + 1500
      return
    }
    if (event.key !== 'Tab') {
      escapeToTabDeadline.current = 0
      return
    }
    if (Date.now() > escapeToTabDeadline.current) return
    escapeToTabDeadline.current = 0
    event.preventDefault()
    event.stopPropagation()
    const panel = event.currentTarget.closest<HTMLElement>('[data-terminal-frame], [data-slot="dock-panel"]')
    panel?.querySelector<HTMLElement>(
      '[aria-label="New shell"], [aria-label="Hide this panel"], [aria-label="Collapse to the tabs"]',
    )?.focus()
  }

  useEffect(() => {
    const element = host.current
    if (!element) return
    const appearance = terminalAppearance()
    const terminal = new Terminal({
      cursorBlink: true,
      fontSize: 12.5,
      fontFamily: appearance.fontFamily,
      theme: appearance.theme,
      scrollback: 5000,
      allowProposedApi: true,
    })
    const fit = new FitAddon()
    terminal.loadAddon(fit)
    terminal.open(element)
    const textarea = element.querySelector<HTMLTextAreaElement>('.xterm-helper-textarea')
    if (textarea) {
      const describedBy = textarea.getAttribute('aria-describedby')?.split(/\s+/).filter(Boolean) ?? []
      textarea.setAttribute('aria-describedby', [...new Set([...describedBy, terminalHintId])].join(' '))
    }
    term.current = terminal
    let disposed = false
    let screenEnded = false
    const hideCursor = () => {
      screenEnded = true
      // Queue DECTCEM after output, which can itself set cursor visibility.
      terminal.write('\x1b[?25l')
    }
    const writeOutput = (data: string) => {
      terminal.write(decode(data))
      if (screenEnded) hideCursor()
    }
    setExitCode(null)
    setError(null)
    setStopError(null)
    setFind(null)
    findQuery.current = ''
    matchedText.current = ''

    // Attach first: the scrollback redraws the dock before any live byte.
    void store.transport
      .request('terminal/attach', { terminalId })
      .then((attached) => {
        if (disposed) return
        writeOutput(attached.scrollback)
        if (attached.exitCode !== null) {
          hideCursor()
          setExitCode(attached.exitCode)
        }
        fit.fit()
        // Take the keyboard when the person just asked for this terminal: one
        // that opens unfocused leaves keystrokes with whatever had focus
        // before — a sidebar button, at worst, where Space and Enter
        // re-activate it and yank the layout elsewhere. A terminal that only
        // re-attached because the window moved to another conversation's
        // folder leaves the keyboard with that conversation.
        if (store.takeTerminalKeys(terminalId)) terminal.focus()
        void store.transport
          .request('terminal/resize', { terminalId, size: { rows: terminal.rows, cols: terminal.cols } })
          .catch(() => {})
      })
      .catch((thrown: unknown) => {
        if (disposed) return
        hideCursor()
        const message = thrown instanceof Error ? thrown.message : String(thrown)
        // Older hosts use the longer message for a restored terminal that no longer exists.
        setError(message === 'This terminal ended when HarnessDesk restarted, or was closed.' ? 'This terminal has ended.' : message)
      })

    const offLive = store.onTerminal(terminalId, (notification) => {
      if (notification.method === 'terminal/output') writeOutput(notification.params.data)
      else {
        hideCursor()
        setExitCode(notification.params.exitCode)
      }
    })

    const onData = terminal.onData((data) => {
      void store.transport.request('terminal/write', { terminalId, data: encode(data) }).catch(() => {})
    })

    // Fit on every size change, but tell the host once the dust settles: a
    // drag produces dozens of sizes a second and the PTY needs the last one.
    let pending: number | null = null
    const observer = new ResizeObserver(() => {
      fit.fit()
      if (pending !== null) window.clearTimeout(pending)
      pending = window.setTimeout(() => {
        pending = null
        void store.transport
          .request('terminal/resize', { terminalId, size: { rows: terminal.rows, cols: terminal.cols } })
          .catch(() => {})
      }, 120)
    })
    observer.observe(element)

    return () => {
      disposed = true
      observer.disconnect()
      if (pending !== null) window.clearTimeout(pending)
      onData.dispose()
      offLive()
      terminal.dispose()
      term.current = null
      search.current = null
      searchWatch.current = null
    }
  }, [store, terminalHintId, terminalId])

  /* A terminal that has ended — its process exited, or it ended with an
     earlier run of the app — answers the keyboard from its notice. Show
     Terminal put the keyboard on a blinking cursor in a dead screen, and Tab
     went into that screen rather than to New shell (blind test, 2026-12-15).
     The keyboard moves only when it was in this terminal, or was asked for it. */
  useEffect(() => {
    if (!ended) return
    const asked = store.takeTerminalKeys(terminalId)
    const inside = host.current?.contains(document.activeElement) ?? false
    if (asked || inside) restart.current?.focus()
  }, [ended, store, terminalId])

  /* xterm cannot read CSS variables, so its theme is copied out of them. It
     is copied again whenever the body's theme attributes change, not only on
     light/dark: a palette or accent switch moves the surface too, and the
     viewport skin (styles/terminal.css) follows the token at once, so a
     terminal left on the old values would show a strip off its own rows. */
  useEffect(() => {
    const retheme = () => {
      if (term.current) term.current.options.theme = terminalAppearance().theme
      if (findQuery.current) {
        // Invalidate the addon's color and query cache while keeping the
        // selection as the anchor. Without it, the search starts at the top.
        search.current?.clearDecorations()
        runFind(findQuery.current, true, true)
      }
    }
    retheme()
    const watch = new MutationObserver(retheme)
    watch.observe(document.body, { attributes: true })
    return () => watch.disconnect()
  }, [theme, runFind])

  return (
    <>
      {/* Under nothing and over the output: a bar drawn on the terminal would
          cover the very line it just found. */}
      {find && (
        <FindBar
          label="Find in terminal"
          inputRef={findBox}
          query={find.query}
          onQueryChange={(query) => {
            setFind((was) => was && { ...was, query, position: null, total: 0 })
            runFind(query, true, true)
          }}
          position={find.position}
          total={find.total}
          capped={find.total === terminalFindLimit}
          onKeyDownCapture={onFindKeyDown}
          onStep={(forward) => runFind(find.query, forward, false)}
          onClose={closeFind}
        />
      )}
      {/* The pane's own body keeps the inset, so the element xterm measures
          to fit its rows and columns is exactly the room it has. */}
      <ToolPaneBody className={styles.terminalBody}>
        <span id={terminalHintId} className="sr-only">
          Press Escape, then Tab within 1.5 seconds to focus the panel controls. A single Escape is sent to the shell immediately. Command-J goes back to the message box.
        </span>
        <div className={styles.terminalHost} ref={host} onKeyDownCapture={onKeyDownCapture} onMouseDownCapture={() => { searchOwned.current = false }} />
      </ToolPaneBody>
      {view.command && exitCode === null && !error && <ToolPaneNotice placement="bottom">
        <Text role="meta" truncate title={typeof view.command === 'string' ? view.command : view.command.at(-1)}>{typeof view.command === 'string' ? view.command : view.command.at(-1)}</Text>
        {stopError && <Text role="meta" tone="warning">{stopError}</Text>}
        <Button variant="destructive" size="sm" onClick={() => { setStopError(null); void store.transport.request('terminal/stop', { terminalId }).catch((thrown: unknown) => setStopError(thrown instanceof Error ? thrown.message : String(thrown))) }}>Stop command</Button>
      </ToolPaneNotice>}
      {(exitCode !== null || error) && (
        <ToolPaneNotice placement="bottom">
          <span className="flex-1">
            {error
              ? error
              : exitCode === 0
                ? 'Finished.'
                : exitCode === -1
                  ? 'The process ended with the runtime.'
                  : `Exited with code ${exitCode}.`}
          </span>
          <Button ref={restart} variant="outline" size="sm" data-terminal-restart
            onClick={(event) => {
              const button = event.currentTarget
              void store.restartTerminal(view.terminalId, () => document.activeElement === button)
            }}>
            {view.command ? 'Run again' : 'New shell'}
          </Button>
          <Button variant="outline" size="sm" onClick={() => store.closeTerminal(view.terminalId)}>
            Close
          </Button>
        </ToolPaneNotice>
      )}
    </>
  )
}
