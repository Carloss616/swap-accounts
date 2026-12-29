// Runs bin/claude and bin/codex themselves, with stand-ins for their programs.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, assert, beforeEach, test } from 'orca/testing'

const BIN = fileURLToPath(new URL('../bin/', import.meta.url))
const ID = 'aaaaaaaa-0000-4000-8000-000000000001'
let root = ''

function program(name: string, body: string): void {
  writeFileSync(join(root, 'bin', name), `#!/bin/sh\n${body}\n`)
  chmodSync(join(root, 'bin', name), 0o755)
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'swap-accounts-'))
  for (const dir of ['bin', 'state', 'home', 'work/inside', 'work-not', 'personal']) mkdirSync(join(root, dir), { recursive: true })
  writeFileSync(join(root, 'state/folders'), `${root}/gone\n${root}/work\n`)
  for (const agent of ['claude', 'codex']) {
    program(agent, `printf '%s' "$0" | sed 's|.*/||'; printf ' [%s]' "$@"; printf ' cfg=%s%s\\n' "$CLAUDE_CONFIG_DIR" "$CODEX_HOME"; cat; exit 7`)
  }
  program('cswap', 'echo "cswap $*"; cat; exit 7')
  program('xswap', 'echo "xswap $*"; cat; exit 7')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

function start(agent: 'claude' | 'codex', folder: string, args: string[], env: Record<string, string> = {}) {
  const { stdout, stderr, status } = spawnSync(join(BIN, agent), args, {
    cwd: join(root, folder),
    input: 'typed',
    encoding: 'utf8',
    env: { HOME: join(root, 'home'), PATH: `${root}/bin:/usr/bin:/bin`, SWAP_ACCOUNTS_DIR: join(root, 'state'), ...env }
  })
  return { stdout, stderr, status }
}
const recorded = () => (existsSync(join(root, 'state/sessions')) ? readFileSync(join(root, 'state/sessions'), 'utf8') : '')

test('runs the plain CLI untouched when no rule matches', () => {
  assert.deepEqual(start('claude', 'personal', ['-p', 'two words', '']), {
    stdout: 'claude [-p] [two words] [] cfg=\ntyped',
    stderr: '',
    status: 7
  })
  assert.equal(recorded(), '')
})

test('uses the work account in a work folder and its subfolders only', () => {
  assert.equal(start('claude', 'work', ['-c']).stdout, 'cswap run 1 --require-session -- -c\ntyped')
  assert.equal(start('codex', 'work/inside', ['resume', '--last']).stdout, 'xswap run 1 -- resume --last\ntyped')
  assert.match(start('claude', 'work-not', []).stdout, /^claude /)
})

test('each CLI uses its own account of the innermost folder', () => {
  writeFileSync(join(root, 'state/folders'), `${root}/work/inside\tpersonal\t3\n${root}/work\t2\t1\n`)
  assert.match(start('claude', 'work', []).stdout, /^cswap run 2 /)
  assert.match(start('codex', 'work', []).stdout, /^xswap run 1 /)
  assert.match(start('claude', 'work/inside', []).stdout, /^claude /)
  assert.match(start('codex', 'work/inside', []).stdout, /^xswap run 3 /)
})

test('runs the plain CLI on a machine with no state files', () => {
  rmSync(join(root, 'state'), { recursive: true })
  assert.deepEqual(start('claude', 'work', ['-c']), { stdout: 'claude [-c] cfg=\ntyped', stderr: '', status: 7 })
})

test('a resumed session keeps the account it was last used with', () => {
  writeFileSync(join(root, 'state/sessions'), `claude\t${ID}\tpersonal\nclaude\t${ID}\t1\ncodex\t${ID}\tpersonal\n`)
  assert.match(start('claude', 'personal', ['--resume', ID]).stdout, /^cswap run 1 /)
  assert.match(start('claude', 'personal', [`--resume=${ID}`]).stdout, /^cswap run 1 /)
  assert.match(start('codex', 'work', ['--yolo', 'resume', ID]).stdout, /^codex /)
})

test('an explicit choice wins and is remembered', () => {
  writeFileSync(join(root, 'state/sessions'), `claude\t${ID}\t1\n`)
  assert.match(start('claude', 'work', ['--resume', ID], { SWAP_ACCOUNT: 'personal' }).stdout, /^claude /)
  assert.match(start('claude', 'work', ['--resume', ID]).stdout, /^claude /)
  assert.match(start('claude', 'personal', [], { SWAP_ACCOUNT: '1' }).stdout, /^cswap run 1 /)
})

test("a fork starts with the original's account and leaves its record alone", () => {
  writeFileSync(join(root, 'state/sessions'), `claude\t${ID}\t1\ncodex\t${ID}\t1\n`)
  const before = recorded()
  assert.match(start('codex', 'personal', ['fork', ID]).stdout, /^xswap run 1 /)
  start('claude', 'personal', ['--resume', ID, '--fork-session'], { SWAP_ACCOUNT: 'personal' })
  assert.equal(recorded(), before)
})

test('remembers a new session once, and nothing that is not an id', () => {
  start('claude', 'work', [`--session-id=${ID}`])
  start('claude', 'work', [`--session-id=${ID}`])
  start('claude', 'work', ['--resume', 'a\tb'])
  start('claude', 'work', ['--resume', '--verbose'])
  start('codex', 'work', ['resume', '--last'])
  assert.equal(recorded(), `claude\t${ID}\t1\n`)
})

test('a work account that cannot start never falls back to personal', () => {
  program('cswap', 'echo "login expired" >&2; exit 1')
  assert.deepEqual(start('claude', 'work', []), { stdout: '', stderr: 'login expired\n', status: 1 })
  rmSync(join(root, 'bin/cswap'))
  // The wrapper also looks here, and a real cswap must never answer a test.
  if (existsSync('/opt/homebrew/bin/cswap')) return
  const missing = start('claude', 'work', [])
  assert.match(missing.stderr, /cswap is not installed/)
  assert.deepEqual([missing.stdout, missing.status], ['', 127])
})

test('personal drops a work login inherited from a work session, and keeps any other', () => {
  const swap = { CLAUDE_CONFIG_DIR: '/h/.claude-swap-backup/sessions/1-a' }
  assert.match(start('claude', 'personal', [], swap).stdout, /cfg=\n/)
  assert.match(start('claude', 'personal', [], { CLAUDE_CONFIG_DIR: '/h/mine' }).stdout, /cfg=\/h\/mine\n/)
  assert.match(start('codex', 'personal', [], { CODEX_HOME: '/h/codex-swap/accounts/1-A' }).stdout, /cfg=\n/)
})

test('does not call itself when its own folder is on PATH', () => {
  assert.match(start('claude', 'personal', [], { PATH: `${BIN.replace(/\/$/, '')}:${root}/bin:/usr/bin:/bin` }).stdout, /^claude /)
})

test('adds a Claude account with a login of its own, and leaves nothing of it', () => {
  const log = join(root, 'log')
  const says = (name: string) => `echo "${name} $* cfg=$CLAUDE_CONFIG_DIR key=$ANTHROPIC_API_KEY$CLAUDE_SECURESTORAGE_CONFIG_DIR" >>${log}`
  program('claude', `${says('claude')}; [ ! -e ${root}/cancel ] && touch "$CLAUDE_CONFIG_DIR/.claude.json"`)
  program('cswap', `${says('cswap')}; [ -e "$CLAUDE_CONFIG_DIR/.claude.json" ]`)
  program('security', `echo "security $*" >>${log}`)
  const scratch = join(root, 'state/signin')
  const add = () => {
    writeFileSync(log, '')
    const env = { HOME: join(root, 'home'), USER: 'ana', PATH: `${root}/bin:/usr/bin:/bin`, SWAP_ACCOUNTS_DIR: join(root, 'state') }
    const { status } = spawnSync('/bin/sh', [join(BIN, 'add-claude')], { env: { ...env, ANTHROPIC_API_KEY: 'x', CLAUDE_SECURESTORAGE_CONFIG_DIR: 'x', CLAUDE_CONFIG_DIR: '/other' } })
    return { status, said: readFileSync(log, 'utf8').trim().split('\n') }
  }
  // A sign-in that died half-way left its folder.
  mkdirSync(scratch)
  writeFileSync(`${scratch}.pid`, '999999')
  const item = `security delete-generic-password -a ana -s Claude Code-credentials-${createHash('sha256').update(scratch).digest('hex').slice(0, 8)}`
  assert.deepEqual(add(), { status: 0, said: [item, `claude auth login cfg=${scratch} key=`, `cswap add cfg=${scratch} key=`, item] })
  assert.deepEqual([existsSync(scratch), existsSync(`${scratch}.pid`)], [false, false])

  writeFileSync(join(root, 'cancel'), '')
  assert.deepEqual(add(), { status: 1, said: [item, `claude auth login cfg=${scratch} key=`, item] })
  // Another one still open is left alone.
  writeFileSync(`${scratch}.pid`, String(process.pid))
  assert.deepEqual(add(), { status: 1, said: [''] })
})
