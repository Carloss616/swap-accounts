import { assert, mockHost, mount, test, type MountOptions, type TestPanel } from 'orca/testing'
import scenarios from './panel.check'
import * as panel from './panel'

/** Always closes the panel: its timer would keep a failed test running. */
async function using(options: MountOptions, body: (view: TestPanel) => Promise<void>): Promise<void> {
  const view = await mount(panel, options)
  try {
    await body(view)
  } finally {
    await view.unmount()
  }
}

/** The scenario with `open` answered here, and what it was asked for. */
function opening(scenario: keyof typeof scenarios) {
  const opened: unknown[] = []
  const { results, requests } = scenarios[scenario]
  return { opened, host: mockHost({ results, requests: { ...requests, open: (input: unknown) => (opened.push(input), null) } }) }
}

test('each card opens a session with its own account, the folder\'s first', async () => {
  const { opened, host } = opening('threeAccounts')
  await using({ host }, async (view) => {
    const claude = () => view.findAll({ role: 'button', text: 'New Claude session' })
    assert.equal(claude().length, 4)
    for (const n of [0, 1, 3]) await view.press(claude()[n]!)
    await view.press(view.findAll({ role: 'button', text: 'New Codex session' })[0]!)
    assert.deepEqual(opened, [
      { agent: 'claude', account: '2', workspaceId: 'w1' },
      { agent: 'claude', account: '1', workspaceId: 'w1' },
      { agent: 'claude', account: 'personal', workspaceId: 'w1' },
      { agent: 'codex', account: '1', workspaceId: 'w1' }
    ])
    assert.equal(view.findAll({ text: 'This folder' }).length, 2)
    assert.ok(view.find({ text: 'work / web-app uses Claude Freelance · Codex Account 1' }))
    assert.deepEqual([view.errors, view.refusals, view.warnings], [[], [], []])
  })
})

test('each group shows the logo of its CLI, readable in either theme', async () => {
  for (const colorScheme of ['light', 'dark'] as const) {
    await using({ host: mockHost(scenarios.work), theme: colorScheme }, async (view) => {
      const logos = view.findAll({ type: 'Image' }).map((image) => image.props.src).filter((src) => /claude|codex/.test(String(src)))
      assert.deepEqual(logos, ['assets/claude.png', `assets/codex-${colorScheme}.png`])
    })
  }
})

test('a card shows whose account it is, its usage and its own warnings', async () => {
  await using({ host: mockHost(scenarios.threeAccounts) }, async (view) => {
    // An unnamed account does not repeat its number.
    assert.ok(view.find({ text: '2 · Freelance' }) && view.find({ text: 'Account 1' }) && !view.find({ text: /1 · Account 1/ }))
    assert.ok(view.find({ text: '$1,752.98 / $10,000.00' }) && view.find({ text: 'Acme Health · Enterprise' }))
    assert.ok(view.find({ text: 'Login expires in 2 days' }))
    assert.equal(view.findAll({ text: 'ana@acme.example' }).length, 2)
    // Accounts without a figure have no bar.
    assert.equal(view.findAll({ type: 'Progress' }).length, 5)
  })
})

test('a card without usage says why, unless its figure is recent', async () => {
  const { results, requests } = scenarios.noUsage
  await using({ host: mockHost({ results, requests }), locale: 'es-MX' }, async (view) => {
    assert.ok(view.find({ text: 'Uso no disponible: abre una sesión de Codex con esta cuenta para renovar su login.' }))
    assert.ok(view.find({ text: 'Uso no disponible.' }))
  })
  const { claude, codex } = scenarios.work.requests.logins()
  const failing = { claude: { ...claude, saved: claude.saved!.map((login) => ({ ...login, noUsage: 'other' as const })) }, codex }
  await using({ host: mockHost({ results, requests: { ...requests, logins: () => failing } }) }, async (view) =>
    assert.equal(view.find({ text: /Usage unavailable/ }), null)
  )
})

test('draws the cards before the logins answer, and without them', async () => {
  const { results, requests } = scenarios.work
  const host = mockHost({ results, requests: { ...requests, logins: () => Promise.reject(new Error('timeout')) } })
  await using({ host, locale: 'es-MX' }, async (view) => {
    assert.ok(view.find({ text: 'work / web-app usa Trabajo' }))
    assert.equal(view.findAll({ role: 'button', text: 'Nueva sesión de Claude' }).length, 2)
    assert.deepEqual([view.findAll({ type: 'Progress' }).length, view.find({ text: 'timeout' })], [0, null])
  })
})

test('a new user gets the default login and how to add accounts', async () => {
  const { opened, host } = opening('noAccounts')
  await using({ host }, async (view) => {
    assert.ok(view.find({ text: 'home / notes uses Personal' }))
    assert.ok(view.find({ text: /cswap add/ }))
    await view.press(view.find({ role: 'button', text: 'New Codex session' })!)
    assert.deepEqual(opened, [{ agent: 'codex', account: 'personal', workspaceId: 'w1' }])
  })
  await using({ host: mockHost(scenarios.notInstalled) }, async (view) => {
    assert.ok(view.find({ role: 'button', text: 'Install cswap' }) && view.find({ role: 'button', text: 'Install xswap' }))
  })
})

test('an account that is gone cannot be opened, and says why', async () => {
  const { opened, host } = opening('accountGone')
  await using({ host }, async (view) => {
    assert.ok(view.find({ text: 'cswap has no account 1, so it cannot start.' }))
    assert.ok(view.find({ text: 'Without xswap this account cannot start.' }))
    await view.press(view.findAll({ role: 'button', text: 'New Claude session' })[0]!).catch(() => null)
    assert.deepEqual(opened, [])
  })
})

/** Opens the settings with its requests answered here; `asked` keeps them. */
async function settings(scenario: keyof typeof scenarios, body: (view: TestPanel, asked: unknown[]) => Promise<void>, locale = 'en') {
  const asked: unknown[] = []
  const { results, requests } = scenarios[scenario]
  const answer = (name: string) => ({ [name]: (input: unknown) => (asked.push([name, input]), null) })
  const writes = ['folders.add', 'folders.set', 'folders.remove', 'marks.set'].map(answer)
  await using({ host: mockHost({ results, requests: Object.assign({}, requests, ...writes) }), locale }, async (view) => {
    await view.press(view.find({ role: 'button', label: locale === 'en' ? 'Settings' : 'Ajustes' })!)
    await body(view, asked)
    assert.deepEqual([view.errors, view.refusals, view.warnings], [[], [], []])
  })
}
const row = (view: TestPanel, text: string) => view.findAll({ type: 'ListItem' }).find((item) => item.text.startsWith(text))!

test('the first settings view only has rows, each with its value', async () => {
  await settings('threeAccounts', async (view) => {
    assert.deepEqual(['Select', 'Input', 'RadioGroup', 'Code'].flatMap((type) => view.findAll({ type })), [])
    const rows = view.findAll({ type: 'ListItem' }).map((item) => item.text.replaceAll(/\s+/g, ' ').replace('›', '').trim())
    assert.equal(rows.length, 6)
    assert.match(rows[0]!, /^web-app ?Claude ?Freelance ?Codex ?Account 1$/)
    assert.deepEqual(rows.slice(1, 2), ['Add folder'])
    assert.match(rows[2]!, /^Work sessions ?\[Work\]$/)
    assert.match(rows[3]!, /^Personal sessions ?No mark$/)
    // Codex has not been launched yet, so nothing is said of it.
    assert.match(rows[4]!, /^Claude ?Needs setup$/)
    assert.equal(rows[5], 'Codex')
  })
})

test('a folder opens with its path, a choice only where there is one, and Remove', async () => {
  await settings('work', async (view, asked) => {
    await view.press(row(view, 'web-app'))
    assert.ok(view.find({ text: '/Users/ana/work/web-app' }))
    assert.equal(view.findAll({ type: 'Select' }).length, 0)
    await view.press(view.find({ role: 'button', text: 'Remove from the list' })!)
    assert.deepEqual(asked, [['folders.remove', { path: '/Users/ana/work/web-app' }]])
    assert.ok(row(view, 'Add folder'))
  })
  await settings('threeAccounts', async (view, asked) => {
    await view.press(row(view, 'web-app'))
    await view.select(view.findAll({ type: 'Select' })[1]!, '3')
    assert.deepEqual(asked, [['folders.set', { path: '/Users/ana/work/web-app', agent: 'codex', account: '3' }]])
  })
})

test('adds a folder and goes back to the list', async () => {
  await settings('noAccounts', async (view, asked) => {
    await view.press(row(view, 'Add folder'))
    await view.type(view.find({ type: 'Input' })!, '~/work/api')
    await view.press(view.find({ role: 'button', text: 'Add' })!)
    assert.deepEqual(asked, [['folders.add', { path: '~/work/api' }]])
    assert.ok(row(view, 'Add folder'))
  })
})

test('a mark is chosen by its example, and own text is saved when applied', async () => {
  await settings('customMark', async (view, asked) => {
    await view.press(row(view, 'Work sessions'))
    assert.ok(view.find({ type: 'Code', text: 'ACME Fix the login' }))
    await view.type(view.find({ type: 'Input' })!, 'LAB', { replace: true })
    assert.deepEqual(asked, [])
    await view.press(view.find({ role: 'button', text: 'Apply' })!)
    await view.select(view.find({ type: 'RadioGroup' })!, 'emoji')
    const saved = asked.map((request) => (request as [string, { work: unknown }])[1].work)
    assert.deepEqual(saved, [{ preset: 'custom', custom: 'LAB' }, { preset: 'emoji', custom: 'LAB' }])
  })
})

test('says how to connect the chats, and when that is done', async () => {
  await settings('work', async (view) => {
    await view.press(row(view, 'Codex'))
    assert.ok(view.find({ text: /open Settings → Agents → Codex/ }) && view.find({ text: '/Users/ana/.config/swap-accounts/bin/codex' }))
  })
  await settings('connected', async (view) => {
    await view.press(row(view, 'Claude'))
    assert.ok(view.find({ text: /^Los chats y las sesiones reabiertas ya siguen/ }))
    await view.press(view.find({ text: /^‹ Swap Accounts/ })!)
    assert.match(row(view, 'Claude').text, /Listo/)
  }, 'es-MX')
})

test('resumes with the last account, or the other one', async () => {
  const { opened, host } = opening('work')
  await using({ host, locale: 'es-MX' }, async (view) => {
    await view.press(view.findAll({ type: 'ListItem' }).at(-1)!)
    await view.press(view.findAll({ role: 'button', text: 'Reanudar (Trabajo)' })[0]!)
    await view.press(view.findAll({ role: 'button', text: 'Con Personal' })[0]!)
    const session = { agent: 'claude', workspaceId: 'w1', sessionId: 's1' }
    assert.deepEqual(opened, [{ ...session, account: '1' }, { ...session, account: 'personal' }])
    await view.press(view.find({ type: 'Link' })!)
    assert.ok(view.find({ role: 'button', text: 'Nueva sesión de Claude' }))
    assert.deepEqual([view.errors, view.refusals], [[], []])
  })
})

test('a warning about a session goes to it', async () => {
  const focused: unknown[] = []
  const { results, requests } = scenarios.warnings
  const host = mockHost({ results, requests: { ...requests, focus: (input: unknown) => (focused.push(input), null) } })
  await using({ host }, async (view) => {
    assert.ok(view.find({ text: 'This is 1 · Work now: its login is the default one.' }))
    assert.ok(view.find({ text: 'Runs on Personal, last used with Work.' }))
    await view.press(view.findAll({ type: 'ListItem' })[0]!)
    assert.deepEqual(focused, [{ workspaceId: 'w2', terminalId: 't2' }])
  })
})
