import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  Code,
  EmptyState,
  env,
  Heading,
  host,
  IconButton,
  Image,
  Input,
  List,
  ListItem,
  Link,
  on,
  plugin,
  Progress,
  RadioGroup,
  read,
  RelativeTime,
  Row,
  Select,
  Separator,
  set,
  Skeleton,
  Stack,
  Text,
  type IconName,
  type OrcaNode,
  type PanelContext
} from 'orca'
import { AGENTS, FIRST, PERSONAL, SWAP, type Account, type Agent, type Folder } from './accounts'
import { daysLeft, OLD_USAGE, type Login, type Logins, type Usage } from './logins'
import { markTitle, PRESETS, type Marks, type Style, type Who } from './marks'
import type { OpenSession, RecentSession, State } from './protocol'
import { accountName, textFor } from './text'

const NAMES = { claude: 'Claude', codex: 'Codex' } as const
const MINUTE = 60_000

const state = atom<State | null>(null)
const workspaceId = atom<string | null>(null)
type View =
  | { page: 'main' | 'resume' | 'settings' | 'addFolder' }
  | { page: 'folder'; path: string }
  | { page: 'mark'; who: Who }
  | { page: 'chats'; agent: Agent }
const view = atom<View>({ page: 'main' })
const logins = atom<{ askedAt: number; of: Logins } | null>(null)
const recent = atom<RecentSession[] | null>(null)
const failure = atom<string | null>(null)
const busy = atom(false)
const newFolder = atom('newFolder', '')
/** Own mark text while it is typed; each save renames every open session. */
const drafts = atom<Partial<Record<Who, string>>>({})

async function load(refresh: boolean): Promise<void> {
  const id = read(workspaceId)
  const now = await plugin.request('state', { locale: env.locale, workspaceId: id, refresh }, { timeoutMs: 60_000 })
  if (id === read(workspaceId)) set(state, now)
}

async function loadLogins(): Promise<void> {
  set(logins, { askedAt: Date.now(), of: await plugin.request('logins', null, { timeoutMs: 60_000 }) })
}

async function loadRecent(): Promise<void> {
  const id = read(workspaceId)
  const list = id ? await plugin.request('recent', { workspaceId: id }) : []
  if (id === read(workspaceId)) set(recent, list)
}

function show(next: View): void {
  set(failure, null)
  set(view, next)
}

const fail = (error: unknown) => set(failure, error instanceof Error ? error.message : String(error))

async function act(action: () => Promise<unknown>): Promise<void> {
  set(busy, true)
  set(failure, null)
  try {
    await action()
  } catch (error) {
    fail(error)
  } finally {
    set(busy, false)
  }
}

export function setup(ctx: PanelContext): void {
  const updateLogins = () => {
    const known = read(logins)
    const fresh = known && Date.now() - known.askedAt < 5 * MINUTE
    // The cards say what they can without it.
    if (!fresh && read(ctx.visible)) void loadLogins().catch(() => null)
  }
  const update = () => void load(false).then(updateLogins, fail)
  const timer = setInterval(updateLogins, MINUTE)
  ctx.subscriptions.push(
    { dispose: () => clearInterval(timer) },
    plugin.on('changed', update),
    on('workspace.changed', ({ context }) => {
      const id = context?.workspaceId ?? null
      if (id === read(workspaceId)) return
      set(workspaceId, id)
      set(recent, null)
      if (read(view).page === 'resume') void act(loadRecent)
      update()
    })
  )
  void host
    .call('workspace.readContext')
    .then((context) => set(workspaceId, context?.workspaceId ?? null))
    .then(update, fail)
}

const refresh = () =>
  act(async () => {
    await load(true)
    await loadLogins()
  })

const open = (agent: Agent, account: Account, id: string, sessionId?: string) =>
  act(() => plugin.request('open', { agent, account, workspaceId: id, ...(sessionId ? { sessionId } : {}) }))

export default function Panel() {
  const now = read(state)
  const text = textFor(env.locale)
  const error = read(failure)
  const at = read(view)
  return (
    <Stack gap="md">
      {at.page === 'main' ? (
        <Row justify="between" align="center">
          <Heading level={2}>Swap Accounts</Heading>
          <Row gap="none">
            <IconButton icon="refresh" size="sm" variant="ghost" label={text.refresh} disabled={read(busy)} onPress={refresh} />
            <IconButton icon="settings" size="sm" variant="ghost" label={text.settings} onPress={() => show({ page: 'settings' })} />
          </Row>
        </Row>
      ) : (
        <Breadcrumb at={at} />
      )}
      {error && <Callout tone="danger">{error}</Callout>}
      {now ? <Page at={at} now={now} /> : !error && <Skeleton shape="block" label={text.loading} />}
    </Stack>
  )
}

function Page({ at, now }: { at: View; now: State }) {
  switch (at.page) {
    case 'main':
      return <Main now={now} />
    case 'resume':
      return <Resume />
    case 'settings':
      return <Settings now={now} />
    case 'addFolder':
      return <AddFolder />
    case 'folder':
      return <FolderPage now={now} path={at.path} />
    case 'mark':
      return <MarkPage now={now} who={at.who} />
    case 'chats':
      return <ChatsPage now={now} agent={at.agent} />
  }
}

const folderName = (path: string) => path.split('/').at(-1) || path

function Breadcrumb({ at }: { at: View }) {
  const text = textFor(env.locale)
  const top = at.page === 'settings' || at.page === 'resume'
  const here = {
    main: '',
    resume: text.resumeTitle,
    settings: text.settings,
    addFolder: text.addFolder,
    folder: at.page === 'folder' ? folderName(at.path) : '',
    mark: at.page === 'mark' ? text.sessions[at.who] : '',
    chats: at.page === 'chats' ? NAMES[at.agent] : ''
  }[at.page]
  return (
    <Row gap="xs" align="center" wrap>
      <Link onPress={() => show({ page: top ? 'main' : 'settings' })}>
        {top ? '‹ Swap Accounts' : `‹ Swap Accounts / ${text.settings}`}
      </Link>
      <Text muted>/</Text>
      <Text weight="semibold" truncate>
        {here}
      </Text>
    </Row>
  )
}

/** An account of one agent by its name, as the rest of the panel calls it. */
const nameOf = (agent: Agent, account: Account | null) =>
  accountName(textFor(env.locale), account, read(state)?.names[agent] ?? [])

/** The same with its number in front, unless the name already has it. */
function titleOf(agent: Agent, account: Account): string {
  const name = nameOf(agent, account)
  return account === PERSONAL || name === textFor(env.locale).account(account) ? name : `${account} · ${name}`
}

/** The folder's account first, the default login last. */
function accountsOf(now: State, agent: Agent): Account[] {
  const saved = read(logins)?.of[agent].saved ?? now.names[agent]
  const here = now.workspace?.accounts[agent] ?? PERSONAL
  return [...new Set([here, ...saved.map((s) => s.account), PERSONAL])]
}

function Main({ now }: { now: State }) {
  const text = textFor(env.locale)
  const changed = now.open.filter((session) => session.account && session.expected)
  const { workspace } = now
  if (!workspace) return <EmptyState icon="folder" title={text.noWorkspace} />
  const [claude, codex] = AGENTS.map((agent) => nameOf(agent, workspace.accounts[agent]))
  return (
    <>
      <Text size="sm" muted>
        {text.uses(workspace.folder, claude === codex ? claude! : `Claude ${claude} · Codex ${codex}`)}
      </Text>
      {changed.map((session) => (
        <Changed key={session.key} session={session} />
      ))}
      {AGENTS.map((agent) => (
        <Stack key={agent} gap="sm">
          <Row gap="sm" align="center">
            <AgentLogo agent={agent} size={24} />
            <Heading level={2}>{NAMES[agent]}</Heading>
          </Row>
          {accountsOf(now, agent).map((account) => (
            <AccountCard key={account} agent={agent} account={account} place={workspace} />
          ))}
          <MoreAccounts agent={agent} account={workspace.accounts[agent]} />
        </Stack>
      ))}
      <Separator />
      <List>
        <ListItem
          onPress={() => {
            show({ page: 'resume' })
            void act(loadRecent)
          }}
        >
          <Row justify="between" align="center">
            <Text size="sm">{text.resumeWith}</Text>
            <Text muted>›</Text>
          </Row>
        </ListItem>
      </List>
    </>
  )
}

function Icon({ name, size, alt = '' }: { name: string; size: number; alt?: string }) {
  return (
    <Box width={size} height={size} shrink={false}>
      <Image src={`assets/${name}.png`} alt={alt} />
    </Box>
  )
}

const AccountIcon = ({ account, size }: { account: Account; size: number }) => (
  <Icon name={account === PERSONAL ? 'personal' : 'work'} size={size} />
)

/** Codex's mark is one colour, so each theme has its own file. */
const AgentLogo = ({ agent, size, alt }: { agent: Agent; size: number; alt?: string }) => (
  <Icon name={agent === 'codex' ? `codex-${env.theme.colorScheme}` : agent} size={size} alt={alt} />
)

/** An account in small type: its icon always comes with its name. */
function AccountTag({ agent, account }: { agent: Agent; account: Account | null }) {
  return (
    <Row gap="xs" align="center">
      {account && <AccountIcon account={account} size={16} />}
      <Text size="xs" weight="medium">
        {nameOf(agent, account)}
      </Text>
    </Row>
  )
}

/** Whether the account's swap tool is known to lack it. */
const cannotOpen = (agent: Agent, account: Account) => {
  const known = read(logins)?.of[agent]
  const lost = known && (!known.installed || (known.saved && !known.saved.some((s) => s.account === account)))
  return read(busy) || (account !== PERSONAL && !!lost)
}

const isOld = ({ at }: Login) => !at || Date.now() - at > OLD_USAGE

function AccountCard({ agent, account, place }: { agent: Agent; account: Account; place: NonNullable<State['workspace']> }) {
  const text = textFor(env.locale)
  const known = read(logins)?.of[agent]
  const login = account === PERSONAL ? known?.personal : known?.saved?.find((s) => s.account === account)
  const here = place.accounts[agent] === account
  const title = titleOf(agent, account)
  const about = [login?.organization, login?.plan].filter(Boolean).join(' · ')
  return (
    <Box border={here ? 'accent' : true} radius="lg" padding="md" gap="sm">
      <Box direction="row" gap="sm" align="center">
        <AccountIcon account={account} size={36} />
        <Box grow minWidth={0}>
          <Row justify="between" align="center">
            <Text weight="semibold" truncate>
              {title}
            </Text>
            {here && <Badge tone="accent">{text.thisFolder}</Badge>}
          </Row>
          <Text size="sm" muted truncate>
            {login?.email ?? (account === PERSONAL ? text.defaultLogin : '')}
          </Text>
          {(about || (login?.email && account === PERSONAL)) && (
            <Text size="sm" muted truncate>
              {account === PERSONAL ? [text.defaultLogin, about].filter(Boolean).join(' · ') : about}
            </Text>
          )}
        </Box>
      </Box>
      {login?.usage.map((usage) => (
        <UsageBar key={String(usage.seconds)} usage={usage} label={text.usageOf(title)} />
      ))}
      {login?.at && isOld(login) && (
        <Text size="xs" muted>
          <RelativeTime at={login.at} />
        </Text>
      )}
      <Warnings agent={agent} account={account} login={login} />
      <Button
        icon="add"
        variant={here ? 'solid' : 'outline'}
        tone={here ? 'accent' : 'neutral'}
        tooltip={text.opensWith(NAMES[agent], title)}
        disabled={cannotOpen(agent, account)}
        onPress={() => open(agent, account, place.id)}
      >
        {text.newSession(NAMES[agent])}
      </Button>
    </Box>
  )
}

function UsageBar({ usage: { percent, seconds, spent }, label }: { usage: Usage; label: string }) {
  const money = (amount: number, currency: string) =>
    new Intl.NumberFormat(env.locale, { style: 'currency', currency, currencyDisplay: 'narrowSymbol' }).format(amount)
  const long = (amount: number, unit: 'day' | 'hour') =>
    new Intl.NumberFormat(env.locale, { style: 'unit', unit, unitDisplay: 'long', maximumFractionDigits: 0 }).format(amount)
  const span = seconds && (seconds < 86_400 ? long(seconds / 3600, 'hour') : long(seconds / 86_400, 'day'))
  return (
    <Stack gap="xs">
      <Progress label={span ? `${label}: ${span}` : label} labelHidden value={Math.min(percent, 100)} />
      <Row justify="between" align="center">
        <Text size="xs">{textFor(env.locale).used(percent)}</Text>
        <Text size="xs" muted>
          {spent ? `${money(spent.used, spent.currency)} / ${money(spent.limit, spent.currency)}` : (span ?? '')}
        </Text>
      </Row>
    </Stack>
  )
}

function Warnings({ agent, account, login }: { agent: Agent; account: Account; login: Login | undefined }) {
  const text = textFor(env.locale)
  const known = read(logins)?.of[agent]
  const days = login ? daysLeft(login, Date.now()) : null
  const inDays = (n: number) => new Intl.RelativeTimeFormat(env.locale, { numeric: 'auto' }).format(n, 'day')
  const saved = account !== PERSONAL
  return (
    <>
      {saved && known && !known.installed && <Warning>{text.missing(SWAP[agent])}</Warning>}
      {saved && known?.saved && !login && <Warning>{text.noAccount(SWAP[agent], account)}</Warning>}
      {login?.sameAs && <Warning danger>{text.sameAs(titleOf(agent, login.sameAs))}</Warning>}
      {login?.signedOut ? (
        <Warning danger={saved}>{text.signedOut}</Warning>
      ) : (
        days !== null && <Warning danger={days < 0}>{days < 0 ? text.ended : text.ends(inDays(days))}</Warning>
      )}
      {login?.noUsage && !login.signedOut && isOld(login) && (
        <Warning>{login.noUsage === 'expired' ? text.refreshLogin(NAMES[agent]) : text.noUsage}</Warning>
      )}
    </>
  )
}

function Warning({ danger = false, children }: { danger?: boolean; children: string }) {
  return (
    <Box border={danger ? 'danger' : 'warning'} radius="md" paddingX="sm" paddingY="xs">
      <Text size="sm">{children}</Text>
    </Box>
  )
}

/** Under an agent's cards: how to get the saved accounts it has not got. */
function MoreAccounts({ agent, account }: { agent: Agent; account: Account }) {
  const text = textFor(env.locale)
  const known = read(logins)?.of[agent]
  const id = read(workspaceId)
  const tool = SWAP[agent]
  if (known?.installed === false) {
    return (
      <Stack gap="xs">
        {account === PERSONAL && (
          <Text size="xs" muted>
            {text.noTool(tool)}
          </Text>
        )}
        <Button size="sm" disabled={!id || read(busy)} onPress={() => id && act(() => plugin.request('install', { agent, workspaceId: id }))}>
          {text.install(tool)}
        </Button>
      </Stack>
    )
  }
  return (
    known?.saved?.length === 0 && (
      <Text size="xs" muted>
        {text.noSaved(tool)}
      </Text>
    )
  )
}

/** An open session on another account than the one it was last used with. */
function Changed({ session }: { session: OpenSession }) {
  const { title, agent, account, expected, workspaceId: place, terminalId } = session
  return (
    <Box border="warning" radius="md">
      <List>
        <ListItem
          title={title || NAMES[agent]}
          onPress={() => act(() => plugin.request('focus', { workspaceId: place, terminalId }))}
        >
          <Text size="sm">{textFor(env.locale).changed(nameOf(agent, account), nameOf(agent, expected))}</Text>
        </ListItem>
      </List>
    </Box>
  )
}

interface BlockRow {
  key: string
  /** One of Orca's icons, or an image of 16 px. */
  icon: IconName | { image: OrcaNode }
  label: string
  value?: OrcaNode
  onPress?: () => void
}

/** Rows as in Orca's own settings. */
function Block({ title, rows }: { title: string; rows: BlockRow[] }) {
  return (
    <Stack gap="xs">
      <Box paddingX="sm">
        <Text size="sm" muted>
          {title}
        </Text>
      </Box>
      <Box background="muted" radius="lg" paddingY="xs">
        <List label={title}>
          {rows.map(({ key, icon, label, value, onPress }, n) => (
            <ListItem key={key} icon={typeof icon === 'string' ? icon : undefined} onPress={onPress}>
              <WithImage image={typeof icon === 'string' ? null : icon.image} divider={n < rows.length - 1}>
                <Box direction="row" gap="sm" align="center">
                  <Box grow minWidth={0}>
                    <Text truncate>{label}</Text>
                  </Box>
                  {value && (
                    <Box shrink={false} maxWidth="60%">
                      {typeof value === 'string' ? (
                        <Text muted truncate>
                          {value}
                        </Text>
                      ) : (
                        value
                      )}
                    </Box>
                  )}
                  <Text muted>›</Text>
                </Box>
              </WithImage>
            </ListItem>
          ))}
        </List>
      </Box>
    </Stack>
  )
}

/** Puts a row's image where Orca draws icons, and the line under the text. */
function WithImage({ image, divider, children }: { image: OrcaNode; divider: boolean; children: OrcaNode }) {
  const body = (
    <Box grow minWidth={0} gap="md">
      {children}
      {divider && <Separator />}
    </Box>
  )
  return image ? (
    <Box direction="row" gap="sm" align="start">
      <Box height={20} shrink={false} justify="center">
        {image}
      </Box>
      {body}
    </Box>
  ) : (
    body
  )
}

function Resume() {
  const text = textFor(env.locale)
  const list = read(recent)
  if (!list) return !read(failure) && <Skeleton lines={4} label={text.loading} />
  if (!list.length) return <Text muted>{text.noRecent}</Text>
  return (
    <Stack gap="sm">
      <Box background="muted" radius="lg" paddingY="xs">
        <List label={text.resumeWith}>
          {list.map((s, n) => {
            const saved = read(state)?.names[s.agent].map((name) => name.account) ?? []
            const others = [...new Set([...(saved.length ? saved : [FIRST]), PERSONAL])].filter((account) => account !== s.next)
            const resume = (account: Account) => open(s.agent, account, s.workspaceId, s.sessionId)
            return (
              <ListItem key={`${s.agent} ${s.sessionId}`}>
                <WithImage image={<AgentLogo agent={s.agent} size={16} />} divider={n < list.length - 1}>
                  <Stack gap="xs">
                    <Text truncate>{s.title}</Text>
                    <Row gap="xs" align="center" wrap>
                      <AccountTag agent={s.agent} account={s.last} />
                      <Text size="xs" muted>
                        {NAMES[s.agent]} <RelativeTime at={s.updatedAt} />
                      </Text>
                    </Row>
                    <Row gap="xs" wrap>
                      <Button size="xs" disabled={cannotOpen(s.agent, s.next)} onPress={() => resume(s.next)}>
                        {text.resume(nameOf(s.agent, s.next))}
                      </Button>
                      {others.map((other) => (
                        <Button key={other} size="xs" variant="ghost" disabled={cannotOpen(s.agent, other)} onPress={() => resume(other)}>
                          {text.resumeOther(nameOf(s.agent, other))}
                        </Button>
                      ))}
                    </Row>
                  </Stack>
                </WithImage>
              </ListItem>
            )
          })}
        </List>
      </Box>
      <Text size="xs" muted>
        {text.codexChats}
      </Text>
    </Stack>
  )
}

function Settings({ now }: { now: State }) {
  const text = textFor(env.locale)
  return (
    <>
      <Block
        title={text.folders}
        rows={[
          ...now.folders.map(
            (folder): BlockRow => ({
              key: folder.path,
              icon: 'folder',
              label: folderName(folder.path),
              value: <FolderAccounts folder={folder} />,
              onPress: () => show({ page: 'folder', path: folder.path })
            })
          ),
          { key: 'add', icon: 'add', label: text.addFolder, onPress: () => show({ page: 'addFolder' }) }
        ]}
      />
      <Block
        title={text.marks}
        rows={(['work', 'personal'] as const).map((who) => ({
          key: who,
          icon: { image: <AccountIcon account={who === 'work' ? FIRST : PERSONAL} size={16} /> },
          label: text.sessions[who],
          value: markTitle(now.marks[who], who, text[who], '').trim() || text.noMark,
          onPress: () => show({ page: 'mark', who })
        }))}
      />
      <Block
        title={text.chats}
        rows={AGENTS.map((agent) => ({
          key: agent,
          icon: { image: <AgentLogo agent={agent} size={16} /> },
          label: NAMES[agent],
          value: { true: text.ready, false: text.needsSetup, undefined: undefined }[`${now.connected[agent]}`],
          onPress: () => show({ page: 'chats', agent })
        }))}
      />
    </>
  )
}

/** The account of a folder; with two, the logos say which is whose. */
function FolderAccounts({ folder }: { folder: Folder }) {
  const [claude, codex] = AGENTS.map((agent) => nameOf(agent, folder[agent]))
  if (claude === codex) return <Text muted truncate>{claude}</Text>
  return (
    <Row gap="xs" align="center">
      {AGENTS.map((agent) => (
        <Row key={agent} gap="xs" align="center">
          <AgentLogo agent={agent} size={14} alt={NAMES[agent]} />
          <Text muted truncate>
            {nameOf(agent, folder[agent])}
          </Text>
        </Row>
      ))}
    </Row>
  )
}

function AddFolder() {
  const text = textFor(env.locale)
  const add = () =>
    act(async () => {
      await plugin.request('folders.add', { path: read(newFolder) })
      set(newFolder, '')
      show({ page: 'settings' })
    })
  return (
    <Stack gap="sm">
      <Input
        label={text.folderPath}
        placeholder="~/Documents/…"
        value={read(newFolder)}
        onChange={(value) => set(newFolder, value)}
        onSubmit={add}
      />
      <Button icon="add" disabled={!read(newFolder).trim() || read(busy)} onPress={add}>
        {text.add}
      </Button>
      <Text size="xs" muted>
        {text.foldersHelp}
      </Text>
    </Stack>
  )
}

function FolderPage({ now, path }: { now: State; path: string }) {
  const text = textFor(env.locale)
  const folder = now.folders.find((other) => other.path === path)
  const remove = () =>
    act(async () => {
      await plugin.request('folders.remove', { path })
      show({ page: 'settings' })
    })
  if (!folder) return <Text muted>{text.noFolder}</Text>
  return (
    <Stack gap="md">
      <Text size="sm" muted>
        {path}
      </Text>
      <Box background="muted" radius="lg" padding="md" gap="md">
        {AGENTS.map((agent) => (
          <Box key={agent} direction="row" gap="sm" align="center">
            <AgentLogo agent={agent} size={16} />
            <Box grow minWidth={0}>
              <FolderAccount agent={agent} folder={folder} saved={now.names[agent].map((n) => n.account)} />
            </Box>
          </Box>
        ))}
      </Box>
      <Button tone="danger" variant="outline" disabled={read(busy)} onPress={remove}>
        {text.remove}
      </Button>
    </Stack>
  )
}

/** The choice of account, only where there is one to make. */
function FolderAccount({ agent, folder, saved }: { agent: Agent; folder: Folder; saved: Account[] }) {
  const { path } = folder
  if (saved.length < 2 && (!saved.length || folder[agent] === saved[0])) {
    return (
      <Row justify="between" align="center">
        <Text>{NAMES[agent]}</Text>
        <Text muted>{nameOf(agent, folder[agent])}</Text>
      </Row>
    )
  }
  return (
    <Select
      label={NAMES[agent]}
      value={folder[agent]}
      options={[...new Set([...saved, folder[agent], PERSONAL])].map((account) => ({ value: account, label: titleOf(agent, account) }))}
      onChange={(account) => act(() => plugin.request('folders.set', { path, agent, account }))}
    />
  )
}

function MarkPage({ now, who }: { now: State; who: Who }) {
  const text = textFor(env.locale)
  const saved = now.marks[who]
  const style = { ...saved, custom: read(drafts)[who] ?? saved.custom }
  const save = (next: Style) => {
    const marks: Marks = { ...now.marks, [who]: next }
    set(state, { ...now, marks })
    void act(() => plugin.request('marks.set', marks))
  }
  const example = (preset: Style['preset']) => markTitle({ ...style, preset }, who, text[who], text.example)
  return (
    <Stack gap="md">
      <Box background="muted" radius="lg" padding="md">
        <RadioGroup
          label={text.sessions[who]}
          labelHidden
          value={style.preset}
          options={PRESETS.map((preset) => ({
            value: preset,
            label: preset === 'none' ? text.noMark : preset === 'custom' ? text.custom : example(preset)
          }))}
          onChange={(preset) => save({ ...style, preset: preset as Style['preset'] })}
        />
      </Box>
      {style.preset === 'custom' && (
        <Stack gap="xs">
          <Input
            label={text.custom}
            value={style.custom}
            maxLength={24}
            onChange={(custom) => set(drafts, { ...read(drafts), [who]: custom })}
            onSubmit={() => save(style)}
          />
          {style.custom !== saved.custom && (
            <Button size="sm" onPress={() => save(style)}>
              {text.apply}
            </Button>
          )}
          <Code>{example('custom')}</Code>
        </Stack>
      )}
      <Text size="xs" muted>
        {text.marksHelp}
      </Text>
    </Stack>
  )
}

function ChatsPage({ now, agent }: { now: State; agent: Agent }) {
  const text = textFor(env.locale)
  const ready = now.connected[agent]
  return (
    <Stack gap="sm">
      <Text size="sm">{ready ? text.chatsReady : text.chatsHelp}</Text>
      {!ready && <Text size="sm">{text.chatsSteps(NAMES[agent])}</Text>}
      <Code block>{now.commands[agent]}</Code>
      <Text size="xs" muted>
        {text.chatsSeen}
      </Text>
    </Stack>
  )
}
