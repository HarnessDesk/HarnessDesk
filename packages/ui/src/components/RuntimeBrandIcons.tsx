import { BrandMark } from './BrandIcons'
import { brandForModel, brandForRuntime, type Brand } from '../lib/brands'
import { ServerIcon, ModelIcon } from './Icons'

/**
 * A runtime's mark, or the generic runtime glyph when it has none — the choice
 * every picker that lists runtimes would otherwise make for itself.
 */
export const RuntimeMark = ({
  runtime,
  size = 14,
  className,
}: {
  readonly runtime: { readonly id: string; readonly presentation: { readonly name: string; readonly brand?: string } }
  readonly size?: number
  readonly className?: string
}) => {
  const brand = brandForRuntime(runtime)
  return brand ? (
    <BrandMark brand={brand} size={size} {...(className ? { className } : {})} />
  ) : (
    <ServerIcon size={size} {...(className ? { className } : {})} />
  )
}

/** A model's mark by its maker, or the generic model glyph when unplaced. */
export const ModelMark = ({
  model,
  agent,
  size = 14,
  className,
}: {
  /** The model's id and label, or either; what `brandForModel` reads. */
  readonly model: string
  /** The agent offering it, for its own "Auto" choice. */
  readonly agent: Brand | null
  readonly size?: number
  readonly className?: string
}) => {
  const brand = brandForModel(model, agent)
  return brand ? (
    <BrandMark brand={brand} size={size} {...(className ? { className } : {})} />
  ) : (
    <ModelIcon size={size} {...(className ? { className } : {})} />
  )
}


/** The svg's own viewBox, so the mark is not squashed into a 24-grid. */
