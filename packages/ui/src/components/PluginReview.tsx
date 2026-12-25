import { visibleLine } from '@harnessdesk/protocol'

import { useSnapshot, useStore } from '../state/context'
import { InstallPlugin } from './InstallPlugin'

/**
 * The install dialog a save opens by itself.
 *
 * `harnessdesk plugin dev` reloads a plugin installed from a folder while its
 * manifest is the one the person agreed to. A save that changes the manifest
 * loads nothing: the host says so (`plugin/review`), and the window shows the
 * same dialog as any update from that folder, which reads the manifest again
 * and installs only what it shows. Closing it, with or without installing,
 * is the person's answer; the same manifest is not put to them again.
 */
export const PluginReview = () => {
  const store = useStore()
  const review = useSnapshot().pluginReview
  if (!review) return null
  return (
    <InstallPlugin
      key={`${review.pluginId}:${review.manifestDigest}`}
      source={review.source}
      reason={`${visibleLine(review.name)} changed what it asks for. The new code loads once you agree here.`}
      onClose={() => store.closePluginReview()}
    />
  )
}
