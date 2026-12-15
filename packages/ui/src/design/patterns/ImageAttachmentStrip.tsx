import { AlertIcon, CrossIcon, ImageIcon } from '../../components/Icons'
import { Attachment, AttachmentMedia } from '../ui/attachment'
import { Button } from '../ui/button'
import { ComposerChips, ComposerDropHint } from '../ui/composer'
import { IconTile } from '../ui/icon-tile'
import { cn } from '../../lib/utils'
import { Lightbox } from './Lightbox'
import styles from './ImageAttachmentStrip.module.css'

type AttachedImage = { readonly id: string; readonly name: string; readonly path: string }

/** The shared drop cue, thumbnails and viewer for images attached to a message. */
export const ImageAttachmentDropHint = ({ acceptsImages, agentName, inline }: { acceptsImages: boolean; agentName: string; inline?: boolean }) => (
  <ComposerDropHint className={inline ? 'static' : undefined}>
    <ImageIcon size={18} />
    {acceptsImages ? 'Drop images to attach' : `${agentName} does not accept images`}
  </ComposerDropHint>
)

export const ImageAttachmentTiles = ({ images, acceptsImages, agentName, onPreview, onRemove, flush }: {
  images: readonly AttachedImage[]
  acceptsImages: boolean
  agentName: string
  onPreview: (index: number) => void
  onRemove: (id: string) => void
  /** Line up with the content around it, where there is no message box to be inset in. */
  flush?: boolean
}) => images.length > 0 && (
  <ComposerChips className={cn(styles.tiles, flush && 'px-0')} role="list" aria-label="Attached images">
    {images.map((image, index) => (
      <Attachment
        key={image.id}
        role="listitem"
        orientation="tile"
        title={acceptsImages ? image.name : `${image.name} — ${agentName} does not accept images`}
      >
        <Button
          type="button"
          variant="ghost" size="fill"
          data-refused={!acceptsImages ? '' : undefined}
          aria-label={`View ${image.name}`}
          onClick={() => onPreview(index)}
        >
          <AttachmentMedia variant="image">
            <AttachmentMedia variant="picture" fill src={image.path} alt={image.name} draggable={false} />
          </AttachmentMedia>
        </Button>
        <Button
          type="button"
          variant="destructive" size="icon-circle" data-overlay="" className={styles.tileRemove}
          aria-label={`Remove ${image.name}`}
          onClick={() => onRemove(image.id)}
        >
          <CrossIcon size={11} />
        </Button>
        {!acceptsImages && (
          <IconTile tone="warning" size="xs" shape="round" className={styles.tileBadge}>
            <AlertIcon size={11} />
          </IconTile>
        )}
      </Attachment>
    ))}
  </ComposerChips>
)

export const ImageAttachmentPreview = ({ images, index, onClose }: {
  images: readonly AttachedImage[]
  index: number | null
  onClose: () => void
}) => index !== null && images[index] && (
  <Lightbox images={images.map(image => ({ url: image.path, name: image.name }))} index={index} onClose={onClose} />
)
