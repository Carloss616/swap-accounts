import { PERSONAL, type Account, type Agent } from './accounts'
import type { InstallHelp } from './install'

const DAY = 86_400_000
/** Usage older than this is shown with its age. */
export const OLD_USAGE = 10 * 60_000

export interface Usage {
  percent: number
  /** The length of the window; null for an amount of money. */
  seconds: number | null
  spent: { used: number; limit: number; currency: string } | null
}

export interface Login {
  account: Account
  alias: string | null
  email: string | null
  organization: string | null
  plan: string | null
  usage: Usage[]
  /** When the provider gave the usage. */
  at: number | null
  /** Why there is no usage now; `expired` is a login its own CLI may renew. */
  noUsage: 'expired' | 'other' | null
  signedOut: boolean
  /** When the login ends; null when nothing tells. */
  endsAt: number | null
  /** The saved account that is the default login too. */
  sameAs: Account | null
  /** Whether its conversations are kept with the default login's now. */
  shares: boolean | null
  /** Stays when the account's number changes; the worker hashes it. */
  id: string | null
}

export interface AgentLogins {
  installed: boolean
  /** How to get the tool, while it is missing. */
  help?: InstallHelp
  /** Only of xswap; null when it did not tell. */
  version?: string | null
  /** The saved accounts, null when the swap tool did not answer. */
  saved: Login[] | null
  personal: Login
}
export type Logins = Record<Agent, AgentLogins>

/** One account of a `--json` reply from cswap or xswap. */
export type Row = Record<string, unknown>

const blank = (account: Account): Login => ({
  account,
  alias: null,
  email: null,
  organization: null,
  plan: null,
  usage: [],
  at: null,
  noUsage: null,
  signedOut: false,
  endsAt: null,
  sameAs: null,
  shares: null,
  id: null
})
export const NOT_INSTALLED: AgentLogins = { installed: false, saved: null, personal: blank(PERSONAL) }
/** For a CLI that is off, with nothing known to be wrong. */
export const NOT_ASKED: AgentLogins = { ...NOT_INSTALLED, installed: true }

const record = (value: unknown): Row => (value && typeof value === 'object' ? (value as Row) : {})
const time = (value: unknown): number | null => (typeof value === 'string' && Date.parse(value)) || null
const word = (value: unknown): string | null => (typeof value === 'string' && value.trim()) || null
const number = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

/** Null without both: an email alone could be guessed from its hash. */
const idOf = (uuid: unknown, who: unknown) => (word(uuid) && word(who) ? `${uuid} ${who}` : null)

/** None when its window has started again since: the new figure is unknown. */
function figure(percent: unknown, resetsAt: unknown, seconds: number | null, now: number, spent: Usage['spent'] = null): Usage[] {
  if (!number(percent) || (time(resetsAt) ?? Infinity) <= now) return []
  return [{ percent: Math.round(percent), seconds, spent }]
}

const dated = (usage: Usage[], fetchedAt: unknown) => {
  const at = time(fetchedAt)
  return at && usage.length ? { usage, at } : { usage: [], at: null }
}

/** cswap's `usageStatus`; an API key has no quota, so nothing is missing. */
function claudeFailure({ usageStatus }: Row): Login['noUsage'] {
  if (usageStatus === 'token_expired') return 'expired'
  return usageStatus === undefined || usageStatus === 'ok' || usageStatus === 'api_key' ? null : 'other'
}

function claudeAccount(row: Row, now: number): Login {
  const { spend, fiveHour, sevenDay } = record(row.usage ?? row.lastGoodUsage)
  const [money, hours, week] = [record(spend), record(fiveHour), record(sevenDay)]
  const { used, limit, currency } = money
  const spent = number(used) && number(limit) ? { used, limit, currency: word(currency) ?? 'USD' } : null
  return {
    ...blank(String(row.number)),
    alias: word(row.alias),
    email: word(row.email),
    organization: row.isOrganization === false ? null : word(row.organizationName),
    plan: word(record(row.plan).label),
    ...dated(
      [
        ...figure(money.pct, money.resetsAt, null, now, spent),
        ...figure(hours.pct, hours.resetsAt, 5 * 3600, now),
        ...figure(week.pct, week.resetsAt, 7 * 86_400, now)
      ],
      row.usage ? row.usageFetchedAt : row.lastGoodFetchedAt
    ),
    noUsage: claudeFailure(row),
    signedOut: ['relogin_required', 'no_credentials'].includes(String(row.usageStatus)),
    endsAt: time(row.loginExpiresAt),
    id: idOf(row.organizationUuid, row.email)
  }
}

/** From `cswap list --json`, and `cswap status --json` for the default login. */
export function claudeLogins(rows: readonly Row[] | null, status: Row | null, now: number): AgentLogins {
  const active = rows?.find((row) => row.active === true)
  const personal = active
    ? { ...claudeAccount(active, now), account: PERSONAL, alias: null, id: null, sameAs: String(active.number) }
    : { ...blank(PERSONAL), email: word(record(status?.active).email), signedOut: status?.active === null }
  return { installed: true, saved: rows && rows.map((row) => claudeAccount(row, now)), personal }
}

function codexAccount(row: Row, used: Row | undefined, now: number): Login {
  const { windows, plan } = record(used?.usage)
  const named = word(row.plan) ?? word(plan)
  return {
    ...blank(String(row.number)),
    alias: word(row.alias),
    email: word(row.email) ?? word(used?.email),
    plan: named && named[0]!.toUpperCase() + named.slice(1),
    ...dated(
      // Other scopes are limits of a single model.
      (Array.isArray(windows) ? windows.map(record) : [])
        .filter((w) => w.scope === 'codex')
        .flatMap((w) => figure(w.usedPercent, w.resetsAt, number(w.windowSeconds) ? w.windowSeconds : null, now)),
      used?.fetchedAt
    ),
    noUsage: !word(used?.error) ? null : /access token expired/.test(String(used?.error)) ? 'expired' : 'other',
    signedOut: ['login_required', 'invalid_credentials'].includes(String(row.loginStatus)),
    shares: typeof row.shareHistory === 'boolean' ? row.shareHistory : null,
    id: idOf(row.accountId, row.userId)
  }
}

/** From `xswap list` and `xswap usage [n]`; the default login has no number. */
export function codexLogins(rows: readonly Row[] | null, used: readonly Row[], now: number): AgentLogins {
  const main = rows?.find((row) => row.isDefault === true)
  const plain = used.find((row) => row.number === null)
  return {
    installed: true,
    saved: rows && rows.map((row) => codexAccount(row, used.find((u) => u.number === row.number), now)),
    personal: {
      ...codexAccount(main ?? {}, plain, now),
      account: PERSONAL,
      alias: null,
      id: null,
      sameAs: main ? String(main.number) : null
    }
  }
}

/** Whole days left of a login that ends within a week, -1 once it has ended. */
export function daysLeft({ endsAt }: Login, now: number): number | null {
  if (endsAt === null || endsAt > now + 7 * DAY) return null
  return endsAt <= now ? -1 : Math.floor((endsAt - now) / DAY)
}
