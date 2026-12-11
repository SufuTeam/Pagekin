import { spawn } from 'node:child_process'
import path from 'node:path'
import * as electron from 'electron'
import {
  buildBuiltinMCPClientSnippets,
  PAGEKIN_BUILTIN_MCP_RESOURCES,
  PAGEKIN_BUILTIN_MCP_TOOLS,
  type PagekinBuiltinMCPInfo,
  type PagekinBuiltinMCPTestResult,
} from '../../src/shared/mcp-config'
import type { GlobalConfig } from '../../src/shared/ipc-channels'
import { DEFAULT_GLOBAL_CONFIG, GLOBAL_CONFIG_PATH, readJsonFile, updateGlobalConfig, VELA_HOME } from '../utils/config-utils'
import { assertGlobalDataReady } from '../services/app-data-locator'
import type { AcpMcpServerSpec } from '../llm/acp-client'
import { mcpManager } from './mcp-manager'

const BUILTIN_SERVER_NAME = 'pagekin'

export interface BuiltinMCPLaunchSpec {
  serverName: string
  command: string
  args: string[]
  env: Record<string, string>
  dataRoot: string
}

/** 解析当前运行时启动 Pagekin 内置 MCP Server 所需的命令、脚本路径与环境变量。 */
export function resolveBuiltinMCPServerLaunch(): BuiltinMCPLaunchSpec {
  assertGlobalDataReady()
  const isPackaged = Boolean((electron as { app?: { isPackaged?: boolean } }).app?.isPackaged)
  const scriptPath = isPackaged
    ? path.join(process.resourcesPath, 'app.asar', 'dist-electron', 'pagekin-mcp-server.js')
    : path.join(process.env.APP_ROOT || process.cwd(), 'dist-electron', 'pagekin-mcp-server.js')

  const env: Record<string, string> = {
    ELECTRON_RUN_AS_NODE: '1',
    AI_NOVEL_APP_DATA_HOME: VELA_HOME,
  }

  return {
    serverName: BUILTIN_SERVER_NAME,
    command: process.execPath,
    args: [scriptPath],
    env,
    dataRoot: VELA_HOME,
  }
}

export function isBuiltinAcpBridgeEnabled(): boolean {
  try {
    const config = readJsonFile<GlobalConfig>(GLOBAL_CONFIG_PATH, DEFAULT_GLOBAL_CONFIG)
    return Boolean(config.mcpBuiltinAcpBridge)
  } catch {
    return false
  }
}

export function setBuiltinAcpBridgeEnabled(enabled: boolean): boolean {
  return updateGlobalConfig(existing => ({
    ...existing,
    mcpBuiltinAcpBridge: enabled,
  }))
}

export function getBuiltinMCPServerInfo(): PagekinBuiltinMCPInfo {
  const launch = resolveBuiltinMCPServerLaunch()
  const snippets = buildBuiltinMCPClientSnippets(launch)
  return {
    ...launch,
    injectToAcp: isBuiltinAcpBridgeEnabled(),
    ...snippets,
    tools: [...PAGEKIN_BUILTIN_MCP_TOOLS],
    resources: [...PAGEKIN_BUILTIN_MCP_RESOURCES],
  }
}

/** 获取当前应透传给 ACP session/new 的全部 MCP 服务器（含已启用的外部 MCP 与可选的内置书童 MCP）。 */
export function resolveActiveAcpMcpServers(): AcpMcpServerSpec[] {
  try {
    let builtinServer: AcpMcpServerSpec | undefined
    if (isBuiltinAcpBridgeEnabled()) {
      const launch = resolveBuiltinMCPServerLaunch()
      builtinServer = {
        name: launch.serverName,
        command: launch.command,
        args: launch.args,
        env: Object.entries(launch.env).map(([name, value]) => ({ name, value })),
      }
    }
    return mcpManager.getAcpMcpServers({ builtinServer })
  } catch {
    return []
  }
}

/** 实测拉起内置 Pagekin MCP Server 并完成 initialize + tools/list + resources/list + prompts/list 握手。 */
export async function testBuiltinMCPServer(timeoutMs = 10_000): Promise<PagekinBuiltinMCPTestResult> {
  let launch: BuiltinMCPLaunchSpec
  try {
    launch = resolveBuiltinMCPServerLaunch()
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : String(error) }
  }

  return await new Promise<PagekinBuiltinMCPTestResult>((resolve) => {
    let settled = false
    let buffer = ''
    let stderrTail = ''
    let toolCount = 0
    let resourceCount = 0
    let promptCount = 0
    const received = new Set<number>()

    const proc = spawn(launch.command, launch.args, {
      env: { ...process.env, ...launch.env },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })

    const finish = (result: PagekinBuiltinMCPTestResult) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        proc.stdin?.end()
      } catch {
        // 忽略关闭管道失败。
      }
      try {
        proc.kill()
      } catch {
        // 忽略退出错误。
      }
      resolve(result)
    }

    const timer = setTimeout(() => {
      finish({ success: false, error: stderrTail.trim() || 'MCP_REQUEST_TIMEOUT' })
    }, timeoutMs)

    const send = (payload: Record<string, unknown>) => {
      proc.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', ...payload })}\n`)
    }

    proc.on('error', (error) => {
      finish({ success: false, error: error.message })
    })

    proc.on('exit', (code) => {
      if (!settled) {
        finish({ success: false, error: stderrTail.trim() || `Built-in MCP exited with code ${String(code)}` })
      }
    })

    proc.stderr?.on('data', (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString('utf8')).slice(-2048)
    })

    proc.stdout?.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8')
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const rawLine of lines) {
        const line = rawLine.trim()
        if (!line) continue
        try {
          const msg = JSON.parse(line) as { id?: number; result?: Record<string, unknown>; error?: { message?: string } }
          if (msg.error) {
            finish({ success: false, error: msg.error.message || 'MCP_CONNECT_FAILED' })
            return
          }
          if (msg.id === 1) {
            send({ method: 'notifications/initialized' })
            send({ id: 2, method: 'tools/list', params: {} })
            send({ id: 3, method: 'resources/list', params: {} })
            send({ id: 4, method: 'prompts/list', params: {} })
          } else if (msg.id === 2) {
            received.add(2)
            toolCount = Array.isArray(msg.result?.tools) ? msg.result.tools.length : 0
          } else if (msg.id === 3) {
            received.add(3)
            resourceCount = Array.isArray(msg.result?.resources) ? msg.result.resources.length : 0
          } else if (msg.id === 4) {
            received.add(4)
            promptCount = Array.isArray(msg.result?.prompts) ? msg.result.prompts.length : 0
          }
          if (received.has(2) && received.has(3) && received.has(4)) {
            finish({ success: true, toolCount, resourceCount, promptCount })
            return
          }
        } catch {
          // 忽略非 JSON 行。
        }
      }
    })

    send({
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'pagekin-self-test', version: '1.0.0' },
      },
    })
  })
}
