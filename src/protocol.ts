import type { Account, Agent, Folder } from './accounts'
import type { Logins, Names } from './logins'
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
  /** What "Resume" uses: the last account, else the folder's. */
  next: Account
}

export interface State {
  workspace: { id: string; folder: string; accounts: Record<Agent, Account> } | null
  open: OpenSession[]
  folders: Folder[]
  names: Names
  marks: Marks
  /** What to paste in Orca's Command field. */
  commands: Record<Agent, string>
  /** Whether the last launch had that command; nothing before the first one. */
  connected: Partial<Record<Agent, boolean>>
}

declare module 'orca' {
  interface PluginRequests {
    /** `refresh` looks for sessions again instead of using the known ones. */
    state: { input: { locale: string; workspaceId: string | null; refresh: boolean }; output: State }
    /** Can ask the providers, so it is slower than `state`. */
    logins: { input: null; output: Logins }
    recent: { input: { workspaceId: string }; output: RecentSession[] }
    open: { input: { agent: Agent; account: Account; workspaceId: string; sessionId?: string }; output: null }
    focus: { input: { workspaceId: string; terminalId: string | null }; output: null }
    'folders.add': { input: { path: string }; output: null }
    'folders.remove': { input: { path: string }; output: null }
    'folders.set': { input: { path: string; agent: Agent; account: Account }; output: null }
    'marks.set': { input: Marks; output: null }
    install: { input: { agent: Agent; workspaceId: string }; output: null }
  }
  interface PluginPanelEvents {
    changed: null
  }
}
