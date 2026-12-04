import { useMemo, useState, type SVGProps } from 'react'

import harnessdesk from '../assets/brand/mark.svg?raw'
import blueWhale from '../../../../assets/avatars/128/blue.png'
import codex from '@lobehub/icons-static-svg/icons/codex.svg?raw'
import claudecode from '@lobehub/icons-static-svg/icons/claudecode.svg?raw'
import cursor from '@lobehub/icons-static-svg/icons/cursor.svg?raw'
import geminicli from '@lobehub/icons-static-svg/icons/geminicli.svg?raw'
import githubcopilot from '@lobehub/icons-static-svg/icons/githubcopilot.svg?raw'
import github from '@lobehub/icons-static-svg/icons/github.svg?raw'
import antigravity from '@lobehub/icons-static-svg/icons/antigravity.svg?raw'
import cline from '@lobehub/icons-static-svg/icons/cline.svg?raw'
import windsurf from '@lobehub/icons-static-svg/icons/windsurf.svg?raw'
import opencode from '@lobehub/icons-static-svg/icons/opencode.svg?raw'
import openclaw from '@lobehub/icons-static-svg/icons/openclaw.svg?raw'
import kiro from '@lobehub/icons-static-svg/icons/kiro.svg?raw'
import kilocode from '@lobehub/icons-static-svg/icons/kilocode.svg?raw'
import devin from '@lobehub/icons-static-svg/icons/devin.svg?raw'
import trae from '@lobehub/icons-static-svg/icons/trae.svg?raw'
import amp from '@lobehub/icons-static-svg/icons/amp.svg?raw'
import codebuddy from '@lobehub/icons-static-svg/icons/codebuddy.svg?raw'
import goose from '@lobehub/icons-static-svg/icons/goose.svg?raw'
import hermesagent from '@lobehub/icons-static-svg/icons/hermesagent.svg?raw'
import junie from '@lobehub/icons-static-svg/icons/junie.svg?raw'
import pi from '@lobehub/icons-static-svg/icons/pi.svg?raw'
import poolside from '@lobehub/icons-static-svg/icons/poolside.svg?raw'
import qoder from '@lobehub/icons-static-svg/icons/qoder.svg?raw'
import openai from '@lobehub/icons-static-svg/icons/openai.svg?raw'
import claude from '@lobehub/icons-static-svg/icons/claude.svg?raw'
import anthropic from '@lobehub/icons-static-svg/icons/anthropic.svg?raw'
import deepseek from '@lobehub/icons-static-svg/icons/deepseek.svg?raw'
import gemini from '@lobehub/icons-static-svg/icons/gemini.svg?raw'
import gemma from '@lobehub/icons-static-svg/icons/gemma.svg?raw'
import google from '@lobehub/icons-static-svg/icons/google.svg?raw'
import grok from '@lobehub/icons-static-svg/icons/grok.svg?raw'
import xai from '@lobehub/icons-static-svg/icons/xai.svg?raw'
import meta from '@lobehub/icons-static-svg/icons/meta.svg?raw'
import mistral from '@lobehub/icons-static-svg/icons/mistral.svg?raw'
import qwen from '@lobehub/icons-static-svg/icons/qwen.svg?raw'
import kimi from '@lobehub/icons-static-svg/icons/kimi.svg?raw'
import zhipu from '@lobehub/icons-static-svg/icons/zhipu.svg?raw'
import minimax from '@lobehub/icons-static-svg/icons/minimax.svg?raw'
import doubao from '@lobehub/icons-static-svg/icons/doubao.svg?raw'
import cohere from '@lobehub/icons-static-svg/icons/cohere.svg?raw'
import perplexity from '@lobehub/icons-static-svg/icons/perplexity.svg?raw'
import microsoft from '@lobehub/icons-static-svg/icons/microsoft.svg?raw'
import langchain from '@lobehub/icons-static-svg/icons/langchain.svg?raw'
import snowflake from '@lobehub/icons-static-svg/icons/snowflake.svg?raw'
import openrouter from '@lobehub/icons-static-svg/icons/openrouter.svg?raw'
import ollama from '@lobehub/icons-static-svg/icons/ollama.svg?raw'
import groq from '@lobehub/icons-static-svg/icons/groq.svg?raw'
import huggingface from '@lobehub/icons-static-svg/icons/huggingface.svg?raw'

import codexColour from '@lobehub/icons-static-svg/icons/codex-color.svg?raw'
import claudecodeColour from '@lobehub/icons-static-svg/icons/claudecode-color.svg?raw'
import geminicliColour from '@lobehub/icons-static-svg/icons/geminicli-color.svg?raw'
import antigravityColour from '@lobehub/icons-static-svg/icons/antigravity-color.svg?raw'
import openclawColour from '@lobehub/icons-static-svg/icons/openclaw-color.svg?raw'
import kiroColour from '@lobehub/icons-static-svg/icons/kiro-color.svg?raw'
import devinColour from '@lobehub/icons-static-svg/icons/devin-color.svg?raw'
import traeColour from '@lobehub/icons-static-svg/icons/trae-color.svg?raw'
import ampColour from '@lobehub/icons-static-svg/icons/amp-color.svg?raw'
import codebuddyColour from '@lobehub/icons-static-svg/icons/codebuddy-color.svg?raw'
import junieColour from '@lobehub/icons-static-svg/icons/junie-color.svg?raw'
import poolsideColour from '@lobehub/icons-static-svg/icons/poolside-color.svg?raw'
import qoderColour from '@lobehub/icons-static-svg/icons/qoder-color.svg?raw'
import claudeColour from '@lobehub/icons-static-svg/icons/claude-color.svg?raw'
import deepseekColour from '@lobehub/icons-static-svg/icons/deepseek-color.svg?raw'
import geminiColour from '@lobehub/icons-static-svg/icons/gemini-color.svg?raw'
import gemmaColour from '@lobehub/icons-static-svg/icons/gemma-color.svg?raw'
import googleColour from '@lobehub/icons-static-svg/icons/google-color.svg?raw'
import metaColour from '@lobehub/icons-static-svg/icons/meta-color.svg?raw'
import mistralColour from '@lobehub/icons-static-svg/icons/mistral-color.svg?raw'
import qwenColour from '@lobehub/icons-static-svg/icons/qwen-color.svg?raw'
import kimiColour from '@lobehub/icons-static-svg/icons/kimi-color.svg?raw'
import zhipuColour from '@lobehub/icons-static-svg/icons/zhipu-color.svg?raw'
import minimaxColour from '@lobehub/icons-static-svg/icons/minimax-color.svg?raw'
import doubaoColour from '@lobehub/icons-static-svg/icons/doubao-color.svg?raw'
import cohereColour from '@lobehub/icons-static-svg/icons/cohere-color.svg?raw'
import perplexityColour from '@lobehub/icons-static-svg/icons/perplexity-color.svg?raw'
import microsoftColour from '@lobehub/icons-static-svg/icons/microsoft-color.svg?raw'
import langchainColour from '@lobehub/icons-static-svg/icons/langchain-color.svg?raw'
import snowflakeColour from '@lobehub/icons-static-svg/icons/snowflake-color.svg?raw'
import openrouterColour from '@lobehub/icons-static-svg/icons/openrouter-color.svg?raw'
import huggingfaceColour from '@lobehub/icons-static-svg/icons/huggingface-color.svg?raw'

import { type Brand, brandForModel, brandForRuntime } from '../lib/brands'
import { ServerIcon, ModelIcon } from './Icons'

/**
 * The marks of the companies whose agents and models appear in the interface,
 * drawn from lobe-icons (https://github.com/lobehub/lobe-icons, MIT). The
 * collection is the one place a logo comes from, the way Lucide is the one
 * place a glyph comes from: every mark is the same 24-grid, sized like a
 * Lucide glyph so it sits in a row beside the strokes.
 *
 * A mark is drawn in its maker's own colours wherever the collection has
 * them, because a logo is recognised by its colour before its shape: a row
 * of agents in one ink reads as a row of glyphs. The one-colour drawing on
 * `currentColor` is kept beside it for two cases. A maker the collection has
 * no colour file for (Cursor, OpenAI, Grok…) is drawn in ink as before. And
 * a mark that sits on an identity's own ground — a tinted face, an account's
 * ring, a signed-out seat — takes that ground's ink, because two colours in
 * one disc fight and the tint is the one that carries meaning there. The
 * switch is a stylesheet rule on `[data-tint]`, `[data-color]` and
 * `[data-off]` (styles/app.css), so every face gets it without being told.
 *
 * Which mark applies to what is decided in `lib/brands.ts`; this module only
 * draws. The files are inlined at build time (`?raw`) — nothing is fetched, as
 * the renderer's CSP requires — and each is trimmed to its paths here, so the
 * wrapper owns size, accessibility and class, not the file.
 *
 * The logos belong to their owners and identify them; see TRADEMARKS.md. Ours
 * is the exception and lives here too, generated from `assets/brand/svgs` by
 * `pnpm run icons`: wherever the interface names an agent by its mark, naming
 * HarnessDesk with a stock robot glyph made the app look like one more agent
 * in its own roster.
 */

const FILES: Record<Brand, string> = {
  codex,
  claudecode,
  cursor,
  geminicli,
  githubcopilot,
  antigravity,
  cline,
  windsurf,
  opencode,
  openclaw,
  kiro,
  kilocode,
  devin,
  trae,
  amp,
  codebuddy,
  goose,
  hermesagent,
  junie,
  pi,
  poolside,
  qoder,
  openai,
  claude,
  anthropic,
  deepseek,
  gemini,
  gemma,
  google,
  grok,
  xai,
  meta,
  mistral,
  qwen,
  kimi,
  zhipu,
  minimax,
  doubao,
  cohere,
  perplexity,
  microsoft,
  langchain,
  snowflake,
  openrouter,
  ollama,
  groq,
  huggingface,
}

const COLOUR_FILES: Partial<Record<Brand, string>> = {
  codex: codexColour,
  claudecode: claudecodeColour,
  geminicli: geminicliColour,
  antigravity: antigravityColour,
  openclaw: openclawColour,
  kiro: kiroColour,
  devin: devinColour,
  trae: traeColour,
  amp: ampColour,
  codebuddy: codebuddyColour,
  junie: junieColour,
  poolside: poolsideColour,
  qoder: qoderColour,
  claude: claudeColour,
  deepseek: deepseekColour,
  gemini: geminiColour,
  gemma: gemmaColour,
  google: googleColour,
  meta: metaColour,
  mistral: mistralColour,
  qwen: qwenColour,
  kimi: kimiColour,
  zhipu: zhipuColour,
  minimax: minimaxColour,
  doubao: doubaoColour,
  cohere: cohereColour,
  perplexity: perplexityColour,
  microsoft: microsoftColour,
  langchain: langchainColour,
  snowflake: snowflakeColour,
  openrouter: openrouterColour,
  huggingface: huggingfaceColour,
}

/**
 * The two colour files that are not drawn for a page.
 *
 * Codex's is its app icon: a full-bleed white square behind the cloud, which
 * is invisible on white and a white tile on dark. Without it the cloud's `>_`
 * is a cut-out that shows the ground, as the one-colour file's does. Kimi's
 * K is white, for a dark tile, and vanishes on a light ground; on `currentColor`
 * it is the ink beside its blue dot. Each fix must still find what it removes
 * — the test file says so — so a new release of the collection that redraws
 * either file fails there instead of shipping a white square.
 */
export const COLOUR_FIXES: Partial<Record<Brand, (markup: string) => string>> = {
  codex: (markup) => markup.replace(/<path d="M19\.503 0H4\.496[^"]*" fill="#fff"><\/path>/, ''),
  kimi: (markup) => markup.replace(/fill="#fff"/g, 'fill="currentColor"'),
}

/** The paths between the file's `<svg>` tags, with its `<title>` gone — the wrapper labels. */
const pathsOf = (file: string): string =>
  file
    .replace(/^[\s\S]*?<svg[^>]*>/, '')
    .replace(/<\/svg>\s*$/, '')
    .replace(/<title>[^<]*<\/title>/, '')

/**
 * The same drawing, with any id it carries made this brand's own.
 *
 * Two of these files define something and point at it — OpenClaw a clip path,
 * Poolside a mask and three gradients — and OpenClaw names them `a` through
 * `f`. Inlined, those ids land in the page's own document, where `url(#a)`
 * resolves to whatever `a` the document happens to hold first. Nothing in the
 * app collides with it today, which is exactly the kind of thing that stops
 * being true without anyone noticing.
 *
 * Per brand here, and per copy when drawn (`BrandMark`): two copies sharing an
 * identical definition looked harmless, but `url(#id)` takes the document's
 * first copy, and when that copy sits in a page the app keeps mounted but
 * hidden (display: none) its gradient paints nothing, so every later copy of
 * the mark drew nothing. Only the few marks that carry ids pay for that.
 */
const withOwnIds = (markup: string, owner: string): string =>
  markup
    .replace(/id="([^"]*)"/g, (_, id: string) => `id="brand-${owner}-${id}"`)
    .replace(/url\(#([^)]*)\)/g, (_, id: string) => `url(#brand-${owner}-${id})`)

/**
 * The drawing for each brand: its colours and its one-colour twin, or the
 * one-colour drawing alone. The one-colour drawing keeps the even-odd rule
 * the wrapper always gave it; the colour file brings its own fill rules and
 * is left to them. Which of the two shows is the stylesheet's call (see the
 * module comment), and the twins' ids are kept apart as well as the brands'.
 */
const PATHS: Record<Brand, string> = Object.fromEntries(
  (Object.keys(FILES) as Brand[]).map((brand) => {
    const mono = withOwnIds(pathsOf(FILES[brand]), brand)
    const file = COLOUR_FILES[brand]
    if (!file) return [brand, `<g fill-rule="evenodd">${mono}</g>`]
    const colour = withOwnIds((COLOUR_FIXES[brand] ?? ((markup: string) => markup))(pathsOf(file)), `${brand}-colour`)
    return [brand, `<g data-ink="colour">${colour}</g><g data-ink="mono" fill-rule="evenodd">${mono}</g>`]
  }),
) as Record<Brand, string>

/**
 * Each mark's own box, rather than the 24-grid assumed for it.
 *
 * Nearly every file in the collection is drawn on 24×24, and reading the
 * number instead of writing it is what keeps that a fact rather than a hope:
 * a mark drawn on some other grid — lobe-icons has a few — is squashed into
 * a hardcoded viewBox with nothing to say it happened. The wrapper still
 * gives width and height one `size`, so a mark must be square; the test file
 * holds that line for the whole collection at once.
 */
const BOXES: Record<Brand, string> = Object.fromEntries(
  (Object.keys(FILES) as Brand[]).map((brand) => [
    brand,
    /viewBox="([^"]+)"/.exec(FILES[brand])?.[1] ?? '0 0 24 24',
  ]),
) as Record<Brand, string>

export type BrandMarkProps = Omit<SVGProps<SVGSVGElement>, 'ref' | 'children' | 'dangerouslySetInnerHTML'> & {
  readonly brand: Brand
  readonly size?: number
  /** Spoken name for readers, when the mark stands alone. Hidden otherwise, like every icon. */
  readonly label?: string
}

/** Marks whose drawing defines something by id, and so needs ids of its own in every copy. */
const CARRIES_IDS = new Set((Object.keys(PATHS) as Brand[]).filter((brand) => PATHS[brand].includes('id="')))

/**
 * One count for the whole document rather than React's `useId`, which is unique only within one root: the preview
 * harness mounts fixtures as second roots beside a hidden main one (`mountGlyphReview`), and two roots' first marks
 * would share a suffix and so a gradient again.
 */
let copies = 0

export const BrandMark = ({ brand, size = 16, label, className, ...rest }: BrandMarkProps) => {
  const [copy] = useState(() => (copies += 1).toString(36))
  const markup = useMemo(
    () => CARRIES_IDS.has(brand)
      ? PATHS[brand]
        .replace(/id="(brand-[^"]*)"/g, (_, id: string) => `id="${id}-${copy}"`)
        .replace(/url\(#(brand-[^)]*)\)/g, (_, id: string) => `url(#${id}-${copy})`)
      : PATHS[brand],
    [brand, copy],
  )
  return <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox={BOXES[brand]}
    width={size}
    height={size}
    fill="currentColor"
    className={['brand', `brand-${brand}`, className].filter(Boolean).join(' ')}
    focusable="false"
    {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
    {...rest}
    dangerouslySetInnerHTML={{ __html: markup }}
  />
}
BrandMark.displayName = 'BrandMark'

/**
 * GitHub's mark, for the forge rather than for an agent.
 *
 * Not a `Brand`: that union names the makers of agents and models, which is
 * what the sign-in and add pages list, and a forge is none of those. It is
 * drawn by the same wrapper so it sits in a chip beside Lucide's strokes at
 * the same size and in the same colour.
 */
const GITHUB_PATHS = pathsOf(github)
const GITHUB_BOX = /viewBox="([^"]+)"/.exec(github)?.[1] ?? '0 0 24 24'

export const GitHubMark = ({
  size = 16,
  label,
  className,
  ...rest
}: Omit<BrandMarkProps, 'brand'>) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox={GITHUB_BOX}
    width={size}
    height={size}
    fill="currentColor"
    fillRule="evenodd"
    className={['brand', 'brand-github', className].filter(Boolean).join(' ')}
    focusable="false"
    {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
    {...rest}
    dangerouslySetInnerHTML={{ __html: GITHUB_PATHS }}
  />
)
GitHubMark.displayName = 'GitHubMark'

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


/** The sidebar's blue whale, cropped to the visible portrait beside the product name. */
export const HarnessWordmarkIcon = ({ height }: { readonly height: number }) => (
  <svg viewBox="5 10 118 108" width={Math.round(height * 118 / 108)} height={height} className="brand brand-harnessdesk" aria-hidden="true" focusable="false">
    <image href={blueWhale} width="128" height="128" />
  </svg>
)

/** The svg's own viewBox, so the mark is not squashed into a 24-grid. */
const MARK_BOX = /viewBox="([^"]+)"/.exec(harnessdesk)?.[1] ?? '0 0 24 24'

/**
 * HarnessDesk's own mark, drawn on `currentColor` like every other brand here.
 *
 * The crop is the menu-bar one — wider than it is tall — so it is given a
 * width rather than a square, and callers size it the way they size a word.
 */
export const HarnessMark = ({
  size = 16,
  label,
  className,
  ...rest
}: Omit<SVGProps<SVGSVGElement>, 'ref' | 'children' | 'dangerouslySetInnerHTML'> & {
  readonly size?: number
  readonly label?: string
}) => {
  const [, , width, height] = MARK_BOX.split(/\s+/).map(Number)
  const ratio = width && height ? width / height : 1
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={MARK_BOX}
      width={Math.round(size * ratio)}
      height={size}
      fill="currentColor"
      className={['brand', 'brand-harnessdesk', className].filter(Boolean).join(' ')}
      focusable="false"
      {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
      {...rest}
      dangerouslySetInnerHTML={{ __html: pathsOf(harnessdesk) }}
    />
  )
}
HarnessMark.displayName = 'HarnessMark'
