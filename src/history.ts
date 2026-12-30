import { createReadStream } from 'node:fs'
import { lstat, mkdir, readdir, readFile, realpath, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { PERSONAL, type Account } from './accounts'
import type { LeftFolder } from './protocol'

const PROFILES = '.claude-swap-backup/sessions'

/** The folder cswap gives an account, with the name cswap makes of its email. */
export const profileOf = (home: string, account: Account, email: string) =>
  join(home, PROFILES, `${account}-${email.normalize('NFC').replace(/[^\w.-]/gu, '_')}`)

/** Only a missing file is an answer; any other failure stops what asked. */
const ifThere = <T>(answer: Promise<T>, fallback: T): Promise<T> =>
  answer.catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return fallback
    throw error
  })

const kindOf = (path: string) =>
  ifThere(lstat(path).then((it) => (it.isSymbolicLink() ? 'link' : it.isDirectory() ? 'folder' : 'other')), 'none')

/** Whether a profile's conversations are the default login's; null without any. */
export async function isLinked(home: string, profile: string): Promise<boolean | null> {
  const [own, shared] = await Promise.all([profile, join(home, '.claude')].map((dir) => realpath(join(dir, 'projects')).catch(() => null)))
  return own ? own === shared : null
}

export interface Running {
  sessionId: string
  cwd: string | null
  title: string
  account: Account | null
}

/** From the file Claude keeps for each process, also for those outside Orca. */
export async function runningClaude(home: string, isClaude: (pid: string) => boolean): Promise<Running[]> {
  const profiles = await ifThere(readdir(join(home, PROFILES)), [])
  const dirs = [['.claude', PERSONAL], ...profiles.map((name) => [join(PROFILES, name), /^\d+(?=-)/.exec(name)?.[0] ?? null])] as [string, Account | null][]
  const found = await Promise.all(
    dirs.map(async ([dir, account]) => {
      const files = (await ifThere(readdir(join(home, dir, 'sessions')), [])).filter((name) => name.endsWith('.json') && isClaude(name.slice(0, -5)))
      return Promise.all(
        files.map(async (name) => {
          const text = await ifThere(readFile(join(home, dir, 'sessions', name), 'utf8'), null)
          if (!text) return []
          const { sessionId, cwd, name: title } = JSON.parse(text)
          return [{ sessionId: String(sessionId), cwd: String(cwd), title: title ? String(title) : '', account }]
        })
      )
    })
  )
  return found.flat(2)
}

/** Kept: it never changes, and hundreds of files take seconds the first time. */
const cwds = new Map<string, string>()
async function cwdOf(file: string): Promise<string | null> {
  if (cwds.has(file)) return cwds.get(file)!
  const input = createReadStream(file)
  try {
    for await (const line of createInterface({ input })) {
      if (!line.includes('"cwd"')) continue
      const { cwd } = JSON.parse(line)
      if (typeof cwd !== 'string') continue
      cwds.set(file, cwd)
      return cwd
    }
  } catch {
    // Cut or unreadable: its folder is not known, so it stays where it is.
  } finally {
    input.destroy()
  }
  return null
}

/** The folders in ~/.claude whose conversations all belong to one of `profiles`. */
export async function leftFolders(
  home: string,
  profiles: Map<Account, string>,
  accountOf: (path: string) => Promise<Account>,
  running: Running[]
): Promise<LeftFolder[]> {
  const root = join(home, '.claude/projects')
  const look = async (dir: string): Promise<LeftFolder[]> => {
    const files = (await readdir(join(root, dir))).filter((name) => name.endsWith('.jsonl'))
    const paths = new Set<string>()
    let account: Account | undefined
    for (const file of files) {
      const cwd = await cwdOf(join(root, dir, file))
      if (!cwd) return []
      if (paths.has(cwd)) continue
      paths.add(cwd)
      const its = await accountOf(cwd)
      if (!profiles.has(its) || (account && its !== account)) return []
      account = its
    }
    if (!account) return []
    const profile = profiles.get(account)!
    const [projects, target, memory] = await Promise.all([
      kindOf(join(profile, 'projects')),
      kindOf(join(profile, 'projects', dir)),
      ifThere(readdir(join(root, dir, 'memory')), [])
    ])
    const open = running.find(({ sessionId, cwd }) => files.includes(`${sessionId}.jsonl`) || (cwd && paths.has(cwd)))
    const isReady = projects === 'folder' || (projects === 'none' && (await kindOf(profile)) === 'folder')
    return [
      {
        dir,
        path: [...paths][0]!,
        account,
        conversations: files.length,
        memory: memory.length > 0,
        blocked: !isReady ? 'linked' : target !== 'none' ? 'exists' : open ? 'open' : null,
        session: open?.title ?? null
      }
    ]
  }
  const dirs = (await ifThere(readdir(root, { withFileTypes: true }), [])).filter((entry) => entry.isDirectory())
  return (await Promise.all(dirs.map(({ name }) => name).sort().map(look))).flat()
}

/** A rename moves all or nothing, and fails rather than cross to another disk. */
export async function moveFolder(home: string, profile: string, dir: string): Promise<void> {
  const projects = join(profile, 'projects')
  await mkdir(projects).catch(() => null)
  if ((await kindOf(projects)) !== 'folder') throw new Error(`${projects} is not a folder of its own`)
  if ((await kindOf(join(projects, dir))) !== 'none') throw new Error(`${join(projects, dir)} exists`)
  await rename(join(home, '.claude/projects', dir), join(projects, dir))
}
