import { AGENTS, FIRST, PERSONAL, SWAP, type Account, type Agent, type Folder } from './accounts'
import { h, type Child } from './dom'
import {
  accountsOf,
  badgeText,
  choose,
  clip,
  COLORS,
  ICONS,
  lookKey,
  lookOf,
  ownKey,
  pairOf,
  type Choice,
  type Color,
  type Icon,
  type Look
} from './identity'
import { CSWAP_SAVE, XSWAP_SEPARATES, XSWAP_UPGRADE } from './install'
import { daysLeft, OLD_USAGE, type Login, type Logins, type Usage } from './logins'
import { markTitle, PRESETS, type Marks, type Style, type Who } from './marks'
import type { Conversations, Copied, LeftFolder, OpenSession, RecentSession, State } from './protocol'
import { textFor } from './text'

const NAMES = { claude: 'Claude', codex: 'Codex' } as const
const MINUTE = 60_000
/** How often to look for the account being added in a terminal. */
const LOOK_MS = 5000

type View =
  | { page: 'main' | 'resume' | 'add' | 'settings' | 'folders' | 'addFolder' }
  | { page: 'account'; agent: Agent; account: Account }
  | { page: 'folder'; path: string }
  | { page: 'mark'; who: Who }
  | { page: 'chats' | 'conversations'; agent: Agent }

const fresh = () => ({
  state: null as State | null,
  workspaceId: null as string | null,
  view: { page: 'main' } as View,
  logins: null as { askedAt: number; of: Logins } | null,
  recent: null as RecentSession[] | null,
  conversations: null as Conversations | null,
  failure: null as string | null,
  busy: false,
  /** The command that was just copied. */
  copied: null as string | null,
  newFolder: '',
  /** Name and letters while they are typed. */
  typed: {} as Pick<Choice, 'name' | 'letters'>,
  /** Own mark text while it is typed; each save renames every open session. */
  marks: {} as Partial<Record<Who, string>>,
  /** The folder whose two accounts are being chosen apart. */
  split: null as string | null,
  /** The accounts there were when a terminal opened to add one. */
  adding: null as Set<string> | null
})
let ui = fresh()
let redraw: (focus?: string[]) => void = () => {}

const text = () => textFor(orca.locale)
const lookAt = (agent: Agent, account: Account): Look => lookOf(text(), agent, account, ui.state!.names, ui.state!.looks)
const nameOf = (agent: Agent, account: Account | null) => (account ? lookAt(agent, account).name : text().unknown)

async function load(refresh: boolean): Promise<void> {
  const id = ui.workspaceId
  const now = await orca.plugin.request('state', { locale: orca.locale, workspaceId: id, refresh }, { timeoutMs: 60_000 })
  if (id === ui.workspaceId) ui.state = now
  redraw()
}

async function loadLogins(): Promise<void> {
  ui.logins = { askedAt: Date.now(), of: await orca.plugin.request('logins', null, { timeoutMs: 60_000 }) }
  await load(false)
  const known = savedKeys()
  const added = ui.adding && [...known].find((key) => !ui.adding!.has(key))
  if (!added || ui.view.page !== 'add') return
  const [agent, account] = added.split(' ') as [Agent, Account]
  show({ page: 'account', agent, account })
}
const savedKeys = () => new Set(AGENTS.flatMap((agent) => (ui.logins?.of[agent].saved ?? []).map((login) => `${agent} ${login.account}`)))

async function loadRecent(): Promise<void> {
  const id = ui.workspaceId
  const list = id ? await orca.plugin.request('recent', { workspaceId: id }) : []
  if (id === ui.workspaceId) ui.recent = list
}

/** The logins tell which accounts share now, and only Claude has more to tell. */
async function loadConversations(): Promise<void> {
  const { view } = ui
  const more = async () => {
    if (view.page !== 'conversations' || view.agent !== 'claude') return
    ui.conversations = await orca.plugin.request('conversations', null, { timeoutMs: 60_000 })
  }
  await Promise.all([more(), loadLogins()])
  redraw()
}

const viewId = (view: View) => `to-${Object.values(view).join('-')}`

/** Focus goes to the way back, or to the row that led to the closed view. */
function show(next: View): void {
  const from = viewId(ui.view)
  Object.assign(ui, { view: next, failure: null, typed: {}, split: null, adding: null, copied: null })
  redraw([from, 'back'])
}

function fail(error: unknown): void {
  ui.failure = error instanceof Error ? error.message : String(error)
  redraw()
}

async function act(action: () => Promise<unknown>): Promise<void> {
  if (ui.busy) return
  Object.assign(ui, { busy: true, failure: null })
  redraw()
  try {
    await action()
  } catch (error) {
    fail(error)
  } finally {
    ui.busy = false
    redraw()
  }
}

/** For edits already on screen: they are kept one after another. */
const send = (request: Promise<unknown>) => void request.catch(fail)

/** Orca leaves out the id for a project that is not a Git repository, but only
 * to panels: the worker still gets it. */
const idOf = async (context: { workspaceId?: string } | null) =>
  context && (context.workspaceId ?? (await orca.plugin.request('focused', null)))

/** `paint` draws again and moves the focus; returns how to stop. */
export function connect(paint: typeof redraw): () => void {
  ui = fresh()
  redraw = paint
  const updateLogins = () => {
    const recently = ui.logins && Date.now() - ui.logins.askedAt < 5 * MINUTE
    // The cards say what they can without it.
    if (!recently && document.visibilityState === 'visible') void loadLogins().catch(() => null)
  }
  const update = () => void load(false).then(updateLogins, fail)
  const timers = [
    setInterval(() => {
      updateLogins()
      redraw()
    }, MINUTE),
    setInterval(() => {
      if (ui.adding && document.visibilityState === 'visible') void loadLogins().catch(() => null)
    }, LOOK_MS)
  ]
  document.addEventListener('visibilitychange', updateLogins)
  orca.on('theme', () => redraw())
  orca.plugin.on('changed', () => {
    update()
    if (ui.view.page === 'conversations') void loadConversations().catch(() => null)
  })
  let told = 0
  const follow = async (context: { workspaceId?: string } | null) => {
    const mine = ++told
    const id = await idOf(context)
    if (mine !== told || id === ui.workspaceId) return
    Object.assign(ui, { workspaceId: id, recent: null })
    if (ui.view.page === 'resume') void act(loadRecent)
    update()
  }
  orca.on('workspace.changed', ({ context }) => void follow(context).catch(fail))
  redraw()
  void orca.host
    .call('workspace.readContext')
    .then(idOf)
    .then((id) => {
      // The event is newer: an answer that comes after it would undo it.
      if (!told) ui.workspaceId = id
    })
    .then(update, fail)
  return () => timers.forEach(clearInterval)
}

const refresh = () =>
  act(async () => {
    const id = await idOf(await orca.host.call('workspace.readContext'))
    if (id && id !== ui.workspaceId) Object.assign(ui, { workspaceId: id, recent: null })
    await load(true)
    await loadLogins()
  })

const open = (agent: Agent, account: Account, workspaceId: string, sessionId?: string) =>
  act(() => orca.plugin.request('open', { agent, account, workspaceId, ...(sessionId ? { sessionId } : {}) }))

const PATHS = {
  home: 'M4 11 12 4l8 7M6 10v10h12V10M10 20v-6h4v6',
  work: 'M3 8h18v12H3zM8 8V5h8v3M3 13h18',
  star: 'M12 3l2.7 5.8 6.3.7-4.7 4.3 1.3 6.2-5.6-3.1L6.4 20l1.3-6.2L3 9.5l6.3-.7z',
  heart: 'M12 20S4 15 4 9.3A4.3 4.3 0 0 1 12 7a4.3 4.3 0 0 1 8 2.3C20 15 12 20 12 20z',
  bolt: 'M13 3 5 14h6l-1 7 8-11h-6z',
  book: 'M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3zM5 17a3 3 0 0 1 3-3h11',
  plus: 'M12 5v14M5 12h14',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  check: 'M5 12.5 10 17 19 7',
  ready: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M8 12.3l2.8 2.7 5.2-5.7',
  unready: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 7.5v5.5M12 16.4v.1',
  unchecked: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M9.6 9.6a2.4 2.4 0 1 1 3.4 2.2c-.7.3-1 .8-1 1.6M12 16.4v.1',
  warn: 'M12 9v4M12 17v.1M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z',
  talk: 'M21 12a8 8 0 0 1-11.5 7.2L4 21l1.8-5.2A8 8 0 1 1 21 12z',
  again: 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5',
  refresh: 'M20 11a8 8 0 1 0-2.3 6.6M20 4v7h-7',
  folder: 'M3 6h6l2 2h10v11H3z',
  settings:
    'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6M12 5.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13M12 5.5V2.5M12 21.5v-3M5.5 12h-3M21.5 12h-3M7.4 7.4 5.3 5.3M18.7 18.7l-2.1-2.1M16.6 7.4l2.1-2.1M5.3 18.7l2.1-2.1'
}
const icon = (name: keyof typeof PATHS) => h('svg', { viewBox: '0 0 24 24', 'aria-hidden': true }, h('path', { d: PATHS[name] }))

const asset = (name: string) => new URL(`../assets/${name}.png`, import.meta.url).href
/** Codex's mark is one colour, so each background has its own file. */
const logo = (agent: Agent, dark: boolean) =>
  h('img', { class: 'logo', src: asset(agent === 'codex' ? `codex-${dark ? 'dark' : 'light'}` : agent), alt: '' })
const plainLogo = (agent: Agent) => logo(agent, document.documentElement.classList.contains('dark'))

/** Its name is always next to it, so a screen reader skips it. */
const tile = (agent: Agent, look: Look, size: 's' | 'm' | 'l' | 'xl') =>
  h(
    'span',
    { class: `tile ${size}`, style: `--tint: ${COLORS[look.color]}`, 'aria-hidden': true },
    logo(agent, true),
    look.icon ? icon(look.icon) : h('b', { dir: 'auto' }, look.letters)
  )

interface ButtonProps {
  id?: string
  key?: string
  kind?: 'solid' | 'outline' | 'icon' | 'danger' | 'small' | 'link'
  label?: string
  title?: string
  role?: string
  off?: boolean
}
/** Stays focusable while it is off, or a press would lose the focus. */
const button = ({ kind = 'outline', label, off = false, ...props }: ButtonProps, press: () => unknown, ...children: Child[]) =>
  h('button', { type: 'button', class: kind, 'aria-label': label, 'aria-disabled': off, onclick: () => !off && void press(), ...props }, ...children)

const muted = (...children: Child[]) => h('p', { class: 'muted' }, ...children)

interface RowProps {
  key: string
  lead?: Child
  label: string
  value?: Child | Child[]
  to?: View
}
function row({ key, lead, label, value, to }: RowProps): Child {
  const inside = [
    lead ?? '',
    h('span', { class: 'grow cut' }, label),
    value ? h('span', { class: 'value' }, ...[value].flat()) : '',
    to ? h('span', { class: 'muted', 'aria-hidden': true }, '›') : ''
  ]
  return h('li', { key }, to ? h('button', { type: 'button', class: 'row', id: viewId(to), onclick: () => show(to) }, ...inside) : h('div', { class: 'row' }, ...inside))
}
/** Rows with a line between them, which is no part of a row or its hover. */
const list = (tag: 'ul' | 'div', props: { key?: string; role?: string; 'aria-label'?: string }, ...rows: Child[]) =>
  h(
    tag,
    { class: 'block', ...props },
    ...rows.filter(Boolean).flatMap((row, n) => (n ? [h(tag === 'ul' ? 'li' : 'div', { class: 'rule', 'aria-hidden': true }), row] : [row]))
  )
const block = (title: string, ...rows: Child[]) =>
  h('section', { key: title, 'aria-label': title }, h('h3', {}, title), list('ul', {}, ...rows))

export function draw(): Child[] {
  const { state, view, failure } = ui
  const t = text()
  return [
    view.page === 'main'
      ? h(
          'header',
          {},
          h('h2', { class: 'grow' }, 'Swap Accounts'),
          button({ kind: 'icon', label: t.refresh, title: t.refresh, off: ui.busy }, refresh, icon('refresh')),
          button({ kind: 'icon', id: 'to-settings', label: t.settings, title: t.settings }, () => show({ page: 'settings' }), icon('settings'))
        )
      : crumbs(view),
    failure ? h('p', { class: 'warning danger', role: 'alert' }, failure) : '',
    ...(state ? page(view, state) : failure ? [] : [muted(t.loading)]),
    h('p', { key: 'said', class: 'hidden', role: 'status' }, ui.copied ? t.copied : '')
  ]
}

function crumbs(view: View): Child {
  const t = text()
  const inSettings = view.page === 'folders' || view.page === 'mark' || view.page === 'chats'
  const inFolders = view.page === 'folder' || view.page === 'addFolder'
  const [label, to]: [string, View] = inFolders
    ? [t.folders, { page: 'folders' }]
    : inSettings
      ? [t.settings, { page: 'settings' }]
      : ['Swap Accounts', { page: 'main' }]
  return h(
    'header',
    {},
    button({ kind: 'link', id: 'back' }, () => show(to), `‹ ${label}`),
    h('span', { class: 'muted', 'aria-hidden': true }, '/'),
    h('h2', { class: 'grow cut' }, titleOf(view))
  )
}

function titleOf(view: View): string {
  const t = text()
  switch (view.page) {
    case 'main':
      return 'Swap Accounts'
    case 'resume':
      return t.resumeTitle
    case 'add':
      return t.addAccount
    case 'settings':
      return t.settings
    case 'folders':
      return t.folders
    case 'addFolder':
      return t.addFolder
    case 'account':
      return ui.state ? nameOf(view.agent, view.account) : ''
    case 'folder':
      return folderName(view.path)
    case 'mark':
      return t.sessions[view.who]
    case 'chats':
      return NAMES[view.agent]
    case 'conversations':
      return t.conversationsOf(NAMES[view.agent])
  }
}

function page(view: View, now: State): Child[] {
  switch (view.page) {
    case 'main':
      return main(now)
    case 'resume':
      return resume(now)
    case 'add':
      return addAccount(now)
    case 'settings':
      return settings(now)
    case 'folders':
      return folders(now)
    case 'addFolder':
      return addFolder()
    case 'account':
      return accountPage(now, view.agent, view.account)
    case 'folder':
      return folderPage(now, view.path)
    case 'mark':
      return markPage(now, view.who)
    case 'chats':
      return chatsPage(now, view.agent)
    case 'conversations':
      return conversationsPage(now, view.agent)
  }
}

/** The CLIs the person uses; the others are left out everywhere. */
const shownIn = (now: State): Agent[] => AGENTS.filter((agent) => !now.hidden.includes(agent))

const folderName = (path: string) => path.split('/').at(-1) || path

const savedOf = (now: State, agent: Agent): Account[] =>
  (ui.logins?.of[agent].saved ?? now.names[agent]).map(({ account }) => account)

const loginOf = (agent: Agent, account: Account): Login | undefined => {
  const known = ui.logins?.of[agent]
  return account === PERSONAL ? known?.personal : known?.saved?.find((login) => login.account === account)
}

const isDefault = (agent: Agent, account: Account) => account === PERSONAL || ui.logins?.of[agent].personal.sameAs === account

/** Whether the account's swap tool is known to lack it. */
const cannotOpen = (agent: Agent, account: Account) => {
  const known = ui.logins?.of[agent]
  const lost = known && (!known.installed || (known.saved && !known.saved.some((login) => login.account === account)))
  return ui.busy || (account !== PERSONAL && !!lost)
}

const isOld = ({ at }: Login) => !at || Date.now() - at > OLD_USAGE

function main(now: State): Child[] {
  const t = text()
  const { workspace } = now
  if (!workspace) return [muted(t.noWorkspace)]
  const changed = now.open.filter((session) => session.account && session.expected)
  const others = shownIn(now).flatMap((agent) =>
    accountsOf(savedOf(now, agent), ui.logins?.of[agent].personal.sameAs ?? null, workspace.accounts[agent])
      .slice(1)
      .map((account) => ({ agent, account, key: lookKey(agent, account, now.names, now.looks) }))
  )
  // The two accounts of one identity go together, the default logins last.
  const order = [...new Set([...others.filter((other) => other.account !== PERSONAL), ...others].map(({ key }) => key))]
  others.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key))
  return [
    ...changed.map((session) => changedSession(session)),
    h(
      'section',
      { key: 'here' },
      h('h3', { class: 'cut' }, `${t.thisFolder} · ${workspace.folder}`),
      h('div', { class: 'here' }, ...shownIn(now).map((agent) => card(agent, workspace.accounts[agent], workspace.id)))
    ),
    others.length ? block(t.otherAccounts, ...others.map(({ agent, account }) => accountRow(agent, account, workspace.id))) : '',
    block(
      t.conversations,
      ...shownIn(now).map((agent) => {
        const sharing = sharingOf(now, agent)
        return sharing ? pageRow({ page: 'conversations', agent }, loadConversations, NAMES[agent], sharing) : ''
      }),
      pageRow({ page: 'resume' }, loadRecent, t.resumeWith)
    ),
    button({ id: 'to-add', key: 'add' }, () => show({ page: 'add' }), icon('plus'), t.addAccount)
  ]
}

interface Sharing {
  /** `some`: by account in Codex; in Claude, those that did not separate yet. */
  state: 'shared' | 'some' | 'apart'
  accounts: Account[]
  title: string
}
/** Null when it is not known, or no saved account could share. */
function sharingOf(now: State, agent: Agent): Sharing | null {
  const t = text()
  const saved = ui.logins?.of[agent].saved
  const isKnown = agent === 'claude' ? now.sharesHistory !== null : saved?.every(({ shares }) => shares !== null)
  if (!saved?.length || !isKnown) return null
  const isOn = agent === 'claude' && now.sharesHistory
  // With sharing on, one that never opened a session joins at its first.
  const accounts = saved.filter(({ shares }) => shares ?? isOn).map(({ account }) => account)
  if (accounts.length === saved.length && (isOn || agent === 'codex')) return { state: 'shared', accounts, title: t.areShared }
  if (!accounts.length) return isOn ? { state: 'shared', accounts, title: t.willShare } : { state: 'apart', accounts, title: t.areApart }
  const names = namesOf(agent, accounts)
  if (isOn) return { state: 'shared', accounts, title: t.areSharedBy(names) }
  return { state: 'some', accounts, title: agent === 'claude' ? t.stillShared(names) : t.areSharedBy(names) }
}
const namesOf = (agent: Agent, accounts: Account[]) => new Intl.ListFormat(orca.locale).format(accounts.map((account) => nameOf(agent, account)))
/** The colour of the icon; its words always say the same. */
const signOf = ({ state }: Sharing) => (state === 'apart' ? ({ tone: 'ready', sign: 'ready' } as const) : ({ tone: 'unready', sign: 'warn' } as const))

/** A row whose page asks for what it shows. */
function pageRow(to: View, load: () => Promise<void>, label: string, sharing?: Sharing): Child {
  const { tone, sign } = sharing ? signOf(sharing) : ({ tone: '', sign: 'again' } as const)
  const press = () => {
    show(to)
    void load().then(() => redraw(), fail)
  }
  return h(
    'li',
    { key: viewId(to) },
    h(
      'button',
      { type: 'button', class: `row ${tone}`, id: viewId(to), onclick: press },
      icon(sign),
      h('span', { class: 'grow' }, h('span', {}, label), sharing ? h('span', { class: 'hidden' }, ', ') : '', sharing ? h('span', { class: 'muted cut' }, sharing.title) : ''),
      h('span', { class: 'muted', 'aria-hidden': true }, '›')
    )
  )
}

const highest = (login: Login | undefined) => (login?.usage.length ? Math.max(...login.usage.map((usage) => usage.percent)) : null)
const percentOf = (login: Login | undefined) => {
  const percent = highest(login)
  return percent === null ? '' : h('span', { class: 'muted percent' }, `${percent}%`)
}

/** An account in large, which leads to its page; there the CLI names it. */
function card(agent: Agent, account: Account, workspaceId: string | null, inPage = false): Child {
  const t = text()
  const look = lookAt(agent, account)
  const login = loginOf(agent, account)
  const number = account === PERSONAL ? null : `${SWAP[agent]} ${account}`
  const about = [number, login?.organization, login?.plan].filter(Boolean).join(' · ')
  const usesDefault = isDefault(agent, account) && !(inPage && account === PERSONAL && !login?.email)
  const to: View = { page: 'account', agent, account }
  const top = [
    tile(agent, look, 'l'),
    h(
      'span',
      { class: 'grow' },
      h(
        'span',
        { class: 'line' },
        h('strong', { class: 'grow cut' }, inPage ? NAMES[agent] : look.name),
        inPage ? '' : h('span', { class: 'hidden' }, `, ${NAMES[agent]}, `),
        percentOf(login)
      ),
      h('span', { class: 'muted cut' }, login?.email ?? (account === PERSONAL ? t.defaultLogin : (number ?? ''))),
      inPage && about ? h('span', { class: 'muted cut' }, about) : '',
      usesDefault && login?.email ? h('span', { class: 'muted cut' }, t.defaultLogin) : ''
    )
  ]
  return h(
    'article',
    { key: `${agent} ${account}`, class: 'card', 'aria-label': `${look.name}, ${NAMES[agent]}`, style: `--tint: ${COLORS[look.color]}` },
    inPage
      ? h('div', { class: 'line' }, ...top)
      : h(
          'button',
          { type: 'button', class: 'row top', id: viewId(to), onclick: () => show(to) },
          ...top,
          h('span', { class: 'muted', 'aria-hidden': true }, '›')
        ),
    ...(login?.usage ?? []).map((usage, _n, all) => usageBar(usage, t.usageOf(`${look.name}, ${NAMES[agent]}`), all.length === 1)),
    login?.at && isOld(login) ? muted(ago(login.at)) : '',
    ...warnings(agent, account, login, workspaceId, inPage),
    saveHelp(agent, account, login, inPage),
    button(
      {
        kind: inPage ? 'outline' : 'solid',
        label: t.newSessionWith(NAMES[agent], look.name),
        off: !workspaceId || cannotOpen(agent, account)
      },
      () => workspaceId && open(agent, account, workspaceId),
      icon('plus'),
      t.newSession(NAMES[agent])
    )
  )
}

function accountRow(agent: Agent, account: Account, workspaceId: string): Child {
  const t = text()
  const look = lookAt(agent, account)
  const login = loginOf(agent, account)
  const wrong = problem(agent, account, login)
  const to: View = { page: 'account', agent, account }
  const about = isDefault(agent, account) ? [login?.email, t.defaultLogin].filter(Boolean).join(' · ') : (login?.email ?? '')
  return h(
    'li',
    { key: `${agent} ${account}`, class: 'pair' },
    h(
      'button',
      { type: 'button', class: 'row', id: viewId(to), onclick: () => show(to) },
      tile(agent, look, 'm'),
      h(
        'span',
        { class: 'grow' },
        h('strong', { class: 'cut' }, look.name),
        h('span', { class: 'hidden' }, `, ${NAMES[agent]}, `),
        h('span', { class: wrong ? 'wrong' : isDefault(agent, account) ? 'muted' : 'muted cut' }, wrong ?? about)
      ),
      percentOf(login)
    ),
    button(
      { kind: 'icon', label: t.newSessionWith(NAMES[agent], look.name), title: t.newSessionWith(NAMES[agent], look.name), off: cannotOpen(agent, account) },
      () => open(agent, account, workspaceId),
      icon('plus')
    )
  )
}

const relative = (amount: number, unit: Intl.RelativeTimeFormatUnit) => new Intl.RelativeTimeFormat(orca.locale, { numeric: 'auto' }).format(amount, unit)
function ago(at: number): string {
  const minutes = Math.round((at - Date.now()) / MINUTE)
  if (minutes > -60) return relative(minutes, 'minute')
  return minutes > -1440 ? relative(Math.round(minutes / 60), 'hour') : relative(Math.round(minutes / 1440), 'day')
}

/** With one figure the percent is already next to the name. */
function usageBar({ percent, seconds, spent }: Usage, label: string, alone: boolean): Child {
  const money = (amount: number, currency: string) =>
    new Intl.NumberFormat(orca.locale, { style: 'currency', currency, currencyDisplay: 'narrowSymbol' }).format(amount)
  const long = (amount: number, unit: 'day' | 'hour') =>
    new Intl.NumberFormat(orca.locale, { style: 'unit', unit, unitDisplay: 'long', maximumFractionDigits: 0 }).format(amount)
  const span = !seconds ? '' : seconds < 86_400 ? long(seconds / 3600, 'hour') : long(seconds / 86_400, 'day')
  const full = Math.min(percent, 100)
  return h(
    'div',
    { key: `usage ${seconds}` },
    h(
      'div',
      { class: 'bar', role: 'progressbar', 'aria-label': span ? `${label}: ${span}` : label, 'aria-valuenow': full, 'aria-valuemin': 0, 'aria-valuemax': 100 },
      h('i', { style: `width: ${full}%` })
    ),
    h(
      'div',
      { class: 'line small' },
      h('span', { class: 'grow' }, alone ? '' : text().used(percent)),
      h('span', { class: 'muted' }, spent ? `${money(spent.used, spent.currency)} / ${money(spent.limit, spent.currency)}` : (span ?? ''))
    )
  )
}

/** Why an account cannot be used as it is, in a line; null when it can. */
function problem(agent: Agent, account: Account, login: Login | undefined): string | null {
  const t = text()
  const known = ui.logins?.of[agent]
  if (account !== PERSONAL && known && !known.installed) return t.missing(SWAP[agent])
  if (account !== PERSONAL && known?.saved && !login) return t.noAccount(SWAP[agent], account)
  if (login?.signedOut) return t.signedOut
  return login && daysLeft(login, Date.now()) === -1 ? t.ended : null
}

/** A line about an account, with what solves it when the panel can. */
const notice = (message: string, bad = false, action: Child = '') =>
  h('div', { class: `line notice ${bad ? 'bad' : 'unready'}` }, icon('warn'), h('span', { class: 'grow' }, message), action)

/** The default login is a saved account. Only one that has folders of its own is
 * a likely mistake: the others may be saved just to see their usage. */
function defaultIs(agent: Agent, account: Account, inPage: boolean): Child {
  const t = text()
  const name = nameOf(agent, account)
  const hasFolders = ui.state?.folders.some((folder) => folder[agent] === account)
  if (hasFolders) return notice(t.sameAs(name), true)
  return inPage ? muted(t.savedAs(SWAP[agent], name)) : ''
}

/** cswap only tells the usage of the accounts it has saved. */
function saveHelp(agent: Agent, account: Account, login: Login | undefined, inPage: boolean): Child {
  const isUnsaved = agent === 'claude' && account === PERSONAL && !!ui.logins?.of.claude.saved && !!login?.email && !login.sameAs
  if (!isUnsaved) return ''
  const help = muted(text().saveForUsage(SWAP[agent]))
  return inPage ? h('div', { class: 'help' }, help, copyable(agent, 'save', CSWAP_SAVE)) : help
}

function warnings(agent: Agent, account: Account, login: Login | undefined, workspaceId: string | null, inPage: boolean): Child[] {
  const t = text()
  const wrong = problem(agent, account, login)
  const days = login ? daysLeft(login, Date.now()) : null
  const isOut = !!login && (login.signedOut || days === -1)
  const signIn = () => {
    const name = login?.signedOut ? t.signIn : t.signInAgain
    // A saved default login is renewed as that account, or its copy would stay old.
    const input = { agent, account: login?.sameAs ?? account, workspaceId: workspaceId! }
    return button(
      { kind: 'link', label: `${name}, ${nameOf(agent, account)}, ${NAMES[agent]}`, off: !workspaceId || cannotOpen(agent, account) },
      () => act(() => orca.plugin.request('renew', input)),
      name
    )
  }
  return [
    wrong ? notice(wrong, true, isOut ? signIn() : '') : '',
    account !== PERSONAL && ui.logins?.of[agent].installed === false ? installHelp(agent) : '',
    login?.sameAs ? defaultIs(agent, login.sameAs, inPage) : '',
    !wrong && days !== null ? notice(t.ends(relative(days, 'day')), false, signIn()) : '',
    !wrong && login?.noUsage && isOld(login) ? notice(login.noUsage === 'expired' ? t.refreshLogin(NAMES[agent]) : t.noUsage) : ''
  ]
}

/** A command to paste, whole, with its copy button. */
function copyable(agent: Agent, what: Copied, command: string, ...beside: Child[]): Child {
  const t = text()
  const copied = ui.copied === command
  const copy = () => {
    ui.copied = null
    return act(async () => {
      await orca.plugin.request('copy', { agent, what })
      ui.copied = command
    })
  }
  return h(
    'div',
    { class: 'copyable' },
    h('code', {}, command),
    h('div', { class: 'buttons' }, button({ off: ui.busy }, copy, icon(copied ? 'check' : 'copy'), copied ? t.copied : t.copy), ...beside)
  )
}

function installHelp(agent: Agent): Child {
  const t = text()
  const help = ui.logins?.of[agent].help
  if (!help) return ''
  const { command, needs, guide } = help
  const { shell } = orca
  return h(
    'div',
    { class: 'help' },
    h('p', {}, t.installWith),
    copyable(agent, 'install', command, shell ? button({ kind: 'link', role: 'link' }, () => act(() => shell.openExternal(guide)), t.guide) : ''),
    needs ? muted(t.needs(needs)) : ''
  )
}

/** An open session on another account than the one it was last used with. */
function changedSession({ key, title, agent, account, expected, workspaceId, terminalId }: OpenSession): Child {
  return h(
    'button',
    { type: 'button', key, class: 'warning', onclick: () => act(() => orca.plugin.request('focus', { workspaceId, terminalId })) },
    h('strong', { class: 'cut' }, title || NAMES[agent]),
    h('span', {}, text().changed(nameOf(agent, account), nameOf(agent, expected)))
  )
}

function accountPage(now: State, agent: Agent, account: Account): Child[] {
  const t = text()
  const pair = pairOf(agent, account, now.names)
  const twins = !!pair.claude && !!pair.codex && !now.hidden.length
  const shared = twins && lookKey('codex', pair.codex!, now.names, now.looks) !== ownKey('codex', pair.codex!, now.names)
  const uses = AGENTS.filter((other) => (shared ? pair[other] : other === agent)).map((other) => ({ agent: other, account: pair[other]! }))
  const saved = lookAt(agent, account)
  const typing = { ...now, looks: choose(agent, account, ui.typed, now.names, now.looks) }
  const look = lookOf(t, agent, account, typing.names, typing.looks)
  const edit = (change: Choice) => {
    ui.state = { ...now, looks: choose(agent, account, change, now.names, now.looks) }
    ui.typed = {}
    redraw()
    send(orca.plugin.request('looks.set', { agent, account, change }))
  }
  const field = (name: 'name' | 'letters', label: string, most: number) =>
    h(
      'label',
      { class: 'row' },
      h('span', { class: 'grow' }, label),
      h('input', {
        type: 'text',
        dir: 'auto',
        class: name,
        value: ui.typed[name] ?? saved[name],
        oninput: ({ target, isComposing }: InputEvent) => {
          const { value } = target as HTMLInputElement
          ui.typed = { ...ui.typed, [name]: isComposing ? value : fit(value, most) }
          redraw()
        },
        onchange: ({ target }: Event) => edit({ [name]: (target as HTMLInputElement).value })
      })
    )
  const inFolders = now.folders.filter((folder) => uses.some((use) => folder[use.agent] === use.account)).map((folder) => folderName(folder.path))
  return [
    h('div', { class: 'preview' }, ...uses.map((use) => tile(use.agent, look, 'xl'))),
    h(
      'section',
      { key: 'identity', 'aria-label': t.identity },
      h('h3', {}, t.identity),
      list(
        'div',
        {},
        field('name', t.name, 40),
        choice(t.badge, 'segments', { letters: t.letters, icon: t.icon }, look.icon ? 'icon' : 'letters', (kind) =>
          edit({ icon: kind === 'letters' ? null : account === PERSONAL ? 'home' : 'work' })
        ),
        look.icon
          ? choice(t.icon, 'icons', t.icons, look.icon, (name) => edit({ icon: name }), (name) => icon(name))
          : field('letters', t.lettersMax, 2),
        choice(t.color, 'colors', t.colors, look.color, (color) => edit({ color }), (color) =>
          h('span', { class: 'swatch', style: `--tint: ${COLORS[color]}` })
        ),
        twins
          ? toggle(t.shared, account === PERSONAL ? t.bothDefault : t.sameEmail, shared, () => setApart(now, pair.codex!, shared))
          : ''
      )
    ),
    block(t.usedIn, row({ key: 'folders', label: t.folders, value: h('span', { class: 'muted cut' }, inFolders.join(', ') || t.noFolders), to: { page: 'folders' } })),
    h(
      'section',
      { key: 'usage' },
      h('h3', {}, t.usage),
      h('div', { class: 'here' }, ...uses.map((use) => card(use.agent, use.account, now.workspace?.id ?? null, true)))
    )
  ]
}

/** Separating or joining is always kept in the Codex account. */
function setApart(now: State, account: Account, apart: boolean): void {
  ui.state = { ...now, looks: choose('codex', account, { apart }, now.names, now.looks) }
  redraw()
  send(orca.plugin.request('looks.set', { agent: 'codex', account, change: { apart } }))
}

/** Cuts what is typed without taking the space between two words. */
const fit = (value: string, most: number) => (clip(value, most + 1) === clip(value, most) ? value : clip(value, most))

function toggle(label: string, help: string, on: boolean, press: () => unknown, lead: Child = '', off = false): Child {
  return h(
    'button',
    { type: 'button', class: 'row', role: 'switch', 'aria-checked': on, 'aria-disabled': off, onclick: () => off || press() },
    lead,
    h('span', { class: 'grow' }, h('span', {}, label), help ? h('span', { class: 'muted small cut' }, help) : ''),
    h('span', { class: 'switch', 'aria-hidden': true })
  )
}

/** Radio buttons: arrows, focus and names come from the browser. */
function choice<T extends string>(
  label: string,
  kind: string,
  options: Record<T, string>,
  value: T,
  pick: (value: T) => void,
  picture?: (value: T) => Child
): Child {
  return h(
    'div',
    { key: kind, class: 'row', role: 'radiogroup', 'aria-label': label },
    h('span', { class: 'grow', 'aria-hidden': true }, label),
    h(
      'span',
      { class: kind },
      ...(Object.entries(options) as [T, string][]).map(([option, name]) =>
        h(
          'label',
          { key: option, title: picture ? name : undefined },
          h('input', { type: 'radio', name: kind, value: option, checked: option === value, 'aria-label': name, onchange: () => pick(option) }),
          picture ? picture(option) : h('span', {}, name)
        )
      )
    )
  )
}

function addAccount(now: State): Child[] {
  const t = text()
  const { workspaceId, logins } = ui
  const start = (agent: Agent) =>
    act(async () => {
      if (!workspaceId) return
      const before = savedKeys()
      await orca.plugin.request('add', { agent, workspaceId })
      ui.adding = before
    })
  return [
    workspaceId ? '' : muted(t.noWorkspace),
    ...shownIn(now).map((agent) => {
      const missing = logins?.of[agent].installed === false
      return h(
        'section',
        { key: agent, class: 'card' },
        h('div', { class: 'line' }, plainLogo(agent), h('strong', {}, NAMES[agent])),
        muted(missing ? t.noTool(SWAP[agent]) : t.addHelp[agent]),
        missing ? installHelp(agent) : button({ off: !workspaceId || !logins || ui.busy }, () => start(agent), icon('plus'), t.addTo(NAMES[agent]))
      )
    }),
    h('p', { role: 'status' }, ui.adding ? t.waiting : '')
  ]
}

function resume(now: State): Child[] {
  const t = text()
  const { recent } = ui
  if (!recent) return ui.failure ? [] : [muted(t.loading)]
  if (!recent.length) return [muted(t.noRecent)]
  return [
    list(
      'ul',
      { 'aria-label': t.resumeWith },
      ...recent.map((session) => {
        const { agent, next, last, heldBy } = session
        const holds = (account: Account) => !heldBy || heldBy.includes(account)
        const saved = savedOf(now, agent)
        const others = [...new Set([...(saved.length ? saved : [FIRST]), PERSONAL])].filter((account) => account !== next && holds(account))
        const go = (account: Account) => open(agent, account, session.workspaceId, session.sessionId)
        const where = !heldBy?.length
          ? heldBy && t.heldByNone
          : !holds(next)
            ? t.heldBy(heldBy.map((account) => nameOf(agent, account)).join(', '))
            : !others.length && (ui.logins?.of[agent].saved ? t.heldByOne : t.heldBy)(nameOf(agent, next))
        return h(
          'li',
          { key: `${agent} ${session.sessionId}`, class: 'session' },
          last ? tile(agent, lookAt(agent, last), 's') : plainLogo(agent),
          h(
            'div',
            { class: 'grow' },
            h('div', { class: 'cut' }, session.title),
            h('div', { class: 'muted small' }, `${nameOf(agent, last)} · ${NAMES[agent]} · ${ago(session.updatedAt)}`),
            where ? h('div', { class: 'muted small' }, where) : '',
            h(
              'div',
              { class: 'buttons' },
              button({ kind: 'small', off: !holds(next) || cannotOpen(agent, next) }, () => go(next), t.resume(nameOf(agent, next))),
              ...others.map((other) =>
                button({ kind: 'link', key: other, off: cannotOpen(agent, other) }, () => go(other), t.resumeOther(nameOf(agent, other)))
              )
            )
          )
        )
      })
    ),
    now.hidden.includes('codex') ? '' : muted(t.codexChats)
  ]
}

/** The account that shows what a mark looks like. */
function exampleOf(now: State, who: Who): { agent: Agent; look: Look } {
  const agent = shownIn(now)[0]!
  return { agent, look: lookAt(agent, who === 'work' ? (now.names[agent][0]?.account ?? FIRST) : PERSONAL) }
}

function settings(now: State): Child[] {
  const t = text()
  return [
    list('ul', {}, row({ key: 'folders', lead: icon('folder'), label: t.folders, value: h('span', { class: 'muted' }, String(now.folders.length)), to: { page: 'folders' } })),
    block(
      t.marks,
      ...(['work', 'personal'] as const).map((who) => {
        const { agent, look } = exampleOf(now, who)
        return row({
          key: who,
          lead: tile(agent, look, 's'),
          label: t.sessions[who],
          value: h('span', { class: 'muted cut' }, markTitle(now.marks[who], who, look, '').trim() || t.noMark),
          to: { page: 'mark', who }
        })
      })
    ),
    h(
      'section',
      { key: 'clis', 'aria-label': t.clis },
      h('h3', {}, t.clis),
      list('div', {}, ...AGENTS.map((agent) => useToggle(now, agent))),
      muted(t.clisHelp)
    ),
    block(
      t.chats,
      ...shownIn(now).map((agent) =>
        row({
          key: agent,
          lead: plainLogo(agent),
          label: NAMES[agent],
          value: h('span', { class: 'muted' }, setupOf(now, agent)[1]),
          to: { page: 'chats', agent }
        })
      )
    )
  ]
}

/** One always stays on: a panel without any would have nothing to show. */
function useToggle(now: State, agent: Agent): Child {
  const shown = !now.hidden.includes(agent)
  const press = () => {
    ui.state = { ...now, hidden: shown ? [...now.hidden, agent] : now.hidden.filter((other) => other !== agent) }
    // What is known leaves out a CLI that was off, so it is asked again.
    ui.logins = null
    redraw()
    send(orca.plugin.request('agents.show', { agent, shown: !shown }).then(loadLogins))
  }
  return toggle(NAMES[agent], '', shown, press, plainLogo(agent), shown && shownIn(now).length === 1)
}

function conversationsPage(now: State, agent: Agent): Child[] {
  const t = text()
  const sharing = sharingOf(now, agent)
  if (!sharing) return [muted(ui.logins ? t.notKnown : t.loading)]
  const { state, accounts, title } = sharing
  const personal = nameOf(agent, PERSONAL)
  const isApart = state === 'apart'
  const { tone, sign } = signOf(sharing)
  const about = isApart
    ? t.keptApart(personal)
    : state === 'some' && agent === 'claude'
      ? t.stillLinked(personal)
      : t.keptTogether(namesOf(agent, [...accounts, PERSONAL]))
  const waiting = agent === 'claude' && state === 'shared' ? ui.logins!.of.claude.saved!.filter(({ shares }) => shares === false) : []
  const meaning = (name: keyof typeof PATHS, label: string, means: string) =>
    h('li', { key: label }, h('div', { class: 'row about' }, icon(name), h('span', { class: 'grow' }, h('strong', { class: 'cut' }, label), h('span', { class: 'muted' }, means))))
  return [
    h(
      'section',
      { key: 'state', class: 'card' },
      h('div', { class: `line ${tone}` }, icon(sign), h('strong', { class: 'grow' }, title)),
      accounts.length || isApart ? muted(about) : '',
      state === 'some' && agent === 'codex' ? muted(t.restApart) : '',
      waiting.length ? muted(t.notJoined(namesOf(agent, waiting.map(({ account }) => account)))) : ''
    ),
    block(
      t.whatItMeans,
      meaning('talk', t.talks, isApart ? t.talksApart : t.talksShared),
      agent === 'codex' ? '' : meaning('book', t.memory, ui.conversations?.oneMemory ? t.oneMemory : isApart ? t.memoryApart : t.memoryShared),
      meaning('again', t.resuming, isApart ? t.resumingApart : t.resumingShared)
    ),
    ...(agent === 'claude' ? claudeSharing(now, isApart) : codexSharing(accounts))
  ]
}

function claudeSharing(now: State, isApart: boolean): Child[] {
  const t = text()
  const { running = {}, left = [] } = ui.conversations ?? {}
  // The switch waits for the warning about open sessions.
  const isWaiting = !ui.conversations && !ui.failure
  const shared = now.sharesHistory === true
  const press = () =>
    act(async () => {
      await orca.plugin.request('history.share', { shared: !shared })
      ui.recent = null
      await loadConversations()
    })
  const open = Object.entries(running).filter(([account]) => account !== PERSONAL)
  return [
    list('div', { key: 'switch' }, toggle(t.shareHistory, '', shared, press, '', ui.busy || isWaiting)),
    isWaiting ? muted(t.loading) : '',
    ...(isApart ? [] : open.map(([account, count]) => h('p', { key: `open ${account}`, class: 'warning' }, t.openNow(nameOf('claude', account), count!)))),
    ...[...new Set(left.map(({ account }) => account))].map((account) => leftOf(account, left.filter((folder) => folder.account === account))),
    muted(t.alwaysShared)
  ]
}

const SHARE_AGAIN = 'xswap run N --share-history --merge-history'
function codexSharing(sharing: Account[]): Child[] {
  const t = text()
  const { version, personal } = ui.logins!.of.codex
  const section = (...inside: Child[]) => (sharing.length ? h('section', { key: 'separate' }, h('h3', {}, t.separating), ...inside) : '')
  const start = muted(t.startSeparate)
  if (!version) return [start]
  if (version.localeCompare(XSWAP_SEPARATES, 'en', { numeric: true }) < 0)
    return [section(h('p', {}, t.separateNeeds(XSWAP_SEPARATES, version)), copyable('codex', 'upgrade', XSWAP_UPGRADE)), start]
  const separate = (account: Account) =>
    act(async () => {
      try {
        await orca.plugin.request('history.separate', { account }, { timeoutMs: 60_000 })
      } finally {
        ui.recent = null
        await loadConversations()
      }
    })
  return [
    muted(t.sharedBefore(nameOf('codex', PERSONAL))),
    section(
      muted(t.separateHelp),
      ...sharing.map((account) =>
        account === personal.sameAs
          ? muted(t.separateDefault(nameOf('codex', account)))
          : button({ key: account, off: ui.busy }, () => separate(account), t.separate(nameOf('codex', account)))
      )
    ),
    h('div', { key: 'again', class: 'copyable' }, muted(t.shareAgain), h('code', {}, SHARE_AGAIN)),
    start
  ]
}

/** The folders of an account that stayed with the default login. */
function leftOf(account: Account, left: LeftFolder[]): Child {
  const t = text()
  const name = nameOf('claude', account)
  const ready = left.filter(({ blocked }) => !blocked)
  const isLinked = left.some(({ blocked }) => blocked === 'linked')
  const move = () =>
    act(async () => {
      try {
        await orca.plugin.request('conversations.move', { account, folders: ready.map(({ dir }) => dir) }, { timeoutMs: 60_000 })
      } finally {
        ui.recent = null
        await loadConversations()
      }
    })
  return h(
    'section',
    { key: `left ${account}` },
    h('h3', {}, t.leftIn(name, nameOf('claude', PERSONAL))),
    list(
      'ul',
      {},
      ...left.map(({ dir, path, conversations, memory, blocked, session }) =>
        h(
          'li',
          { key: dir },
          h(
            'div',
            { class: 'row about' },
            icon('folder'),
            h(
              'span',
              { class: 'grow' },
              h('span', { class: 'cut', title: path }, path.split('/').slice(-2).join(' / ')),
              h('span', { class: 'muted cut' }, [t.conversationCount(conversations), memory && t.withMemory].filter(Boolean).join(' · ')),
              blocked === 'exists' ? h('span', {}, t.moveExists(name)) : blocked === 'open' ? h('span', {}, t.moveOpen(session ?? '')) : ''
            )
          )
        )
      )
    ),
    ready.length ? button({ off: ui.busy }, move, t.move(ready.length, name)) : '',
    isLinked ? h('p', { class: 'warning' }, t.moveLinked(name)) : muted(t.leftHelp(name))
  )
}

/** xswap has no command for it, so the page only explains. */

/** The badges of a folder, and its account when both CLIs share one. */
function folderBadges(now: State, accounts: Record<Agent, Account>): Child[] {
  const [only, second] = shownIn(now)
  if (only && !second) {
    const look = lookAt(only, accounts[only])
    return [tile(only, look, 's'), h('span', { class: 'muted cut' }, look.name)]
  }
  const looks = AGENTS.map((agent) => lookAt(agent, accounts[agent]))
  const [claude, codex] = looks as [Look, Look]
  const names = `Claude ${claude.name}, Codex ${codex.name}`
  const one = isOne(now, accounts)
  return [
    ...AGENTS.map((agent, n) => tile(agent, looks[n]!, 's')),
    h('span', { class: 'muted cut', 'aria-hidden': one ? undefined : true, title: names }, one ? claude.name : text().twoAccounts),
    one ? '' : h('span', { class: 'hidden' }, names)
  ]
}
const isOne = ({ names, looks }: State, accounts: Record<Agent, Account>) =>
  lookKey('claude', accounts.claude, names, looks) === lookKey('codex', accounts.codex, names, looks)

const folders = (now: State): Child[] => {
  const t = text()
  const personal = { claude: PERSONAL, codex: PERSONAL }
  return [
    list(
      'ul',
      { 'aria-label': t.folders },
      ...now.folders.map((folder) =>
        row({ key: folder.path, label: folderName(folder.path), value: folderBadges(now, folder), to: { page: 'folder', path: folder.path } })
      ),
      row({ key: 'rest', label: t.everythingElse, value: folderBadges(now, personal) })
    ),
    button({ id: 'to-addFolder' }, () => show({ page: 'addFolder' }), icon('plus'), t.addFolder),
    muted(t.foldersHelp)
  ]
}

function addFolder(): Child[] {
  const t = text()
  const add = () =>
    act(async () => {
      await orca.plugin.request('folders.add', { path: ui.newFolder })
      ui.newFolder = ''
      show({ page: 'folders' })
    })
  const submit = (event: Event) => {
    event.preventDefault()
    if (ui.newFolder.trim()) void add()
  }
  return [
    h(
      'form',
      { onsubmit: submit },
      h(
        'label',
        {},
        t.folderPath,
        h('input', {
          type: 'text',
          placeholder: '~/Documents/…',
          spellcheck: 'false',
          value: ui.newFolder,
          oninput: ({ target }: Event) => {
            ui.newFolder = (target as HTMLInputElement).value
            redraw()
          }
        })
      ),
      h('button', { type: 'submit', class: 'solid', 'aria-disabled': !ui.newFolder.trim() || ui.busy }, t.add)
    ),
    muted(t.foldersHelp)
  ]
}

function folderPage(now: State, path: string): Child[] {
  const t = text()
  const folder = now.folders.find((other) => other.path === path)
  if (!folder) return [muted(t.noFolder)]
  const set = (accounts: Partial<Record<Agent, Account>>) => {
    ui.state = { ...now, folders: now.folders.map((other) => (other === folder ? { ...folder, ...accounts } : other)) }
    redraw()
    send(orca.plugin.request('folders.set', { path, accounts }))
  }
  const remove = () =>
    act(async () => {
      await orca.plugin.request('folders.remove', { path })
      show({ page: 'folders' })
    })
  const both = [...savedOf(now, 'claude'), PERSONAL].flatMap((account) => {
    const { claude, codex } = pairOf('claude', account, now.names)
    return claude && codex && isOne(now, { claude, codex }) ? [{ claude, codex }] : []
  })
  const apart = now.hidden.length > 0
  const one = !apart && isOne(now, folder) && ui.split !== path
  const join = () => {
    ui.split = one ? path : null
    if (!one && !isOne(now, folder)) set(both.find(({ claude }) => claude === folder.claude) ?? both.at(-1)!)
    else redraw()
  }
  return [
    muted(path),
    list(
      'div',
      {},
      apart ? '' : toggle(t.oneAccount, '', one, join),
      ...(one
        ? [select(t.chooseAccount, folder.claude, both.map(({ claude }) => ({ agent: 'claude' as const, account: claude })), (claude) => set(both.find((pair) => pair.claude === claude)!))]
        : shownIn(now).map((agent) =>
            select(NAMES[agent], folder[agent], [...new Set([...savedOf(now, agent), folder[agent], PERSONAL])].map((account) => ({ agent, account })), (account) =>
              set({ [agent]: account })
            )
          ))
    ),
    button({ kind: 'danger', off: ui.busy }, remove, t.remove)
  ]
}

function select(label: string, value: Account, options: { agent: Agent; account: Account }[], pick: (account: Account) => void): Child {
  const agent = options[0]?.agent ?? 'claude'
  return h(
    'label',
    { key: label, class: 'row' },
    tile(agent, lookAt(agent, value), 's'),
    h('span', { class: 'grow' }, label),
    h(
      'select',
      { value, onchange: ({ target }: Event) => pick((target as HTMLSelectElement).value) },
      ...options.map(({ agent, account }) => {
        const look = lookAt(agent, account)
        const about = account === PERSONAL ? text().defaultLogin : loginOf(agent, account)?.email
        return h('option', { key: account, value: account }, [`${badgeText(look)} · ${look.name}`, about].filter(Boolean).join(' — '))
      })
    )
  )
}

function markPage(now: State, who: Who): Child[] {
  const t = text()
  const saved = now.marks[who]
  const style = { ...saved, custom: ui.marks[who] ?? saved.custom }
  const save = (next: Style) => {
    const marks: Marks = { ...now.marks, [who]: next }
    ui.state = { ...now, marks }
    redraw()
    send(orca.plugin.request('marks.set', marks))
  }
  const { look } = exampleOf(now, who)
  const example = (preset: Style['preset']) => markTitle({ ...style, preset }, who, look, t.example)
  return [
    list(
      'div',
      { role: 'radiogroup', 'aria-label': t.sessions[who] },
      ...PRESETS.map((preset) =>
        h(
          'label',
          { key: preset, class: 'row' },
          h('input', { type: 'radio', name: 'mark', value: preset, checked: preset === style.preset, onchange: () => save({ ...style, preset }) }),
          h('span', { class: 'grow cut' }, preset === 'none' ? t.noMark : preset === 'custom' ? t.custom : example(preset))
        )
      )
    ),
    style.preset === 'custom'
      ? h(
          'form',
          {
            onsubmit: (event: Event) => {
              event.preventDefault()
              save(style)
            }
          },
          h(
            'label',
            {},
            t.custom,
            h('input', {
              type: 'text',
              maxlength: 24,
              value: style.custom,
              oninput: ({ target }: Event) => {
                ui.marks = { ...ui.marks, [who]: (target as HTMLInputElement).value }
                redraw()
              }
            })
          ),
          style.custom !== saved.custom ? h('button', { type: 'submit', class: 'outline' }, t.apply) : '',
          h('code', {}, example('custom'))
        )
      : '',
    muted(t.marksHelp)
  ]
}

/** Until a terminal opens, nothing tells what Orca's Command field has. */
function setupOf(now: State, agent: Agent): ['ready' | 'unready' | 'unchecked', string] {
  const t = text()
  const ready = now.connected[agent]
  return ready === undefined ? ['unchecked', t.notChecked] : ready ? ['ready', t.ready] : ['unready', t.needsSetup]
}

function chatsPage(now: State, agent: Agent): Child[] {
  const t = text()
  const [setup, label] = setupOf(now, agent)
  const name = NAMES[agent]
  const command = copyable(agent, 'chats', now.commands[agent])
  return [
    h('p', { class: `line ${setup}`, role: 'status' }, icon(setup), h('strong', {}, label)),
    ...(setup === 'ready'
      ? [command]
      : [
          h('p', {}, `${t.chatsSeen} ${setup === 'unready' ? t.checkAgain(name) : t.toCheck(name)}`),
          muted(t.chatsHelp),
          h(
            'ol',
            {},
            h('li', {}, `${t.openIn} `, h('strong', {}, t.agentSettings(name))),
            h('li', {}, `${t.pasteIn} `, h('strong', {}, t.commandField), command),
            h('li', {}, t.openTerminal(name))
          )
        ])
  ]
}
