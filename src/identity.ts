import { AGENTS, FIRST, PERSONAL, type Account, type Agent } from './accounts'
import type { Login, Logins } from './logins'
import type { textFor } from './text'

/** On the badge's dark tile, in the order accounts get them. */
export const COLORS = {
  blue: '#6fb1ff',
  orange: '#ffb055',
  green: '#6fdd8b',
  pink: '#ff8fa3',
  violet: '#c4a1ff',
  teal: '#7fe0dc',
  yellow: '#f2de6b',
  red: '#ff7a66',
  lime: '#b9e35f',
  magenta: '#f39bea'
} as const
export type Color = keyof typeof COLORS

/** The emoji stands for the icon where Orca only takes text. */
export const ICONS = { home: '🏠', work: '💼', star: '⭐', heart: '❤️', bolt: '⚡', book: '📘' } as const
export type Icon = keyof typeof ICONS

/** How an account is shown; with an icon, the letters are only kept. */
export type Look = {
  name: string
  letters: string
  icon: Icon | null
  color: Color
}
/** What was chosen for an account; `apart` stops sharing Claude's. */
export type Choice = Partial<Look> & { apart?: boolean }
export type Looks = Record<string, Choice>

/** What is kept of a saved account to show it before its swap tool answers. */
export type Named = {
  account: Account
  alias: string | null
  organization: string | null
  letters: string | null
  /** A hash that follows the account when its number changes. */
  id: string | null
  /** The Claude account with the same email. */
  twin: Account | null
}
export type Names = Record<Agent, Named[]>

const segmenter = new Intl.Segmenter()
/** The first `count` letters as a person counts them. */
export const clip = (text: string, count: number) =>
  Array.from(segmenter.segment(text.trim()), ({ segment }) => segment).slice(0, count).join('')

/** Two initials, or the first two letters of a single word. */
export function lettersOf(name: string): string {
  const words = name.replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2').match(/[\p{L}\p{M}\p{N}]+/gu) ?? [name]
  const [first = '', second] = words
  return clip((second ? clip(first, 1) + clip(second, 1) : clip(first, 2)).toUpperCase(), 2)
}

const PUBLIC_MAIL = /^(gmail|googlemail|outlook|hotmail|live|icloud|me|yahoo|proton|protonmail)\./i
/** Work addresses of one person differ in the company, not in the name. */
function emailWord(email: string): string {
  const [user = '', domain = ''] = email.split('@')
  return PUBLIC_MAIL.test(domain) ? user : domain.split('.')[0]!
}

/** cswap calls a person's own organization by their email. */
const withoutEmail = (text: string | null) => (text?.includes('@') ? null : text)

export function namesFrom({ claude, codex }: Logins, was: Names): Names {
  const named = (login: Login): Named => {
    const { account, email, id } = login
    const [alias, organization] = [withoutEmail(login.alias), withoutEmail(login.organization)]
    const letters = lettersOf(alias ?? organization ?? (email ? emailWord(email) : account))
    return { account, alias, organization, letters, id, twin: null }
  }
  const free = [...(claude.saved ?? [])]
  const twin = ({ account, email, id }: Login): Account | null => {
    // By number only without an id: xswap can give a number to another account.
    if (!claude.saved) return was.codex.find((name) => (id && name.id ? name.id === id : name.account === account))?.twin ?? null
    const at = free.findIndex((login) => !!email && login.email?.toLowerCase() === email.toLowerCase())
    return at < 0 ? null : free.splice(at, 1)[0]!.account
  }
  return {
    claude: claude.saved?.map(named) ?? was.claude,
    codex: codex.saved?.map((login) => ({ ...named(login), twin: twin(login) })) ?? was.codex
  }
}

const namedOf = (agent: Agent, account: Account, names: Names) => names[agent].find((name) => name.account === account)

/** Where an account's own choice is kept. */
export const ownKey = (agent: Agent, account: Account, names: Names) =>
  `${agent}:${namedOf(agent, account, names)?.id ?? account}`

/** The Claude account that shares its identity with this Codex one. */
const twinOf = (agent: Agent, account: Account, names: Names): Account | null =>
  agent === 'claude' ? null : account === PERSONAL ? PERSONAL : (namedOf(agent, account, names)?.twin ?? null)

/** The accounts, one per CLI, that share this one's identity or could. */
export function pairOf(agent: Agent, account: Account, names: Names): Partial<Record<Agent, Account>> {
  if (account === PERSONAL) return { claude: PERSONAL, codex: PERSONAL }
  if (agent === 'claude') {
    const codex = names.codex.find((name) => name.twin === account)?.account
    return codex ? { claude: account, codex } : { claude: account }
  }
  const claude = twinOf(agent, account, names)
  return claude ? { claude, codex: account } : { codex: account }
}

/** The key of the identity in use: its own, or the one it shares. */
export function lookKey(agent: Agent, account: Account, names: Names, looks: Looks): string {
  const own = ownKey(agent, account, names)
  const twin = twinOf(agent, account, names)
  return twin && !looks[own]?.apart ? ownKey('claude', twin, names) : own
}

export function lookOf(text: ReturnType<typeof textFor>, agent: Agent, account: Account, names: Names, looks: Looks): Look {
  const key = lookKey(agent, account, names, looks)
  const chosen = looks[key] ?? {}
  if (account === PERSONAL) {
    const name = chosen.name ?? text.personal
    return { name, letters: chosen.letters ?? lettersOf(name), icon: chosen.icon === undefined ? 'home' : chosen.icon, color: chosen.color ?? 'green' }
  }
  const own = namedOf(agent, account, names)
  const twin = key === ownKey(agent, account, names) ? null : namedOf('claude', own?.twin ?? '', names)
  const known = [twin, own].filter((name) => !!name)
  const alone = names[agent].length < 2 && account === (names[agent][0]?.account ?? FIRST)
  const given = known.find((name) => name.alias)?.alias ?? known.find((name) => name.organization)?.organization
  const name = chosen.name ?? given ?? (alone ? text.work : text.account(account))
  const letters = given || chosen.name ? lettersOf(name) : (known.find((name) => name.letters)?.letters ?? lettersOf(name))
  return { name, letters: chosen.letters ?? letters, icon: chosen.icon ?? null, color: chosen.color ?? colorAt(Number(account) - 1) }
}

/** Green is left for the default login. */
const FREE_COLORS = (Object.keys(COLORS) as Color[]).filter((color) => color !== 'green')
const colorAt = (n: number) => FREE_COLORS[Math.max(n, 0) % FREE_COLORS.length]!

/** Gives each new account the colour the fewest others have, for good. */
export function withColors(names: Names, looks: Looks): Looks {
  const keys = new Set(AGENTS.flatMap((agent) => names[agent].map(({ account }) => lookKey(agent, account, names, looks))))
  const next = { ...looks }
  for (const key of keys) {
    if (next[key]?.color) continue
    const uses = (color: Color) => [...keys].filter((other) => next[other]?.color === color).length
    const color = FREE_COLORS.reduce((best, other) => (uses(other) < uses(best) ? other : best))
    next[key] = { ...next[key], color }
  }
  return next
}

/** Applies what was edited; an empty name or letters goes back to its own. */
export function choose(agent: Agent, account: Account, change: Choice, names: Names, looks: Looks): Looks {
  const { apart, ...edit } = change
  const own = ownKey(agent, account, names)
  const next = { ...looks }
  if (apart === true) next[own] = { ...looks[lookKey(agent, account, names, looks)], apart }
  if (apart === false) delete next[own]
  const key = lookKey(agent, account, names, next)
  const chosen = { ...next[key], ...edit }
  if (edit.name !== undefined) chosen.name = clip(edit.name, 40)
  if (edit.letters !== undefined) chosen.letters = clip(edit.letters, 2)
  if (!chosen.name) delete chosen.name
  if (!chosen.letters) delete chosen.letters
  next[key] = chosen
  return next
}

/** The badge as text, for titles and the status bar. */
export const badgeText = ({ icon, letters }: Look) => (icon ? ICONS[icon] : letters)

/** The saved account that the default login repeats is shown only once. */
export function accountsOf(saved: readonly Account[], sameAs: Account | null, here: Account): Account[] {
  const twice = here === PERSONAL ? sameAs : sameAs && PERSONAL
  return [...new Set([here, ...saved, PERSONAL])].filter((account) => account !== twice)
}
