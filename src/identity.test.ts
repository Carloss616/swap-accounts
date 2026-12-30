import { assert, test } from 'orca/testing'
import { accountsOf, badgeText, choose, clip, lettersOf, lookKey, lookOf, namesFrom, pairOf, withColors, type Looks, type Names } from './identity'
import { claudeLogins, codexLogins, type Row } from './logins'
import { textFor } from './text'

const text = textFor('en')
const NONE: Names = { claude: [], codex: [] }
const read = (claude: Row[] | null, codex: Row[] | null, was = NONE) =>
  namesFrom({ claude: claudeLogins(claude, null, 0), codex: codexLogins(codex, [], 0) }, was)
const person = (number: number, email: string, more: Row = {}): Row => ({ number, email, organizationUuid: `org ${email}`, accountId: 'acc', userId: email, ...more })
const look = (agent: 'claude' | 'codex', account: string, names: Names, looks: Looks = {}) => lookOf(text, agent, account, names, looks)

test('takes two letters as a person counts them, in any script', () => {
  const all = ['NorthWind', 'Acme Labs', 'freelance', 'x', '株式会社', 'नमस्ते', 'Ñandú', 'straße', 'Account 2', '👩‍👩‍👧🚀!', "Ana's"]
  assert.deepEqual(all.map(lettersOf), ['NW', 'AL', 'FR', 'X', '株式', 'नम', 'ÑA', 'ST', 'A2', '👩‍👩‍👧🚀', 'AS'])
  assert.deepEqual([clip('👨‍👩‍👧ab', 2), clip(' é́x ', 1)], ['👨‍👩‍👧a', 'é́'])
})

test('names come from the alias, the organization or the email, never kept', () => {
  const names = read(
    [person(1, 'ana@acme.example', { alias: 'Client', organizationName: 'Acme', isOrganization: true }), person(2, 'ana@globex.example'), person(3, 'ana@gmail.example', { organizationName: "ana@gmail.example's Organization" })],
    []
  )
  assert.deepEqual(['1', '2', '3'].map((n) => [look('claude', n, names).name, look('claude', n, names).letters]), [['Client', 'CL'], ['Account 2', 'GL'], ['Account 3', 'AN']])
  assert.equal(JSON.stringify(names.claude.map((name) => ({ ...name, id: null }))).includes('@'), false)
  assert.deepEqual([look('claude', '1', NONE).name, badgeText(look('codex', 'personal', NONE))], ['Work', '🏠'])
})

test('the same email shares one identity until it is separated', () => {
  const names = read([person(1, 'a@x.example'), person(2, 'b@x.example')], [person(1, 'B@x.example'), person(2, 'c@x.example')])
  assert.deepEqual([pairOf('codex', '1', names), pairOf('claude', '2', names), pairOf('claude', '1', names)], [{ claude: '2', codex: '1' }, { claude: '2', codex: '1' }, { claude: '1' }])
  let looks = choose('codex', '1', { name: 'Studio', color: 'red' }, names, {})
  assert.deepEqual([look('claude', '2', names, looks).name, look('claude', '2', names, looks).letters], ['Studio', 'ST'])
  looks = choose('codex', '1', { apart: true }, names, looks)
  assert.equal(look('codex', '1', names, looks).name, 'Studio')
  looks = choose('codex', '1', { name: 'Other' }, names, looks)
  assert.deepEqual([look('claude', '2', names, looks).name, look('codex', '1', names, looks).name], ['Studio', 'Other'])
  looks = choose('codex', '1', { apart: false }, names, looks)
  assert.equal(look('codex', '1', names, looks).name, 'Studio')
})

test('an identity follows its account to another number, and never passes to a new one', () => {
  const before = read([person(1, 'a@x.example'), person(2, 'b@x.example')], [])
  const looks = choose('claude', '1', { name: 'Mine' }, before, {})
  const swapped = read([person(1, 'b@x.example'), person(2, 'a@x.example')], [], before)
  assert.deepEqual([look('claude', '1', swapped, looks).name, look('claude', '2', swapped, looks).name], ['Account 1', 'Mine'])
})

test('what is not known now stays as it was', () => {
  const names = read([person(1, 'a@x.example')], [person(1, 'a@x.example')])
  assert.deepEqual(read(null, [person(1, 'a@x.example')], names), names)
  assert.deepEqual(read(null, null, names), names)
})

test('a Codex account keeps its pair by who it is while Claude is not read', () => {
  const [a, b] = ['a@x.example', 'b@x.example'] as const
  const names = read([person(1, a), person(2, b)], [person(1, a), person(2, b)])
  const swapped = read(null, [person(1, b), person(2, a), person(3, 'c@x.example')], names)
  assert.deepEqual(swapped.codex.map(({ twin }) => twin), ['2', '1', null])
})

test('colours differ while there are enough, and stay when an account leaves', () => {
  const people = Array.from({ length: 8 }, (_, n) => person(n + 1, `p${n}@x.example`))
  const names = read(people, people)
  const looks = withColors(names, {})
  const colors = people.map((_, n) => look('claude', String(n + 1), names, looks).color)
  assert.equal(new Set([...colors, look('claude', 'personal', names, looks).color]).size, 9)
  assert.equal(look('codex', '8', names, looks).color, colors[7])
  const fewer = read(people.slice(1), [], names)
  assert.equal(look('claude', '8', fewer, withColors(fewer, looks)).color, colors[7])
  assert.equal(Object.keys(withColors(read(people, people.map((p, n) => person(n + 1, `other${n}@x.example`))), {})).length, 16)
})

test('an emptied name or letters goes back to its own', () => {
  const names = read([person(1, 'a@x.example', { alias: 'Client' })], [])
  const looks = choose('claude', '1', { name: 'Long name', letters: 'zzz', icon: 'star' }, names, {})
  assert.deepEqual(look('claude', '1', names, looks), { name: 'Long name', letters: 'zz', icon: 'star', color: 'blue' })
  const back = choose('claude', '1', { name: '  ', letters: '', icon: null }, names, looks)
  assert.deepEqual(look('claude', '1', names, back), { name: 'Client', letters: 'CL', icon: null, color: 'blue' })
  assert.equal(lookKey('codex', 'personal', names, back), 'claude:personal')
})

test('a default login that is also saved is listed once', () => {
  assert.deepEqual(accountsOf(['1', '2'], '2', '1'), ['1', '2'])
  assert.deepEqual(accountsOf(['1', '2'], '2', 'personal'), ['personal', '1'])
  assert.deepEqual(accountsOf(['1', '2'], '2', '2'), ['2', '1'])
  assert.deepEqual(accountsOf(['1', '2'], null, '9'), ['9', '1', '2', 'personal'])
})
