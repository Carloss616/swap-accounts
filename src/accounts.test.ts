import { assert, test } from 'orca/testing'
import { agentPids, CODEX_CHAT, ENVIRONMENT, folderOf, formatFolders, isChatOf, parseFolders, parseProcesses } from './accounts'

const ID = 'aaaaaaaa-0000-4000-8000-000000000001'

test('tells the account of each process from its environment', () => {
  const pids = agentPids('  10 claude\n  11 /opt/a b/codex\n  12 node\n  13 /x/claude\n  14 codex\n')
  assert.deepEqual([...pids], [['10', 'claude'], ['11', 'codex'], ['13', 'claude'], ['14', 'codex']])
  const args = ['1:   10 ', `1: --resume ${ID}`, '2:   11 ', '3:   13 ', '4:   14 '].join('\n')
  // Another line order: a process can end between the two readings.
  const environment = [
    '1:   11 ',
    '1: CODEX_HOME=/swap/x',
    '2:   10 ',
    '2: CLAUDE_CONFIG_DIR=/from/the/prompt',
    '2: CLAUDE_CONFIG_DIR=/h/.claude-swap-backup/sessions/1-me',
    '2: ORCA_TERMINAL_HANDLE=term_a',
    '3:   13 ',
    '3: CLAUDE_CONFIG_DIR=/h/other',
    '4:   14 ',
    '4: CODEX_HOME=/h/.codex'
  ].join('\n')
  const found = parseProcesses(args, environment, '', pids, '/h', { '/swap/x': '2' })
  assert.deepEqual(found.map((p) => p.account), ['1', '2', null, 'personal'])
  assert.equal(found[0]?.terminalId, 'term_a')
  assert.equal(found[0]?.sessionId, ID)
  assert.equal(found[0]?.resumed, true)
  assert.equal(found[1]?.resumed, false)
})

test('reads four variables and no other', () => {
  const chat = `/a b/chat-scratch/${'a'.repeat(32)}`
  const line = `10 codex CODEX_HOME=/c ANTHROPIC_API_KEY=secret MY_CODEX_HOME=/no SCRATCH=${chat} ORCA_CHAT_SCRATCH_DIR=${chat} ORCA_TERMINAL_HANDLE=t`
  const read = (pattern: string) => line.match(new RegExp(pattern, 'g'))?.map((f) => f.trim())
  assert.deepEqual(read(ENVIRONMENT), ['10', 'CODEX_HOME=/c', 'ORCA_TERMINAL_HANDLE=t'])
  assert.deepEqual(read(CODEX_CHAT), ['10', `ORCA_CHAT_SCRATCH_DIR=${chat}`])
})

test('matches a chat to its process', () => {
  const pane = 'structured-agent-session-1:f0bc7674-d464-4802-af05-452a0924d857'
  assert.ok(isChatOf(pane, 'f0bc7674d464f802ef05452a0924d857'))
  assert.ok(!isChatOf(pane, 'f0bc7674d464f802ef05452a0924d858'))
  assert.ok(!isChatOf(pane, undefined))
})

test('a line without accounts means the first of each, and is written back the same', () => {
  const before = '/a/api\n/a/web\n'
  assert.deepEqual(parseFolders(before), [
    { path: '/a/api', claude: '1', codex: '1' },
    { path: '/a/web', claude: '1', codex: '1' }
  ])
  assert.equal(formatFolders(parseFolders(before)), before)
  const mixed = '/a/api\n/a b/two\t3\tpersonal\n'
  assert.deepEqual(parseFolders(mixed)[1], { path: '/a b/two', claude: '3', codex: 'personal' })
  assert.equal(formatFolders(parseFolders(mixed)), mixed)
  assert.deepEqual(parseFolders(''), [])
})

test('the innermost folder decides', () => {
  const list = parseFolders('/a/work\n/a/work/client\t2\t3\n')
  assert.equal(folderOf('/a/work/client/src', list)?.claude, '2')
  assert.equal(folderOf('/a/work/client-b', list)?.claude, '1')
  assert.equal(folderOf('/a/work', list)?.claude, '1')
  assert.equal(folderOf('/a/workshop', list), undefined)
})
