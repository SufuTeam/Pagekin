import { parseJsonOrUndefined } from '../../src/shared/ignore-failure'
import { startProtocolCall } from '../services/protocol-usage'
import { spawn, type ChildProcess } from 'child_process'
import fs from 'node:fs'
import os from 'node:os'
import { readFile } from 'fs/promises'
import path, { join } from 'path'
import { isDeepStrictEqual } from 'node:util'
import { VELA_HOME, writeJsonFile } from '../utils/config-utils'
import { assertGlobalDataReady } from '../services/app-data-locator'
import { buildWindowsCmdInvocation, findExecutable } from '../llm/acp-executable'
import type { AcpMcpServerSpec } from '../llm/acp-client'
import type {
  MCPConfigLoadResult,
  MCPConnectionStatus,
  MCPResourceDescription,
  MCPServerStatus,
  MCPServerSummary,
  MCPToolDescription,
} from '../../src/shared/ipc-channels'
import {
  isValidMCPServerId,
  MCP_SERVER_ID_PATTERN,
  type EditableMCPServer,
  type ExternalMCPCandidate,
  type ExternalMCPClientSource,
  type SaveMCPServerInput,
} from '../../src/shared/mcp-config'

export interface MCPServerConfig {
  id: string
  name: string
  transport: 'stdio' | 'sse'
  command?: string
  args?: string[]
  env?: Record<string, string>
  url?: string
  /** SSE 模式：可选请求头 */
  headers?: Record<string, string>
  /** 是否停用（不自动连接且不透传给 ACP） */
  disabled?: boolean
  /** 是否在 ACP 代理会话中透传该 MCP 服务器（默认 true） */
  passToAcp?: boolean
}

export interface MCPConfig {
  mcpServers: Record<string, {
    command?: string
    args?: string[]
    env?: Record<string, string>
    url?: string
    headers?: Record<string, string>
    disabled?: boolean
    passToAcp?: boolean
  }>
}

export interface MCPToolDesc extends MCPToolDescription {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  serverId: string
}

export interface MCPResourceDesc extends MCPResourceDescription {
  uri: string
  name: string
  description?: string
  mimeType?: string
  serverId: string
}

interface MCPServerRuntime {
  config: MCPServerConfig
  status: MCPConnectionStatus
  process?: ChildProcess
  tools: MCPToolDesc[]
  resources: MCPResourceDesc[]
  error?: string
  buffer: string
  nextRequestId: number
  pendingRequests: Map<number, {
    resolve: (result: unknown) => void
    reject: (error: Error) => void
  }>
}

class MCPManagerImpl {
  private servers: Map<string, MCPServerRuntime> = new Map()
  private loadedConfigs: Map<string, MCPServerConfig> = new Map()

  private onStatusChange?: (serverId: string, status: MCPConnectionStatus, error?: string) => void
  private onToolsChange?: (tools: MCPToolDesc[]) => void

  setCallbacks(callbacks: {
    onStatusChange?: (serverId: string, status: MCPConnectionStatus, error?: string) => void
    onToolsChange?: (tools: MCPToolDesc[]) => void
  }) {
    this.onStatusChange = callbacks.onStatusChange
    this.onToolsChange = callbacks.onToolsChange
  }

  getDefaultConfigPath(): string {
    assertGlobalDataReady()
    return join(VELA_HOME, 'mcp_config.json')
  }

  async loadConfig(): Promise<MCPConfigLoadResult> {
    const path = this.getDefaultConfigPath()
    this.loadedConfigs.clear()
    const revoke = async (result: MCPConfigLoadResult): Promise<MCPConfigLoadResult> => {
      await this.disconnectAll()
      return result
    }
    try {
      const raw = await readFile(path, 'utf-8')
      const parsed: unknown = JSON.parse(raw)

      if (
        !parsed
        || typeof parsed !== 'object'
        || !('mcpServers' in parsed)
        || !parsed.mcpServers
        || typeof parsed.mcpServers !== 'object'
        || Array.isArray(parsed.mcpServers)
      ) {
        return revoke({ status: 'error', servers: [], error: 'MCP_CONFIG_INVALID' })
      }

      const servers: MCPServerSummary[] = []
      const trustedConfigs = new Map<string, MCPServerConfig>()
      for (const [id, value] of Object.entries(parsed.mcpServers)) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
          return revoke({ status: 'error', servers: [], error: 'MCP_CONFIG_INVALID' })
        }
        const cfg = value as MCPConfig['mcpServers'][string]
        if (
          (cfg.command !== undefined && typeof cfg.command !== 'string')
          || (cfg.args !== undefined && (!Array.isArray(cfg.args) || cfg.args.some(arg => typeof arg !== 'string')))
          || (cfg.env !== undefined && (
            !cfg.env
            || typeof cfg.env !== 'object'
            || Array.isArray(cfg.env)
            || Object.values(cfg.env).some(entry => typeof entry !== 'string')
          ))
          || (cfg.url !== undefined && typeof cfg.url !== 'string')
          || (cfg.headers !== undefined && (
            !cfg.headers
            || typeof cfg.headers !== 'object'
            || Array.isArray(cfg.headers)
            || Object.values(cfg.headers).some(entry => typeof entry !== 'string')
          ))
          || (cfg.disabled !== undefined && typeof cfg.disabled !== 'boolean')
          || (cfg.passToAcp !== undefined && typeof cfg.passToAcp !== 'boolean')
        ) {
          return revoke({ status: 'error', servers: [], error: 'MCP_CONFIG_INVALID' })
        }
        const hasCommand = typeof cfg.command === 'string' && cfg.command.trim().length > 0
        const hasUrl = typeof cfg.url === 'string' && cfg.url.trim().length > 0
        if (hasCommand === hasUrl) {
          return revoke({ status: 'error', servers: [], error: 'MCP_CONFIG_INVALID' })
        }
        const trustedConfig: MCPServerConfig = {
          id,
          name: id,
          transport: hasUrl ? 'sse' : 'stdio',
          command: cfg.command,
          args: cfg.args,
          env: cfg.env,
          url: cfg.url,
          ...(cfg.headers ? { headers: cfg.headers } : {}),
          ...(cfg.disabled !== undefined ? { disabled: cfg.disabled } : {}),
          ...(cfg.passToAcp !== undefined ? { passToAcp: cfg.passToAcp } : {}),
        }
        trustedConfigs.set(id, trustedConfig)
        if (!cfg.disabled) {
          servers.push({ id, name: id, transport: trustedConfig.transport })
        }
      }
      for (const [id, runtime] of this.servers) {
        const trustedConfig = trustedConfigs.get(id)
        if (!trustedConfig || !isDeepStrictEqual(runtime.config, trustedConfig)) {
          await this.disconnect(id)
        }
      }
      this.loadedConfigs = trustedConfigs
      return { status: 'loaded', servers }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return revoke({ status: 'missing', servers: [] })
      }
      return revoke({ status: 'error', servers: [], error: 'MCP_CONFIG_INVALID' })
    }
  }

  async connect(serverId: string): Promise<void> {
    const config = this.loadedConfigs.get(serverId)
    if (!config) throw new Error('MCP_SERVER_NOT_CONFIGURED')
    if (this.servers.has(config.id)) {
      await this.disconnect(config.id)
    }

    const runtime: MCPServerRuntime = {
      config,
      status: 'connecting',
      tools: [],
      resources: [],
      buffer: '',
      nextRequestId: 1,
      pendingRequests: new Map(),
    }
    this.servers.set(config.id, runtime)
    this.notifyStatusChange(config.id, 'connecting')

    try {
      if (config.transport === 'stdio') {
        await this.connectStdio(runtime)
      } else {
        throw new Error('MCP_SSE_UNSUPPORTED')
      }

      await this.initializeSession(runtime)

      await this.discoverTools(runtime)

      await this.discoverResources(runtime)

      runtime.status = 'connected'
      this.notifyStatusChange(config.id, 'connected')
      this.notifyToolsChange()
    } catch {
      runtime.process?.kill()
      runtime.pendingRequests.forEach(p => p.reject(new Error('MCP_CONNECT_FAILED')))
      runtime.pendingRequests.clear()
      runtime.status = 'error'
      runtime.error = 'MCP_CONNECT_FAILED'
      this.notifyStatusChange(config.id, 'error', runtime.error)
      throw new Error(runtime.error)
    }
  }

  private async connectStdio(runtime: MCPServerRuntime): Promise<void> {
    const { command, args = [], env } = runtime.config
    if (!command) {
      throw new Error('MCP_STDIO_COMMAND_REQUIRED')
    }

    const mergedEnv = { ...process.env, ...env }
    let spawnCommand = command
    let spawnArgs = args
    let windowsVerbatimArguments = false

    if (process.platform === 'win32') {
      const resolved = /\.(?:cmd|bat)$/iu.test(command)
        ? command
        : findExecutable(command, 'win32', mergedEnv, os.homedir(), fs.existsSync)
      if (resolved && /\.(?:cmd|bat)$/iu.test(resolved)) {
        const wrapped = buildWindowsCmdInvocation(resolved, args)
        spawnCommand = wrapped.command
        spawnArgs = wrapped.args
        windowsVerbatimArguments = true
      }
    }

    const proc = spawn(spawnCommand, spawnArgs, {
      env: mergedEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      ...(windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    })

    runtime.process = proc

    proc.stdout?.on('data', (data: Buffer) => {
      runtime.buffer += data.toString()
      this.processBuffer(runtime)
    })

    proc.stderr?.on('data', (data: Buffer) => {
      console.warn(`[MCP:${runtime.config.id}] stderr:`, data.toString())
    })

    proc.on('exit', (code) => {
      console.log(`[MCP:${runtime.config.id}] 进程退出，code=${code}`)
      if (runtime.status === 'error') return
      runtime.status = 'disconnected'
      this.notifyStatusChange(runtime.config.id, 'disconnected')
    })

    proc.on('error', () => {
      if (runtime.status === 'connecting') {
        runtime.pendingRequests.forEach(p => p.reject(new Error('MCP_CONNECT_FAILED')))
        runtime.pendingRequests.clear()
        return
      }
      runtime.status = 'error'
      runtime.error = 'MCP_CONNECT_FAILED'
      this.notifyStatusChange(runtime.config.id, 'error', runtime.error)
    })
  }

  private processBuffer(runtime: MCPServerRuntime): void {
    const lines = runtime.buffer.split('\n')
    runtime.buffer = lines.pop() ?? ''

    for (const line of lines) {
      const trimmed = line.trim()
      if (!trimmed) continue

      const msg = parseJsonOrUndefined(trimmed, `MCP server ${runtime.config.id} wrote a non-JSON stdout line`)
      if (msg && typeof msg === 'object') this.handleMessage(runtime, msg as Record<string, unknown>)
    }
  }

  private handleMessage(runtime: MCPServerRuntime, msg: Record<string, unknown>): void {
    if ('id' in msg && msg.id != null) {
      const pending = runtime.pendingRequests.get(msg.id as number)
      if (pending) {
        runtime.pendingRequests.delete(msg.id as number)
        if ('error' in msg) {
          const err = msg.error as { message?: unknown }
          pending.reject(new Error(typeof err?.message === 'string' ? err.message : 'MCP error'))
        } else {
          pending.resolve(msg.result)
        }
      }
    }
  }

  private sendRequest(runtime: MCPServerRuntime, method: string, params?: unknown): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const id = runtime.nextRequestId++
      runtime.pendingRequests.set(id, { resolve, reject })

      const msg = JSON.stringify({
        jsonrpc: '2.0',
        id,
        method,
        params: params ?? {},
      })

      runtime.process?.stdin?.write(msg + '\n')

      setTimeout(() => {
        if (runtime.pendingRequests.has(id)) {
          runtime.pendingRequests.delete(id)
          console.warn(`[MCP:${runtime.config.id}] request timed out`, { method })
          reject(new Error('MCP_REQUEST_TIMEOUT'))
        }
      }, 10000)
    })
  }

  private async initializeSession(runtime: MCPServerRuntime): Promise<void> {
    await this.sendRequest(runtime, 'initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: {
        name: 'vela',
        version: '1.0.0',
      },
    })

    const msg = JSON.stringify({
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    })
    runtime.process?.stdin?.write(msg + '\n')
  }

  private async discoverTools(runtime: MCPServerRuntime): Promise<void> {
    try {
      const result = await this.sendRequest(runtime, 'tools/list') as { tools?: MCPToolDesc[] }
      runtime.tools = (result?.tools ?? []).map(t => ({
        ...t,
        serverId: runtime.config.id,
      }))
    } catch {
      runtime.tools = []
    }
  }

  private async discoverResources(runtime: MCPServerRuntime): Promise<void> {
    try {
      const result = await this.sendRequest(runtime, 'resources/list') as { resources?: MCPResourceDesc[] }
      runtime.resources = (result?.resources ?? []).map(r => ({
        ...r,
        serverId: runtime.config.id,
      }))
    } catch {
      runtime.resources = []
    }
  }

  async callTool(serverId: string, toolName: string, args: Record<string, unknown>): Promise<{
    success: boolean
    content: string
    error?: string
  }> {
    const runtime = this.servers.get(serverId)
    const knownTool = runtime?.tools.some(tool => tool.name === toolName) && /^[a-zA-Z0-9_.-]{1,100}$/.test(toolName)
    const finish = startProtocolCall('mcp-client', knownTool ? toolName : 'tools/call')
    let ok = false
    try {
      if (!runtime || runtime.status !== 'connected') return { success: false, content: '', error: 'MCP_SERVER_NOT_CONNECTED' }
      const result = await this.sendRequest(runtime, 'tools/call', {
        name: toolName,
        arguments: args,
      }) as { isError?: boolean; content?: Array<{ type: string; text?: string }> }

      const textParts = (result?.content ?? [])
        .filter(c => c.type === 'text')
        .map(c => c.text ?? '')
        .join('\n')

      if (result?.isError) return { success: false, content: textParts, error: 'IPC_HANDLER_FAILED' }
      ok = true
      return { success: true, content: textParts }
    } catch (error) {
      return { success: false, content: '', error: String(error) }
    } finally {
      finish(ok ? 'success' : 'failure')
    }
  }

  async disconnect(serverId: string): Promise<void> {
    const runtime = this.servers.get(serverId)
    if (!runtime) return

    runtime.process?.kill()
    runtime.pendingRequests.forEach(p => p.reject(new Error('MCP_SERVER_NOT_CONNECTED')))
    runtime.pendingRequests.clear()
    this.servers.delete(serverId)
    this.notifyStatusChange(serverId, 'disconnected')
    this.notifyToolsChange()
  }

  async disconnectAll(): Promise<void> {
    for (const id of this.servers.keys()) {
      await this.disconnect(id)
    }
  }

  getAllTools(): MCPToolDesc[] {
    const tools: MCPToolDesc[] = []
    for (const runtime of this.servers.values()) {
      if (runtime.status === 'connected') {
        tools.push(...runtime.tools)
      }
    }
    return tools
  }

  getAllResources(): MCPResourceDesc[] {
    const resources: MCPResourceDesc[] = []
    for (const runtime of this.servers.values()) {
      if (runtime.status === 'connected') {
        resources.push(...runtime.resources)
      }
    }
    return resources
  }

  getServersStatus(): MCPServerStatus[] {
    return Array.from(this.servers.values()).map(r => ({
      id: r.config.id,
      name: r.config.name,
      status: r.status,
      toolCount: r.tools.length,
      error: r.error,
    }))
  }

  /** 读取原始配置字典（文件缺失时返回空对象）。 */
  private readRawConfigMap(): Record<string, MCPConfig['mcpServers'][string]> {
    const configPath = this.getDefaultConfigPath()
    if (!fs.existsSync(configPath)) return {}
    const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8')) as unknown
    if (!parsed || typeof parsed !== 'object' || !('mcpServers' in parsed)) {
      throw new Error('MCP_CONFIG_INVALID')
    }
    const map = (parsed as { mcpServers?: unknown }).mcpServers
    if (!map || typeof map !== 'object' || Array.isArray(map)) {
      throw new Error('MCP_CONFIG_INVALID')
    }
    return { ...(map as Record<string, MCPConfig['mcpServers'][string]>) }
  }

  /** 获取设置页可编辑的外部 MCP 列表（隐藏敏感 env / header 值，仅返回键名）。 */
  async getEditableServers(): Promise<{
    success: boolean
    servers: EditableMCPServer[]
    configPath: string
    error?: string
  }> {
    const configPath = this.getDefaultConfigPath()
    const loadResult = await this.loadConfig()
    if (loadResult.status === 'error') {
      return { success: false, servers: [], configPath, error: loadResult.error }
    }
    const servers: EditableMCPServer[] = []
    for (const cfg of this.loadedConfigs.values()) {
      const runtime = this.servers.get(cfg.id)
      servers.push({
        id: cfg.id,
        transport: cfg.transport,
        ...(cfg.command !== undefined ? { command: cfg.command } : {}),
        ...(cfg.args !== undefined ? { args: [...cfg.args] } : {}),
        envKeys: cfg.env ? Object.keys(cfg.env) : [],
        ...(cfg.url !== undefined ? { url: cfg.url } : {}),
        ...(cfg.headers ? { headersKeys: Object.keys(cfg.headers) } : {}),
        disabled: Boolean(cfg.disabled),
        passToAcp: cfg.passToAcp !== false,
        status: runtime?.status ?? 'disconnected',
        toolCount: runtime?.tools.length ?? 0,
        ...(runtime?.error ? { error: runtime.error } : {}),
      })
    }
    return { success: true, servers, configPath }
  }

  /** 新增或更新外部 MCP 服务器配置，并立即刷新受信任配置。 */
  async saveServer(input: SaveMCPServerInput): Promise<MCPConfigLoadResult> {
    const id = typeof input.id === 'string' ? input.id.trim() : ''
    if (!isValidMCPServerId(id)) {
      throw new Error('MCP_CONFIG_INVALID')
    }
    const existingMap = this.readRawConfigMap()
    const originalId = input.originalId?.trim()
    const previousEntry = (originalId && existingMap[originalId]) || existingMap[id]

    const entry: MCPConfig['mcpServers'][string] = {}
    if (input.transport === 'sse') {
      const url = typeof input.url === 'string' ? input.url.trim() : ''
      if (!url || !/^https?:\/\//iu.test(url)) {
        throw new Error('MCP_CONFIG_INVALID')
      }
      entry.url = url
      const headers = input.keepExistingHeaders && !input.headers
        ? previousEntry?.headers
        : input.headers
      if (headers && Object.keys(headers).length > 0) {
        entry.headers = { ...headers }
      }
    } else {
      const command = typeof input.command === 'string' ? input.command.trim() : ''
      if (!command) {
        throw new Error('MCP_CONFIG_INVALID')
      }
      entry.command = command
      const args = Array.isArray(input.args)
        ? input.args.filter((item): item is string => typeof item === 'string')
        : []
      if (args.length > 0) entry.args = args
      const env = input.keepExistingEnv && !input.env
        ? previousEntry?.env
        : input.env
      if (env && Object.keys(env).length > 0) {
        entry.env = { ...env }
      }
    }

    if (input.disabled) entry.disabled = true
    if (input.passToAcp === false) entry.passToAcp = false

    if (originalId && originalId !== id) {
      delete existingMap[originalId]
      await this.disconnect(originalId)
    }
    existingMap[id] = entry

    writeJsonFile(this.getDefaultConfigPath(), { mcpServers: existingMap })
    return await this.loadConfig()
  }

  /** 删除外部 MCP 服务器并断开连接。 */
  async deleteServer(serverId: string): Promise<MCPConfigLoadResult> {
    const existingMap = this.readRawConfigMap()
    if (Object.hasOwn(existingMap, serverId)) {
      delete existingMap[serverId]
      writeJsonFile(this.getDefaultConfigPath(), { mcpServers: existingMap })
    }
    await this.disconnect(serverId)
    return await this.loadConfig()
  }

  /** 切换指定 MCP 服务器是否透传给 ACP 代理会话。 */
  async toggleServerAcp(serverId: string, passToAcp: boolean): Promise<MCPConfigLoadResult> {
    const existingMap = this.readRawConfigMap()
    const target = existingMap[serverId]
    if (!target) throw new Error('MCP_SERVER_NOT_CONFIGURED')
    if (passToAcp) delete target.passToAcp
    else target.passToAcp = false
    writeJsonFile(this.getDefaultConfigPath(), { mcpServers: existingMap })
    return await this.loadConfig()
  }

  /** 导出可供 ACP session/new 使用的 mcpServers 列表（仅包含未停用且开启透传的服务器）。 */
  getAcpMcpServers(options?: { builtinServer?: AcpMcpServerSpec }): AcpMcpServerSpec[] {
    const specs: AcpMcpServerSpec[] = []
    if (options?.builtinServer) {
      specs.push(options.builtinServer)
    }
    for (const cfg of this.loadedConfigs.values()) {
      if (cfg.disabled || cfg.passToAcp === false) continue
      if (cfg.transport === 'stdio' && cfg.command) {
        specs.push({
          name: cfg.id,
          command: cfg.command,
          args: [...(cfg.args ?? [])],
          env: Object.entries(cfg.env ?? {}).map(([name, value]) => ({ name, value })),
        })
      } else if (cfg.transport === 'sse' && cfg.url) {
        specs.push({
          type: 'sse',
          name: cfg.id,
          url: cfg.url,
          headers: Object.entries(cfg.headers ?? {}).map(([name, value]) => ({ name, value })),
        })
      }
    }
    return specs
  }

  /** 从本机 Claude Desktop / Claude Code / Antigravity / Codex 配置文件发现可导入的 MCP 项（只读扫描）。 */
  discoverExternalConfigs(options?: { homeDir?: string; appDataDir?: string; platform?: NodeJS.Platform }): ExternalMCPCandidate[] {
    const homeDir = options?.homeDir ?? os.homedir()
    const platform = options?.platform ?? process.platform
    const appDataDir = options?.appDataDir ?? (
      platform === 'win32'
        ? (process.env.APPDATA || path.join(homeDir, 'AppData', 'Roaming'))
        : platform === 'darwin'
          ? path.join(homeDir, 'Library', 'Application Support')
          : (process.env.XDG_CONFIG_HOME || path.join(homeDir, '.config'))
    )

    const sources = this.readExternalSourceEntries(homeDir, appDataDir, platform)
    const configuredIds = new Set(this.loadedConfigs.keys())
    const seen = new Set<string>()
    const candidates: ExternalMCPCandidate[] = []

    for (const item of sources) {
      const dedupeKey = `${item.source}:${item.id}`
      if (seen.has(dedupeKey)) continue
      seen.add(dedupeKey)
      const transport = item.entry.url ? 'sse' : 'stdio'
      const summary = transport === 'sse'
        ? (item.entry.url ?? '')
        : [item.entry.command ?? '', ...(item.entry.args ?? [])].join(' ').trim()
      candidates.push({
        source: item.source,
        sourceLabel: item.sourceLabel,
        configPath: item.configPath,
        id: item.id,
        transport,
        summary,
        alreadyConfigured: configuredIds.has(item.id),
      })
    }
    return candidates
  }

  /** 将某个外部客户端（Claude / Antigravity / Codex）的 MCP 条目导入到 Pagekin 的 mcp_config.json。 */
  async importExternalServer(
    source: ExternalMCPClientSource,
    serverId: string,
    options?: { homeDir?: string; appDataDir?: string; platform?: NodeJS.Platform },
  ): Promise<{ success: boolean; importedId?: string; error?: string }> {
    const homeDir = options?.homeDir ?? os.homedir()
    const platform = options?.platform ?? process.platform
    const appDataDir = options?.appDataDir ?? (
      platform === 'win32'
        ? (process.env.APPDATA || path.join(homeDir, 'AppData', 'Roaming'))
        : platform === 'darwin'
          ? path.join(homeDir, 'Library', 'Application Support')
          : (process.env.XDG_CONFIG_HOME || path.join(homeDir, '.config'))
    )
    const entries = this.readExternalSourceEntries(homeDir, appDataDir, platform)
    const matched = entries.find(item => item.source === source && item.id === serverId)
    if (!matched) {
      return { success: false, error: 'MCP_SERVER_NOT_CONFIGURED' }
    }
    const safeId = MCP_SERVER_ID_PATTERN.test(matched.id.trim())
      ? matched.id.trim()
      : matched.id.replace(/[^A-Za-z0-9._-]+/gu, '-').replace(/^[^A-Za-z0-9]+/u, '') || 'imported-mcp'

    await this.saveServer({
      id: safeId,
      transport: matched.entry.url ? 'sse' : 'stdio',
      command: matched.entry.command,
      args: matched.entry.args,
      env: matched.entry.env,
      url: matched.entry.url,
      headers: matched.entry.headers,
      passToAcp: true,
    })
    return { success: true, importedId: safeId }
  }

  private readExternalSourceEntries(
    homeDir: string,
    appDataDir: string,
    platform: NodeJS.Platform,
  ): Array<{
    source: ExternalMCPClientSource
    sourceLabel: readonly [string, string]
    configPath: string
    id: string
    entry: MCPConfig['mcpServers'][string]
  }> {
    const results: Array<{
      source: ExternalMCPClientSource
      sourceLabel: readonly [string, string]
      configPath: string
      id: string
      entry: MCPConfig['mcpServers'][string]
    }> = []

    const jsonFiles: Array<{ source: ExternalMCPClientSource; label: readonly [string, string]; filePath: string }> = [
      { source: 'antigravity', label: ['Antigravity', 'Antigravity'], filePath: path.join(homeDir, '.gemini', 'antigravity', 'mcp_config.json') },
      { source: 'claude', label: ['Claude', 'Claude'], filePath: path.join(homeDir, '.claude.json') },
      {
        source: 'claude',
        label: ['Claude Desktop', 'Claude Desktop'],
        filePath: platform === 'win32' || platform === 'darwin'
          ? path.join(appDataDir, 'Claude', 'claude_desktop_config.json')
          : path.join(appDataDir, 'Claude', 'claude_desktop_config.json'),
      },
    ]

    for (const spec of jsonFiles) {
      if (!fs.existsSync(spec.filePath)) continue
      try {
        const parsed = JSON.parse(fs.readFileSync(spec.filePath, 'utf8')) as { mcpServers?: unknown }
        if (!parsed?.mcpServers || typeof parsed.mcpServers !== 'object' || Array.isArray(parsed.mcpServers)) continue
        for (const [id, rawValue] of Object.entries(parsed.mcpServers as Record<string, unknown>)) {
          if (!rawValue || typeof rawValue !== 'object' || Array.isArray(rawValue)) continue
          const candidate = rawValue as Record<string, unknown>
          const command = typeof candidate.command === 'string' && candidate.command.trim() ? candidate.command.trim() : undefined
          const url = typeof candidate.url === 'string' && candidate.url.trim()
            ? candidate.url.trim()
            : typeof candidate.serverUrl === 'string' && candidate.serverUrl.trim()
              ? candidate.serverUrl.trim()
              : undefined
          if (!command && !url) continue
          const args = Array.isArray(candidate.args)
            ? candidate.args.filter((item): item is string => typeof item === 'string')
            : undefined
          const env = candidate.env && typeof candidate.env === 'object' && !Array.isArray(candidate.env)
            ? Object.fromEntries(Object.entries(candidate.env as Record<string, unknown>).filter(([, v]) => typeof v === 'string') as Array<[string, string]>)
            : undefined
          const headers = candidate.headers && typeof candidate.headers === 'object' && !Array.isArray(candidate.headers)
            ? Object.fromEntries(Object.entries(candidate.headers as Record<string, unknown>).filter(([, v]) => typeof v === 'string') as Array<[string, string]>)
            : undefined
          results.push({
            source: spec.source,
            sourceLabel: spec.label,
            configPath: spec.filePath,
            id,
            entry: command
              ? { command, ...(args?.length ? { args } : {}), ...(env && Object.keys(env).length ? { env } : {}) }
              : { url, ...(headers && Object.keys(headers).length ? { headers } : {}) },
          })
        }
      } catch {
        // 跳过无法解析的外部配置文件。
      }
    }

    // 轻量解析 Codex ~/.codex/config.toml 中的 [mcp_servers.<id>] 与 [mcp_servers.<id>.env]
    const codexToml = path.join(homeDir, '.codex', 'config.toml')
    if (fs.existsSync(codexToml)) {
      try {
        const parsedCodex = parseCodexMcpToml(fs.readFileSync(codexToml, 'utf8'))
        for (const [id, entry] of Object.entries(parsedCodex)) {
          results.push({
            source: 'codex',
            sourceLabel: ['Codex', 'Codex'],
            configPath: codexToml,
            id,
            entry,
          })
        }
      } catch {
        // 跳过无法解析的 Codex 配置。
      }
    }

    return results
  }

  private notifyStatusChange(serverId: string, status: MCPConnectionStatus, error?: string) {
    this.onStatusChange?.(serverId, status, error)
  }

  private notifyToolsChange() {
    this.onToolsChange?.(this.getAllTools())
  }
}

export const mcpManager = new MCPManagerImpl()

/** 轻量解析 Codex config.toml 中的 [mcp_servers.<name>] 段落。 */
export function parseCodexMcpToml(toml: string): Record<string, MCPConfig['mcpServers'][string]> {
  const servers: Record<string, MCPConfig['mcpServers'][string]> = {}
  let currentId: string | null = null
  let inEnv = false

  for (const rawLine of toml.split(/\r?\n/u)) {
    const line = rawLine.replace(/\s+#.*$/u, '').trim()
    if (!line || line.startsWith('#')) continue
    const sectionMatch = line.match(/^\[mcp_servers\.([A-Za-z0-9._-]+)(\.env)?\]$/u)
    if (sectionMatch) {
      currentId = sectionMatch[1]!
      inEnv = Boolean(sectionMatch[2])
      servers[currentId] ??= {}
      continue
    }
    if (line.startsWith('[')) {
      currentId = null
      inEnv = false
      continue
    }
    if (!currentId) continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const key = line.slice(0, eq).trim()
    const rawVal = line.slice(eq + 1).trim()
    const target = servers[currentId]!
    if (inEnv) {
      const strVal = parseTomlString(rawVal)
      if (strVal !== null) {
        target.env ??= {}
        target.env[key] = strVal
      }
      continue
    }
    if (key === 'command') {
      const val = parseTomlString(rawVal)
      if (val) target.command = val
    } else if (key === 'url') {
      const val = parseTomlString(rawVal)
      if (val) target.url = val
    } else if (key === 'args' && rawVal.startsWith('[') && rawVal.endsWith(']')) {
      try {
        const parsed = JSON.parse(rawVal) as unknown
        if (Array.isArray(parsed)) {
          target.args = parsed.filter((item): item is string => typeof item === 'string')
        }
      } catch {
        // 忽略非标准数组语法。
      }
    }
  }

  for (const [id, entry] of Object.entries(servers)) {
    if (!entry.command && !entry.url) delete servers[id]
  }
  return servers
}

function parseTomlString(raw: string): string | null {
  if (raw.startsWith('"') && raw.endsWith('"')) {
    try {
      const parsed = JSON.parse(raw) as unknown
      return typeof parsed === 'string' ? parsed : null
    } catch {
      return null
    }
  }
  if (raw.startsWith("'") && raw.endsWith("'")) {
    return raw.slice(1, -1)
  }
  return null
}
