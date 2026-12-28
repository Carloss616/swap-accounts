import { assert, test } from 'orca/testing'
import type { Agent } from './accounts'
import { parseCommand, picksAccount, resumedIn, shortLine, withResume, type Resume } from './launch'

const ID = 'aaaaaaaa-0000-4000-8000-000000000001'
const FLAG = '--dangerously-skip-permissions'

function line(command: string, agent: Agent, account: string, resume?: Resume): string {
  const parsed = parseCommand(command, agent)!
  const { program, args } = withResume(parsed, agent, resume)
  return shortLine(agent, account, program, args)
}

test('types what a person would', () => {
  assert.equal(line('claude', 'claude', '1'), 'cswap run 1')
  assert.equal(line('claude', 'claude', 'personal'), 'claude;')
  assert.equal(line(`claude '${FLAG}'`, 'claude', '1'), `cswap run 1 -- ${FLAG}`)
  assert.equal(line(`claude '${FLAG}'`, 'claude', '1', { sessionId: ID }), `cswap run 1 -- ${FLAG} --resume ${ID}`)
  assert.equal(line('claude', 'claude', '2', { sessionId: ID, fork: true }), `cswap run 2 -- --resume ${ID} --fork-session`)
  assert.equal(line('codex', 'codex', 'personal', { sessionId: ID }), `codex resume ${ID}`)
  assert.equal(line('codex', 'codex', 'personal', { sessionId: ID, fork: true }), `codex fork ${ID}`)
})

test("a saved Codex account does not share another tab's server, unless the line already decides", () => {
  assert.equal(line("codex '-c' 'a=true'", 'codex', '1'), 'xswap run 1 -- --no-daemon -c a=true')
  assert.equal(line('codex --no-daemon', 'codex', '1'), 'xswap run 1 -- --no-daemon')
  assert.equal(line('codex --remote=x', 'codex', '1'), 'xswap run 1 -- --remote=x')
})

test('keeps an argument whole, whatever it holds', () => {
  const same = (args: string) => assert.equal(parseCommand(`claude ${args}`, 'claude')?.args, args)
  same(`-p 'two words'`)
  same(`-p 'a'\\''b; rm -rf $HOME'`)
  same(`--x ''`)
  // More of the shell than plain words: left exactly as it was.
  same(`"$(cat '/tmp/prompt')"`)
  same(`'--x' && echo 'y'`)
  // Orca writes an apostrophe in the other way.
  assert.equal(line(`claude '--x' '--' 'it'"'"'s a test'`, 'claude', '1'), `cswap run 1 -- --x -- 'it'\\''s a test'`)
})

test('knows its own program and refuses to guess at another', () => {
  assert.equal(parseCommand("'/a b/claude' --x", 'claude')?.program, '/a b/claude')
  assert.equal(line('/opt/bin/claude', 'claude', 'personal'), '/opt/bin/claude;')
  for (const other of ['claude-dev', 'cswap run 2', 'FOO=1 claude', 'npx claude', '']) assert.equal(parseCommand(other, 'claude'), null)
  assert.ok(picksAccount('/x/cswap run 2 -- --y') && !picksAccount('claude-dev'))
})

test('finds the session a line goes on with, not one in its prompt', () => {
  for (const args of [`--x --resume ${ID}`, `--resume=${ID}`, `resume ${ID}`, `fork ${ID}`, `-r ${ID} --y`, `'--resume' '${ID}' "$x"`]) assert.equal(resumedIn(args), ID)
  assert.equal(resumedIn(`-p 'go on with --resume ${ID} please'`), undefined)
  assert.equal(resumedIn(`-- resume ${ID}`), undefined)
})
