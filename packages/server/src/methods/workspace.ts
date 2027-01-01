import {
  RuntimeFileTooLargeError,
  WORKSPACE_BINARY_LIMIT_BYTES,
  WORKSPACE_TEXT_LIMIT_BYTES,
} from '@harnessdesk/protocol'

import { homedir } from 'node:os'

import { knownFolders, locateFolders } from '../folder-whereabouts.js'
import { detectMissingInstall, detectSetupCommand, detectRunCommand, readProjectCommands, saveProjectCommands } from '../project-commands.js'
import { readProjectRepositories, saveProjectRepositories } from '../project-repositories.js'
import { within, type Within } from '../seat-reads.js'
import { isShellProjectIdentity } from '../shell-project.js'
import { savedWorkspaceBinding, savedWorkspaceFolder, type WorkspaceRecord } from '../state.js'
import { samePath } from '../worktree.js'
import { expectedRecentFolderPath, recoverRecentWorkspaceFolder } from '../workspace-recovery.js'
import {
  PathUnresolvableError,
  asText,
  assertAbsolute,
  browseDirectories,
  browseWorkspaceEntries,
  confine,
  isBinaryFile,
  isMissingWorkspaceFileError,
  measureWorkspaceFolder,
  WORKSPACE_FOLDER_TIMEOUT_MS,
  sameWorkspaceFolder,
  sha256,
} from '../workspace.js'
import type { HostContext, MethodsUnder } from './context.js'

/**
 * Folders and files. Every path the renderer names is confined to an open
 * workspace before anything reads it; a runtime's filesystem view is a view,
 * not a sandbox, and the confinement here is what makes that safe.
 */

/**
 * How long to wait for the most recent workspace's Git facts, or an older
 * record's missing real path, before using the recorded or empty answer.
 */
export const RECENT_LATEST_READ_TIMEOUT_MS = WORKSPACE_FOLDER_TIMEOUT_MS

/**
 * `within`, plus killing the process a read shells out to the moment the
 * bound fires — never leaving it running for its own much longer timeout
 * (`git`'s own 20s) after nobody is waiting on it here any more (#948). Only
 * for a read this handler owns outright: `repoOf` is deliberately left on
 * plain `within` below, because its result is cached in the host keyed by
 * folder (`#repoOf`, `host.ts`) and shared with whichever other caller asks
 * about the same folder while it is in flight — aborting it on this caller's
 * behalf would cut off every other caller sharing that same promise too.
 */
const withinKillable = <T>(read: (signal: AbortSignal) => Promise<T>, ms: number): Promise<Within<T>> => {
  const controller = new AbortController()
  return within(() => read(controller.signal), ms).then((result) => {
    if (result.settled === 'late') controller.abort()
    return result
  })
}

/** What was measured when the folder was opened. Git is not asked again: which remote it has is read from the index, where the opening left it. */
const recordedGitRoots = (ctx: Pick<HostContext, 'sessionIndex'>, entry: WorkspaceRecord) => {
  const identity = entry.shellIdentity
  if (!isShellProjectIdentity(identity)) return {}
  if (identity.gitCommonDir === null) return { checkoutRoot: null, repo: null }
  const known = entry.realPath ? ctx.sessionIndex.repo(entry.realPath)?.repo : null
  return {
    checkoutRoot: identity.checkoutRoot,
    repo: { root: identity.project, worktree: !samePath(identity.project, identity.checkoutRoot),
      ...(known?.origin && samePath(known.root, identity.project) ? { origin: known.origin } : {}) },
  }
}

const rememberedWorkspace = (ctx: Pick<HostContext, 'sessionIndex' | 'state'>, entry: WorkspaceRecord) => ({
  ...(savedWorkspaceBinding(entry)
    ? { ...entry, ...recordedGitRoots(ctx, entry), git: null }
    : { ...entry, realPath: undefined, requiresOpen: true as const, git: null }),
  // Read from the saved row: an unverified one is sent without the folder it was saved with.
  ...ctx.state.deskWorktreeMark(entry),
})

export const workspaceMethods = {
  'workspace/recent': async (ctx) => {
    // Read the recorded physical folder. An old pathname alone may only be restored
    // when it directly names the measured directory, without following an alias.
    const latest = ctx.state.state.workspaces[0]
    if (!latest) return []
    const remembered = () => ctx.state.state.workspaces.map(entry => rememberedWorkspace(ctx, entry))
    const path = savedWorkspaceFolder(latest) ?? latest.path
    const checked = await measureWorkspaceFolder(path, ctx.workspaces.readFolder)
    if (ctx.state.state.workspaces[0] !== latest) return remembered()
    const observed = checked.settled === 'value' ? checked.value : undefined
    const identity = observed?.identity
    if (!observed || !identity || !sameWorkspaceFolder(observed, { path: expectedRecentFolderPath(latest), identity: latest.folderIdentity })) return remembered()
    let current = latest
    if (!latest.folderIdentity) {
      // Publish the receipt only once it is durable, and only for the same saved row.
      const saved = await within(async () => {
        const recovered = await recoverRecentWorkspaceFolder(ctx.state, latest, observed)
        if (recovered) ctx.workspaces.forgetBoardRoots()
        return recovered
      }, RECENT_LATEST_READ_TIMEOUT_MS)
      if (saved.settled === 'error') ctx.logger.warn('could not save the recovered project folder identity', { error: String(saved.error) })
      if (saved.settled !== 'value' || !saved.value || ctx.state.state.workspaces[0] !== saved.value) return remembered()
      current = saved.value
    }
    if (!savedWorkspaceFolder(current)) return remembered()
    const [git, repo, checkoutRoot] = await Promise.all([
      withinKillable((signal) => ctx.workspaces.gitStatus(path, signal), RECENT_LATEST_READ_TIMEOUT_MS),
      within(() => ctx.workspaces.repoOf(path), RECENT_LATEST_READ_TIMEOUT_MS),
      withinKillable((signal) => ctx.workspaces.topLevel(path, signal), RECENT_LATEST_READ_TIMEOUT_MS),
    ])
    // Git can finish after the directory or the active saved row was replaced.
    const after = await measureWorkspaceFolder(path, ctx.workspaces.readFolder)
    if (ctx.state.state.workspaces[0] !== current || after.settled !== 'value' || !sameWorkspaceFolder(after.value, observed)) return remembered()
    const latestGit = git.settled === 'value' ? git.value : null
    const recorded = recordedGitRoots(ctx, current)
    return [
      {
        ...current,
        ...ctx.state.deskWorktreeMark(current),
        git: latestGit ? { branch: latestGit.branch, sha: latestGit.headSha } : null,
        repo: (repo.settled === 'value' ? repo.value : null) ?? recorded.repo ?? null,
        checkoutRoot: (checkoutRoot.settled === 'value' ? checkoutRoot.value : null) ?? recorded.checkoutRoot ?? null,
      },
      ...ctx.state.state.workspaces.slice(1).map(entry => rememberedWorkspace(ctx, entry)),
    ]
  },

  'workspace/commands/read': async (ctx, params) => {
    const project = await ctx.workspaces.realPath(await ctx.workspaces.confineProjectRoot(params.root))
    const saved = readProjectCommands(ctx.state, project)
    // Confinement above admitted this checkout itself, not only its project:
    // whether it is installed is a fact of the checkout the command runs in.
    const installFirst = await detectMissingInstall(await ctx.workspaces.realPath(params.root))
    return {
      ...saved,
      ...(saved.setup ? {} : { suggestedSetup: await detectSetupCommand(project) }),
      ...(saved.run ? {} : { suggestedRun: await detectRunCommand(project) }),
      ...(installFirst ? { installFirst } : {}),
    }
  },

  'workspace/commands/set': async (ctx, params) => {
    const project = await ctx.workspaces.realPath(await ctx.workspaces.confineProjectRoot(params.root))
    return saveProjectCommands(ctx.state, project, { ...(params.run !== undefined ? { run: params.run } : {}), ...(params.setup !== undefined ? { setup: params.setup } : {}) })
  },

  'workspace/repositories/read': async (ctx, params) => {
    const anchor = await ctx.workspaces.realPath(await ctx.workspaces.confineProjectRoot(params.root))
    return readProjectRepositories(ctx.state, anchor, params.discover !== false)
  },

  'workspace/repositories/set': async (ctx, params) => {
    const anchor = await ctx.workspaces.realPath(await ctx.workspaces.confineProjectRoot(params.root))
    // Each repository is kept where the host says it really is, as the anchor is.
    const saved = await saveProjectRepositories(ctx.state, anchor, params.paths, path => ctx.workspaces.realPath(path))
    ctx.workspaces.refreshRoots()
    return saved
  },

  'workspace/repositories/pick': async (ctx, params) => {
    if (!ctx.options.pickDirectory) {
      throw new Error('A native directory picker is not available in this build.')
    }
    // Held to the project as reading and saving its repositories are, and the dialog opens in its folder. The answer is
    // where the chosen folder really is, so a caller can tell it from one already linked. Nothing is opened: the
    // folder does not join the workspaces, the host's workspace stays, and it is not linked until `set` links it.
    const start = await ctx.workspaces.realPath(await ctx.workspaces.confineProjectRoot(params.root))
    const picked = await ctx.options.pickDirectory({ start, title: 'Choose a repository to link', buttonLabel: 'Link' })
    if (!picked) return null
    assertAbsolute(picked)
    return { path: await ctx.workspaces.realPath(picked) }
  },

  'workspace/verifyFolder': async (ctx, { folder }) => {
    const expected = folder.identity ? folder : await ctx.workspaces.recordedFolder(folder.path)
    if (!expected) return false
    const checked = await measureWorkspaceFolder(folder.path, ctx.workspaces.readFolder)
    return checked.settled === 'late' ? null : checked.settled === 'value' && sameWorkspaceFolder(checked.value, expected)
  },
  'workspace/open': (ctx, params) => ctx.workspaces.open(params.path, params.expectedFolder, params.listed, params.restore, params.chosen, params.added),
  // The home is read here, as `host/hello` reads it: the one the renderer shortens paths against.
  'workspace/locate': (ctx, { paths }) => locateFolders(paths, {
    home: homedir(),
    known: knownFolders(ctx.state.state.workspaces),
    reader: ctx.workspaces.readFolder,
  }),

  'workspace/forget': async (ctx, params) => {
    await ctx.state.forgetWorkspace(params.path)
    ctx.workspaces.forgetBoardRoots()
    return null
  },

  'workspace/reveal': async (ctx, params) => {
    if (!ctx.options.revealPath) {
      throw new Error('Showing a folder in the file browser needs the desktop app.')
    }
    // Confined like every other path the renderer names: only an opened
    // workspace, or something inside one, can be revealed. A chat's worktree
    // whose project is gone is in no open folder, and is all there is of its work.
    await ctx.options.revealPath(ctx.sessionWorktrees.projectGone(params.path) ? params.path : await confine(params.path, await ctx.workspaces.openRoots(params.path), ctx.workspaces))
    return null
  },

  'workspace/pick': async (ctx) => {
    if (!ctx.options.pickDirectory) {
      throw Object.assign(new Error('A native directory picker is not available in this build.'), { wireCode: 'noFolderDialog' })
    }
    const picked = await ctx.options.pickDirectory()
    // Choosing a folder in the picker is the person's press, and adds it as a project.
    return picked ? ctx.workspaces.open(picked, undefined, undefined, undefined, true, true) : null
  },

  'workspace/files': async (ctx, params) => {
    const root = await confine(params.root, await ctx.workspaces.fileRoots('search', params.root, params.runtime), ctx.workspaces)
    return ctx.runtimes.files(params.runtime).search([root], params.query, params.limit ?? 40)
  },

  'workspace/browse': async (ctx, params) => {
    if (params.mode !== 'entries') return browseDirectories(ctx.runtimes.files(params.runtime), params.path)
    const root = await confine(params.root, await ctx.workspaces.fileRoots('read', params.root, params.runtime), ctx.workspaces)
    const path = await confine(params.path ?? root, [root], ctx.workspaces)
    return browseWorkspaceEntries(ctx.runtimes.files(params.runtime), root, path)
  },

  'workspace/readFile': async (ctx, params) => {
    let path
    try {
      path = await confine(params.path, await ctx.workspaces.fileRoots('read', params.path, params.runtime), ctx.workspaces)
    } catch (thrown) {
      if (!(thrown instanceof PathUnresolvableError)) throw thrown
      // Not a refusal: the disk would not say where this path leads, and that is the file's own state.
      // Below a name that is not there it is gone, as the kernel has it; a loop or a folder nobody
      // may search is there but cannot be read.
      if (isMissingWorkspaceFileError(thrown)) return { kind: 'missing' as const }
      return { kind: 'unreadable' as const, message: thrown.message }
    }
    const files = ctx.runtimes.files(params.runtime)
    let metadata
    try {
      metadata = await files.stat(path)
    } catch (thrown) {
      if (isMissingWorkspaceFileError(thrown)) return { kind: 'missing' as const }
      return { kind: 'unreadable' as const, message: thrown instanceof Error ? thrown.message : String(thrown) }
    }

    if (metadata.size !== undefined && metadata.size > WORKSPACE_BINARY_LIMIT_BYTES) {
      return { kind: 'tooLarge' as const, size: metadata.size }
    }
    // One bounded read serves both the text editor and image preview. Binary
    // content is classified before the smaller text limit is applied below.
    const readLimit = WORKSPACE_BINARY_LIMIT_BYTES
    let bytes: Uint8Array
    try {
      // Read one byte over the hard limit so a service without size metadata
      // can still distinguish an exact-limit file from an oversized one.
      bytes = await files.read(path, readLimit + 1)
    } catch (thrown) {
      if (thrown instanceof RuntimeFileTooLargeError) return { kind: 'tooLarge' as const, size: thrown.size }
      if (isMissingWorkspaceFileError(thrown)) return { kind: 'missing' as const }
      return { kind: 'unreadable' as const, message: thrown instanceof Error ? thrown.message : String(thrown) }
    }
    const size = metadata.size ?? bytes.byteLength
    if (bytes.byteLength > WORKSPACE_BINARY_LIMIT_BYTES) {
      return { kind: 'tooLarge' as const, size: Math.max(size, bytes.byteLength) }
    }
    if (isBinaryFile(bytes)) {
      return {
        kind: 'binary' as const,
        ...(params.encoding === 'base64' ? { content: Buffer.from(bytes).toString('base64') } : {}),
        size,
        ...(bytes.byteLength <= WORKSPACE_TEXT_LIMIT_BYTES && size <= WORKSPACE_TEXT_LIMIT_BYTES ? { hash: sha256(bytes) } : {}),
      }
    }
    if (bytes.byteLength > WORKSPACE_TEXT_LIMIT_BYTES || size > WORKSPACE_TEXT_LIMIT_BYTES) {
      return { kind: 'tooLarge' as const, size: Math.max(size, bytes.byteLength) }
    }
    const maxBytes = Math.min(params.maxBytes ?? WORKSPACE_TEXT_LIMIT_BYTES, WORKSPACE_TEXT_LIMIT_BYTES)
    return { kind: 'text' as const, ...asText(bytes, maxBytes), hash: sha256(bytes) }
  },

  'workspace/stat': async (ctx, params) =>
    ctx.runtimes.files(params.runtime).stat(await confine(params.path, await ctx.workspaces.fileRoots('read', params.path, params.runtime), ctx.workspaces)),

  'preview/ticket': async (ctx, params) => {
    // Confinement is checked at issue time and again at redemption, so a
    // workspace being closed between the two closes the window as well.
    const path = await confine(params.path, await ctx.workspaces.fileRoots('read', params.path, params.runtime), ctx.workspaces)
    return { ticket: ctx.workspaces.issuePreviewTicket(path, params.runtime) }
  },

  'file/save': async (ctx, params) => {
    const path = await confine(params.path, await ctx.workspaces.fileRoots('write', params.path, params.runtime), ctx.workspaces)
    const files = ctx.runtimes.files(params.runtime)
    if (!files.write) throw new Error('This runtime cannot write files from the interface.')
    // A failed stat/read is not permission to create over a file the host
    // could not inspect. Only ENOENT is the empty-hash creation case.
    let metadata
    try {
      metadata = await files.stat(path)
    } catch (thrown) {
      if (!isMissingWorkspaceFileError(thrown)) throw thrown
      if (params.expectedHash !== '') throw new Error('This file no longer exists; refusing to recreate it.')
      metadata = null
    }
    if (metadata?.size !== undefined && metadata.size > WORKSPACE_BINARY_LIMIT_BYTES) {
      return { saved: false as const, reason: 'tooLarge' as const, size: metadata.size }
    }

    // Compare before writing. Not atomic — no filesystem offers that
    // through these calls — but the window is the write itself, and the
    // alternative is overwriting whatever an agent just saved.
    let current: Uint8Array | null = null
    if (metadata !== null) {
      try {
        current = await files.read(path, WORKSPACE_TEXT_LIMIT_BYTES + 1)
      } catch (thrown) {
        if (thrown instanceof RuntimeFileTooLargeError) {
          return { saved: false as const, reason: 'tooLarge' as const, size: thrown.size }
        }
        if (!isMissingWorkspaceFileError(thrown)) throw thrown
        if (params.expectedHash !== '') throw new Error('This file no longer exists; refusing to recreate it.')
      }
    }
    if (current) {
      if (current.byteLength > WORKSPACE_BINARY_LIMIT_BYTES) {
        return { saved: false as const, reason: 'tooLarge' as const, size: current.byteLength }
      }
      const size = metadata?.size ?? current.byteLength
      if (isBinaryFile(current)) return { saved: false as const, reason: 'binary' as const, size }
      if (current.byteLength > WORKSPACE_TEXT_LIMIT_BYTES || size > WORKSPACE_TEXT_LIMIT_BYTES) {
        return { saved: false as const, reason: 'tooLarge' as const, size: Math.max(size, current.byteLength) }
      }
      const hash = sha256(current)
      if (hash !== params.expectedHash) {
        return { saved: false as const, conflict: { content: asText(current).content, hash } }
      }
    }
    const bytes = Buffer.from(params.content, 'utf8')
    await files.write(path, bytes)
    return { saved: true, hash: sha256(bytes) }
  },

  'editor/report': (ctx, params) => {
    // Answered without doing anything that can fail. A window reporting a
    // keystroke must never be made to wait, and there is nothing here for
    // it to recover from if it were.
    ctx.editor.report(params.event)
    return null
  },
// `workspace/read`, `workspace/thread/*`, `workspace/approval/*` and `workspace/team/*` are the phone's, answered in `phone-workspace.ts`; the
// window's own `workspace/…` verbs are the folders and files above. `workspace/read` is named whole so it takes nothing else.
} satisfies Omit<MethodsUnder<'workspace/' | 'preview/' | 'file/' | 'editor/', 'workspace/thread/' | 'workspace/agent/' | 'workspace/question/' | 'workspace/approval/' | 'workspace/team/' | 'workspace/session/' | 'workspace/sessions/'>, 'workspace/read' | 'workspace/stop'>
