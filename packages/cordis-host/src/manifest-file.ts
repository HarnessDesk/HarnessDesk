import type { JsonSchema, PluginActionDeclaration, PluginSecretKind } from '@harnessdesk/protocol'

/**
 * `harnessdesk.plugin.json`, as a plugin author writes it.
 *
 * `parseManifest` and `readPermissions` (`manifest.ts`) read exactly these
 * fields and nothing else; `test/manifest-file.test.ts` holds the two
 * together, so a field the parser starts reading has to be declared here as
 * well. That matters because this is the half of the plugin API that is not
 * code: `script/plugin-api-report.mjs` reports it beside `HarnessContext`, and
 * a change to it needs the same version step as a change to `ctx`.
 *
 * Everything is optional except `id`. A field of the wrong shape is ignored
 * (or, for permissions, read as denied) rather than guessed at.
 */
export interface PluginManifestFile {
  /** Lowercase letters, digits and hyphens; the plugin's directory and tool namespace. */
  readonly id: string
  /** What a person sees. The id, when absent or blank. */
  readonly name?: string
  /** The module to import, relative to the plugin's directory. `./index.js` when absent. */
  readonly main?: string
  /** The plugin API the plugin was made for, as a caret range (`^1.0`). */
  readonly engines?: { readonly harnessdesk?: string | null }
  readonly description?: string
  /** What the plugin's tools are for, said once to the agent. */
  readonly toolsDescription?: string
  readonly version?: string
  /** What the plugin may reach. Anything not declared is denied. */
  readonly permissions?: PluginManifestPermissions
  /** The JSON Schema of the plugin's settings. */
  readonly configSchema?: JsonSchema
  /**
   * The proposed APIs the plugin uses, by name (`proposals.ts`). A name the
   * host does not offer refuses the manifest; a released build runs a plugin
   * that names any only with Allow proposed APIs turned on.
   */
  readonly proposedApi?: readonly string[]
  /**
   * The plugin's own screen, under `permissions.app`: the page, an `.html`
   * file inside the plugin's folder, and an `.svg` or `.png` for its sidebar
   * row. Its process answers the page through the proposed `ctx.app`.
   */
  readonly app?: { readonly entry: string; readonly icon?: string }
  /**
   * The steps the plugin takes that wait for a person's say, each with the
   * sentence the person reads (`plugin-actions.ts` in the protocol). A list
   * the host cannot read in full gives the plugin none.
   */
  readonly actions?: readonly PluginActionDeclaration[]
  /**
   * What the plugin needs of the computer (`requirements.ts`): the systems it
   * runs on (`macos`, `linux`, `windows`) and the programs it runs through
   * `ctx.shell`, by command name. Checked at install, at every start, and
   * before a step of it is put on a machine; one that does not read refuses
   * the manifest.
   */
  readonly requires?: { readonly os?: readonly string[]; readonly programs?: readonly string[] }
  /**
   * The plugin's own tools that other plugins may use through
   * `ctx.plugins.call`, by the names it registers them under. A tool that is
   * not listed is refused to them. A list that does not read refuses the
   * manifest.
   */
  readonly offers?: readonly string[]
}

/** The `permissions` block of `harnessdesk.plugin.json`. */
export interface PluginManifestPermissions {
  readonly workspace?: { readonly read?: boolean; readonly write?: boolean }
  /**
   * Run programs through `ctx.shell`: `true` for any, or `{ "programs": ["ffmpeg"] }`
   * for the ones it names, with the variables it sets for them (`ctx.programs`)
   * in `env`. The install sentence lists both.
   */
  readonly shell?: boolean | { readonly programs: readonly string[]; readonly env?: readonly string[] }
  readonly network?: { readonly hosts?: readonly string[] }
  readonly agents?: { readonly invoke?: boolean }
  /** `phone`: mark panels for the phone app (`surfaces: ['desk', 'phone']`), drawn there as cards. */
  readonly ui?: { readonly contribute?: boolean; readonly phone?: boolean }
  readonly browser?: boolean
  readonly computer?: boolean
  readonly ios?: boolean
  readonly android?: boolean
  readonly editor?: boolean
  readonly team?: boolean
  readonly forge?: boolean | { readonly publish?: boolean; readonly write?: boolean }
  /**
   * The secrets the host may sign requests with for the plugin, each named
   * with its kind. A bare name is the first shape, read as a `bearer` token.
   * Using them is the `secrets` proposed API: a plugin names `"secrets"` in
   * `proposedApi` to reach `ctx.secrets` or send a signed request.
   */
  readonly secrets?: readonly (string | PluginManifestSecret)[]
  /** Show its own screen: the grant `app` needs, agreed to at install. */
  readonly app?: boolean
  /**
   * Commands the plugin's page may ask the person to run (`app.run` in the
   * page's kit), by the names it registers them under. Needs `app`.
   */
  readonly appCommands?: readonly string[]
  /** Keep data of its own outside the project: `ctx.store`, and a job's own folder with the `files` proposal. */
  readonly storage?: boolean
  /**
   * Tools of other plugins it may use, each as `<plugin>/<tool>`. The other
   * plugin has to list the tool in its `offers`. Needs `"plugins"` in
   * `proposedApi`; the install sentence names each one and what it can reach.
   */
  readonly calls?: readonly string[]
}

/** One secret in `permissions.secrets`. The value is never in the manifest: the person enters it in the plugin's settings. */
export interface PluginManifestSecret {
  /** What the plugin calls it: `ctx.http.fetch(url, { auth: { secret: name } })`. Letters, digits, `.`, `_` and `-`. */
  readonly name: string
  /** What the settings page calls it. The name when absent. */
  readonly label?: string
  /** How the host signs with it. */
  readonly kind: PluginSecretKind
  /** The hosts it may be sent to. Absent: any host the network grant allows. */
  readonly hosts?: readonly string[]
  /** For a `bearer` secret a service takes as an API key: the header that carries it as it is, such as `X-Api-Key`. */
  readonly header?: string
  /** Or the query parameter that carries it. Prefer a header where the service takes one: an address is written in logs. */
  readonly query?: string
  /** The raw-read grant: the plugin may read the value itself with `ctx.secrets.read`. */
  readonly read?: boolean
}
