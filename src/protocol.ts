import type { Account, Agent, Folder } from './accounts'
import type { Choice, Looks, Names } from './identity'
import type { Logins } from './logins'
import type { Marks } from './marks'

export interface OpenSession {
  key: string
  title: string
  agent: Agent
  workspaceId: string
  terminalId: string | null
  /** Null when the running process does not tell. */
  account: Account | null
  /** The account it was last used with, when it is not the one running now. */
  expected: Account | null
}

export interface RecentSession {
  sessionId: string
  title: string
  agent: Agent
  workspaceId: string
  updatedAt: number
  last: Account | null
  /** The accounts whose history has it, none when it is nowhere; null when any
   * can go on with it. */
  heldBy: Account[] | null
  /** What "Resume" uses: the last account, else the folder's. */
  next: Account
}

/** A folder of Claude conversations that stayed in the default login's history. */
export interface LeftFolder {
  /** Its name in ~/.claude/projects. */
  dir: string
  /** Where its conversations were opened. */
  path: string
  account: Account
  conversations: number
  memory: boolean
  /** Why it cannot move now. */
  blocked: 'linked' | 'exists' | 'open' | null
  /** The title of the session that is open in it. */
  session: string | null
}

export interface Conversations {
  /** The open sessions of each account, in Orca or not. */
  running: Partial<Record<Account, number>>
  /** Whether Claude's settings keep one memory for every account. */
  oneMemory: boolean
  left: LeftFolder[]
}

export interface State {
  workspace: { id: string; folder: string; accounts: Record<Agent, Account> } | null
  open: OpenSession[]
  folders: Folder[]
  names: Names
  looks: Looks
  marks: Marks
  /** What to paste in Orca's Command field. */
  commands: Record<Agent, string>
  /** Whether the last terminal had that command; nothing before the first one. */
  connected: Partial<Record<Agent, boolean>>
  /** The CLIs the person does not use, which the panel leaves out. */
  hidden: Agent[]
  /** What cswap is set to do at an account's next session; null when it does not tell. */
  sharesHistory: boolean | null
}

export type Copied = 'install' | 'upgrade' | 'chats' | 'save'

declare module 'orca' {
  interface PluginRequests {
    /** `refresh` looks for sessions again instead of using the known ones. */
    /** The workspace in view, also when Orca does not tell the panel its id. */
    focused: { input: null; output: string | null }
    state: { input: { locale: string; workspaceId: string | null; refresh: boolean }; output: State }
    /** Can ask the providers, so it is slower than `state`. */
    logins: { input: null; output: Logins }
    recent: { input: { workspaceId: string }; output: RecentSession[] }
    open: { input: { agent: Agent; account: Account; workspaceId: string; sessionId?: string }; output: null }
    focus: { input: { workspaceId: string; terminalId: string | null }; output: null }
    'folders.add': { input: { path: string }; output: null }
    'folders.remove': { input: { path: string }; output: null }
    'folders.set': { input: { path: string; accounts: Partial<Record<Agent, Account>> }; output: null }
    /** For the identity the account uses, which another CLI can share. */
    'looks.set': { input: { agent: Agent; account: Account; change: Choice }; output: null }
    'marks.set': { input: Marks; output: null }
    'agents.show': { input: { agent: Agent; shown: boolean }; output: null }
    /** What only the page of Claude's conversations shows. */
    conversations: { input: null; output: Conversations }
    /** Moves folders by their `dir`; the ones that cannot move now stay. */
    'conversations.move': { input: { account: Account; folders: string[] }; output: null }
    /** Changes cswap's own setting, so it holds outside Orca too. */
    'history.share': { input: { shared: boolean }; output: null }
    /** Codex only: the account keeps its new conversations to itself. */
    'history.separate': { input: { account: Account }; output: null }
    /** Opens a terminal where the person signs in. */
    add: { input: { agent: Agent; workspaceId: string }; output: null }
    /** Opens a terminal to sign in again; a default login that is saved goes by its number. */
    renew: { input: { agent: Agent; account: Account; workspaceId: string }; output: null }
    /** Copies what installs or upgrades the swap tool, what saves the default login in it, or what Orca's Command field takes. */
    copy: { input: { agent: Agent; what: Copied }; output: null }
  }
  interface PluginPanelEvents {
    changed: null
  }
}
