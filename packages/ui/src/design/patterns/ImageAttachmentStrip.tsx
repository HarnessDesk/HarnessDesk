import { useRef, useState } from 'react'

import { AlertIcon, CrossIcon, ImageIcon, NoteIcon } from '../../components/Icons'
import { Attachment, AttachmentMedia } from '../ui/attachment'
import { Button } from '../ui/button'
import { ComposerChip, ComposerChips, ComposerDropHint } from '../ui/composer'
import { IconTile } from '../ui/icon-tile'
import { Lightbox } from './Lightbox'
import { Dialog } from './ModalDialog'
import { PreservedText } from './PageControls'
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
  flush?: boolean
}) => images.length > 0 && (
  <ComposerChips flush={flush} className={styles.tiles} role="list" aria-label="Attached images">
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

/** A compact attachment label with a keyboard-accessible reader for its text. */
export const ComposerNoteChip = ({ label, text, preview, onRemove }: {
  label: string
  text: string
  preview: string
  onRemove: () => void
}) => {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const close = () => setOpen(false)

  return <>
    <ComposerChip tone="brand" title={preview} removeLabel={`Remove ${label}`} onRemove={onRemove}>
      <Button ref={trigger} type="button" variant="link" size="content" className="min-w-0 shrink"
        aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <NoteIcon size={12} className="shrink-0" />
        <span className="truncate">{label}</span>
      </Button>
    </ComposerChip>
    {open && <Dialog title="Attached note" size="md" onClose={close} finalFocus={trigger}
      footer={<Button onClick={close}>Done</Button>}>
      <PreservedText value={text} />
    </Dialog>}
  </>
}
