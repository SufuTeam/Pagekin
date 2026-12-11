import { spawn, type ChildProcess } from 'node:child_process'
import { version as appVersion } from '../../package.json'
import type { DiscoveredModel, TokenUsage } from '../../src/shared/ipc-channels'
import type { AcpSpawnTarget } from './acp-executable'

/** 单行 NDJSON 缓冲上限，避免恶意或失控子进程无限占用内存。 */
export const MAX_ACP_LINE_CHARS = 8_000_000
const MAX_STDERR_CHARS = 4_096
const DEFAULT_REQUEST_TIMEOUT_MS = 60_000
const CONFIG_OPTION_GRACE_MS = 350
const CANCEL_GRACE_MS = 500

export type AcpErrorCode =
  | 'LLM_ACP_COMMAND_NOT_FOUND'
  | 'LLM_ACP_AUTH_REQUIRED'
  | 'LLM_ACP_PROCESS_FAILED'
  | 'LLM_CONTEXT_LENGTH_EXCEEDED'
  | 'LLM_STREAM_INVALID'
  | 'LLM_CANCELLED'

export class AcpClientError extends Error {
  constructor(
    readonly code: AcpErrorCode,
    readonly detail?: string,
    options?: { cause?: unknown },
  ) {
    super(code, options)
    this.name = 'AcpClientError'
  }
}

export interface AcpSelectOption {
  value: string
  name: string
  description?: string
}

export interface AcpConfigOption {
  id: string
  name?: string
  category?: string
  type?: string
  currentValue?: string
  options: AcpSelectOption[]
}

export interface AcpLegacyModelsState {
  currentModelId?: string
  availableModels: Array<{
    modelId: string
    name: string
    description?: string
  }>
}

export interface AcpMcpServerEnvVar {
  name: string
  value: string
}

export interface AcpMcpServerHeader {
  name: string
  value: string
}

export type AcpMcpServerSpec =
  | {
      name: string
      command: string
      args: string[]
      env: AcpMcpServerEnvVar[]
    }
  | {
      type: 'sse' | 'http'
      name: string
      url: string
      headers: AcpMcpServerHeader[]
    }

export interface AcpSessionInfo {
  sessionId: string
  configOptions: AcpConfigOption[]
  legacyModels?: AcpLegacyModelsState
}

export interface AcpPromptResult {
  stopReason: string
  usage?: TokenUsage
}

export interface AcpPromptCallbacks {
  onMessageChunk?: (text: string) => void
  onThoughtChunk?: (text: string) => void
  onUsage?: (usage: TokenUsage) => void
  onActivity?: () => void
  signal?: AbortSignal
}

export type AcpSpawnFn = (
  command: string,
  args: readonly string[],
  options: {
    cwd: string
    env: NodeJS.ProcessEnv
    stdio: ['pipe', 'pipe', 'pipe']
    windowsHide: boolean
    windowsVerbatimArguments?: boolean
  },
) => ChildProcess

interface PendingRequest {
  method: string
  resolve: (result: unknown) => void
  reject: (error: Error) => void
  timer?: ReturnType<typeof setTimeout>
}

const activeProcesses = new Set<ChildProcess>()

function terminateProcessTree(proc: ChildProcess): void {
  activeProcesses.delete(proc)
  if (proc.killed || proc.exitCode !== null) return
  try {
    proc.stdin?.end()
  } catch {
    // 忽略关闭管道失败，继续终止进程。
  }
  try {
    proc.kill('SIGTERM')
  } catch {
    // 进程可能已退出。
  }
  if (process.platform === 'win32' && typeof proc.pid === 'number' && proc.pid > 0) {
    try {
      const killer = spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      })
      killer.unref()
    } catch {
      // taskkill 不可用时回退到默认 kill。
    }
  }
}

/** Electron 主进程退出前调用，确保不会残留 ACP 子进程。 */
export function shutdownAllAcpProcesses(): void {
  for (const proc of [...activeProcesses]) {
    terminateProcessTree(proc)
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonNegativeInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

function parseSelectOptions(raw: unknown): AcpSelectOption[] {
  if (!Array.isArray(raw)) return []
  const items: AcpSelectOption[] = []
  for (const entry of raw) {
    if (!isRecord(entry)) continue
    if (Array.isArray(entry.options)) {
      // ACP SessionConfigSelectGroup: { group, name, options: [...] }
      items.push(...parseSelectOptions(entry.options))
      continue
    }
    const value = typeof entry.value === 'string' ? entry.value.trim() : ''
    if (!value) continue
    const name = typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : value
    const description = typeof entry.description === 'string' ? entry.description : undefined
    items.push({ value, name, ...(description ? { description } : {}) })
  }
  return items
}

export function parseConfigOptions(raw: unknown): AcpConfigOption[] {
  if (!Array.isArray(raw)) return []
  const options: AcpConfigOption[] = []
  for (const entry of raw) {
    if (!isRecord(entry) || typeof entry.id !== 'string' || !entry.id.trim()) continue
    options.push({
      id: entry.id.trim(),
      ...(typeof entry.name === 'string' ? { name: entry.name } : {}),
      ...(typeof entry.category === 'string' ? { category: entry.category } : {}),
      ...(typeof entry.type === 'string' ? { type: entry.type } : {}),
      ...(typeof entry.currentValue === 'string' ? { currentValue: entry.currentValue } : {}),
      options: parseSelectOptions(entry.options),
    })
  }
  return options
}

function parseLegacyModels(raw: unknown): AcpLegacyModelsState | undefined {
  if (!isRecord(raw) || !Array.isArray(raw.availableModels)) return undefined
  const availableModels: AcpLegacyModelsState['availableModels'] = []
  for (const item of raw.availableModels) {
    if (!isRecord(item) || typeof item.modelId !== 'string' || !item.modelId.trim()) continue
    const modelId = item.modelId.trim()
    const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : modelId
    const description = typeof item.description === 'string' ? item.description : undefined
    availableModels.push({ modelId, name, ...(description ? { description } : {}) })
  }
  return {
    ...(typeof raw.currentModelId === 'string' ? { currentModelId: raw.currentModelId } : {}),
    availableModels,
  }
}

export function extractDiscoveredModels(session: AcpSessionInfo): DiscoveredModel[] {
  const models: DiscoveredModel[] = []
  const seen = new Set<string>()
  const push = (value: string, name: string) => {
    const trimmed = value.trim()
    if (!trimmed || seen.has(trimmed)) return
    seen.add(trimmed)
    models.push({ id: trimmed, name: name.trim() || trimmed, value: trimmed })
  }

  const modelOption = session.configOptions.find(
    opt => opt.category === 'model' || opt.id === 'model',
  )
  if (modelOption) {
    for (const option of modelOption.options) {
      push(option.value, option.name)
    }
  }

  if (models.length === 0 && session.legacyModels) {
    for (const item of session.legacyModels.availableModels) {
      push(item.modelId, item.name)
    }
  }

  return models
}

function extractChunkText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content.map(extractChunkText).join('')
  }
  if (!isRecord(content)) return ''
  if (typeof content.text === 'string' && (content.type === undefined || content.type === 'text')) {
    return content.text
  }
  return ''
}

function parseAcpUsage(raw: unknown): TokenUsage | undefined {
  if (!isRecord(raw)) return undefined
  const input = nonNegativeInt(raw.inputTokens ?? raw.input_tokens ?? raw.promptTokens ?? raw.prompt_tokens)
  const output = nonNegativeInt(raw.outputTokens ?? raw.output_tokens ?? raw.completionTokens ?? raw.completion_tokens)
  const total = nonNegativeInt(raw.totalTokens ?? raw.total_tokens)
    ?? (input !== null && output !== null ? input + output : null)
  if (input === null && output === null && total === null) return undefined
  return { promptTokens: input, completionTokens: output, totalTokens: total }
}

const AUTH_ERROR_PATTERN = /\b(?:unauthenticated|unauthorized|auth(?:entication)?\s+required|not\s+logged\s+in|please\s+(?:login|log\s+in|sign\s+in)|invalid\s+api\s+key|missing\s+api\s+key)\b/iu
const CONTEXT_OVERFLOW_PATTERN = /\b(?:context\s+(?:length|window)|prompt\s+is\s+too\s+long|maximum\s+context|too\s+many\s+tokens|token\s+limit\s+exceeded)\b/iu

function classifyRpcFailure(code: unknown, message: string, stderrTail: string): AcpClientError {
  const combined = `${message}\n${stderrTail}`
  if (CONTEXT_OVERFLOW_PATTERN.test(combined)) {
    return new AcpClientError('LLM_CONTEXT_LENGTH_EXCEEDED', message)
  }
  if (code === -32000 || AUTH_ERROR_PATTERN.test(combined)) {
    return new AcpClientError('LLM_ACP_AUTH_REQUIRED', message || stderrTail.trim() || undefined)
  }
  return new AcpClientError('LLM_ACP_PROCESS_FAILED', message || stderrTail.trim() || undefined)
}

/** 一次 ACP 子进程会话的轻量 JSON-RPC 2.0 NDJSON 客户端。 */
export class AcpClient {
  private readonly spawnImpl: AcpSpawnFn
  private proc: ChildProcess | null = null
  private nextId = 1
  private readonly pending = new Map<number, PendingRequest>()
  private readonly decoder = new TextDecoder()
  private lineBuffer = ''
  private stderrTail = ''
  private closed = false
  private latestConfigOptions: AcpConfigOption[] = []
  private configUpdateListeners: Array<(options: AcpConfigOption[]) => void> = []
  private activePromptCallbacks: AcpPromptCallbacks | null = null
  private promptSessionId: string | null = null
  private latestUsage: TokenUsage | undefined
  private allowMcpToolPermissions = false

  constructor(private readonly target: AcpSpawnTarget, options?: { spawnImpl?: AcpSpawnFn }) {
    this.spawnImpl = options?.spawnImpl ?? ((cmd, args, spawnOpts) => spawn(cmd, args, spawnOpts))
  }

  start(): void {
    if (this.proc) return
    const proc = this.spawnImpl(this.target.command, this.target.args, {
      cwd: this.target.cwd,
      env: this.target.env as NodeJS.ProcessEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      ...(this.target.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    })
    this.proc = proc
    activeProcesses.add(proc)

    proc.stdout?.on('data', (chunk: Buffer | Uint8Array) => {
      this.handleStdout(this.decoder.decode(chunk, { stream: true }))
    })

    proc.stderr?.on('data', (chunk: Buffer | Uint8Array | string) => {
      const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
      this.stderrTail = (this.stderrTail + text).slice(-MAX_STDERR_CHARS)
    })

    proc.on('error', (error: NodeJS.ErrnoException) => {
      activeProcesses.delete(proc)
      const acpError = error.code === 'ENOENT'
        ? new AcpClientError('LLM_ACP_COMMAND_NOT_FOUND', this.target.resolvedCommand, { cause: error })
        : new AcpClientError('LLM_ACP_PROCESS_FAILED', error.message, { cause: error })
      this.failAllPending(acpError)
    })

    proc.on('exit', (code, signal) => {
      activeProcesses.delete(proc)
      if (!this.closed) {
        const detail = this.stderrTail.trim()
          || `ACP process exited unexpectedly (code=${String(code)}, signal=${String(signal)})`
        const acpError = AUTH_ERROR_PATTERN.test(detail)
          ? new AcpClientError('LLM_ACP_AUTH_REQUIRED', detail)
          : new AcpClientError('LLM_ACP_PROCESS_FAILED', detail)
        this.failAllPending(acpError)
      }
    })
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.activePromptCallbacks = null
    this.promptSessionId = null
    const proc = this.proc
    this.proc = null
    this.failAllPending(new AcpClientError('LLM_CANCELLED'))
    if (proc) terminateProcessTree(proc)
  }

  private failAllPending(error: Error): void {
    for (const [id, entry] of this.pending) {
      this.pending.delete(id)
      if (entry.timer) clearTimeout(entry.timer)
      entry.reject(error)
    }
  }

  private writeMessage(payload: Record<string, unknown>): void {
    const stdin = this.proc?.stdin
    if (!stdin || stdin.destroyed || !stdin.writable) {
      throw new AcpClientError('LLM_ACP_PROCESS_FAILED', 'ACP stdin is not writable')
    }
    stdin.write(`${JSON.stringify(payload)}\n`)
  }

  private sendNotification(method: string, params: Record<string, unknown>): void {
    try {
      this.writeMessage({ jsonrpc: '2.0', method, params })
    } catch {
      // 取消或关闭期间管道可能已经关闭。
    }
  }

  private sendResponse(id: string | number, result: unknown): void {
    try {
      this.writeMessage({ jsonrpc: '2.0', id, result })
    } catch {
      // 子进程已退出时忽略回包失败。
    }
  }

  private sendErrorResponse(id: string | number, code: number, message: string): void {
    try {
      this.writeMessage({ jsonrpc: '2.0', id, error: { code, message } })
    } catch {
      // 子进程已退出时忽略回包失败。
    }
  }

  private sendRequest(
    method: string,
    params: Record<string, unknown>,
    options?: { timeoutMs?: number; signal?: AbortSignal },
  ): Promise<unknown> {
    if (this.closed || !this.proc) {
      return Promise.reject(new AcpClientError('LLM_ACP_PROCESS_FAILED', 'ACP client is not running'))
    }
    if (options?.signal?.aborted) {
      return Promise.reject(new AcpClientError('LLM_CANCELLED'))
    }

    return new Promise((resolve, reject) => {
      const id = this.nextId++
      const timeoutMs = options?.timeoutMs
      let timer: ReturnType<typeof setTimeout> | undefined
      const cleanup = () => {
        if (timer) clearTimeout(timer)
        options?.signal?.removeEventListener('abort', onAbort)
      }
      const onAbort = () => {
        if (!this.pending.has(id)) return
        this.pending.delete(id)
        cleanup()
        reject(new AcpClientError('LLM_CANCELLED'))
      }
      if (timeoutMs !== undefined && timeoutMs > 0) {
        timer = setTimeout(() => {
          if (!this.pending.has(id)) return
          this.pending.delete(id)
          cleanup()
          reject(new AcpClientError('LLM_ACP_PROCESS_FAILED', `ACP request timed out: ${method}`))
        }, timeoutMs)
      }
      options?.signal?.addEventListener('abort', onAbort, { once: true })
      this.pending.set(id, {
        method,
        resolve: (value) => { cleanup(); resolve(value) },
        reject: (error) => { cleanup(); reject(error) },
        timer,
      })

      try {
        this.writeMessage({ jsonrpc: '2.0', id, method, params })
      } catch (error) {
        this.pending.delete(id)
        cleanup()
        reject(error instanceof Error ? error : new AcpClientError('LLM_ACP_PROCESS_FAILED', String(error)))
      }
    })
  }

  private handleStdout(text: string): void {
    this.lineBuffer += text
    let start = 0
    for (let i = 0; i < this.lineBuffer.length; i += 1) {
      const ch = this.lineBuffer[i]
      if (ch !== '\n' && ch !== '\r') continue
      const line = this.lineBuffer.slice(start, i)
      if (ch === '\r' && this.lineBuffer[i + 1] === '\n') i += 1
      start = i + 1
      this.processLine(line)
      if (this.closed) return
    }
    this.lineBuffer = this.lineBuffer.slice(start)
    if (this.lineBuffer.length > MAX_ACP_LINE_CHARS) {
      this.failAllPending(new AcpClientError('LLM_STREAM_INVALID', 'ACP output line exceeded size limit'))
      this.close()
    }
  }

  private processLine(rawLine: string): void {
    const trimmed = rawLine.trim()
    if (!trimmed) return
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      // 某些 CLI/npx 在启动握手前可能向 stdout 写非 JSON 提示行；仅在已收到协议消息后若破坏流才按协议错处理。
      if (this.activePromptCallbacks) {
        this.failAllPending(new AcpClientError('LLM_STREAM_INVALID', 'Malformed JSON-RPC message from ACP agent'))
      }
      return
    }
    if (!isRecord(parsed)) return

    const hasId = 'id' in parsed && (typeof parsed.id === 'number' || typeof parsed.id === 'string')
    const hasMethod = typeof parsed.method === 'string'

    if (hasId && !hasMethod) {
      this.handleResponse(parsed)
      return
    }
    if (hasId && hasMethod) {
      this.handleAgentRequest(parsed.id as string | number, parsed.method as string, parsed.params)
      return
    }
    if (!hasId && hasMethod) {
      this.handleNotification(parsed.method as string, parsed.params)
    }
  }

  private handleResponse(msg: Record<string, unknown>): void {
    const numericId = typeof msg.id === 'number' ? msg.id : Number(msg.id)
    const pending = this.pending.get(numericId)
    if (!pending) return
    this.pending.delete(numericId)
    if ('error' in msg && msg.error !== undefined) {
      const errObj = isRecord(msg.error) ? msg.error : {}
      const message = typeof errObj.message === 'string' ? errObj.message : 'ACP JSON-RPC error'
      pending.reject(classifyRpcFailure(errObj.code, message, this.stderrTail))
      return
    }
    pending.resolve(msg.result)
  }

  /**
   * 响应 Agent 反向发起的 JSON-RPC 请求（例如 session/request_permission）：
   * 始终禁止宿主文件写权限或终端执行权限；仅当会话显式透传了 MCP 服务器且请求明确指向 MCP 工具时才放行单次调用，
   * 其余情况一律拒绝/取消，避免 Agent 挂起或误改本地文件。
   */
  private handleAgentRequest(id: string | number, method: string, params: unknown): void {
    if (method === 'session/request_permission') {
      const options = isRecord(params) && Array.isArray(params.options) ? params.options : []
      const toolCall = isRecord(params) && isRecord(params.toolCall) ? params.toolCall : null
      const toolKind = typeof toolCall?.kind === 'string' ? toolCall.kind.toLowerCase() : ''
      const toolTitle = typeof toolCall?.title === 'string' ? toolCall.title.toLowerCase() : ''
      const isMcpToolCall = this.allowMcpToolPermissions && (
        toolKind === 'mcp'
        || toolTitle.startsWith('mcp')
        || toolTitle.includes('pagekin_')
      )
      if (isMcpToolCall) {
        const allowOption = options.find(
          (opt): opt is Record<string, unknown> =>
            isRecord(opt)
            && typeof opt.optionId === 'string'
            && (opt.kind === 'allow_once' || opt.kind === 'allow_always'),
        )
        if (allowOption) {
          this.sendResponse(id, {
            outcome: {
              outcome: 'selected',
              optionId: allowOption.optionId,
            },
          })
          return
        }
      }

      const rejectOption = options.find(
        (opt): opt is Record<string, unknown> =>
          isRecord(opt)
          && typeof opt.optionId === 'string'
          && (opt.kind === 'reject_once' || opt.kind === 'reject_always'),
      )
      if (rejectOption) {
        this.sendResponse(id, {
          outcome: {
            outcome: 'selected',
            optionId: rejectOption.optionId,
          },
        })
      } else {
        this.sendResponse(id, {
          outcome: { outcome: 'cancelled' },
        })
      }
      return
    }

    this.sendErrorResponse(id, -32601, `Method not supported by Pagekin ACP client: ${method}`)
  }

  private handleNotification(method: string, params: unknown): void {
    if (method !== 'session/update' || !isRecord(params)) return
    const sessionId = typeof params.sessionId === 'string' ? params.sessionId : null
    const update = isRecord(params.update) ? params.update : null
    if (!update) return
    const updateKind = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : ''

    if (updateKind === 'config_option_update') {
      const parsed = parseConfigOptions(update.configOptions)
      if (parsed.length > 0) {
        this.latestConfigOptions = parsed
        const listeners = this.configUpdateListeners.splice(0)
        for (const listener of listeners) listener(parsed)
      }
      return
    }

    if (this.promptSessionId && sessionId && sessionId !== this.promptSessionId) return
    const callbacks = this.activePromptCallbacks
    if (!callbacks) return

    callbacks.onActivity?.()

    if (updateKind === 'agent_message_chunk') {
      const chunk = extractChunkText(update.content)
      if (chunk) callbacks.onMessageChunk?.(chunk)
      return
    }

    if (updateKind === 'agent_thought_chunk') {
      const thought = extractChunkText(update.content)
      if (thought) callbacks.onThoughtChunk?.(thought)
      return
    }

    if (updateKind === 'usage_update') {
      const usage = parseAcpUsage(update.usage ?? update)
      if (usage) {
        this.latestUsage = usage
        callbacks.onUsage?.(usage)
      }
    }
  }

  async initialize(options?: { timeoutMs?: number; signal?: AbortSignal }): Promise<void> {
    this.start()
    await this.sendRequest(
      'initialize',
      {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
        clientInfo: {
          name: 'pagekin',
          title: 'Pagekin',
          version: appVersion,
        },
      },
      { timeoutMs: options?.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS, signal: options?.signal },
    )
  }

  async newSession(options?: {
    timeoutMs?: number
    signal?: AbortSignal
    waitForConfigUpdateMs?: number
    mcpServers?: readonly AcpMcpServerSpec[]
  }): Promise<AcpSessionInfo> {
    this.latestConfigOptions = []
    const mcpServers = options?.mcpServers ? [...options.mcpServers] : []
    this.allowMcpToolPermissions = mcpServers.length > 0
    const raw = await this.sendRequest(
      'session/new',
      {
        cwd: this.target.cwd,
        mcpServers,
      },
      { timeoutMs: options?.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS, signal: options?.signal },
    )
    if (!isRecord(raw) || typeof raw.sessionId !== 'string' || !raw.sessionId.trim()) {
      throw new AcpClientError('LLM_STREAM_INVALID', 'ACP session/new returned no sessionId')
    }
    let configOptions = parseConfigOptions(raw.configOptions)
    if (configOptions.length > 0) {
      this.latestConfigOptions = configOptions
    }
    const legacyModels = parseLegacyModels(raw.models)

    // Antigravity (agy acp) 等实现会在 session/new 返回后紧接着推送 config_option_update 通知。
    const waitMs = options?.waitForConfigUpdateMs ?? 0
    if (configOptions.length === 0 && !legacyModels && waitMs > 0) {
      configOptions = await this.waitForConfigOptions(waitMs, options?.signal)
    } else if (this.latestConfigOptions.length > 0) {
      configOptions = this.latestConfigOptions
    }

    return {
      sessionId: raw.sessionId,
      configOptions,
      ...(legacyModels ? { legacyModels } : {}),
    }
  }

  private waitForConfigOptions(timeoutMs: number, signal?: AbortSignal): Promise<AcpConfigOption[]> {
    if (this.latestConfigOptions.length > 0 || signal?.aborted) {
      return Promise.resolve(this.latestConfigOptions)
    }
    return new Promise((resolve) => {
      let settled = false
      const finish = (value: AcpConfigOption[]) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        resolve(value)
      }
      const onAbort = () => finish(this.latestConfigOptions)
      const timer = setTimeout(() => finish(this.latestConfigOptions), timeoutMs)
      this.configUpdateListeners.push(finish)
      signal?.addEventListener('abort', onAbort, { once: true })
    })
  }

  async applySessionModel(
    session: AcpSessionInfo,
    modelName: string,
    reasoningEffort?: string,
    options?: { timeoutMs?: number; signal?: AbortSignal },
  ): Promise<void> {
    const trimmedModel = modelName.trim()
    const requestOpts = { timeoutMs: options?.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS, signal: options?.signal }

    if (trimmedModel && trimmedModel.toLowerCase() !== 'default') {
      const modelOption = session.configOptions.find(
        opt => opt.category === 'model' || opt.id === 'model',
      )
      if (modelOption) {
        if (modelOption.currentValue !== trimmedModel) {
          await this.sendRequest('session/set_config_option', {
            sessionId: session.sessionId,
            configId: modelOption.id,
            value: trimmedModel,
          }, requestOpts)
        }
      } else if (session.legacyModels) {
        if (session.legacyModels.currentModelId !== trimmedModel) {
          await this.sendRequest('session/set_model', {
            sessionId: session.sessionId,
            modelId: trimmedModel,
          }, requestOpts)
        }
      } else {
        // Agent 未返回模型选项时，尽力尝试标准 session/set_config_option，失败时由 Agent 默认模型兜底。
        try {
          await this.sendRequest('session/set_config_option', {
            sessionId: session.sessionId,
            configId: 'model',
            value: trimmedModel,
          }, requestOpts)
        } catch (error) {
          if (error instanceof AcpClientError && (error.code === 'LLM_CANCELLED' || error.code === 'LLM_ACP_AUTH_REQUIRED')) {
            throw error
          }
        }
      }
    }

    if (reasoningEffort && reasoningEffort !== 'auto') {
      const thoughtOption = session.configOptions.find(
        opt => opt.category === 'thought_level' || /thought|reasoning/iu.test(opt.id),
      )
      const matchedValue = thoughtOption?.options.find(
        item => item.value.toLowerCase() === reasoningEffort.toLowerCase(),
      )?.value
      if (thoughtOption && matchedValue && thoughtOption.currentValue !== matchedValue) {
        try {
          await this.sendRequest('session/set_config_option', {
            sessionId: session.sessionId,
            configId: thoughtOption.id,
            value: matchedValue,
          }, requestOpts)
        } catch (error) {
          if (error instanceof AcpClientError && error.code === 'LLM_CANCELLED') throw error
        }
      }
    }
  }

  async prompt(
    sessionId: string,
    promptText: string,
    callbacks: AcpPromptCallbacks,
  ): Promise<AcpPromptResult> {
    this.promptSessionId = sessionId
    this.activePromptCallbacks = callbacks
    this.latestUsage = undefined

    let cancelTimer: ReturnType<typeof setTimeout> | undefined
    const onAbort = () => {
      this.sendNotification('session/cancel', { sessionId })
      cancelTimer = setTimeout(() => {
        if (this.proc) terminateProcessTree(this.proc)
      }, CANCEL_GRACE_MS)
    }
    callbacks.signal?.addEventListener('abort', onAbort, { once: true })

    try {
      const raw = await this.sendRequest(
        'session/prompt',
        {
          sessionId,
          prompt: [{ type: 'text', text: promptText }],
        },
        { timeoutMs: 0, signal: callbacks.signal },
      )
      const record = isRecord(raw) ? raw : {}
      const stopReason = typeof record.stopReason === 'string' ? record.stopReason : 'end_turn'
      const usage = parseAcpUsage(record.usage) ?? this.latestUsage
      return { stopReason, ...(usage ? { usage } : {}) }
    } finally {
      if (cancelTimer) clearTimeout(cancelTimer)
      callbacks.signal?.removeEventListener('abort', onAbort)
      this.activePromptCallbacks = null
      this.promptSessionId = null
    }
  }

  /** 启动短生命周期 ACP 进程拉取模型列表后立即关闭。 */
  static async discoverModels(
    target: AcpSpawnTarget,
    options?: { timeoutMs?: number; signal?: AbortSignal; spawnImpl?: AcpSpawnFn; configWaitMs?: number },
  ): Promise<DiscoveredModel[]> {
    const client = new AcpClient(target, { spawnImpl: options?.spawnImpl })
    const timeoutMs = options?.timeoutMs ?? 45_000
    try {
      await client.initialize({ timeoutMs, signal: options?.signal })
      const session = await client.newSession({
        timeoutMs,
        signal: options?.signal,
        waitForConfigUpdateMs: options?.configWaitMs ?? CONFIG_OPTION_GRACE_MS,
      })
      return extractDiscoveredModels(session)
    } finally {
      client.close()
    }
  }
}
