import { assert, test } from 'orca/testing'
import { claudeLogins, codexLogins, daysLeft, type Row } from './logins'

const DAY = 86_400_000
const now = Date.UTC(2026, 11, 28, 12)
const iso = (days: number) => new Date(now + days * DAY).toISOString()
const usageFetchedAt = iso(0)
const claude = (row: Row) => claudeLogins([{ number: 1, ...row }], null, now).saved![0]!

test('Claude: every window that is still running, and the amount when there is one', () => {
  const { usage, at } = claude({
    usageFetchedAt,
    usage: {
      spend: { pct: 29.6, used: 2400, limit: 8000, currency: 'USD' },
      fiveHour: { pct: 90, resetsAt: iso(-0.1) },
      sevenDay: { pct: 55, resetsAt: iso(3) }
    }
  })
  assert.deepEqual(usage, [
    { percent: 30, seconds: null, spent: { used: 2400, limit: 8000, currency: 'USD' } },
    { percent: 55, seconds: 604_800, spent: null }
  ])
  assert.equal(at, now)
})

test('no figure means no usage, never a zero', () => {
  const none = (row: Row) => assert.deepEqual([claude(row).usage, claude(row).at], [[], null])
  none({ usageStatus: 'unavailable', usage: null })
  none({ usage: { fiveHour: { pct: null } }, usageFetchedAt })
  none({ usage: { spend: { pct: 5 } } })
  const old = claude({ usage: null, lastGoodUsage: { spend: { pct: 5 } }, lastGoodFetchedAt: iso(-2) })
  assert.deepEqual([old.usage[0]?.percent, old.at], [5, now - 2 * DAY])
  const codex = codexLogins([{ number: 1 }], [{ number: 1, usage: null, error: 'timeout' }], now)
  assert.deepEqual([codex.saved![0]!.usage, codex.personal.usage], [[], []])
})

test('Claude: who each account is, and the default login only when a CLI says it', () => {
  const rows = [
    { number: 1, email: 'ana@acme.example', organizationName: 'Acme', isOrganization: true, plan: { label: 'Team' }, active: false },
    { number: 2, alias: 'client', email: 'ana@home.example', organizationName: "ana's", isOrganization: false, active: true }
  ]
  const { saved, personal } = claudeLogins(rows, null, now)
  assert.deepEqual([saved![0]!.organization, saved![0]!.plan, saved![0]!.sameAs], ['Acme', 'Team', null])
  assert.deepEqual([saved![1]!.alias, saved![1]!.organization], ['client', null])
  assert.deepEqual([personal.account, personal.email, personal.sameAs, personal.alias], ['personal', 'ana@home.example', '2', null])

  const other = claudeLogins([rows[0]!], { active: { email: 'me@home.example', managed: false } }, now).personal
  assert.deepEqual([other.email, other.sameAs, other.signedOut], ['me@home.example', null, false])
  assert.equal(claudeLogins([], { active: null }, now).personal.signedOut, true)
  const silent = claudeLogins(null, null, now)
  assert.deepEqual([silent.saved, silent.personal.email, silent.personal.signedOut], [null, null, false])
})

test('Codex: joins each account with its own usage and never with the default one', () => {
  const windows = [{ scope: 'one-model', usedPercent: 100 }, { scope: 'codex', usedPercent: 51, windowSeconds: 604_800 }]
  const rows = [
    { number: 1, email: 'ana@acme.example', plan: 'pro', isDefault: false },
    { number: 2, email: 'b@acme.example', loginStatus: 'login_required', isDefault: true }
  ]
  const { saved, personal } = codexLogins(rows, [{ number: 1, fetchedAt: iso(0), usage: { windows } }], now)
  assert.deepEqual(saved![0]!.usage, [{ percent: 51, seconds: 604_800, spent: null }])
  assert.deepEqual([saved![0]!.plan, saved![0]!.signedOut], ['Pro', false])
  assert.deepEqual([saved![1]!.usage, saved![1]!.signedOut], [[], true])
  assert.deepEqual([personal.usage, personal.sameAs], [[], '2'])

  const plain = codexLogins([], [{ number: null, email: 'me@home.example', fetchedAt: iso(0), usage: { plan: 'plus', windows } }], now).personal
  assert.deepEqual([plain.email, plain.plan, plain.usage[0]?.percent, plain.sameAs], ['me@home.example', 'Plus', 51, null])
})

test('says why there is no usage, and only what is known', () => {
  const codex = (error: string | null) => codexLogins([{ number: 1, loginStatus: 'present' }], [{ number: 1, usage: null, error }], now).saved![0]!
  const expired = codex('Codex access token expired or was rejected; run Codex for this account to refresh its login')
  assert.deepEqual([expired.noUsage, expired.signedOut], ['expired', false])
  assert.deepEqual([codex('HTTP 429').noUsage, codex(null).noUsage], ['other', null])
  const reasons = ['ok', 'api_key', undefined, 'token_expired', 'unavailable', 'keychain_unavailable', 'foreign_credential']
  assert.deepEqual(reasons.map((usageStatus) => claude({ usageStatus }).noUsage), [null, null, null, 'expired', 'other', 'other', 'other'])
})

test('counts the days of a login that ends within a week', () => {
  const left = (loginExpiresAt?: string) => daysLeft(claude({ loginExpiresAt }), now)
  assert.deepEqual([left(), left(iso(7.1)), left(iso(6.5)), left(iso(0.2)), left(iso(-1))], [null, null, 6, 0, -1])
  assert.equal(claude({ usageStatus: 'relogin_required' }).signedOut, true)
})

test('Codex: whether each account shares its conversations, and never a guess', () => {
  const { saved } = codexLogins([{ number: 1, shareHistory: true }, { number: 2, shareHistory: false }, { number: 3 }], [], now)
  assert.deepEqual(saved!.map((login) => login.shares), [true, false, null])
})
