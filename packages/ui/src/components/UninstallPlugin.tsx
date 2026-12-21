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
 * same plugin, whose review then says it will use them again. While the list
 * is read the action waits, so nothing is deleted unannounced; a host that
 * cannot say still gets the sentence, about "any" secret.
 */
export const UninstallPlugin = ({ pluginId, name, onCancel, onConfirmed }: {
  readonly pluginId: string
  readonly name: string
  readonly onCancel: () => void
  /** Called once the uninstall is asked for, with the promise of it. */
  readonly onConfirmed?: (done: Promise<void>) => void
}) => {
  const store = useStore()
  const [secrets, setSecrets] = useState<readonly string[] | 'unknown' | null>(null)
  const [keep, setKeep] = useState(false)
  useEffect(() => {
    let live = true
    // Anything but a list (an older host, an error) still warns, about "any" secret.
    Promise.resolve()
      .then(() => store.listPluginSecrets(pluginId))
      .then(view => view.items.filter(item => item.set).map(item => item.label))
      .then(
        labels => { if (live) setSecrets(labels) },
        () => { if (live) setSecrets('unknown') },
      )
    return () => { live = false }
  }, [store, pluginId])

  const stored = secrets === 'unknown' || (secrets !== null && secrets.length > 0)
  const one = secrets !== 'unknown' && secrets?.length === 1
  const what = secrets === 'unknown' ? 'Any secret stored for it'
    : one ? `Its stored secret, ${secrets[0]},`
      : `Its ${secrets?.length ?? 0} stored secrets, ${secrets === null ? '' : secrets.join(', ')},`
  const verb = one || secrets === 'unknown' ? 'is' : 'are'

  return (
    <ConfirmDialog title={`Uninstall ${name}?`} confirmLabel="Uninstall" tone="destructive"
      cancelLabel="Keep installed"
      pending={secrets === null}
      onCancel={onCancel}
      onConfirm={() => onConfirmed?.(store.uninstallPlugin(pluginId, keep && stored ? { keepSecrets: true } : {}))}>
      <Text as="p">Its process stops and its copy is removed from HarnessDesk. Files it wrote elsewhere are left as they are.</Text>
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
