import blueAppIcon from '../../../../assets/brand/faces/128/whales/blue.png'
import blackAppIcon from '../../../../assets/brand/faces/128/whales/black.png'
import whiteAppIcon from '../../../../assets/brand/faces/128/whales/white.png'

/**
 * Shipped app artwork, in picker order. IDs are persisted across versions.
 * The desktop Dock allowlist has a parity test against this catalogue.
 */
const MARKS = [
  { id: 'mark-paper', label: 'Paper', about: 'The mark in black, on white' },
  { id: 'mark-ink', label: 'Ink', about: 'The mark in white, on near-black' },
  { id: 'mark-steel', label: 'Steel', about: 'The mark in silver, on near-black' },
  { id: 'mark-blueprint', label: 'Blueprint', about: 'The mark in white, on Blueprint’s blue' },
  { id: 'mark-blueline', label: 'Blueline', about: 'The mark in Blueprint’s blue, on white' },
  { id: 'mark-plain', label: 'Plain', about: 'The mark on its own, with no plate at all' },
] as const

/** The house character in its colours and costumes. */
const WHALES = [
  { id: 'blue', label: 'Blue', about: 'The blue whale' },
  { id: 'black', label: 'Black', about: 'The black whale' },
  { id: 'white', label: 'White', about: 'The white whale' },
  { id: 'violet', label: 'Violet', about: 'The violet whale' },
  { id: 'reviewer', label: 'Reviewer', about: 'A blue whale with glasses and a checkmark' },
  { id: 'guardian', label: 'Guardian', about: 'A green whale carrying a shield' },
  { id: 'builder', label: 'Builder', about: 'A hard hat and a wrench' },
  { id: 'scout', label: 'Scout', about: 'A blue whale with a magnifying glass' },
  { id: 'lead', label: 'Lead', about: 'A purple whale wearing a crown' },
  { id: 'astronaut', label: 'Astronaut', about: 'Helmet, visor, orbit badge' },
  { id: 'ninja', label: 'Ninja', about: 'A dark whale with a red headband' },
  { id: 'sprout', label: 'Sprout', about: 'A green whale with sprouting leaves' },
  { id: 'party', label: 'Party', about: 'A party hat with confetti' },
  { id: 'wizard', label: 'Wizard', about: 'A purple whale with a starred hat' },
  { id: 'samurai', label: 'Samurai', about: 'A whale in a red and gold helmet' },
  { id: 'winter', label: 'Winter', about: 'A blue knit beanie and scarf' },
  { id: 'dj', label: 'DJ', about: 'Pink headphones and a music note' },
  { id: 'chef', label: 'Chef', about: 'A white toque and red neckerchief' },
  { id: 'scientist', label: 'Scientist', about: 'A teal whale in laboratory goggles' },
  { id: 'pilot', label: 'Pilot', about: 'A flight cap, goggles and red scarf' },
  { id: 'shinobi', label: 'Shinobi', about: 'A dark whale with a purple headband' },
  { id: 'cowboy', label: 'Cowboy', about: 'A star on a brown cowboy hat' },
  { id: 'alien', label: 'Alien', about: 'A bright green whale with antennae' },
  { id: 'knight', label: 'Knight', about: 'Visored helm and a blue shield' },
  { id: 'beach', label: 'Beach', about: 'A whale wearing a hibiscus and sunglasses' },
] as const

const COMPANIONS = [
  { id: 'code-reviewer', label: 'Code reviewer', about: 'The code review owl' },
  { id: 'release-checker', label: 'Release checker', about: 'The release check bird' },
  { id: 'implementer', label: 'Implementer', about: 'The implementation beaver' },
  { id: 'security-reviewer', label: 'Security reviewer', about: 'The security review tortoise' },
  { id: 'red-panda', label: 'Red panda', about: 'A red panda' },
  { id: 'hedgehog', label: 'Hedgehog', about: 'A hedgehog' },
  { id: 'rabbit', label: 'Rabbit', about: 'A rabbit' },
  { id: 'corgi', label: 'Corgi', about: 'A corgi' },
  { id: 'badger', label: 'Badger', about: 'A badger' },
  { id: 'koala', label: 'Koala', about: 'A koala' },
  { id: 'fox', label: 'Fox', about: 'A fox' },
  { id: 'capybara', label: 'Capybara', about: 'A capybara' },
  { id: 'frog', label: 'Frog', about: 'A frog' },
  { id: 'octopus', label: 'Octopus', about: 'An octopus' },
  { id: 'manta-ray', label: 'Manta ray', about: 'A manta ray' },
  { id: 'anglerfish', label: 'Anglerfish', about: 'An anglerfish' },
  { id: 'seal', label: 'Seal', about: 'A seal' },
  { id: 'boxfish', label: 'Boxfish', about: 'A boxfish' },
  { id: 'axolotl', label: 'Axolotl', about: 'An axolotl' },
  { id: 'penguin', label: 'Penguin', about: 'A penguin' },
  { id: 'narwhal', label: 'Narwhal', about: 'A narwhal' },
  { id: 'hermit-crab', label: 'Hermit crab', about: 'A hermit crab' },
  { id: 'desk-lamp', label: 'Desk lamp', about: 'An adjustable desk lamp' },
  { id: 'keycap', label: 'Keycap', about: 'A keycap' },
  { id: 'radio', label: 'Radio', about: 'A tabletop radio' },
  { id: 'camera', label: 'Camera', about: 'An instant camera' },
  { id: 'spool', label: 'Spool', about: 'A spool of lilac thread' },
  { id: 'espresso', label: 'Espresso', about: 'A smiling cup and saucer' },
  { id: 'clock', label: 'Clock', about: 'An alarm clock' },
  { id: 'sharpener', label: 'Sharpener', about: 'A pencil sharpener' },
  { id: 'toolbox', label: 'Toolbox', about: 'A toolbox' },
  { id: 'mushroom', label: 'Mushroom', about: 'A mushroom' },
  { id: 'cactus', label: 'Cactus', about: 'A cactus' },
  { id: 'acorn', label: 'Acorn', about: 'An acorn' },
  { id: 'pea', label: 'Pea', about: 'A pea pod' },
  { id: 'sunflower', label: 'Sunflower', about: 'A sunflower' },
  { id: 'snowdrop', label: 'Snowdrop', about: 'A snowdrop' },
  { id: 'saturn', label: 'Saturn', about: 'A ringed planet' },
  { id: 'moon', label: 'Moon', about: 'A crescent moon' },
  { id: 'raincloud', label: 'Rain cloud', about: 'A rain cloud' },
] as const

export const AVATARS = [...MARKS, ...WHALES, ...COMPANIONS] as const

export type AvatarId = (typeof AVATARS)[number]['id']

/** 128px artwork covers the picker and the smaller identity tiles. */
const MARK_FILES = import.meta.glob<string>('../../../../assets/brand/faces/128/*.png', {
  eager: true,
  query: '?url',
  import: 'default',
})

const FILES = import.meta.glob<string>(
  '../../../../assets/avatars/128/*.png',
  { eager: true, query: '?url', import: 'default' },
)

const MARK_FOLDER = '../../../../assets/brand/faces/128/'

const FOLDER = '../../../../assets/avatars/128/'

const IDS: ReadonlySet<string> = new Set(AVATARS.map((entry) => entry.id))

const MARK_IDS: ReadonlySet<string> = new Set(MARKS.map((entry) => entry.id))

/** Whether a stored value names a face this build ships. */
export const isAvatarId = (value: unknown): value is AvatarId =>
  typeof value === 'string' && IDS.has(value)

/** Colourways with the inset Dock plate; Plain and the portraits have none. */
export const hasAvatarPlate = (id: unknown): boolean =>
  isAvatarId(id) && MARK_IDS.has(id) && id !== 'mark-plain'

/**
 * The face's picture, for whatever the profile stores. Null for anything this
 * build does not ship — a later build's face, a picture it keeps, an id the
 * folder has lost — and a caller answers null with the house mark, never a
 * broken image.
 */
export const avatarSrc = (id: unknown): string | null => {
  if (!isAvatarId(id)) return null
  return (MARK_IDS.has(id) ? MARK_FILES[`${MARK_FOLDER}${id}.png`] : FILES[`${FOLDER}${id}.png`]) ?? null
}

/** The Dock and Appearance use plated mascots. A portrait elsewhere stays transparent. */
const whaleIcons = new Map<unknown, string>([['blue', blueAppIcon], ['black', blackAppIcon], ['white', whiteAppIcon]])

export const appIconSrc = (id: unknown): string | null =>
  whaleIcons.get(id) ?? avatarSrc(id)

export const hasAppIconPlate = (id: unknown): boolean =>
  whaleIcons.has(id) || hasAvatarPlate(id)

/** The names in one folder, as the glob kept them. */
const named = (files: Readonly<Record<string, string>>, folder: string): readonly string[] =>
  Object.keys(files).map((file) => file.slice(folder.length, -'.png'.length))

/** Files Vite included, compared to the catalogue in avatars.test.ts. */
export const SHIPPED_FACES: readonly string[] = [...named(MARK_FILES, MARK_FOLDER), ...named(FILES, FOLDER)].sort()

/** The catalogue entry, for the words that go with a face. */
export const avatarOf = (id: AvatarId): (typeof AVATARS)[number] | undefined =>
  AVATARS.find((entry) => entry.id === id)
