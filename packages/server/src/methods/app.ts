import { homedir } from 'node:os'

import { installedBrowsers } from '@harnessdesk/cordis-host'
import { PLUGIN_INDEX_PREFERENCE, PLUGIN_RELOAD_PREFERENCE, PROPOSED_API_PREFERENCE, PROTOCOL_VERSION } from '@harnessdesk/protocol'

import { chatsPreferences, chatsPreferencePatch } from '../chats.js'
import { keepRuntimeInboxEntry, mergeNoticePreferences } from '../runtime-notices.js'

import type { MethodsUnder } from './context.js'

/**
 * The host about itself: the handshake, diagnostics, the renderer's stored
 * preferences, and the backup file.
 */
export const appMethods = {
  'host/clock': ctx => ctx.hostClock(),

  'host/hello': (ctx) => ({
    protocolVersion: PROTOCOL_VERSION,
    hostVersion: ctx.options.version ?? '0.1.0',
    capabilities: { hostClock: true as const, ...(ctx.features.read().lead ? { lead: true as const } : {}), ...(ctx.phone.state().enabled ? { phone: true as const } : {}) },
    runtimes: ctx.runtimes.all().map((runtime) => ctx.runtimes.infoOf(runtime)),
    credentialProtection: ctx.credentials.protection,
    // Read here rather than carried on the context: the renderer has no home
    // of its own, and this is the one place that tells it whose machine it is
    // drawing. `homedir()` is what every path in the library report was
    // already resolved against, so the two agree by construction.
    home: homedir(),
    stateDir: ctx.state.directory,
    goalMigrationPending: !ctx.goals.store.noticeSeen,
  }),

  'diagnostics/bundle': (ctx) => ctx.diagnostics(),

  'backup/export': (ctx) => ctx.backup.export(),

  'backup/import': (ctx, params) => ctx.backup.import(params.backup),

  'backup/importChunk': (ctx, params) => {
    if (!ctx.backup.append) throw new Error('Open Settings to restore this backup.')
    const text = ctx.backup.append(params)
    if (text === null) return null
    let backup: unknown
    try { backup = JSON.parse(text) }
    catch { throw new Error('That file is not a HarnessDesk backup.') }
    return ctx.backup.import(backup)
  },

  'app/features/repair': ctx => ctx.features.repair(),
  'app/features/read': ctx => ctx.features.read(),
  'app/features/set': (ctx, params) => ctx.features.set(params.feature, params.enabled),

  'app/state/get': (ctx) => chatsPreferences(ctx.state),

  'app/unsent/get': ctx => ctx.unsent.list(),
  'app/unsent/keep': async (ctx, params) => {
    const kept = await ctx.unsent.keep(params.key, params.draft, params.draft ? params : { ...params, over: params.over ?? [] })
    return kept === 'gone' ? { kept: false, gone: true } : { kept }
  },

  'app/approvals/remember': (ctx, params) => ctx.state.rememberApprovalsFolder(params.path, params.allow),

  'app/here': ctx => { ctx.personHere(); return {} },

  'app/looking': (ctx, params) => { ctx.looked(params.at as 'lead' | `chat:${string}`, Date.now() - params.idleMs); return {} },

  'app/window': async (ctx, params) => {
    if (params.leaving) ctx.windows.leaving(params.window, params.page)
    else if (!ctx.windows.here(params.window, params.page, ctx.clientSignal)) return { gone: [], taken: true }
    return { gone: ctx.windows.gone(params.window, params.ask ?? []) }
  },

  'app/browsers': () => installedBrowsers(),

  'app/mcpStarts/get': (ctx) => ctx.mcpStarts.view(),

  'app/mcpStarts/set': (ctx, params) => ctx.mcpStarts.set(params.revision, params.dailyStarts),

  'app/signIns/list': ctx => ctx.credentials.signIns(),
  'app/signIns/add': (ctx, params) => ctx.credentials.addSignIn(params),
  'app/signIns/replace': (ctx, params) => ctx.credentials.replaceSignIn(params.id, params.password),
  'app/signIns/remove': (ctx, params) => ctx.credentials.removeSignIn(params.id),

  'app/browserSites/get': (ctx) => ctx.browserSites.view(),

  'app/browserSites/set': (ctx, params) => ctx.browserSites.change(params),

  'app/inbox/keepInfo': async (ctx, params) => {
    const patch = keepRuntimeInboxEntry(ctx.state.state.preferences, params.entry)
    if (patch) await ctx.state.setPreferences(patch)
    return chatsPreferences(ctx.state)
  },

  'app/state/set': async (ctx, params) => {
    // Written only by its own method, which starts and stops the plugins it decides.
    if (Object.hasOwn(params.patch, PROPOSED_API_PREFERENCE)) throw new Error('Allow proposed APIs is set through its own control.')
    if (Object.hasOwn(params.patch, PLUGIN_INDEX_PREFERENCE)) throw new Error('The plugin index is set through its own control.')
    if (Object.hasOwn(params.patch, PLUGIN_RELOAD_PREFERENCE)) throw new Error('Reload from the command line is set through its own control.')
    const patch = await chatsPreferencePatch(ctx.state, params.patch)
    await ctx.state.setPreferences(mergeNoticePreferences(ctx.state.state.preferences, patch, params.noticeBase))
    // Where pages open is the one preference that is not only the
    // window's business: plugins in another process act on it.
    if ('browserPrefs' in params.patch) ctx.settings.applyBrowser()
    return chatsPreferences(ctx.state)
  },
} satisfies MethodsUnder<'host/' | 'diagnostics/' | 'backup/' | 'app/'>
