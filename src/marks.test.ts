import { assert, test } from 'orca/testing'
import type { Look } from './identity'
import { markTitle, nextStep, PRESETS, type Applied, type Style } from './marks'

const style = (preset: Style['preset'], custom = ''): Style => ({ preset, custom })
const look = (name: string, icon: Look['icon'] = null): Look => ({ name, letters: 'AL', icon, color: 'blue' })
const work = (s: Style, name = 'Trabajo') => (title: string) => markTitle(s, 'work', look(name), title)
const bracket = work(style('bracket'))
const past: Applied = { applied: '[Trabajo] Login', base: 'Login', source: 'Login' }

test('writes every preset with the name of the account', () => {
  const all = (name: string) => PRESETS.map((preset) => work(style(preset, 'Mío '), name)('T'))
  assert.deepEqual(all('Trabajo'), ['[AL] T', '[Trabajo] T', 'Trabajo · T', '💼 T', '💼 Trabajo · T', 'Mío T', 'T'])
  assert.deepEqual(all('Work'), ['[AL] T', '[Work] T', 'Work · T', '💼 T', '💼 Work · T', 'Mío T', 'T'])
  assert.equal(markTitle(style('bracket'), 'personal', look('Personal'), 'T'), '[Personal] T')
  assert.equal(markTitle(style('letters'), 'work', look('Work', 'star'), 'T'), '⭐ T')
  assert.equal(work(style('custom', '  '))('T'), 'T')
})

test('looks before it marks a title for the first time', () => {
  assert.deepEqual(nextStep(undefined, 'Login', null, bracket), { do: 'inspect' })
  assert.deepEqual(nextStep(undefined, 'Login', null, work(style('none'))), { do: 'nothing' })
})

test('marks once and follows the conversation title', () => {
  assert.deepEqual(nextStep(past, '[Trabajo] Login', 'Login', bracket), { do: 'nothing' })
  assert.deepEqual(nextStep(past, '[Trabajo] Login', null, bracket), { do: 'nothing' })
  assert.deepEqual(nextStep(past, '[Trabajo] Login', '[Trabajo] Login', bracket), { do: 'nothing' })
  assert.deepEqual(nextStep(past, '[Trabajo] Login', 'Signup', bracket), { do: 'rename', title: '[Trabajo] Signup', base: 'Signup' })
})

test('replaces the old mark when the style, the text or the name changes', () => {
  const to = (mark: (title: string) => string) => nextStep(past, '[Trabajo] Login', 'Login', mark)
  assert.deepEqual(to(work(style('emoji'))), { do: 'rename', title: '💼 Login', base: 'Login' })
  assert.deepEqual(to(work(style('custom', 'ACME'))), { do: 'rename', title: 'ACME Login', base: 'Login' })
  assert.deepEqual(to(work(style('bracket'), 'Work')), { do: 'rename', title: '[Work] Login', base: 'Login' })
  assert.deepEqual(to(work(style('none'))), { do: 'clear', base: 'Login' })
  // Two quick changes: Orca still gives a chat's name with the first mark.
  assert.deepEqual(nextStep(past, '[Trabajo] Login', '[Work] Login', bracket), { do: 'nothing' })
})

test('never touches a name the owner typed', () => {
  assert.deepEqual(nextStep({ owner: 'Mine' }, 'Mine', 'Login', bracket), { do: 'nothing' })
  // Typed over the mark: looked at again, and found to be the owner's.
  assert.deepEqual(nextStep(past, 'Mine', 'Login', bracket), { do: 'inspect' })
  assert.deepEqual(nextStep({ owner: 'Mine', restoring: true }, 'Login', 'Login', bracket), { do: 'restore', title: 'Mine' })
})
