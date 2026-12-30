import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import { isLinked, leftFolders, moveFolder, profileOf, runningClaude, type Running } from './history'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'swap-history-')))
process.on('exit', () => rmSync(root, { recursive: true, force: true }))
let homes = 0

/** A home with an account 1, whose folders are under /work, and a 2 under /two. */
function home() {
  const dir = join(root, String(++homes))
  const [one, two] = [profileOf(dir, '1', 'me+a@work.example'), profileOf(dir, '2', 'me@two.example')]
  for (const path of [join(dir, '.claude/projects'), one, two]) mkdirSync(path, { recursive: true })
  const kept = join(dir, '.claude/projects')
  const talk = (folder: string, id: string, cwd: string | null, at = kept) => {
    mkdirSync(join(at, folder), { recursive: true })
    const said = { type: 'user', message: { content: 'In "cwd":"/two" I said' } }
    writeFileSync(join(at, folder, `${id}.jsonl`), [{ type: 'mode' }, said, ...(cwd ? [{ ...said, cwd }, { cwd: '/elsewhere' }] : [])].map((line) => JSON.stringify(line)).join('\n'))
  }
  const accountOf = async (path: string) => (path.startsWith('/work') ? '1' : path.startsWith('/two') ? '2' : 'personal')
  const left = (running: Running[] = []) => leftFolders(dir, new Map([['1', one], ['2', two]]), accountOf, running)
  return { dir, one, two, kept, talk, left }
}

test('knows the folder cswap gives an account, and whether it is linked', async () => {
  const { dir, one, two, kept } = home()
  assert.equal(one, join(dir, '.claude-swap-backup/sessions/1-me_a@work.example'.replace('@', '_')))
  symlinkSync(kept, join(one, 'projects'))
  assert.deepEqual([await isLinked(dir, one), await isLinked(dir, two)], [true, null])
  mkdirSync(join(two, 'projects'))
  assert.equal(await isLinked(dir, two), false)
})

test('offers a folder only when all its conversations belong to one account', async () => {
  const { kept, talk, left } = home()
  talk('-work-api', 'a', '/work/api')
  talk('-work-api', 'b', '/work/api/sub')
  mkdirSync(join(kept, '-work-api/memory'))
  writeFileSync(join(kept, '-work-api/memory/MEMORY.md'), '')
  // The name says work, and the conversations do not.
  talk('-work-home', 'c', '/home/me')
  talk('-mixed', 'd', '/work/x')
  talk('-mixed', 'e', '/two/x')
  talk('-half', 'f', '/work/y')
  talk('-half', 'g', '/home/y')
  talk('-unknown', 'h', '/work/z')
  talk('-unknown', 'i', null)
  mkdirSync(join(kept, '-empty'))
  symlinkSync(join(kept, '-work-api'), join(kept, '-link'))
  assert.deepEqual(await left(), [
    { dir: '-work-api', path: '/work/api', account: '1', conversations: 2, memory: true, blocked: null, session: null }
  ])
})

test('moves a folder whole, with its memory, to a real folder of the account', async () => {
  const { dir, one, kept, talk, left } = home()
  talk('-work-api', 'a', '/work/api')
  mkdirSync(join(kept, '-work-api/memory'))
  await moveFolder(dir, one, '-work-api')
  assert.deepEqual(readdirSync(kept), [])
  assert.deepEqual(readdirSync(join(one, 'projects/-work-api')), ['a.jsonl', 'memory'])
  assert.deepEqual(await left(), [])
})

test('never moves through a link, nor to an account that never opened a session', async () => {
  const { dir, one, two, kept, talk, left } = home()
  talk('-work-api', 'a', '/work/api')
  talk('-two-web', 'b', '/two/web')
  symlinkSync(kept, join(one, 'projects'))
  rmSync(two, { recursive: true })
  assert.deepEqual((await left()).map(({ blocked }) => blocked), ['linked', 'linked'])
  for (const [profile, folder] of [[one, '-work-api'], [two, '-two-web']] as const) await assert.rejects(moveFolder(dir, profile, folder))
  assert.deepEqual(readdirSync(kept), ['-two-web', '-work-api'])
  // Nor through one that leads anywhere else.
  unlinkSync(join(one, 'projects'))
  mkdirSync(join(dir, 'other'))
  symlinkSync(join(dir, 'other'), join(one, 'projects'))
  assert.equal((await left())[1]!.blocked, 'linked')
  await assert.rejects(moveFolder(dir, one, '-work-api'))
  assert.deepEqual(readdirSync(join(dir, 'other')), [])
})

test('never writes over a folder the account already has, or joins them', async () => {
  const { dir, one, kept, talk, left } = home()
  talk('-work-api', 'old', '/work/api')
  talk('-work-api', 'new', '/work/api', join(one, 'projects'))
  assert.equal((await left())[0]!.blocked, 'exists')
  await assert.rejects(moveFolder(dir, one, '-work-api'))
  // An empty one too, which a rename alone would replace.
  mkdirSync(join(one, 'projects/-work-b'))
  talk('-work-b', 'b', '/work/b')
  await assert.rejects(moveFolder(dir, one, '-work-b'))
  assert.deepEqual([readdirSync(join(kept, '-work-api')), readdirSync(join(one, 'projects/-work-api'))], [['old.jsonl'], ['new.jsonl']])
})

test('leaves a folder with a session open in it, and names the session', async () => {
  const { dir, one, talk, left } = home()
  talk('-work-api', 'a', '/work/api')
  talk('-work-web', 'b', '/work/web')
  talk('-work-ios', 'c', '/work/ios')
  for (const path of [join(dir, '.claude/sessions'), join(one, 'sessions')]) mkdirSync(path)
  writeFileSync(join(dir, '.claude/sessions/10.json'), JSON.stringify({ sessionId: 'a', cwd: '/elsewhere', name: 'Fix it' }))
  // New, so it has no conversation yet.
  writeFileSync(join(one, 'sessions/11.json'), JSON.stringify({ sessionId: 'z', cwd: '/work/web' }))
  writeFileSync(join(one, 'sessions/12.json'), 'left by a process that ended')
  const running = await runningClaude(dir, (pid) => pid !== '12')
  assert.deepEqual(running.map(({ account }) => account), ['personal', '1'])
  assert.deepEqual((await left(running)).map(({ dir: name, blocked, session }) => [name, blocked, session]), [
    ['-work-api', 'open', 'Fix it'], ['-work-ios', null, null], ['-work-web', 'open', '']
  ])
})

test('a move that fails leaves the folder whole where it was', async () => {
  const { dir, one, kept, talk } = home()
  talk('-work-api', 'a', '/work/api')
  chmodSync(join(kept, '-work-api'), 0o555)
  await assert.rejects(moveFolder(dir, one, '-work-api'))
  chmodSync(join(kept, '-work-api'), 0o755)
  assert.match(readFileSync(join(kept, '-work-api/a.jsonl'), 'utf8'), /work/)
  assert.equal(existsSync(join(one, 'projects/-work-api')), false)
})
