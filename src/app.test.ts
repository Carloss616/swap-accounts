import { assert, test } from 'orca/testing'
import { connect, draw } from './app'
import { recent, samples } from './app.samples'
import type { Child, Drawn } from './dom'

type Request = [name: string, input: unknown]
const settled = () => new Promise((done) => setTimeout(done, 5))
const words = (child: Child): string => (typeof child === 'string' ? child : child.children.map(words).join(child.tag === 'span' || child.tag === 'strong' ? '' : ' '))
const plain = (child: Child) => words(child).replace(/\s+/g, ' ').trim()

/** The page over a sample, as the worker and a person would use it. */
async function using(name: keyof typeof samples, body: (page: Page) => Promise<void> | void, locale = 'en', answers: Record<string, (input: never) => unknown> = {}, context?: () => Promise<{ workspaceId?: string } | null>) {
  const { state, logins } = samples[name]
  const asked: Request[] = []
  const focused: string[][] = []
  const timers: (() => void)[] = []
  const opened: string[] = []
  let changed = () => {}
  let moved: (event: object) => void = () => {}
  const { setInterval } = globalThis
  const replies: typeof answers = {
    state: () => structuredClone(state),
    logins: () => logins ?? Promise.reject(new Error('timeout')),
    recent: () => recent,
    ...answers
  }
  Object.assign(globalThis, {
    setInterval: (run: () => void) => void timers.push(run),
    document: { visibilityState: 'visible', addEventListener: () => null, documentElement: { classList: { contains: () => false } } },
    orca: {
      locale,
      on: (event: string, run: typeof moved) => void (event === 'workspace.changed' && (moved = run)),
      shell: { openExternal: async (url: string) => void opened.push(url) },
      host: { call: context ?? (async () => state.workspace && { workspaceId: state.workspace.id }) },
      plugin: {
        on: (_event: string, run: () => void) => (changed = run),
        request: async (request: string, input: never) => {
          if (!['state', 'logins', 'recent'].includes(request)) asked.push([request, input])
          return replies[request]?.(input) ?? null
        }
      }
    }
  })
  const stop = connect((focus) => void (focus && focused.push(focus)))
  try {
    await settled()
    await body(new Page(asked, focused, timers, opened, () => changed(), (workspaceId) => moved({ context: { workspaceId } })))
  } finally {
    stop()
    Object.assign(globalThis, { setInterval })
  }
}

class Page {
  constructor(
    readonly asked: Request[],
    readonly focused: string[][],
    readonly timers: (() => void)[],
    readonly opened: string[],
    readonly changed: () => void,
    readonly move: (workspaceId?: string) => void
  ) {}
  all(test: (node: Drawn) => boolean): Drawn[] {
    const found: Drawn[] = []
    const walk = (child: Child) => {
      if (typeof child === 'string') return
      if (test(child)) found.push(child)
      child.children.forEach(walk)
    }
    draw().forEach(walk)
    return found
  }
  get text() {
    return draw().map(plain).join(' ')
  }
  /** Buttons and rows by the name a screen reader gives them. */
  buttons(name: string | RegExp) {
    const nameOf = (node: Drawn) => String(node.props['aria-label'] ?? plain(node))
    return this.all((node) => node.tag === 'button' && (typeof name === 'string' ? nameOf(node) === name : name.test(nameOf(node))))
  }
  async press(name: string | RegExp, n = 0) {
    const button = this.buttons(name)[n]
    assert.ok(button, `no button ${name}`)
    ;(button.props.onclick as () => void)()
    await settled()
  }
  async tick() {
    this.timers.forEach((run) => run())
    await settled()
  }
  field(test: (node: Drawn) => boolean) {
    return this.all((node) => ['input', 'select'].includes(node.tag) && test(node))[0]!
  }
  async enter(node: Drawn, value: string, kind: 'oninput' | 'onchange' = 'onchange') {
    ;(node.props[kind] as (event: object) => void)({ target: { value } })
    await settled()
  }
  async pick(option: string) {
    ;(this.field((node) => node.props.type === 'radio' && node.props.value === option).props.onchange as () => void)()
    await settled()
  }
  /** What a screen reader hears after a press. */
  get said() {
    return plain(this.all((node) => node.props.key === 'said')[0]!)
  }
  get submit() {
    return this.all((node) => node.tag === 'form')[0]!.props.onsubmit as (event: object) => void
  }
}

test("shows this folder's accounts large and the others in a line, each with its own button", async () => {
  await using('threeAccounts', async (page) => {
    const cards = page.all((node) => node.tag === 'article').map((node) => node.props['aria-label'])
    assert.deepEqual(cards, ['Freelance, Claude', 'Acme Labs, Codex'])
    const names = page.buttons(/^New /).map((node) => node.props['aria-label'])
    assert.deepEqual(names, [
      'New Claude session with Freelance',
      'New Codex session with Acme Labs',
      'New Claude session with Acme Labs',
      'New Claude session with Initech',
      'New Codex session with Initech',
      'New Codex session with Freelance',
      'New Claude session with Personal',
      'New Codex session with Personal'
    ])
    for (const name of [names[0]!, names[4]!, names[6]!]) await page.press(name)
    assert.deepEqual(page.asked.map(([, input]) => input), [
      { agent: 'claude', account: '2', workspaceId: 'w1' },
      { agent: 'codex', account: '3', workspaceId: 'w1' },
      { agent: 'claude', account: 'personal', workspaceId: 'w1' }
    ])
    assert.match(page.text, /This folder · work \/ web-app/)
  })
})

test('a default login that is also saved shows once, as the saved account', async () => {
  await using('savedDefault', (page) => {
    assert.equal(page.buttons(/^New Claude session/).length, 3)
    assert.equal(page.buttons('New Claude session with Personal').length, 0)
    assert.match(plain(page.buttons(/Initech, Claude/)[0]!), /Not signed in/)
  })
})

test('a default login that is not saved says how to see its usage', async () => {
  const hint = /To see its usage, save this login in cswap\./
  await using('noAccounts', async (page) => {
    assert.match(page.text, hint)
    assert.equal(page.text.includes('cswap add'), false)
    await page.press(/^Personal, Claude/)
    assert.match(page.text, /save this login in cswap\. cswap add/)
    await page.press('Copy command')
    assert.deepEqual(page.asked, [['copy', { agent: 'claude', what: 'save' }]])
  })
  await using('personalSaved', (page) => assert.doesNotMatch(page.text, hint))
  await using('notInstalled', (page) => assert.doesNotMatch(page.text, hint))
})

test('a saved default login is only a warning when that account has folders', async () => {
  const red = (page: Page) => page.all((node) => /\bbad\b/.test(String(node.props.class))).map(plain)
  await using('personalSaved', async (page) => {
    assert.match(page.text, /42%/)
    assert.doesNotMatch(page.text, /Saved in cswap/)
    assert.deepEqual(red(page), [])
    await page.press(/^Personal, Claude/)
    assert.match(page.text, /Saved in cswap as Home\./)
  })
  await using('defaultIsWork', (page) => assert.deepEqual(red(page), ['This is Acme Labs now: its login is the default one.']))
})

test('a login that ends or is missing can be renewed from its card', async () => {
  await using('warnings', async (page) => {
    assert.match(page.text, /Login expires in \d days Sign in again/)
    assert.match(page.text, /Not signed in\. Sign in /)
    await page.press('Sign in again, Acme Labs, Claude')
    await page.press('Sign in, Acme Labs, Codex')
    assert.deepEqual(page.asked, [
      ['renew', { agent: 'claude', account: '1', workspaceId: 'w1' }],
      ['renew', { agent: 'codex', account: '1', workspaceId: 'w1' }]
    ])
  })
  // The default login goes by its saved account, so both copies are renewed.
  await using('personalEnds', async (page) => {
    await page.press('Sign in again, Personal, Claude')
    assert.deepEqual(page.asked, [['renew', { agent: 'claude', account: '1', workspaceId: 'w1' }]])
  })
})

test('usage, money and warnings go with their account', async () => {
  await using('threeAccounts', (page) => {
    assert.match(page.text, /62% used 5 hours .*34% used 7 days/)
    assert.match(plain(page.buttons(/Acme Labs, Claude/)[0]!), /ana@acme\.example 30%$/)
    assert.equal(page.all((node) => node.props.role === 'progressbar').length, 3)
  })
  await using('work', (page) => assert.match(page.text, /\$2,400\.00 \/ \$8,000\.00/))
  await using('noUsage', (page) => {
    assert.match(page.text, /Uso no disponible\. /)
    assert.match(page.text, /abre una sesión de Codex con esta cuenta/)
  }, 'es-MX')
  await using('oldUsage', (page) => assert.match(page.text, /ago|yesterday|today|in \d+/))
})

test('shows what it can before the logins answer, and without them', async () => {
  await using('noAnswer', (page) => {
    assert.equal(page.buttons(/^Nueva sesión de Claude/).length, 2)
    assert.equal(page.text.includes('timeout'), false)
  }, 'es-MX')
})

test('an account that is gone cannot be opened, and says why', async () => {
  await using('accountGone', async (page) => {
    assert.match(page.text, /cswap has no account 1, so it cannot start\. .*Without xswap this account cannot start\. Run this in a terminal: brew tap maddada/)
    await page.press('New Claude session with Acme Labs')
    assert.deepEqual(page.asked, [])
  })
})

test('edits an identity with a live badge, for both CLIs or for one', async () => {
  await using('work', async (page) => {
    await page.press('Resume with another account ›')
    await page.press('‹ Swap Accounts')
    assert.deepEqual(page.focused.at(-1), ['to-resume', 'back'])
  })
  await using('threeAccounts', async (page) => {
    await page.press(/^.*Initech, Codex/)
    const letters = () => page.all((node) => node.tag === 'b').map(plain)
    const name = () => page.field((node) => node.props.class === 'name')
    await page.enter(name(), 'Big Lab', 'oninput')
    assert.deepEqual([letters(), page.asked], [['BL', 'BL', 'IN', 'IN'], []])
    await page.enter(name(), 'Big Lab')
    await page.enter(page.field((node) => node.props.class === 'letters'), 'xyz', 'oninput')
    assert.equal(letters()[0], 'xy')
    await page.pick('icon')
    await page.pick('red')
    await page.press(/^Same for Claude and Codex/)
    assert.deepEqual(page.asked, [
      { name: 'Big Lab' }, { icon: 'work' }, { color: 'red' }, { apart: true }
    ].map((change) => ['looks.set', { agent: 'codex', account: '3', change }]))
  })
})

test('a folder takes both accounts at once, or each on its own', async () => {
  await using('threeAccounts', async (page) => {
    await page.press('Settings')
    await page.press(/^Folders/)
    assert.match(page.text, /web-app .*2 accounts.*Claude Freelance, Codex Acme Labs.*Everything else .*Personal/)
    await page.press(/^web-app/)
    const selects = () => page.all((node) => node.tag === 'select')
    assert.equal(selects().length, 2)
    await page.enter(selects()[1]!, '3')
    await page.press(/^Same account/)
    await page.press('Remove from the list')
    const path = '/Users/ana/work/web-app'
    assert.deepEqual(page.asked, [
      ['folders.set', { path, accounts: { codex: '3' } }],
      ['folders.set', { path, accounts: { claude: '2', codex: '2' } }],
      ['folders.remove', { path }]
    ])
  })
  await using('work', async (page) => {
    await page.press('Settings')
    await page.press(/^Folders/)
    await page.press(/^web-app/)
    assert.deepEqual(page.all((node) => node.tag === 'option').map(plain), ['AL · Acme Labs — ana@acme.example', '🏠 · Personal — Default login'])
    await page.enter(page.all((node) => node.tag === 'select')[0]!, 'personal')
    assert.deepEqual(page.asked.at(-1), ['folders.set', { path: '/Users/ana/work/web-app', accounts: { claude: 'personal', codex: 'personal' } }])
  })
})

test('adds a folder and goes back to the list', async () => {
  await using('noAccounts', async (page) => {
    await page.press('Settings')
    await page.press(/^Folders/)
    await page.press('Add folder')
    await page.enter(page.field(() => true), '~/work/api', 'oninput')
    page.submit({ preventDefault: () => null })
    await settled()
    assert.deepEqual(page.asked, [['folders.add', { path: '~/work/api' }]])
    assert.match(page.text, /‹ Settings/)
  })
})

test('adds an account from a terminal and opens the new one', async () => {
  let added = false
  const { state, logins } = samples.work
  const three = samples.threeAccounts
  await using('work', async (page) => {
    await page.press('Add account')
    await page.press('Add Claude account')
    assert.deepEqual(page.asked, [['add', { agent: 'claude', workspaceId: 'w1' }]])
    await page.tick()
    assert.match(page.text, /Finish in the terminal/)
    added = true
    await page.tick()
    assert.match(page.text, /^‹ Swap Accounts \/ Freelance/)
  }, 'en', { state: () => (added ? three.state : state), logins: () => (added ? { ...three.logins, codex: logins.codex } : logins) })
})

test('a missing tool shows its command to copy, and never runs it', async () => {
  await using('notInstalled', async (page) => {
    await page.press('Add account')
    assert.match(page.text, /uv tool install claude-swap .*It needs uv, which was not found\. .*brew tap maddada/)
    await page.press('Copy command', 1)
    assert.deepEqual(page.asked, [['copy', { agent: 'codex', what: 'install' }]])
    assert.deepEqual([page.buttons('Copied').length, page.said], [1, 'Copied'])
    await page.press('Official instructions')
    assert.deepEqual(page.opened, ['https://github.com/realiti4/claude-swap#installation'])
  })
})

test('a mark is chosen by its example, and own text is saved when applied', async () => {
  await using('customMark', async (page) => {
    await page.press('Settings')
    await page.press(/Work sessions/)
    assert.match(page.text, /\[AL\] Fix the login \[Acme Labs\] Fix the login .*ACME Fix the login/)
    await page.enter(page.field((node) => node.props.type === 'text'), 'LAB', 'oninput')
    assert.deepEqual(page.asked, [])
    page.submit({ preventDefault: () => null })
    await settled()
    await page.pick('letters')
    assert.deepEqual((page.asked as Request[]).map(([, input]) => (input as { work: unknown }).work), [{ preset: 'custom', custom: 'LAB' }, { preset: 'letters', custom: 'LAB' }])
  })
})

test('says how to connect the chats, and when that is done', async () => {
  await using('work', async (page) => {
    await page.press('Settings')
    await page.press(/^Codex Not checked yet/)
    assert.match(page.text, /Not checked yet .*Open a new Codex terminal to check it\. .*open Settings → Agents → Codex .*Command .*\/Users\/ana\/\.config\/swap-accounts\/bin\/codex .*Open a new Codex terminal\./)
    await page.press('Copy command')
    assert.deepEqual([page.asked, page.said], [[['copy', { agent: 'codex', what: 'chats' }]], 'Copied'])
    await page.press('‹ Settings')
    assert.equal(page.said, '')
    await page.press(/^Claude Needs setup/)
    assert.match(page.text, /Needs setup .*Already pasted it\? Open a new Claude terminal to check again\. .*open Settings → Agents → Claude/)
  })
  await using('connected', async (page) => {
    await page.press('Ajustes')
    await page.press(/^Claude Listo/)
    assert.match(page.text, /Listo .*\/bin\/claude Copiar comando/)
    assert.equal(page.all((node) => node.tag === 'ol').length, 0)
  }, 'es-MX')
})

test('an open page says it is ready as soon as a terminal proves it', async () => {
  let connected: object = {}
  await using('work', async (page) => {
    await page.press('Settings')
    await page.press(/^Claude Not checked yet/)
    connected = { claude: true }
    page.changed()
    await settled()
    assert.match(page.text, /^‹ Settings \/ Claude +Ready /)
  }, 'en', { state: () => ({ ...samples.work.state, connected }) })
})

test('resumes with the last account, or the other one', async () => {
  await using('work', async (page) => {
    await page.press(/^Reanudar con otra cuenta/)
    await page.press('Reanudar (Acme Labs)')
    await page.press('Con Personal')
    const session = { agent: 'claude', workspaceId: 'w1', sessionId: 's1' }
    assert.deepEqual(page.asked, [['open', { ...session, account: '1' }], ['open', { ...session, account: 'personal' }]])
  }, 'es-MX')
})

test('a warning about a session goes to it, and a failure is read out', async () => {
  await using('warnings', async (page) => {
    await page.press(/Runs on Personal, last used with Acme Labs/)
    assert.deepEqual(page.asked, [['focus', { workspaceId: 'w2', terminalId: 't2' }]])
    assert.equal(plain(page.all((node) => node.props.role === 'alert')[0]!), 'tab closed')
  }, 'en', { focus: () => Promise.reject(new Error('tab closed')) })
  await using('noWorkspace', (page) => assert.match(page.text, /Select a workspace/))
})

test("this folder's account leads to its settings, and back to it", async () => {
  await using('work', async (page) => {
    await page.press(/Acme Labs, Claude, /)
    assert.match(page.text, /^‹ Swap Accounts \/ Acme Labs .*Identity/)
    await page.press('‹ Swap Accounts')
    assert.deepEqual(page.focused.at(-1), ['to-account-claude-1', 'back'])
  })
})

test('a CLI that is off leaves the panel, and the last one stays on', async () => {
  let hidden: string[] = []
  await using('work', async (page) => {
    await page.press('Settings')
    await page.press('Codex')
    assert.deepEqual(page.asked, [['agents.show', { agent: 'codex', shown: false }]])
    await page.press('Claude')
    assert.equal(page.asked.length, 1)
    await page.press(/^Folders/)
    await page.press(/^web-app/)
    await page.enter(page.all((node) => node.tag === 'select')[0]!, 'personal')
    // The account Codex has there is kept.
    assert.deepEqual(page.asked.at(-1), ['folders.set', { path: '/Users/ana/work/web-app', accounts: { claude: 'personal' } }])
    await page.press('‹ Folders')
    await page.press('‹ Settings')
    await page.press('‹ Swap Accounts')
    assert.equal(page.text.includes('Codex'), false)
    await page.press('Add account')
    assert.equal(page.text.includes('Codex'), false)
  }, 'en', {
    state: () => ({ ...structuredClone(samples.work.state), hidden }),
    'agents.show': () => void (hidden = ['codex'])
  })
})

test('the title marks take their example from a CLI that is on', async () => {
  const state = structuredClone(samples.work.state!)
  const codex = [{ ...state.names.codex[0]!, letters: 'CO', twin: null }]
  await using('work', async (page) => {
    await page.press('Settings')
    assert.match(page.text, /Work sessions *\[CO\]/)
    await page.press(/Work sessions/)
    assert.match(page.text, /\[CO\] /)
  }, 'en', { state: () => ({ ...state, looks: {}, names: { claude: [], codex }, hidden: ['claude'] }) })
})

const sharing = (claude: (boolean | null)[], codex = claude) => {
  const { logins } = structuredClone(samples.threeAccounts)
  logins.claude.saved!.forEach((login, n) => (login.shares = claude[n]!))
  logins.codex.saved!.forEach((login, n) => (login.shares = codex[n]!))
  return logins
}
const sharedState = (sharesHistory: boolean | null, more = {}) => ({ ...structuredClone(samples.threeAccounts.state), sharesHistory, ...more })
const rows = (page: Page) => page.buttons(/^(Claude|Codex), /).map(plain)

test('the main view says who shares conversations, and only what is known', async () => {
  const cases = [
    [true, [true, true, true], [true, true, true], ['Claude, Shared between your accounts ›', 'Codex, Shared between your accounts ›']],
    [false, [false, false, null], [false, false, false], ['Claude, Separate for each account ›', 'Codex, Separate for each account ›']],
    // Off in cswap, and linked all the same.
    [false, [true, false, null], [false, true, false], ['Claude, Still shared: Acme Labs ›', 'Codex, Shared: Freelance ›']],
    [false, [true, true, true], [true, true, true], ['Claude, Still shared: Acme Labs, Freelance, and Initech ›', 'Codex, Shared between your accounts ›']],
    // On, and joined only at the next session of each.
    [true, [true, false, null], [true, true, true], ['Claude, Shared: Acme Labs and Initech ›', 'Codex, Shared between your accounts ›']],
    [true, [false, false, false], [true, true, true], ['Claude, Shared from the next session ›', 'Codex, Shared between your accounts ›']],
    [null, [true, true, true], [true, null, true], []]
  ] as const
  for (const [set, claude, codex, expected] of cases) {
    await using('threeAccounts', (page) => assert.deepEqual(rows(page), expected), 'en', {
      state: () => sharedState(set), logins: () => sharing([...claude], [...codex])
    })
  }
  await using('threeAccounts', (page) => assert.deepEqual(rows(page), ['Codex, Shared between your accounts ›']), 'en', { state: () => sharedState(true, { hidden: ['claude'] }) })
  for (const name of ['noAccounts', 'noAnswer', 'notInstalled'] as const) await using(name, (page) => assert.deepEqual(rows(page), []))
})

test("Claude's page has the switch, warns about open sessions and tells whose memory is one", async () => {
  let sharesHistory = true
  let oneMemory = false
  await using('threeAccounts', async (page) => {
    await page.press(/^Claude, /)
    assert.match(page.text, /Claude conversations +Shared between your accounts/)
    assert.match(page.text, /Acme Labs has 2 open sessions\. Close them/)
    assert.equal(page.text.includes('Personal has'), false)
    assert.match(page.text, /reads and changes it/)
    await page.press('Share history between accounts')
    assert.deepEqual(page.asked.at(-2), ['history.share', { shared: false }])
    assert.match(page.text, /Separate for each account.*changes only its own/)
    assert.equal(page.text.includes('open sessions'), false)
    oneMemory = true
    page.changed()
    await settled()
    assert.match(page.text, /autoMemoryDirectory/)
    await page.press('‹ Swap Accounts')
    await page.press('Settings')
    assert.equal(page.text.includes('Share history'), false)
  }, 'en', {
    state: () => sharedState(sharesHistory),
    logins: () => sharing([sharesHistory, null, null]),
    conversations: () => ({ running: { '1': 2, personal: 3 }, oneMemory, left: [] }),
    'history.share': () => void (sharesHistory = false)
  })
})

test('the switch waits until it is known who has open sessions', async () => {
  await using('threeAccounts', async (page) => {
    await page.press(/^Claude, /)
    assert.match(page.text, /Loading/)
    await page.press('Share history between accounts')
    assert.deepEqual(page.asked, [['conversations', null]])
  }, 'en', { state: () => sharedState(true), conversations: () => new Promise<never>(() => {}), 'history.share': () => null })
})

test('moves the folders that can, and says what to do with the others', async () => {
  const folder = (dir: string, account: string, blocked: string | null = null, session: string | null = null) =>
    ({ dir, path: `/Users/ana/acme/${dir}`, account, conversations: dir === 'api' ? 12 : 1, memory: dir === 'api', blocked, session })
  let left = [folder('api', '1'), folder('web', '1'), folder('docs', '1', 'exists'), folder('ios', '1', 'open', 'Fix the login'), folder('site', '2', 'linked')]
  await using('threeAccounts', async (page) => {
    await page.press(/^Claude, /)
    assert.match(page.text, /acme \/ api12 conversations · with memory/)
    assert.match(page.text, /acme \/ docs1 conversationStays here: Acme Labs already has/)
    assert.match(page.text, /acme \/ ios1 conversationClose “Fix the login” first/)
    assert.match(page.text, /these belong to Freelance\. To move them, first open and close a session/)
    // While they are linked, it does see them.
    assert.equal(page.text.includes('these belong to Freelance. While'), false)
    assert.equal(page.buttons(/^Move .* to Freelance$/).length, 0)
    await page.press('Move 2 folders to Acme Labs')
    assert.deepEqual(page.asked.at(-2), ['conversations.move', { account: '1', folders: ['api', 'web'] }])
    // One failed: the page says so and shows what is there now.
    assert.match(page.text, /could not be moved: web.*acme \/ web/)
    assert.equal(page.text.includes('acme / api'), false)
    assert.equal(page.buttons('Move 1 folder to Acme Labs').length, 1)
  }, 'en', {
    state: () => sharedState(false),
    logins: () => sharing([false, true, null]),
    conversations: () => ({ running: {}, oneMemory: false, left }),
    'conversations.move': () => {
      left = left.slice(1)
      throw new Error('could not be moved: web')
    }
  })
})

/** Codex's page; `sameAs` is the saved account that is the default login too. */
const codexPage = (shares: boolean[], version: string | null, sameAs: string | null = null) => () => {
  const logins = sharing([null], shares)
  return { ...logins, codex: { ...logins.codex, version, personal: { ...logins.codex.personal, sameAs } } }
}

test("Codex's page separates the accounts that share, except the default login", async () => {
  let shares = [true, false, true]
  let refusal: string | null = 'Nothing changed: Initech is in use.'
  await using('threeAccounts', async (page) => {
    await page.press(/^Codex, /)
    assert.match(page.text, /Shared: Acme Labs and Initech/)
    assert.match(page.text, /with Acme Labs, Initech, and Personal is kept together.*The other accounts keep their own/)
    assert.match(page.text, /stays in Personal.*Acme Labs is Codex's default login.*mixes its conversations.*xswap run N --share-history --merge-history/)
    assert.equal(page.text.includes('Project memory'), false)
    assert.deepEqual(page.buttons(/^Separate /).map(plain), ['Separate Initech'])
    await page.press('Separate Initech')
    assert.deepEqual(page.asked, [['history.separate', { account: '3' }]])
    assert.match(page.text, /Nothing changed: Initech is in use/)
    refusal = null
    await page.press('Separate Initech')
    assert.equal(page.text.includes('Nothing changed'), false)
    assert.match(page.text, /Shared: Acme Labs What/)
    assert.equal(page.buttons(/^Separate /).length, 0)
  }, 'en', {
    logins: () => codexPage(shares, '0.3.10', '1')(),
    'history.separate': () => {
      if (refusal) throw new Error(refusal)
      shares = [true, false, false]
    }
  })
})

test('an xswap that cannot separate accounts gets its upgrade instead', async () => {
  await using('threeAccounts', async (page) => {
    await page.press(/^Codex, /)
    assert.equal(page.buttons(/^Separate /).length, 0)
    assert.match(page.text, /needs xswap 0\.3\.9 or newer, and this computer has 0\.3\.8\. .*xswap upgrade/)
    assert.equal(page.text.includes('--merge-history'), false)
    await page.press('Copy command')
    assert.deepEqual(page.asked, [['copy', { agent: 'codex', what: 'upgrade' }]])
    assert.equal(page.said, 'Copied')
  }, 'en', { logins: codexPage([true, true, true], '0.3.8') })
  await using('threeAccounts', async (page) => {
    await page.press(/^Codex, /)
    assert.match(page.text, /Separate for each account.*stays in Personal.*--merge-history/)
    assert.equal(page.text.includes('Separate an account'), false)
  }, 'en', { logins: codexPage([false, false, false], '0.3.9') })
  for (const [version, buttons] of [['0.3.9', 3], [null, 0]] as const) {
    await using('threeAccounts', async (page) => {
      await page.press(/^Codex, /)
      assert.equal(page.buttons(/^Separate /).length, buttons)
      assert.equal(page.text.includes('xswap upgrade'), false)
    }, 'en', { logins: codexPage([true, true, true], version) })
  }
})

test('a session goes on only where its conversation is', async () => {
  await using('work', async (page) => {
    await page.press(/^Resume with another account/)
    assert.equal(page.buttons('With Personal').length, 1)
    assert.match(page.text, /in the history of Personal\./)
    await page.press('Resume (Acme Labs)')
    assert.equal(page.asked.length, 0)
  }, 'en', { recent: () => [{ ...recent[0]!, heldBy: ['personal'] }] })
})

test('says when no other account can go on with a session, and when none is known to', async () => {
  const cases = [
    [['1'], 'en', 'Only Acme Labs can resume it', 'Resume (Acme Labs)', 1],
    [[], 'en', 'It is not known which account has this conversation', 'Resume (Acme Labs)', 0],
    [['1'], 'es', 'Solo Acme Labs puede reanudarla', 'Reanudar (Acme Labs)', 1],
    [[], 'es', 'No se sabe qué cuenta tiene esta conversación', 'Reanudar (Acme Labs)', 0]
  ] as const
  for (const [heldBy, locale, words, resume, opens] of cases) {
    await using('work', async (page) => {
      await page.press(/^(Resume with another account|Reanudar con otra cuenta)/)
      assert.ok(page.text.includes(words), page.text)
      assert.equal(page.buttons(/^(With|Con) /).length, 0)
      await page.press(resume)
      assert.equal(page.asked.length, opens)
    }, locale, { recent: () => [{ ...recent[1]!, heldBy }] })
  }
  await using('work', async (page) => {
    await page.press(/^Resume with another account/)
    assert.equal(/can resume it|not known/.test(page.text), false)
  })
  // Without the list of accounts, nobody knows that it is the only one.
  await using('noAnswer', async (page) => {
    await page.press(/^Resume with another account/)
    assert.match(page.text, /in the history of Acme Labs\./)
    assert.equal(page.text.includes('Only'), false)
  }, 'en', { recent: () => [{ ...recent[1]!, heldBy: ['1'] }] })
})

test('an empty answer never hides the workspace that is open, and Refresh finds it', async () => {
  const { state } = samples.work
  const answers = { state: ({ workspaceId }: { workspaceId: string | null }) => ({ ...structuredClone(state), workspace: workspaceId ? state.workspace : null }) }
  let answer: (context: null) => void = () => {}
  await using('work', async (page) => {
    page.move('w1')
    await settled()
    answer(null)
    await settled()
    assert.match(page.text, /This folder/)
  }, 'en', answers, () => new Promise((done) => (answer = done)))
  let focused: { workspaceId: string } | null = null
  await using('work', async (page) => {
    assert.match(page.text, /Select a workspace/)
    focused = { workspaceId: 'w1' }
    await page.press('Refresh')
    assert.match(page.text, /This folder/)
  }, 'en', answers, async () => focused)
})

test('a project that is not a Git repository shows too, and so does the next one', async () => {
  const { state } = samples.work
  const asked: unknown[] = []
  let focused = 'maybe'
  let slow: Promise<void> | null = null
  await using('work', async (page) => {
    assert.match(page.text, /This folder/)
    assert.equal(asked.at(-1), 'maybe')
    focused = 'homemade'
    page.move()
    await settled()
    assert.equal(asked.at(-1), 'homemade')
    // Its answer comes after the person went on to a repository.
    let answer = () => {}
    slow = new Promise((done) => (answer = done))
    page.move()
    page.move('w1')
    answer()
    await settled()
    assert.equal(asked.at(-1), 'w1')
  }, 'en', {
    state: ({ workspaceId }: { workspaceId: string | null }) => (asked.push(workspaceId), { ...structuredClone(state), workspace: workspaceId ? state.workspace : null }),
    focused: async () => (await slow, focused)
  }, async () => ({}))
})
