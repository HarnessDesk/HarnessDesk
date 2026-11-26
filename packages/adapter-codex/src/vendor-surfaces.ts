/**
 * The Codex app's own browser and computer-use plugins, turned off for every
 * thread HarnessDesk starts, resumes or forks.
 *
 * They are bundled with the Codex app, and a person who has it installed has
 * them enabled in their own configuration. Inside HarnessDesk they offer a
 * second browser route that cannot work here (its commands need a signed
 * reply from the app that launched Codex), and their instructions point the
 * model at it instead of the conversation's own browser tools. So each
 * thread is told, through its own `config` overrides, to leave them out.
 *
 * Nothing is written to the person's configuration: the overrides last as
 * long as the thread, and a thread opened by the Codex app itself still has
 * them. A home that has none of these plugins takes the overrides as well.
 * `script/probe/vendor-plugins-off.mjs` proves both against a real Codex.
 */
const MARKETPLACE = 'openai-bundled'

export const VENDOR_PLUGINS: readonly string[] = ['browser', 'chrome', 'computer-use', 'unified-computer-use']
  .map((name) => `${name}@${MARKETPLACE}`)

/**
 * Dotted keys, one per plugin. Codex splits an override key on its dots and
 * keeps quotes as literal characters, so the plugin id goes in bare; it has
 * no dots of its own.
 */
export const VENDOR_SURFACES_OFF: Readonly<Record<string, false>> = Object.freeze(
  Object.fromEntries(VENDOR_PLUGINS.map((id) => [`plugins.${id}.enabled`, false] as const)),
)
