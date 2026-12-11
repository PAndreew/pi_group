export type Role = "admin" | "member"
export type Access = "read" | "write"
export type EffectiveAccess = "admin" | "owner" | Access

export interface SessionDefaults {
  harness: string
  model: { provider: string; id: string }
  thinkingLevel: string
  autoTitle?: boolean
  useModelPerMessage?: boolean
  fallbackModel?: { provider: string; id: string }
}

export interface User {
  id: string
  username: string
  role: Role
  createdAt: string
  sessionDefaults?: SessionDefaults
}

export interface Harness {
  id: string
  label: string
  description: string
  durable: boolean
  ok: boolean
  reason?: string
}

export interface ModelInfo {
  provider: string
  id: string
  name: string
  thinkingLevels?: string[];
  reasoning?: boolean
  contextWindow?: number
  input?: string[]
}

export interface FsEntry {
  name: string
  path: string
  type: "dir" | "file"
  symlink: boolean
  size: number
  mtime: number
  broken?: boolean
}

export interface SessionSummary {
  key: string
  harness: string
  id: string
  path: string
  name?: string
  firstMessage?: string
  createdAt: string
  updatedAt: string
  messageCount: number
  live: boolean
  running: boolean
  pinned: boolean
  memoryPrivate?: boolean
  keepLive?: boolean
  archivedAt?: string
  deleteBlockedReason?: string
  owner?: string
  visibility: "private" | "shared"
  shares: { userId: string; username: string; access: Access }[]
  projectId?: string
  access?: EffectiveAccess
}

export interface ContextPolicy {
  trimHours: number
  windowHours: number
}

export interface MemoryModelSettings {
  /** Minutes between a project's memory syncs. */
  syncMinutes: number
  /** The model a sync run by the caller would use now. */
  current?: { provider: string; id: string }
  /** `configured` is the admin's pick; without it a sync uses `cheapest`. */
  providers: { provider: string; configured?: string; cheapest?: string; models: { id: string; name: string; cost?: { input: number; output: number } }[] }[]
}

export interface ProjectMemoryStatus {
  /** What agents see of long conversations: old turns trimmed after `trimHours`, older than `windowHours` left out (0 = off). */
  context: ContextPolicy
  /** When a sync last read new conversations into memory. */
  lastRun?: string
  /** A sync is running now. */
  syncing: boolean
  /** When the next hourly sync is due. */
  nextSync: string
  error?: string
  /** A few orienting sentences at the top of the master. */
  overview: string
  overviewMax: number
  topics: MemoryTopicInfo[]
  maxTopics: number
  /** Characters per topic. */
  topicMax: number
  /** A master from before topics still waits to be split into topics by the next update. */
  legacy: boolean
}

export interface MemoryTopicInfo {
  slug: string
  title: string
  description: string
  updatedAt: string
  size: number
}

export interface MemoryTopic extends Omit<MemoryTopicInfo, "size"> {
  body: string
}

/** A pi AgentMessage; loose on purpose, harnesses may add roles. */
export type AgentMessage = { role: string; timestamp?: number; author?: { id: string; username: string }; browserQuestionId?: string; [key: string]: any }

export interface ExtensionDialog {
  id: string
  method: "select" | "confirm" | "input" | "editor"
  title?: string
  message?: string
  options?: string[]
  placeholder?: string
  prefill?: string
}

export interface SessionState {
  messages: AgentMessage[]
  partial: AgentMessage | null
  toolOutputs: Record<string, string>
  runningTools: string[]
  running: boolean
  model?: { provider: string; id: string }
  thinkingLevel?: string
  queue: { steering: string[]; followUp: string[] }
  notice?: { level: "info" | "warn" | "error"; text: string }
  dialogs: ExtensionDialog[]
  name?: string
  live: boolean
  /** Prompts that will be deleted once the current run ends. */
  pendingDeletes?: { timestamp?: number; text: string }[]
  /** Runtimes with permission modes (Claude Code). */
  permission?: PermissionState
  /** Processes the runtime itself runs in the background during the turn (Claude Code's background shells). */
  backgroundTasks?: BackgroundTask[]
}

export interface BackgroundTask {
  id: string
  description: string
  type?: string
  startedAt: string
  toolCallId?: string
}

export type PermissionMode = "auto" | "manual"
export type PermissionDecision = "allow" | "allow-session" | "deny"
export interface PermissionState {
  mode: PermissionMode
  /** The last auto run had a tool call refused. */
  blocked?: { tool: string; detail: string }
  /** A tool call waiting for approval. */
  pending?: { id: string; tool: string; detail: string; description?: string }
}

/** A user's own model endpoint (server/src/endpoints.ts). The token never comes back. */
export interface CustomEndpoint {
  id: string
  name: string
  anthropicUrl?: string
  openaiUrl?: string
  hasToken: boolean
  headers: Record<string, string>
  models: { id: string; api: "anthropic" | "openai" }[]
  pi: boolean
  claudeModel?: string
  claudeFastModel?: string
}
export type CustomEndpointInput = Omit<CustomEndpoint, "id" | "hasToken"> & { token?: string }

export interface RemoteMachine {
  id: string
  name: string
  alias?: string
  host?: string
  user?: string
  port?: number
  identityFile?: string
  source: "ssh-config" | "manual"
  ssh: string
  status: { state: "online" | "auth" | "offline" | "unknown"; checkedAt?: string; detail?: string }
}

export type RemoteMachineInput = { name: string; host: string; user?: string; port?: number; identityFile?: string }

export interface VaultSecret {
  key: string
  description: string
  createdAt: string
  updatedAt: string
}

export interface Interaction {
  id: string
  sessionKey: string
  toolCallId: string
  createdAt: string
  spec: { version: 1; type: "single_choice" | "multi_choice"; title: string; description?: string; options: { id: string; label: string; description?: string }[]; submitLabel?: string }
  status: "pending" | "answered" | "cancelled" | "expired"
  selected?: string[]
  respondent?: { id: string; username: string }
}

export interface SessionTools {
  tools: { name: string; description?: string; origin?: string }[]
  toolsNote?: string
  /** Extension commands, prompt templates and skills; absent unless the session is running. */
  commands?: { name: string; description?: string; source: string; path?: string }[]
  resources: { kind: "package" | "extension" | "skill" | "prompt"; name: string; scope: "user" | "project"; path?: string; description?: string }[]
}

export interface McpServer {
  name: string
  scope?: string
  transport?: string
  enabled: boolean
  state?: string
  tools?: string[]
  error?: string
  target?: string
}

export interface MonitorSession {
  key: string
  name: string
  harness: string
  path: string
  running: boolean
  viewers: number
  lastActivity: string
  messages: number
  model?: string
  pinned: boolean
  pid?: number
  processes?: number
  rssBytes?: number
  cpuPercent?: number
  storageBytes?: number
  sharedStorage?: boolean
  tokens?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; total?: number }
  cost?: number
}

/** Token totals of a group of model calls; `input` is the uncached part, cache hits are `cacheRead`. */
export interface UsageTotals {
  calls: number
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  reasoning: number
  cost: number
}

export interface UsageReport {
  since: string
  until: string
  totals: UsageTotals
  days: (UsageTotals & { date: string })[]
  models: (UsageTotals & { provider?: string; model?: string })[]
  sessions: (UsageTotals & { key: string; name: string; path: string; lastAt: number })[]
  /** Harnesses whose sessions keep no per-call usage. */
  untracked: string[]
}

export interface MonitorReport {
  at: string
  system: {
    hostname: string
    platform: string
    uptimeSec: number
    cpus: number
    /** Share of all cores busy since the previous refresh. */
    cpuPercent?: number
    loadAvg?: number[]
    memTotal: number
    memAvailable: number
    disk?: { free: number; total: number }
    processInfo: boolean
  }
  server: { pid: number; uptimeSec: number; rssBytes: number; heapUsedBytes: number; cpuPercent: number; eventLoopLagMs: number; node: string }
  storage: { piSessions: { bytes: number; files: number }; durable: { bytes: number; files: number } }
  sessions: MonitorSession[]
}

export type PiStatus = "working" | "done" | "error" | "aborted"

/** A chat message in pi's message shape; pi's own carry a status while it works. */
export interface ChatMessage {
  agentId?: string
  id: number
  chatId: string
  message: AgentMessage
  status?: PiStatus
  sessionKey?: string
  createdAt: string
  editedAt?: string
  /** Emoji → ids of the people who reacted. */
  reactions?: Record<string, string[]>
}

export interface Chat {
  id: string
  title: string
  folder: string
  projectId?: string
  sessionKey?: string
  pi: boolean
  members: { id: string; username: string }[]
  updatedAt: string
}

/** The home screen list: chats with people, and sessions shown as pi-only chats. */
type ListedInProject = { projectId: string; canMove: boolean; /** The project a move waits to go to, for approval by the people in it. */ moving?: string }
export type ChatListItem =
  | ({ kind: "chat"; id: string; title: string; folder: string; pi: boolean; canDelete?: boolean; members: { id: string; username: string }[]; running: boolean; updatedAt: string; unread: number; last?: { author: string; text: string } } & ListedInProject)
  | ({ kind: "session"; id: string; title: string; folder: string; harness: string; running: boolean; live: boolean; updatedAt: string; memory: boolean; canDelete?: boolean; deleteBlockedReason?: string } & ListedInProject)

/** What sessions and chats are grouped by within a tenant; General is the default. */
export interface Project {
  canInviteRemote?: boolean
  id: string
  name: string
  /** Its own folder: new sessions start here and uploads land here. */
  folder: string
  /** Existing folders linked to it; sessions working in them belong to it. */
  links: string[]
  general: boolean
  canManage: boolean
  memberIds: string[]
  /** Created before project sharing: everyone in the tenant can use it until it is shared explicitly. */
  openToTenant: boolean
  createdAt: string
}

/** A file or web page referred to in one of a project's conversations; `source` is where it was last mentioned. */
export interface ProjectLink {
  kind: "file" | "web"
  /** Root-relative path, or URL. */
  target: string
  label?: string
  at?: string
  source: { kind: "session" | "chat"; id: string; title: string }
  count: number
}

/** A move of a session or chat to another project, waiting for the people in it. */
export interface MoveRequest {
  id: string
  kind: "session" | "chat"
  itemId: string
  title: string
  from: string
  to: string
  toId: string
  requestedBy: string
  requestedById: string
  approvedBy: string[]
  waitingFor: string[]
  waitingForIds: string[]
  createdAt: string
}

/** A session or a chat with people, as the source or target of a shared message. */
export type ShareRef = { kind: "session" | "chat"; id: string }
export type ShareTarget = ShareRef & { title: string; folder: string; running: boolean; updatedAt: string }

export type JobStep =
  | { type: "prompt"; text: string }
  | { type: "script"; command: string; timeoutSec: number }
  | { type: "http"; method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; url: string; headers: Record<string, string>; body?: string; timeoutSec: number }

export interface JobSessionRef {
  key: string
  folder: string
  name: string
}

/** A scheduled job: runs its steps in order on its schedule, once a person approved it. */
/** A process watch the agent armed; the server polls it and wakes the session when it fires. */
export interface ProcessWatch {
  id: string
  label: string
  host: string
  kind: "run" | "pid" | "log" | "file"
  target?: string
  pattern?: string
  failPattern?: string
  quietMinutes?: number
  targetPid?: number
  log?: string
  status: "armed" | "fired" | "delivered" | "cancelled"
  createdAt: string
  deadlineAt: string
  lastContactAt?: string
  lastError?: string
  event?: { at: string; outcome: string; summary: string }
}

export interface Job {
  id: string
  name: string
  schedule: string
  steps: JobStep[]
  enabled: boolean
  approved: boolean
  approvedBy?: string
  approvedAt?: string
  canApprove: boolean
  /** It runs a script, so only an admin can approve it. */
  needsAdmin: boolean
  folder: string
  owner: string
  recipients?: string[]
  session?: JobSessionRef
  proposedIn?: JobSessionRef
  note?: string
  createdAt: string
  updatedAt: string
  nextRunAt?: string
  lastRun?: { at: string; ok: boolean; output: string; ms: number }
  failures: number
  running: boolean
}

export type JobInput = Pick<Job, "name" | "schedule" | "steps" | "enabled">

interface AppletInput {
  id: string
  label: string
  help?: string
  optional?: boolean
}
/** One part of an applet's form; the server checks the same closed set. */
export type AppletField =
  | { type: "markdown"; text: string }
  | (AppletInput & { type: "text" | "textarea"; placeholder?: string; default?: string })
  | (AppletInput & { type: "number"; min?: number; max?: number; step?: number; default?: number })
  | (AppletInput & { type: "select"; options: string[]; multiple?: boolean; default?: string | string[] })
  | (AppletInput & { type: "radio"; options: string[]; default?: string })
  | { type: "checkbox"; id: string; label: string; help?: string; default?: boolean }
  | (AppletInput & { type: "file"; accept?: string[]; multiple?: boolean })
  | (AppletInput & { type: "folder" })

export interface AppletSpec {
  slug: string
  title: string
  description: string
  fields: AppletField[]
  actions: ({ id: string; label: string } & (
    | { prompt: string; noInputs?: boolean }
    | { type: "data_write"; write: string; fields: Record<string, string>; reset?: boolean; section?: string }
    | { type: "open_url"; url: string }
    | { type: "copy_text"; text: string }
    | { type: "reset_form" }
  ))[]
  data?: { views: AppletDataView[]; writes: { id: string; type: "insert" | "update" | "delete" }[] }
}

export type AppletDataValue = string | number | boolean | null
export type AppletDataPage = { rows: Record<string, AppletDataValue>[]; nextOffset: number | null }
export type AppletDataView = { id: string; title: string; read: string } & (
  | { type: "table"; columns: { key: string; label: string }[] }
  | { type: "chart"; chart: "bar" | "line"; x: string; y: string; label: string; unit?: string }
)

/** A form an agent designed, or a template, with approved buttons and optional data views. */
export interface Applet {
  id: string
  slug: string
  title: string
  description: string
  folder: string
  owner: string
  version: number
  approved: boolean
  approvedBy?: string
  approvedAt?: string
  /** A change waiting for approval while the approved version keeps running. */
  hasDraft: boolean
  canManage: boolean
  note?: string
  proposedIn?: JobSessionRef
  createdAt: string
  updatedAt: string
  spec?: AppletSpec
  draft?: AppletSpec
}

export interface AppletRun {
  id: string
  action: string
  values: Record<string, string | number | boolean | string[]>
  status: "running" | "finished" | "error" | "aborted"
  output?: string
  startedAt: string
  finishedAt?: string
  session?: { key: string; folder: string }
}

import { activeTenant, tenantUrl } from "@/lib/tenant"

export class ApiError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export interface LinkPreview {
  url: string
  title?: string
  description?: string
  image?: string
  siteName?: string
  icon?: string
}

/** How a request reaches the server when the app is not served by it (the extension's chat bar). */
export type ApiTransport = (method: string, url: string, init: { headers: Record<string, string>; body?: string }) => Promise<{ status: number; statusText?: string; data: unknown }>
let transport: ApiTransport | undefined
export function setApiTransport(next: ApiTransport) {
  transport = next
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  if (transport && !(body instanceof FormData)) {
    const headers: Record<string, string> = { "X-Pi-Group": "1", "X-Pi-Tenant": activeTenant(), ...(body !== undefined ? { "Content-Type": "application/json" } : {}) }
    const res = await transport(method, url, { headers, body: body === undefined ? undefined : JSON.stringify(body) })
    const data = (res.data ?? {}) as { error?: string }
    if (res.status < 200 || res.status >= 300) throw new ApiError(res.status, data.error ?? res.statusText ?? `HTTP ${res.status}`)
    return data as T
  }
  const init: RequestInit = { method, credentials: "same-origin", headers: { "X-Pi-Group": "1", "X-Pi-Tenant": activeTenant() } }
  if (body instanceof FormData) init.body = body
  else if (body !== undefined) {
    init.body = JSON.stringify(body)
    ;(init.headers as Record<string, string>)["Content-Type"] = "application/json"
  }
  const res = await fetch(url, init)
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    if (res.status === 401) window.dispatchEvent(new Event("pi-group:unauthorized"))
    throw new ApiError(res.status, data.error ?? res.statusText)
  }
  return data as T
}

/** A session folder's git state (server/src/git-status.ts). */
export interface GitStatus {
  branch: string
  detached: boolean
  files: number
  upstream?: string
  ahead: number
  behind: number
  fetchedAt?: number
  fetchFailed?: boolean
  /** The changed files, relative to the shared root (at most 300; `files` counts them all). */
  changes?: GitChange[]
}

/** How a file changed: modified, added, deleted, renamed, copied, type changed, untracked, conflicted. */
export type ChangeKind = "M" | "A" | "D" | "R" | "C" | "T" | "?" | "U"
export interface GitChange {
  path: string
  status: ChangeKind
  /** Renames and copies: where it came from. */
  from?: string
}

/** A file's uncommitted changes as a unified diff (null outside a repository or when unchanged). */
export interface FileDiff {
  diff: string
  status: ChangeKind
  truncated?: boolean
}

/** A session's shared browser, as the server reports it. */
export interface BrowserStatus {
  open: boolean
  url?: string
  title?: string
}

export interface ModelRef { provider: string; id: string }

/** A named agent (server/src/agents.ts). */
export interface Agent {
  id: string; tenantId?: string; ownerId: string; nickname: string; avatar?: string; harness: string;
  authProfile?: string; models: ModelRef[] | "all"; defaultModel?: ModelRef; thinkingLevel?: string;
  requestableModels: ModelRef[]; delegation: { acceptsTasks: boolean; maxCostPerTaskUsd?: number; inboundRemoteTasks?: boolean; sandboxLocalTasks?: boolean };
  visibility: "private" | "tenant" | "federated"; createdAt: string; updatedAt: string; archived?: boolean;
}

/** Another person's agent as other people may see it (never credentials). */
export interface PublicAgent {
  id: string; ownerId: string; ownerName: string; nickname: string; avatar?: string; harness: string;
  visibility?: string; requestableModels: (ModelRef & { name: string; cost?: { input: number; output: number } })[];
  acceptsTasks: boolean;
}

/** A delegation task (server/src/tasks.ts). */
export interface Task {
  id: string; tenantId: string; room: { kind: "session" | "chat"; key: string }; requester: string;
  requestedByAgent?: string; continueWith?: string;
  target: { ownerId: string; agentId: string; requestedModel?: ModelRef; approvedModel?: ModelRef };
  instruction: string; inputs: { name: string; blob: string; size: number }[];
  budget: { maxCostUsd?: number; maxTokens?: number; deadline?: string }; approvedBudget?: Task["budget"];
  capabilities: string[]; approvedCapabilities?: string[]; returnPolicy: "auto" | "owner-review";
  depth: number; status: string; statusReason?: string; initiator?: string; sessionKey?: string;
  result?: { text: string; artifacts: { name: string; blob: string; size: number }[] };
  usage?: { cost: number; input: number; output: number }; grant?: string; remote?: { server: string; remoteId?: string };
  createdAt: string; updatedAt: string;
}

/** A standing grant (server/src/tasks.ts). */
export interface Grant {
  id: string; tenantId: string; ownerId: string; agentId: string; grantee: string; projectId?: string;
  models: ModelRef[]; capabilities: string[]; maxCostPerTaskUsd: number; maxCostPerDayUsd: number;
  returnPolicy: string; expiresAt?: string; revokedAt?: string; createdAt: string;
}

/** This server's federation identity (admin). */
export interface FederationIdentity {
  domain: string; publicUrl: string; enabled: boolean; wellKnown: string;
  keys: { kid: string; fingerprint: string; createdAt: string; retiredAt?: string | null }[];
}

/** A federated peer server (admin). */
export interface Peer {
  domain: string; name?: string; status: string; tenants: string[];
  policy: { inboundTasks: boolean; maxBlobMb: number; requestsPerMinute: number };
  note?: string; lastSeenAt?: string; lastError?: string; createdAt: string; updatedAt: string;
}

/** A pending project invite on this server. */
export type FederationHistory = "none" | "all" | { days: number }
export interface FederationInvite { id: string; projectId: string; host: string; projectName: string; inviter: string; invitee: string; access: "read" | "write"; history: FederationHistory; rooms: number }

/** One workspace checkpoint (server/src/snapshots.ts). */
export interface Checkpoint { seq: number; commit: string; phase: "before" | "after"; turnOf?: string; createdAt: string }

const q = (params: Record<string, string>) => new URLSearchParams(params).toString()
const enc = encodeURIComponent

export const api = {
  watches: (key: string) => request<{ watches: ProcessWatch[] }>("GET", `/api/sessions/${enc(key)}/watches`),
  stopBackgroundTask: (key: string, id: string) => request("POST", `/api/sessions/${enc(key)}/background/${enc(id)}/stop`),
  cancelWatch: (key: string, id: string) => request<{ watch: ProcessWatch }>("DELETE", `/api/sessions/${enc(key)}/watches/${enc(id)}`),
  interactions: (key: string) => request<{ interactions: Interaction[] }>("GET", `/api/sessions/${enc(key)}/interactions`),
  answerInteraction: (key: string, id: string, answer: { selected?: string[]; cancelled?: boolean }) => request<Interaction>("POST", `/api/sessions/${enc(key)}/interactions/${enc(id)}`, answer),
  claudeLogin: () => request<{ supported: boolean; piEnabled: boolean; connected: boolean; pending: boolean; url?: string; endpoint: boolean }>("GET", "/api/auth/claude"),
  endpoints: () => request<{ endpoints: CustomEndpoint[]; claude: string | null }>("GET", "/api/endpoints"),
  createEndpoint: (endpoint: CustomEndpointInput) => request<{ endpoint: CustomEndpoint }>("POST", "/api/endpoints", endpoint),
  updateEndpoint: (id: string, endpoint: CustomEndpointInput) => request<{ endpoint: CustomEndpoint }>("PUT", `/api/endpoints/${enc(id)}`, endpoint),
  deleteEndpoint: (id: string) => request("DELETE", `/api/endpoints/${enc(id)}`),
  testEndpoint: (id: string) => request<{ results: { api: "anthropic" | "openai"; ok: boolean; detail: string }[] }>("POST", `/api/endpoints/${enc(id)}/test`),
  setClaudeEndpoint: (endpoint: string | null) => request("PUT", "/api/endpoints-claude", { endpoint }),
  startClaudeLogin: () => request("POST", "/api/auth/claude"),
  finishClaudeLogin: (code: string) => request("PUT", "/api/auth/claude", { code }),
  cancelClaudeLogin: () => request("DELETE", "/api/auth/claude"),
  piCodexLogin: () => request<{ connected: boolean; manageable: boolean; pending: boolean; code?: string; failed: boolean }>("GET", "/api/auth/pi-codex"),
  startPiCodexLogin: () => request("POST", "/api/auth/pi-codex"),
  cancelPiCodexLogin: () => request("DELETE", "/api/auth/pi-codex"),
  piProfile: () => request<{ connected: boolean }>("GET", "/api/auth/pi-profile"),
  savePiProfile: (provider: string, key: string) => request("PUT", "/api/auth/pi-profile", { provider, key }),
  sharedPiModels: () => request<{ models: ModelInfo[] }>("GET", "/api/harnesses/pi/shared-models"),
  sharedPiFallback: () => request<{ model: SessionDefaults["model"] | null }>("GET", "/api/harnesses/pi/shared-fallback"),
  saveSharedPiFallback: (model: SessionDefaults["model"] | null) => request("PUT", "/api/harnesses/pi/shared-fallback", { model }),
  saveDefaults: (defaults: SessionDefaults) => request<{ user: User }>("PUT", "/api/auth/defaults", defaults),
  me: () => request<{ user: User; tenantId?: string }>("GET", "/api/auth/me"),
  tenants: () => request<{ active: string; tenants: { id: string; name: string; canShare: boolean }[] }>("GET", "/api/tenants"),
  shareTenant: (id: string, username: string) => request("POST", `/api/tenants/${enc(id)}/shares`, { username }),
  switchTenant: (id: string) => request("POST", "/api/tenants/switch", { id }),
  login: (username: string, password: string) => request<{ user: User }>("POST", "/api/auth/login", { username, password }),
  saveAvatar: (avatar: string | null) => request("PUT", "/api/auth/avatar", { avatar }),
  logout: () => request("POST", "/api/auth/logout"),
  pushKey: () => request<{ publicKey: string }>("GET", "/api/push/key"),
  pushSubscribe: (subscription: PushSubscriptionJSON) => request("POST", "/api/push/subscribe", subscription),
  pushUnsubscribe: (endpoint: string) => request("POST", "/api/push/unsubscribe", { endpoint }),
  changePassword: (current: string, next: string) => request("POST", "/api/auth/password", { current, next }),

  directory: () => request<{ users: { id: string; username: string }[] }>("GET", "/api/users/directory"),
  users: () => request<{ users: User[] }>("GET", "/api/users"),
  createUser: (username: string, password: string, role: Role) => request<{ user: User }>("POST", "/api/users", { username, password, role }),
  updateUser: (id: string, change: { password?: string; role?: Role }) => request<{ user: User }>("PATCH", `/api/users/${id}`, change),
  deleteUser: (id: string) => request("DELETE", `/api/users/${id}`),

  linkPreview: (url: string) => request<LinkPreview>("GET", `/api/link-preview?${q({ url })}`),
  fsInfo: () => request<{ root: string; rootName: string }>("GET", "/api/fs/info"),
  list: (path: string) => request<{ path: string; entries: FsEntry[] }>("GET", `/api/fs/list?${q({ path })}`),
  saveText: (path: string, content: string, mtime?: number) => request<{ path: string; size: number; mtime: number }>("PUT", "/api/fs/text", { path, content, mtime }),
  stat: (path: string) => request<{ path: string; size: number; mtime: number; mime: string; type: string }>("GET", `/api/fs/stat?${q({ path })}`),
  mkdir: (path: string) => request("POST", "/api/fs/mkdir", { path }),
  /** Which of `paths` no longer exist, for showing dead file links. */
  missingFiles: (paths: string[]) => request<{ missing: string[] }>("POST", "/api/fs/missing", { paths }),
  upload: (dir: string, files: File[]) => {
    const form = new FormData()
    for (const f of files) form.append("files", f, f.name)
    return request<{ files: { name: string; path: string; size: number; mime: string }[] }>("POST", `/api/fs/upload?${q({ path: dir })}`, form)
  },
  fileDiff: (path: string) => request<FileDiff | null>("GET", `/api/fs/diff?${q({ path })}`),
  rawUrl: (path: string) => tenantUrl(`/api/fs/raw?${q({ path })}`),
  downloadUrl: (path: string) => tenantUrl(`/api/fs/download?${q({ path })}`),

  remoteMachines: () => request<{ machines: RemoteMachine[]; keys: { path: string; type: string; comment?: string }[]; suggestions: string[]; canEdit: boolean }>("GET", "/api/remote-machines"),
  checkRemoteMachines: (id?: string) => request<{ machines: RemoteMachine[] }>("POST", "/api/remote-machines/check", { id }),
  addRemoteMachine: (machine: RemoteMachineInput) => request<{ machine: RemoteMachine }>("POST", "/api/remote-machines", machine),
  updateRemoteMachine: (id: string, changes: Partial<RemoteMachineInput>) => request<{ machine: RemoteMachine }>("PATCH", `/api/remote-machines/${encodeURIComponent(id)}`, changes),
  deleteRemoteMachine: (id: string) => request<{ ok: true }>("DELETE", `/api/remote-machines/${encodeURIComponent(id)}`),
  vaultStatus: () => request<{ configured: boolean; reachable: boolean }>("GET", "/api/vault/status"),
  /** `project` picks a project's shared secrets; without it, the caller's own. */
  vaultSecrets: (project?: string) => request<{ secrets: VaultSecret[] }>("GET", `/api/vault/secrets${project ? `?${q({ project })}` : ""}`),
  vaultSecret: (key: string, project?: string) => request<VaultSecret & { value: string }>("GET", `/api/vault/secrets/${enc(key)}${project ? `?${q({ project })}` : ""}`),
  saveVaultSecret: (key: string, body: { value?: string; description: string }, project?: string) => request<VaultSecret>("PUT", `/api/vault/secrets/${enc(key)}${project ? `?${q({ project })}` : ""}`, body),
  deleteVaultSecret: (key: string, project?: string) => request("DELETE", `/api/vault/secrets/${enc(key)}${project ? `?${q({ project })}` : ""}`),
  /** Move a secret from `from` to `to`; undefined/null is the caller's own vault. */
  moveVaultSecret: (key: string, from: string | undefined, to: string | null) => request<VaultSecret>("POST", `/api/vault/secrets/${enc(key)}/move${from ? `?${q({ project: from })}` : ""}`, { project: to }),

  harnesses: () => request<{ harnesses: Harness[] }>("GET", "/api/harnesses"),
  models: (harness: string) => request<{ models: ModelInfo[] }>("GET", `/api/harnesses/${enc(harness)}/models`),

  sessions: (path: string) => request<{ path: string; sessions: SessionSummary[] }>("GET", `/api/sessions?${q({ path })}`),
  sessionCounts: (path: string) => request<{ counts: Record<string, { total: number; running: number }> }>("GET", `/api/sessions/counts?${q({ path })}`),
  monitor: () => request<MonitorReport>("GET", "/api/monitor"),
  usage: (days: number, scope: "visible" | "mine") => request<UsageReport>("GET", `/api/usage?${q({ days: String(days), scope, tzOffset: String(new Date().getTimezoneOffset()) })}`),
  chats: (project?: string) => request<{ chats: ChatListItem[] }>("GET", `/api/chats${project ? `?${q({ project })}` : ""}`),
  projects: () => request<{ projects: Project[] }>("GET", "/api/projects"),
  projectLinks: (id: string) => request<{ links: ProjectLink[] }>("GET", `/api/projects/${enc(id)}/links`),
  createProject: (body: { name: string; links?: string[] }) => request<{ project: Project }>("POST", "/api/projects", body),
  shareProject: (id: string, memberIds: string[]) => request<{ project: Project }>("PUT", `/api/projects/${enc(id)}/shares`, { memberIds }),
  updateProject: (id: string, body: { name?: string; links?: string[] }) => request<{ project: Project }>("PATCH", `/api/projects/${enc(id)}`, body),
  deleteProject: (id: string) => request("DELETE", `/api/projects/${enc(id)}`),
  moveToProject: (kind: "session" | "chat", id: string, to: string) => request<{ moved: boolean; request?: MoveRequest }>("POST", "/api/projects/move", { kind, id, to }),
  projectMoves: () => request<{ moves: MoveRequest[] }>("GET", "/api/projects/moves"),
  answerMove: (id: string, approve: boolean) => request<{ moved: boolean }>("POST", `/api/projects/moves/${enc(id)}`, { approve }),
  cancelMove: (id: string) => request("DELETE", `/api/projects/moves/${enc(id)}`),
  projectMemory: (id: string) => request<ProjectMemoryStatus>("GET", `/api/memory/${enc(id)}`),
  setMemorySettings: (id: string, body: { context?: ContextPolicy }) => request("PATCH", `/api/memory/${enc(id)}`, body),
  memoryModel: () => request<MemoryModelSettings>("GET", "/api/memory-model"),
  /** Model id per provider; null returns a provider to its cheapest. Admins only. */
  saveMemoryModel: (models: Record<string, string | null>) => request("PUT", "/api/memory-model", models),
  saveMemoryOverview: (id: string, body: string) => request("PUT", `/api/memory/${enc(id)}/overview`, { body }),
  memoryTopic: (id: string, slug: string) => request<MemoryTopic>("GET", `/api/memory/${enc(id)}/topics/${enc(slug)}`),
  saveMemoryTopic: (id: string, slug: string, body: { title: string; description: string; body: string }) => request("PUT", `/api/memory/${enc(id)}/topics/${enc(slug)}`, body),
  deleteMemoryTopic: (id: string, slug: string) => request("DELETE", `/api/memory/${enc(id)}/topics/${enc(slug)}`),
  memoryArchives: (id: string) => request<{ sessions: { key: string; title: string; archivedAt: string }[] }>("GET", `/api/memory/${enc(id)}/archives`),
  sessionRetention: (key: string, body: { memoryPrivate?: boolean; keepLive?: boolean; archived?: false }) => request("PATCH", `/api/sessions/${enc(key)}/retention`, body),
  chat: (id: string) => request<{ chat: Chat; messages: ChatMessage[] }>("GET", `/api/chats/${enc(id)}`),
  /** Leave a chat; it is deleted once nobody is left in it. */
  deleteChat: (id: string) => request<{ ok: true; deleted: boolean }>("DELETE", `/api/chats/${enc(id)}`),
  startChat: (body: { text: string; pi: boolean; userIds: string[]; folder?: string; projectId?: string; model?: { provider: string; id: string }; thinkingLevel?: string; harness?: string }) => request<{ chat?: string; session?: string }>("POST", "/api/chats", body),
  /** Messages after `after`, plus the current state of `check` (replies still shown as working). */
  chatSince: (id: string, after: number, check: number[]) =>
    request<{ messages: ChatMessage[] }>("GET", `/api/chats/${enc(id)}/messages?${q({ after: String(after), check: check.join(",") })}`),
  sendChat: (id: string, text: string, config?: { model?: { provider: string; id: string }; thinkingLevel?: string; mentions?: { kind: "agent"; agentId: string; model?: { provider: string; id: string } }[] }) => request<{ message: ChatMessage }>("POST", `/api/chats/${enc(id)}/messages`, { text, ...config }),
  agents: () => request<{ mine: Agent[]; others: PublicAgent[] }>("GET", "/api/agents"),
  createAgent: (body: { nickname: string; harness: string; models: ModelRef[] | "all"; defaultModel?: ModelRef }) => request<{ agent: Agent }>("POST", "/api/agents", body),
  updateAgent: (id: string, body: Record<string, unknown>) => request<{ agent: Agent }>("PATCH", `/api/agents/${enc(id)}`, body),
  agentModels: (id: string) => request<{ models: ModelInfo[]; default?: ModelRef }>("GET", `/api/agents/${enc(id)}/models`),
  tasks: (role: "requester" | "owner") => request<{ tasks: Task[] }>("GET", `/api/tasks?${q({ role })}`),
  createTask: (body: Record<string, unknown>) => request<{ task: Task }>("POST", "/api/tasks", body),
  taskDecision: (id: string, body: Record<string, unknown>) => request<{ task: Task }>("POST", `/api/tasks/${enc(id)}/decision`, body),
  taskRelease: (id: string, text?: string) => request<{ task: Task }>("POST", `/api/tasks/${enc(id)}/release`, text === undefined ? {} : { text }),
  taskCancel: (id: string) => request<{ task: Task }>("POST", `/api/tasks/${enc(id)}/cancel`, {}),
  grants: () => request<{ grants: Grant[] }>("GET", "/api/grants"),
  revokeGrant: (id: string) => request("POST", `/api/grants/${enc(id)}/revoke`, {}),
  federationIdentity: () => request<FederationIdentity>("GET", "/api/federation/identity"),
  federationPeers: () => request<{ peers: Peer[] }>("GET", "/api/federation/peers"),
  connectPeer: (body: { domain: string; note?: string; tenants: string[] }) => request<{ peer: Peer; fingerprint: string }>("POST", "/api/federation/peers", body),
  peerAction: (domain: string, action: string, body?: Record<string, unknown>) => request(`POST`, `/api/federation/peers/${enc(domain)}/${action}`, body ?? {}),
  federationInvites: () => request<{ invites: FederationInvite[] }>("GET", "/api/federation/invites"),
  inviteFederatedMember: (id: string, body: { member: string; access: "read" | "write"; history: FederationHistory }) => request<{ inviteId: string }>("POST", `/api/projects/${enc(id)}/federation/invite`, body),
  acceptFederationInvite: (id: string) => request<{ projectId: string }>("POST", `/api/federation/invites/${enc(id)}/accept`, {}),
  declineFederationInvite: (id: string) => request("POST", `/api/federation/invites/${enc(id)}/decline`, {}),
  checkpoints: (key: string) => request<{ checkpoints: Checkpoint[]; snapshots: boolean }>("GET", `/api/sessions/${enc(key)}/checkpoints`),
  checkpointDiff: (key: string, commit: string, against?: string) => request<{ files: { path: string; status: string }[] }>("GET", `/api/sessions/${enc(key)}/checkpoints/${enc(commit)}/diff${against ? `?against=${enc(against)}` : ""}`),
  revertCheckpoint: (key: string, commit: string) => request<{ changed: string[] }>("POST", `/api/sessions/${enc(key)}/revert`, { commit }),
  deleteChatMessage: (id: string, messageId: number) => request<{ ok: true; queued: boolean }>("DELETE", `/api/chats/${enc(id)}/messages/${messageId}`),
  editChat: (id: string, messageId: number, text: string) => request<{ message: ChatMessage }>("POST", `/api/chats/${enc(id)}/messages/${messageId}/edit`, { text }),
  reactChat: (id: string, messageId: number, emoji: string) => request<{ message: ChatMessage }>("POST", `/api/chats/${enc(id)}/messages/${messageId}/reactions`, { emoji }),
  readChat: (id: string, upTo: number) => request("POST", `/api/chats/${enc(id)}/read`, { upTo }),
  searchFolders: (query: string) => request<{ folders: string[]; chatFolder: string }>("GET", `/api/folders/search?${q({ q: query })}`),
  searchPaths: (query: string) => request<{ entries: { path: string; type: "dir" | "file" }[] }>("GET", `/api/folders/search?${q({ q: query, files: "1" })}`),
  toolsAt: (path: string) => request<SessionTools>("GET", `/api/tools?${q({ path })}`),
  mcpAt: (path: string) => request<{ servers: McpServer[]; live: boolean; note?: string }>("GET", `/api/mcp?${q({ path })}`),
  activeSessions: () => request<{ sessions: SessionSummary[] }>("GET", "/api/sessions/active"),
  recentSessions: (limit = 3) => request<{ sessions: SessionSummary[] }>("GET", `/api/sessions/recent?${q({ limit: String(limit) })}`),
  /** Sessions and chats the caller can send a shared message into. */
  shareTargets: () => request<{ targets: ShareTarget[] }>("GET", "/api/sessions/targets"),
  /** Add a message to the end of other sessions and chats; it waits while the source or a target agent is running. */
  forward: (body: { text: string; from?: ShareRef; to: ShareRef[] }) => request<{ shared: number; waiting: number }>("POST", "/api/sessions/forward", body),
  jobs: () => request<{ jobs: Job[] }>("GET", "/api/jobs"),
  updateJob: (id: string, job: JobInput) => request<{ job: Job }>("PUT", `/api/jobs/${enc(id)}`, job),
  approveJob: (id: string) => request<{ job: Job }>("POST", `/api/jobs/${enc(id)}/approve`),
  runJob: (id: string) => request<{ job: Job }>("POST", `/api/jobs/${enc(id)}/run`),
  deleteJob: (id: string) => request("DELETE", `/api/jobs/${enc(id)}`),
  applets: () => request<{ applets: Applet[] }>("GET", "/api/applets"),
  applet: (ref: string) => request<{ applet: Applet & { spec: AppletSpec }; runs: AppletRun[] }>("GET", `/api/applets/${enc(ref)}`),
  approveApplet: (id: string, version: number) => request<{ applet: Applet }>("POST", `/api/applets/${enc(id)}/approve`, { version }),
  discardAppletDraft: (id: string) => request<{ applet: Applet }>("DELETE", `/api/applets/${enc(id)}/draft`),
  runApplet: (id: string, action: string, values: Record<string, unknown>) => request<{ run: AppletRun }>("POST", `/api/applets/${enc(id)}/run`, { action, values }),
  installTodoDump: () => request<{ applet: Applet }>("POST", "/api/applets/templates/todo-dump"),
  appletDataViews: (id: string, view?: string, offset = 0) => request<{ views: Record<string, AppletDataPage> }>("GET", `/api/applets/${enc(id)}/data/views${view ? `?view=${enc(view)}&offset=${offset}` : ""}`),
  writeAppletData: (id: string, action: string, values: Record<string, unknown>) => request<{ id: number; changed: boolean }>("POST", `/api/applets/${enc(id)}/data/write`, { action, values }),
  deleteApplet: (id: string) => request("DELETE", `/api/applets/${enc(id)}`),
  deleteSessions: (keys: string[]) => request<{ deleted: string[]; skipped: { key: string; reason: string }[] }>("POST", "/api/sessions/batch-delete", { keys }),
  session: (key: string) => request<{ session: SessionSummary }>("GET", `/api/sessions/${enc(key)}`),
  lastEdit: (scope: { session: string } | { project: string }) => request<{ file: string | null; sessionKey?: string }>("GET", `/api/sessions/last-edit?${q(scope)}`),
  createSession: (body: { harness: string; path: string; projectId?: string; memoryPrivate?: boolean; name?: string; model?: { provider: string; id: string }; thinkingLevel?: string }) =>
    request<{ session: SessionSummary }>("POST", "/api/sessions", body),
  eventsUrl: (key: string) => tenantUrl(`/api/sessions/${enc(key)}/events`),
  tools: (key: string) => request<SessionTools>("GET", `/api/sessions/${enc(key)}/tools`),
  git: (key: string) => request<{ git: GitStatus | null }>("GET", `/api/sessions/${enc(key)}/git`),
  mcp: (key: string) => request<{ servers: McpServer[]; live: boolean; note?: string }>("GET", `/api/sessions/${enc(key)}/mcp`),
  /** A session's folder, or a plain folder when there is no session yet. */
  terminalUrl: (target: { key?: string; path?: string }, cols: number, rows: number) =>
    tenantUrl(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/terminal?${q({ ...(target.key ? { key: target.key } : { path: target.path ?? "" }), cols: String(cols), rows: String(rows) })}`),
  browserUrl: (key: string) => tenantUrl(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/browser?${q({ key })}`),
  browserStatus: (key: string) => request<BrowserStatus>("GET", `/api/sessions/${enc(key)}/browser`),
  prompt: (key: string, body: { text: string; images?: { data: string; mimeType: string }[]; mode?: "steer" | "followUp"; fromBrowser?: boolean }) =>
    request("POST", `/api/sessions/${enc(key)}/prompt`, body),
  /** Edit a message of a session whose agent is not running; `expect` is its current text. */
  deleteMessage: (key: string, target: { index: number; timestamp?: number; expect: string }) => request<{ queued: boolean }>("POST", `/api/sessions/${enc(key)}/messages/delete`, target),
  editMessage: (key: string, edit: { index: number; timestamp?: number; expect: string; text: string }) => request("POST", `/api/sessions/${enc(key)}/messages/edit`, edit),
  abort: (key: string) => request("POST", `/api/sessions/${enc(key)}/abort`),
  setModel: (key: string, provider: string, id: string) => request("POST", `/api/sessions/${enc(key)}/model`, { provider, id }),
  setThinking: (key: string, level: string) => request("POST", `/api/sessions/${enc(key)}/thinking`, { level }),
  generateTitle: (key: string) => request<{ name: string }>("POST", `/api/sessions/${enc(key)}/generate-title`),
  rename: (key: string, name: string) => request("POST", `/api/sessions/${enc(key)}/name`, { name }),
  answerDialog: (key: string, answer: { id: string; value?: string; confirmed?: boolean; cancelled?: boolean }) =>
    request("POST", `/api/sessions/${enc(key)}/dialog`, answer),
  setPermissionMode: (key: string, mode: PermissionMode) => request("POST", `/api/sessions/${enc(key)}/permission-mode`, { mode }),
  answerPermission: (key: string, id: string, decision: PermissionDecision) => request("POST", `/api/sessions/${enc(key)}/permission/${enc(id)}`, { decision }),
  pin: (key: string, pinned: boolean) => request<{ session: SessionSummary }>("POST", `/api/sessions/${enc(key)}/pin`, { pinned }),
  stop: (key: string) => request("POST", `/api/sessions/${enc(key)}/stop`),
  addSessionParticipants: (key: string, userIds: string[]) =>
    request<{ session: SessionSummary }>("POST", `/api/sessions/${enc(key)}/participants`, { userIds }),
  setAcl: (key: string, visibility: "private" | "shared", shares: { userId: string; access: Access }[]) =>
    request<{ session: SessionSummary }>("PUT", `/api/sessions/${enc(key)}/acl`, { visibility, shares }),
  setOwner: (key: string, userId: string) => request<{ session: SessionSummary }>("POST", `/api/sessions/${enc(key)}/owner`, { userId }),
}

export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"]
