import { ICONS, badgeText, type Look } from './identity'

export const PRESETS = ['letters', 'bracket', 'word', 'emoji', 'emojiWord', 'custom', 'none'] as const
type Preset = (typeof PRESETS)[number]
export type Style = { preset: Preset; custom: string }
export type Who = 'work' | 'personal'
export type Marks = Record<Who, Style>

const withDefaults = (preset: Preset): Marks => ({ work: { preset, custom: '' }, personal: { preset: 'none', custom: '' } })
export const DEFAULT_MARKS = withDefaults('letters')
/** The default of 0.1.0, for who already had it. */
export const FIRST_MARKS = withDefaults('bracket')

const EMOJI = { work: ICONS.work, personal: ICONS.home }

export function markTitle(style: Style, who: Who, look: Look, title: string): string {
  const word = look.name
  const prefix = {
    letters: look.icon ? badgeText(look) : `[${look.letters}]`,
    bracket: `[${word}]`,
    word: `${word} ·`,
    emoji: EMOJI[who],
    emojiWord: `${EMOJI[who]} ${word} ·`,
    custom: style.custom.trim(),
    none: ''
  }[style.preset]
  return prefix ? `${prefix} ${title}` : title
}

/** What the plugin did to a tab's title, and the account it last ran on. */
export type Applied = { account?: string } & (
  | { applied: string; base: string; source: string | null }
  /** `restoring`: cleared to look under it, and must be put back. */
  | { owner: string; restoring?: boolean }
)

type Step =
  | { do: 'nothing' }
  /** Look whether the name is Orca's or the owner's. */
  | { do: 'inspect' }
  | { do: 'restore'; title: string }
  | { do: 'rename'; title: string; base: string }
  | { do: 'clear'; base: string }

/** `mark` can leave a title as it is; `source` is the conversation's title. */
export function nextStep(
  past: Applied | undefined,
  title: string,
  source: string | null,
  mark: (title: string) => string
): Step {
  if (past && 'owner' in past) {
    if (past.restoring && title !== past.owner) return { do: 'restore', title: past.owner }
    if (title === past.owner) return { do: 'nothing' }
  }
  if (!past || 'owner' in past || past.applied !== title) {
    return mark(title) === title ? { do: 'nothing' } : { do: 'inspect' }
  }
  // Orca gives a chat's name back as its title, late: it can have an older mark.
  const isNew = source && source !== past.source && !source.endsWith(` ${past.base}`)
  const base = isNew ? source : past.base
  const wanted = mark(base)
  if (wanted === title) return { do: 'nothing' }
  return wanted === base ? { do: 'clear', base } : { do: 'rename', title: wanted, base }
}
