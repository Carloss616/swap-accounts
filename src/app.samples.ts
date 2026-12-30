import type { Account, Agent } from './accounts'
import type { Named } from './identity'
import { installHelp } from './install'
import { NOT_INSTALLED, type AgentLogins, type Login, type Logins, type Usage } from './logins'
import { DEFAULT_MARKS } from './marks'
import type { RecentSession, State } from './protocol'

const HOUR = 3_600_000
const at = Date.UTC(2026, 11, 28, 12)
const soon = Date.now() + 132 * HOUR
const commands = {
  claude: '/Users/ana/.config/swap-accounts/bin/claude',
  codex: '/Users/ana/.config/swap-accounts/bin/codex'
}

const login = (account: Account, email: string, more: Partial<Login> = {}): Login => ({
  account, email, alias: null, organization: null, plan: null, usage: [], at: more.usage ? Date.now() : null,
  noUsage: null, signedOut: false, endsAt: null, sameAs: null, shares: true, id: null, ...more
})
const spent: Usage = { percent: 30, seconds: null, spent: { used: 2400, limit: 8000, currency: 'USD' } }
const span = (percent: number, seconds: number): Usage => ({ percent, seconds, spent: null })
const of = (saved: Login[] | null, more: Partial<Login> = {}): AgentLogins => ({
  installed: true, saved, personal: login('personal', 'ana@home.example', more)
})

const acme = login('1', 'ana@acme.example', { organization: 'Acme Labs', plan: 'Team', usage: [spent] })
const acmeCodex = login('1', 'ana@acme.example', { plan: 'Pro', usage: [span(51, 604_800)] })
const one: Logins = { claude: of([acme]), codex: of([acmeCodex], { plan: 'Plus', usage: [span(11, 604_800)] }) }
const three: Logins = {
  claude: of([
    { ...acme, endsAt: soon },
    login('2', 'ana@globex.example', { alias: 'Freelance', plan: 'Max 20x', usage: [span(62, 5 * 3600), span(34, 604_800)] }),
    login('3', 'ana@initech.example', { organization: 'Initech', plan: 'Pro', signedOut: true })
  ]),
  codex: of([acmeCodex, login('2', 'ana@globex.example', { plan: 'Plus', signedOut: true }), login('3', 'ana@initech.example', { plan: 'Pro', usage: [span(88, 604_800)] })])
}

const both = (account: Account) => ({ claude: account, codex: account })
/** Each saved account by its name; Codex's share Claude's identity. */
const claude = (...names: string[]): Named[] =>
  names.map((name, n) => ({ account: String(n + 1), alias: name, organization: null, letters: null, id: null, twin: null }))
const codex = (...names: string[]) => claude(...names).map((name) => ({ ...name, alias: null, twin: name.account }))
const work: State = {
  workspace: { id: 'w1', folder: 'work / web-app', accounts: both('1') },
  open: [
    { key: 'a', title: '[Work] Fix the login', agent: 'claude', workspaceId: 'w1', terminalId: 't1', account: '1', expected: null }
  ],
  folders: [{ path: '/Users/ana/work/web-app', ...both('1') }, { path: '/Users/ana/work/api', ...both('1') }],
  names: { claude: claude('Acme Labs'), codex: codex('Acme Labs') },
  looks: {},
  marks: DEFAULT_MARKS,
  commands,
  connected: { claude: false },
  hidden: [],
  sharesHistory: true
}
const many: State = {
  ...work,
  names: { claude: claude('Acme Labs', 'Freelance', 'Initech'), codex: codex('Acme Labs', 'Freelance', 'Initech') },
  workspace: { id: 'w1', folder: 'work / web-app', accounts: { claude: '2', codex: '1' } },
  folders: [{ path: '/Users/ana/work/web-app', claude: '2', codex: '1' }]
}
const fresh: State = {
  ...work,
  workspace: { id: 'w1', folder: 'home / notes', accounts: both('personal') },
  open: [],
  folders: [],
  names: { claude: [], codex: [] }
}
const changed: State['open'][number] = {
  key: 'b', title: 'Plan the trip', agent: 'claude', workspaceId: 'w2', terminalId: 't2', account: 'personal', expected: '1'
}
const past = (sessionId: string, title: string, agent: Agent, hours: number, last: Account | null): RecentSession => ({
  sessionId, title, agent, workspaceId: 'w1', updatedAt: at - hours * HOUR, last, heldBy: null, next: '1'
})
const recent = [past('s1', 'Migrate the billing job', 'claude', 1, '1'), past('s2', 'Old experiment', 'codex', 48, null)]

const missing = (agent: Agent): AgentLogins => ({ ...NOT_INSTALLED, help: installHelp(agent, ['brew'], false) })
const LONG = 'a-very-long-folder-name-that-does-not-fit-the-sidebar'

/** What the worker would answer in each case, all invented. */
export const samples = {
  work: { state: work, logins: one },
  threeAccounts: { state: many, logins: three },
  noAccounts: { state: fresh, logins: { claude: of([]), codex: of([]) } },
  notInstalled: { state: fresh, logins: { claude: missing('claude'), codex: missing('codex') } },
  accountGone: { state: work, logins: { claude: of([]), codex: missing('codex') } },
  noAnswer: { state: work, logins: null },
  noWorkspace: { state: { ...work, workspace: null }, logins: one },
  longFolder: { state: { ...work, folders: [{ path: `/Users/ana/work/${LONG}`, claude: '1', codex: 'personal' }] }, logins: one },
  savedDefault: { state: many, logins: { claude: { ...three.claude, personal: { ...three.claude.saved![2]!, account: 'personal', sameAs: '3' } }, codex: three.codex } },
  personalSaved: {
    state: { ...fresh, names: { claude: claude('Home'), codex: [] } },
    logins: { claude: of([login('1', 'ana@home.example', { usage: [span(42, 604_800)] })], { usage: [span(42, 604_800)], sameAs: '1' }), codex: of([]) }
  },
  personalEnds: {
    state: { ...fresh, names: { claude: claude('Home'), codex: [] } },
    logins: { claude: of([login('1', 'ana@home.example')], { usage: [span(42, 604_800)], endsAt: soon, sameAs: '1' }), codex: of([]) }
  },
  defaultIsWork: { state: { ...work, workspace: fresh.workspace }, logins: { ...one, claude: of([acme], { sameAs: '1' }) } },
  warnings: {
    state: { ...work, open: [...work.open, changed] },
    logins: { claude: of([{ ...acme, endsAt: soon }]), codex: of([{ ...acmeCodex, usage: [], at: null, signedOut: true }]) }
  },
  noUsage: {
    state: work,
    logins: { claude: of([{ ...acme, usage: [], at: null, noUsage: 'other' }]), codex: of([{ ...acmeCodex, usage: [], at: null, noUsage: 'expired' }]) }
  },
  oldUsage: { state: work, logins: { ...one, claude: of([{ ...acme, at }]) } },
  connected: { state: { ...work, connected: { claude: true, codex: true } }, logins: one },
  customMark: { state: { ...work, marks: { ...DEFAULT_MARKS, work: { preset: 'custom', custom: 'ACME' } } }, logins: one }
} satisfies Record<string, { state: State; logins: Logins | null }>

export { recent }
