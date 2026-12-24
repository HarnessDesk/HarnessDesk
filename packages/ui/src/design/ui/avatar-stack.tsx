import type * as React from 'react'

import { cn } from '@/lib/utils'
import { FaceBadge } from './icon-tile'
import { Avatar, AvatarFallback, AvatarImage } from './avatar'
import { softTint, solidTint, tintFor, type Tint } from './tone'

/**
 * Who is on this, in the width of one avatar and a bit.
 *
 * The overlap is the whole point — it says *these people belong to this one
 * thing* in a way a row of separated squares does not, and it costs a fixed
 * amount of space no matter how many there are. Past `max` the remainder
 * collapses into a count, because a card assigned to nine agents needs to
 * report the nine, not draw them.
 *
 * The ring around each face is the card's own colour rather than white: an
 * avatar stack sits on a card in dark mode as often as in light, and a white
 * hairline there reads as a mistake.
 *
 * A member with no image falls back to initials on a tint chosen from its own
 * name — the same face gets the same colour on every screen, without anyone
 * storing a colour per user. The tint identifies and does not judge, which is
 * the rule tone.ts sets out.
 */

export type StackMember = {
  /** Stable identity, independent of a display name shared by two members. */
  id: string
  /** A human name when one is known; never substitute the opaque id. */
  name?: string
  /** Explicit account tint; otherwise derived from the name. */
  tint?: Tint
  src?: string
  /** Two characters at most; derived from the name when absent. */
  initials?: string
  /**
   * A glyph to wear instead of initials &mdash; the agent's harness mark.
   *
   * In a group project the members are not people, they are runtimes, and
   * *which harness* is the decision somebody made. "CC" and "CO" are two
   * letters a reader has to learn; the Claude and Codex marks are the thing
   * they already know from the sign-in screen and the model picker.
   */
  mark?: React.ReactNode
  /** One identity qualifier at bottom-right, cut out on --stack-surface. */
  badge?: React.ReactNode
}

/*
 * Two characters, and for a one-word name they are the first two rather than
 * the first one. "Codex" and "Cursor" both reduce to C otherwise, which on a
 * board of agent avatars is not a cosmetic problem: two different agents wear
 * the same mark, and the tint that would have told them apart is derived from
 * the name and so differs — leaving one letter in two colours, which reads as
 * a rendering bug rather than as two agents.
 */
const initialsFor = (name: string) => {
  const words = name.split(/\s+/).filter(Boolean)
  if (words.length === 0) return '?'
  if (words.length === 1) return (words[0] as string).slice(0, 2).toUpperCase()
  return words
    .slice(0, 2)
    .map((word) => word[0])
    .join('')
    .toUpperCase()
}

type AvatarStackProps = Omit<React.ComponentProps<'div'>, 'children'> & {
  members: readonly StackMember[]
  /** How many faces before the rest become a count. */
  max?: number
  /** Keep every glyph whole when these are runtime identities to compare. */
  overlap?: boolean
  size?: 'sm' | 'default' | 'stack'
  /** Display named marks on the surrounding surface, without avatar tiles. */
  marksOnly?: boolean
  /**
   * A face is someone, so it follows the person's choice for faces
   * (`--hd-face-radius`, solid like every other face). `square` and `round`
   * are fixed corners for a stack that is not a face.
   */
  shape?: 'face' | 'square' | 'round'
}

const AvatarStack = ({
  className,
  members,
  max = 4,
  overlap = true,
  size = 'default',
  marksOnly = false,
  shape = 'face',
  ...props
}: AvatarStackProps) => {
  const shown = members.slice(0, max)
  const overflow = members.length - shown.length
  const compact = size === 'stack'
  const box = compact ? 'size-(--hd-space-5) text-xs' : size === 'sm' ? 'size-5 text-xs' : 'size-6 text-xs'
  const corner = shape === 'face' ? 'rounded-(--hd-face-radius)' : shape === 'round' ? 'rounded-full' : 'rounded-md'

  return (
    <div
      data-slot="avatar-stack"
      /* Cards supply their own surface; a plain row falls back to the page. */
      className={cn('inline-flex shrink-0 items-center', marksOnly ? 'gap-1' : compact ? 'gap-2' : size === 'sm' ? '-space-x-1' : '-space-x-1.5', className)}
      role="group"
      aria-label={`${members.length} ${members.length === 1 ? 'member' : 'members'}`}
      {...props}
    >
      <span className={cn('inline-flex', marksOnly ? 'gap-(--hd-space-1)' : !overlap ? 'gap-(--hd-space-2)' : compact ? '-space-x-2' : size === 'sm' ? '-space-x-1' : '-space-x-1.5')}>
      {shown.map((member) => marksOnly ? (
        <span key={member.id} title={member.name} role={member.name ? 'img' : undefined} aria-label={member.name}
          className="inline-flex items-center justify-center">
          {member.mark ?? member.initials ?? initialsFor(member.name ?? '')}
        </span>
      ) : (
        <Avatar
          key={member.id}
          title={member.name}
          /* The name, on the root, always. Initials happen to spell it; a
             `BrandMark` is `aria-hidden` and spells nothing, so a member
             wearing a mark would otherwise be an unnamed image with a `title`
             &mdash; and `title` is not an accessible name any screen reader can
             be relied on to read. */
          role={member.name ? "img" : undefined}
          aria-label={member.name}
          data-tint={member.tint ?? tintFor(member.name ?? member.id)}
          data-shape={shape}
          className={cn(box, corner, member.badge != null && 'overflow-visible', shape === 'face' ? solidTint({tint:member.tint ?? tintFor(member.name ?? member.id)}) : softTint({tint:member.tint ?? tintFor(member.name ?? member.id)}), 'ring-2 ring-[var(--stack-surface,var(--hd-background))]')}
        >
          <span className="size-full overflow-hidden rounded-[inherit]">
          {/* The root carries the name, so the image must not repeat it. */}
          {member.src && <AvatarImage src={member.src} alt="" />}
          <AvatarFallback
            aria-hidden="true"
            className={cn(
              corner,
              'font-medium', compact ? '[&_svg]:size-3' : '[&_svg]:size-3.5',
              shape === 'face' ? solidTint({ tint: member.tint ?? tintFor(member.name ?? member.id) }) : softTint({ tint: member.tint ?? tintFor(member.name ?? member.id) }),
            )}
          >
            {member.mark ?? member.initials ?? initialsFor(member.name ?? '')}
          </AvatarFallback>
          </span>
          {member.badge != null && <FaceBadge>{member.badge}</FaceBadge>}
        </Avatar>
      ))}
      </span>
      {overflow > 0 && (
        <span
          data-shape={compact ? undefined : shape}
          title={members
            .slice(max)
            .flatMap((member) => member.name ? [member.name] : [])
            .join(', ') || undefined}
          className={cn(
            compact ? 'text-xs text-(--hd-muted-foreground) tabular-nums' : cn(box, corner, 'flex items-center justify-center ring-2 ring-[var(--stack-surface,var(--hd-background))] bg-(--hd-muted) font-medium text-(--hd-muted-foreground) tabular-nums'),
          )}
        >
          +{overflow}
        </span>
      )}
    </div>
  )
}

export { AvatarStack }
