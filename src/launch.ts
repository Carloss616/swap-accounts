import { PERSONAL, SWAP, type Account, type Agent } from './accounts'

export const quote = (text: string) =>
  /^[\w./:@%+-][\w./:@%+=,-]*$/.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`

const WORD = /^(?:[\w./:@%+=,-]|'[^']*'|\\'|"'")+(?=\s|$)/
const unquote = (word: string) => word.replace(/'([^']*)'|\\'|"'"/g, (_, text) => text ?? "'")

/** Only the quotes the words need; untouched when they use more of the shell. */
function tidy(args: string): string {
  const words: string[] = []
  for (let rest = args.trim(); rest; ) {
    const [word] = WORD.exec(rest) ?? []
    if (!word) return args.trim()
    words.push(quote(unquote(word)))
    rest = rest.slice(word.length).trimStart()
  }
  return words.join(' ')
}

export interface Command {
  program: string
  args: string
}

/** Null when the line does not start with the agent's own program. */
export function parseCommand(command: string, agent: Agent): Command | null {
  const [word] = WORD.exec(command.trim()) ?? []
  const program = word && unquote(word)
  if (!program || program.split('/').at(-1) !== agent) return null
  return { program, args: tidy(command.trim().slice(word.length)) }
}

/** Whether the owner's own command already names a saved account. */
export const picksAccount = (command: string) => /^\s*(\S*\/)?(cswap|xswap)\s/.test(command)

export interface Resume {
  sessionId: string
  /** Continue a copy of the session. */
  fork?: boolean
}

export function withResume({ program, args }: Command, agent: Agent, resume?: Resume): Command {
  if (!resume) return { program, args }
  const { sessionId, fork } = resume
  const more = agent === 'claude' ? `--resume ${sessionId}${fork ? ' --fork-session' : ''}` : `${fork ? 'fork' : 'resume'} ${sessionId}`
  return { program, args: args ? `${args} ${more}` : more }
}

/** The session a launch line goes on with, which keeps its account. */
export function resumedIn(args: string): string | undefined {
  // A prompt can name a session too.
  const flags = args.replace(/'([^']*)'/g, (word, text) => (/\s/.test(text) ? "''" : text)).split(/(?:^|\s)--(?=\s)/)[0]!
  return /(?:^|\s)(?:--resume[ =]|-r |resume |fork )([0-9a-f-]{36})(?=\s|$)/.exec(flags)?.[1]
}

/** What a person would type for this account. */
export function shortLine(agent: Agent, account: Account, program: string, args: string): string {
  if (account !== PERSONAL) {
    // Orca's shell adds it to a bare `codex`: another tab's server could answer.
    const own = agent === 'codex' && !/(^|\s)(--no-daemon|--remote|agents|queue)(\s|=|$)/.test(args) ? '--no-daemon' : ''
    const rest = [own, args].filter(Boolean).join(' ')
    return `${SWAP[agent]} run ${account}${rest && ` -- ${rest}`}`
  }
  const line = [quote(program), args].filter(Boolean).join(' ')
  // The `;` stops Orca's long --plugin-dir, also in CLAUDE_CODE_PLUGIN_DIRS.
  return agent === 'claude' ? `${line};` : line
}
