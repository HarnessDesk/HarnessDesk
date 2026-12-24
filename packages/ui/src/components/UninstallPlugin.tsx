import { useEffect, useState } from 'react'

import { Checkbox, ConfirmDialog, Text } from '../design'
import { useStore } from '../state/context'

/**
 * Uninstall, asked first, from every place that offers it: a plugin's page,
 * its app's page and its sidebar entry.
 *
 * Uninstalling deletes the secrets stored for the plugin, and a secret is
 * never shown again, so getting one back means fetching it from its service.
 * The question names them, and offers to keep them for a later install of the
 * same plugin, whose review then says it will use them again. Secrets an
 * earlier version stored that this one no longer declares are deleted too, so
 * they are counted in. The data the plugin saved with the desk goes too, in
 * every project and with no choice about it, so it is said on its own. While
 * both are read the action waits, so nothing is deleted unannounced; a host
 * that cannot say still gets the sentence, about "any" of it. Where it says
 * nothing of data, the host is told so, and refuses if the plugin saved some
 * while the question was open.
 */
export const UninstallPlugin = ({ pluginId, name, onCancel, onConfirmed }: {
  readonly pluginId: string
  readonly name: string
  readonly onCancel: () => void
  /** Called once the uninstall is asked for, with the promise of it. */
  readonly onConfirmed?: (done: Promise<void>) => void
}) => {
  const store = useStore()
  const [secrets, setSecrets] = useState<{ readonly labels: readonly string[]; readonly earlier: number } | 'unknown' | null>(null)
  /** Whether it saved data an uninstall deletes; 'unknown' when the host cannot say. */
  const [data, setData] = useState<boolean | 'unknown' | null>(null)
  const [keep, setKeep] = useState(false)
  useEffect(() => {
    let live = true
    // Anything but a list (an older host, an error) still warns, about "any" secret.
    Promise.resolve()
      .then(() => store.listPluginSecrets(pluginId))
      .then(view => ({ labels: view.items.filter(item => item.set).map(item => item.label), earlier: view.undeclared ?? 0 }))
      .then(
        found => { if (live) setSecrets(found) },
        () => { if (live) setSecrets('unknown') },
      )
    Promise.resolve()
      .then(() => store.pluginDataKept(pluginId))
      .then(
        kept => { if (live) setData(kept ?? 'unknown') },
        () => { if (live) setData('unknown') },
      )
    return () => { live = false }
  }, [store, pluginId])

  const count = secrets === 'unknown' || secrets === null ? 0 : secrets.labels.length + secrets.earlier
  const stored = secrets === 'unknown' || count > 0
  const one = count === 1
  const what = secrets === 'unknown' || secrets === null ? 'Any secret stored for it'
    : secrets.labels.length === 0 ? (one ? 'A secret an earlier version of it stored' : `The ${count} secrets earlier versions of it stored`)
      : one ? `Its stored secret, ${secrets.labels[0]},`
        : `Its ${count} stored secrets, ${[...secrets.labels, ...(secrets.earlier === 0 ? [] : [secrets.earlier === 1 ? 'one from an earlier version' : `${secrets.earlier} from earlier versions`])].join(', ')},`
  const verb = one || secrets === 'unknown' ? 'is' : 'are'

  return (
    <ConfirmDialog title={`Uninstall ${name}?`} confirmLabel="Uninstall" tone="destructive"
      cancelLabel="Keep installed"
      pending={secrets === null || data === null}
      onCancel={onCancel}
      onConfirm={() => onConfirmed?.(store.uninstallPlugin(pluginId, {
        ...(keep && stored ? { keepSecrets: true } : {}), ...(data === false ? { expectNoData: true } : {}),
      }))}>
      <Text as="p">Its process stops and its copy is removed from HarnessDesk. Files it wrote elsewhere are left as they are.</Text>
      {(data === true || data === 'unknown') && <Text as="p">
        {data === true ? 'The data it saved' : 'Any data it saved'} in HarnessDesk is deleted too, for every project.
      </Text>}
      {stored && <>
        <Text as="p">
          {keep
            ? `${what} ${verb} kept for an install of the same plugin.`
            : `${what} ${verb} deleted too. A secret is never shown again, so getting it back means fetching it from its service.`}
        </Text>
        <Checkbox checked={keep} onCheckedChange={value => setKeep(value === true)}
          label={<Text role="row">{one ? 'Keep its stored secret' : 'Keep its stored secrets'}</Text>} />
      </>}
    </ConfirmDialog>
  )
}
