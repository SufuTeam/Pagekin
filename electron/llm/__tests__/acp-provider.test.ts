import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { ChildProcess } from 'node:child_process'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { AcpClient, type AcpSpawnFn } from '../acp-client'
import { AcpProvider, formatAcpPrompt } from '../acp-provider'
import { detectAcpPlatforms, quoteWindowsCmdArg, resolveAcpSpawnTarget, type AcpSpawnTarget } from '../acp-executable'
import { LLMFactory } from '../llm-factory'
import { probeGenerationConnection } from '../generation-connection-test'
import type { ModelProfile } from '../../../src/shared/ipc-channels'

const usage = vi.hoisted(() => ({ start: vi.fn(), finish: vi.fn() }))
vi.mock('../../services/protocol-usage', () => ({ startProtocolCall: usage.start }))
beforeEach(() => {
  usage.start.mockReset().mockReturnValue(usage.finish)
  usage.finish.mockReset()
})

interface FakeRpcMessage {
  jsonrpc: '2.0'
  id?: number | string
  method?: string
  params?: Record<string, unknown>
  result?: unknown
  error?: { code: number; message: string }
}

interface FakeAgentHarness {
  spawnImpl: AcpSpawnFn
  received: FakeRpcMessage[]
  send: (msg: Record<string, unknown>) => void
  sendRaw: (raw: string) => void
  sendStderr: (text: string) => void
  exit: (code: number | null, signal?: NodeJS.Signals | null) => void
  emitError: (error: NodeJS.ErrnoException) => void
  killed: () => boolean
}

function createFakeAgent(
  onMessage: (msg: FakeRpcMessage, harness: FakeAgentHarness) => void,
): FakeAgentHarness {
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  const proc = new EventEmitter() as EventEmitter & {
    stdin: PassThrough
    stdout: PassThrough
    stderr: PassThrough
    pid: number
    killed: boolean
    exitCode: number | null
    kill: () => boolean
  }
  proc.stdin = stdin
  proc.stdout = stdout
  proc.stderr = stderr
  proc.pid = 0
  proc.killed = false
  proc.exitCode = null
  proc.kill = () => {
    proc.killed = true
    return true
  }

  const received: FakeRpcMessage[] = []
  let buffer = ''

  const harness: FakeAgentHarness = {
    spawnImpl: vi.fn(() => proc as unknown as ChildProcess),
    received,
    send: (msg) => {
      stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`)
    },
    sendRaw: (raw) => {
      stdout.write(raw)
    },
    sendStderr: (text) => {
      stderr.write(text)
    },
    exit: (code, signal = null) => {
      proc.exitCode = code
      proc.emit('exit', code, signal)
    },
    emitError: (error) => {
      proc.emit('error', error)
    },
    killed: () => proc.killed,
  }

  stdin.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8')
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) {
      const trimmed = line.trim()
      if (!trimmed) continue
      const parsed = JSON.parse(trimmed) as FakeRpcMessage
      received.push(parsed)
      onMessage(parsed, harness)
    }
  })

  return harness
}

const dummyTarget: AcpSpawnTarget = {
  command: 'fake-acp',
  args: [],
  resolvedCommand: 'fake-acp',
  windowsVerbatimArguments: false,
  cwd: '/tmp/pagekin-acp-test',
  env: {},
}

function acpModel(overrides: Partial<ModelProfile> = {}): ModelProfile {
  return {
    id: 'acp-test',
    name: 'Antigravity Test',
    provider: 'acp-antigravity',
    protocol: 'acp',
    modelName: 'default',
    apiKey: '',
    baseUrl: 'acp://antigravity',
    acpConfig: { command: 'agy', args: ['acp'] },
    temperature: 0.7,
    maxTokens: 16_384,
    purposes: ['generation'],
    ...overrides,
  }
}

describe('LLMFactory ACP dispatch', () => {
  it('returns AcpProvider for protocol acp', () => {
    expect(LLMFactory.getProvider(acpModel())).toBeInstanceOf(AcpProvider)
  })
})

describe('resolveAcpSpawnTarget', () => {
  it('prefers codex-acp directly when installed and falls back to npx otherwise', () => {
    const direct = resolveAcpSpawnTarget({
      provider: 'acp-codex',
      acpConfig: { command: 'codex-acp', args: [] },
      platform: 'linux',
      env: { PATH: '/usr/local/bin' },
      homeDir: '/home/tester',
      tempDir: '/tmp',
      existsSync: (p) => p === '/usr/local/bin/codex-acp',
      mkdirSync: vi.fn(),
    })
    expect(direct.command).toBe('/usr/local/bin/codex-acp')
    expect(direct.args).toEqual([])

    const fallback = resolveAcpSpawnTarget({
      provider: 'acp-codex',
      acpConfig: { command: 'codex-acp', args: ['--sandbox', 'read-only'] },
      platform: 'linux',
      env: { PATH: '/usr/local/bin' },
      homeDir: '/home/tester',
      tempDir: '/tmp',
      existsSync: (p) => p === '/usr/local/bin/npx',
      mkdirSync: vi.fn(),
    })
    expect(fallback.command).toBe('/usr/local/bin/npx')
    expect(fallback.args).toEqual(['-y', '@agentclientprotocol/codex-acp', '--sandbox', 'read-only'])
  })

  it('supports claude-agent-acp, claude-code-acp alternate, and npx fallback', () => {
    const alternate = resolveAcpSpawnTarget({
      provider: 'acp-claude',
      acpConfig: { command: 'claude-agent-acp', args: [] },
      platform: 'darwin',
      env: { PATH: '/opt/homebrew/bin' },
      homeDir: '/Users/tester',
      tempDir: '/tmp',
      existsSync: (p) => p === '/opt/homebrew/bin/claude-code-acp',
      mkdirSync: vi.fn(),
    })
    expect(alternate.command).toBe('/opt/homebrew/bin/claude-code-acp')

    const npxFallback = resolveAcpSpawnTarget({
      provider: 'acp-claude',
      acpConfig: { command: 'claude-agent-acp', args: [] },
      platform: 'darwin',
      env: { PATH: '/opt/homebrew/bin' },
      homeDir: '/Users/tester',
      tempDir: '/tmp',
      existsSync: (p) => p === '/opt/homebrew/bin/npx',
      mkdirSync: vi.fn(),
    })
    expect(npxFallback.command).toBe('/opt/homebrew/bin/npx')
    expect(npxFallback.args).toEqual(['-y', '@agentclientprotocol/claude-agent-acp'])
  })

  it('locates agy in Antigravity bin directory and wraps Windows .cmd via cmd.exe', () => {
    const winTarget = resolveAcpSpawnTarget({
      provider: 'acp-antigravity',
      acpConfig: { command: 'agy', args: ['acp'] },
      platform: 'win32',
      env: { PATH: 'C:\\Windows\\System32', APPDATA: 'C:\\Users\\demo\\AppData\\Roaming' },
      homeDir: 'C:\\Users\\demo',
      tempDir: 'C:\\Temp',
      existsSync: (p) => p === 'C:\\Users\\demo\\AppData\\Roaming\\Antigravity\\bin\\agy.cmd',
      mkdirSync: vi.fn(),
    })
    expect(winTarget.windowsVerbatimArguments).toBe(true)
    expect(winTarget.args.slice(0, 3)).toEqual(['/d', '/s', '/c'])
    expect(winTarget.args[3]).toContain('agy.cmd')
    expect(winTarget.args[3]).toContain('acp')
    expect(quoteWindowsCmdArg('C:\\Program Files\\nodejs\\npx.cmd')).toBe('"C:\\Program Files\\nodejs\\npx.cmd"')
  })

  it('throws LLM_ACP_COMMAND_NOT_FOUND when command cannot be located', () => {
    expect(() => resolveAcpSpawnTarget({
      provider: 'acp-antigravity',
      acpConfig: { command: 'agy', args: ['acp'] },
      platform: 'linux',
      env: { PATH: '/usr/bin' },
      homeDir: '/home/tester',
      tempDir: '/tmp',
      existsSync: () => false,
      mkdirSync: vi.fn(),
    })).toThrow('LLM_ACP_COMMAND_NOT_FOUND')
  })

  it('detects Windows %LOCALAPPDATA%\\agy\\bin and reports npx fallback or missing per platform', () => {
    const detections = detectAcpPlatforms({
      platform: 'win32',
      env: {
        PATH: 'C:\\Windows\\System32',
        LOCALAPPDATA: 'C:\\Users\\demo\\AppData\\Local',
        ProgramFiles: 'C:\\Program Files',
      },
      homeDir: 'C:\\Users\\demo',
      existsSync: (p) => (
        p === 'C:\\Users\\demo\\AppData\\Local\\agy\\bin\\agy.exe'
        || p === 'C:\\Program Files\\nodejs\\npx.cmd'
      ),
    })
    expect(detections).toEqual([
      {
        provider: 'acp-codex',
        available: true,
        resolution: 'npx',
        resolvedCommand: 'C:\\Program Files\\nodejs\\npx.cmd -y @agentclientprotocol/codex-acp',
      },
      {
        provider: 'acp-claude',
        available: true,
        resolution: 'npx',
        resolvedCommand: 'C:\\Program Files\\nodejs\\npx.cmd -y @agentclientprotocol/claude-agent-acp',
      },
      {
        provider: 'acp-antigravity',
        available: true,
        resolution: 'direct',
        resolvedCommand: 'C:\\Users\\demo\\AppData\\Local\\agy\\bin\\agy.exe',
      },
    ])
  })
})

describe('formatAcpPrompt', () => {
  it('passes a single user probe verbatim and frames multi-role writing prompts', () => {
    expect(formatAcpPrompt([{ role: 'user', content: 'Say "hello" and nothing else.' }], {}))
      .toBe('Say "hello" and nothing else.')

    const framed = formatAcpPrompt([
      { role: 'system', content: '你是长篇小说作家' },
      { role: 'user', content: '写第三章' },
    ], { responseFormat: { type: 'json_object' } })
    expect(framed).toContain('Do not call tools')
    expect(framed).toContain('Output strictly valid JSON')
    expect(framed).toContain('<system_instructions>\n你是长篇小说作家\n</system_instructions>')
    expect(framed).toContain('<user_request>\n写第三章\n</user_request>')
  })
})

describe('AcpProvider & AcpClient protocol lifecycle', () => {
  it('excludes settings connection tests even when the probe fails', async () => {
    const provider = new AcpProvider({ resolveSpawnTarget: () => { throw new Error('fixture') } })
    const factory = vi.spyOn(LLMFactory, 'getProvider').mockReturnValue(provider)
    try {
      const result = await probeGenerationConnection(acpModel(), new AbortController().signal)
      expect(result.success).toBe(false)
      expect(usage.start).not.toHaveBeenCalled()
    } finally { factory.mockRestore() }
  })
  it('executes initialize -> session/new -> config_option_update -> set_config_option -> prompt for Antigravity', async () => {
    const agent = createFakeAgent((msg, h) => {
      if (msg.method === 'initialize') {
        h.send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } })
      } else if (msg.method === 'session/new') {
        h.send({ id: msg.id, result: { sessionId: 'sess-agy-1' } })
        // 模拟 agy acp 在 session/new 之后推送 config_option_update
        queueMicrotask(() => {
          h.send({
            method: 'session/update',
            params: {
              sessionId: 'sess-agy-1',
              update: {
                sessionUpdate: 'config_option_update',
                configOptions: [
                  {
                    id: 'model',
                    category: 'model',
                    type: 'select',
                    currentValue: 'gemini-3-flash',
                    options: [
                      { value: 'gemini-3-flash', name: 'Gemini 3 Flash' },
                      { value: 'gemini-3-pro', name: 'Gemini 3 Pro' },
                    ],
                  },
                ],
              },
            },
          })
        })
      } else if (msg.method === 'session/set_config_option') {
        h.send({ id: msg.id, result: {} })
      } else if (msg.method === 'session/prompt') {
        h.send({
          method: 'session/update',
          params: {
            sessionId: 'sess-agy-1',
            update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '先构思转折' } },
          },
        })
        h.send({
          method: 'session/update',
          params: {
            sessionId: 'sess-agy-1',
            update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '灯塔在雾中亮起。' } },
          },
        })
        h.send({
          id: msg.id,
          result: { stopReason: 'end_turn', usage: { inputTokens: 120, outputTokens: 45, totalTokens: 165 } },
        })
      }
    })

    const provider = new AcpProvider({
      resolveSpawnTarget: () => dummyTarget,
      spawnImpl: agent.spawnImpl,
      configWaitMs: 50,
    })

    const onChunk = vi.fn()
    const onReasoning = vi.fn()
    const onUsageEvidence = vi.fn()
    const onDone = vi.fn()
    const onError = vi.fn()

    await provider.generateStream(
      acpModel({ modelName: 'gemini-3-pro' }),
      [{ role: 'system', content: '小说规则' }, { role: 'user', content: '写一段开场' }],
      {
        temperature: undefined,
        maxTokens: 4096,
        signal: new AbortController().signal,
        visibleOnly: true,
        onChunk,
        onReasoning,
        onUsageEvidence,
        onDone,
        onError,
      },
    )

    expect(onError).not.toHaveBeenCalled()
    expect(usage.start.mock.calls).toEqual([['acp', 'acp-antigravity']])
    expect(usage.finish.mock.calls).toEqual([['success']])
    expect(onReasoning).toHaveBeenCalledWith('先构思转折')
    expect(onChunk.mock.calls.map(c => c[0]).join('')).toBe('灯塔在雾中亮起。')
    expect(onDone).toHaveBeenCalledWith(
      '灯塔在雾中亮起。',
      { promptTokens: 120, completionTokens: 45, totalTokens: 165 },
      'stop',
    )
    expect(onUsageEvidence).toHaveBeenCalledWith(expect.objectContaining({ protocol: 'acp' }))
    expect(agent.received.find(m => m.method === 'session/set_config_option')?.params).toEqual({
      sessionId: 'sess-agy-1',
      configId: 'model',
      value: 'gemini-3-pro',
    })
    expect(agent.killed()).toBe(true)
  })

  it('supports legacy models.availableModels + session/set_model and safely rejects tool permissions', async () => {
    const agent = createFakeAgent((msg, h) => {
      if (msg.method === 'initialize') {
        h.send({ id: msg.id, result: { protocolVersion: 1 } })
      } else if (msg.method === 'session/new') {
        h.send({
          id: msg.id,
          result: {
            sessionId: 'sess-codex-1',
            models: {
              currentModelId: 'gpt-5',
              availableModels: [{ modelId: 'gpt-5', name: 'GPT-5' }, { modelId: 'gpt-5-codex', name: 'GPT-5 Codex' }],
            },
          },
        })
      } else if (msg.method === 'session/set_model') {
        h.send({ id: msg.id, result: {} })
      } else if (msg.method === 'session/prompt') {
        // Agent 尝试请求写文件权限与调用未知客户端方法，客户端应安全拒绝且不阻塞会话。
        h.send({
          id: 99,
          method: 'session/request_permission',
          params: {
            sessionId: 'sess-codex-1',
            options: [
              { optionId: 'allow-1', kind: 'allow_once', name: 'Allow' },
              { optionId: 'reject-1', kind: 'reject_once', name: 'Reject' },
            ],
          },
        })
        h.send({ id: 100, method: 'fs/read_text_file', params: { path: '/etc/passwd' } })
        h.send({
          method: 'session/update',
          params: {
            sessionId: 'sess-codex-1',
            update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '正文完成' } },
          },
        })
        h.send({ id: msg.id, result: { stopReason: 'end_turn' } })
      }
    })

    const provider = new AcpProvider({
      resolveSpawnTarget: () => dummyTarget,
      spawnImpl: agent.spawnImpl,
    })
    const res = await provider.generate(
      acpModel({ provider: 'acp-codex', baseUrl: 'acp://codex', modelName: 'gpt-5-codex' }),
      [{ role: 'user', content: '写正文' }],
      { temperature: undefined, maxTokens: 1024 },
    )

    expect(res).toMatchObject({ success: true, content: '正文完成', finishReason: 'stop' })
    expect(usage.start.mock.calls).toEqual([['acp', 'acp-codex']])
    expect(usage.finish.mock.calls).toEqual([['success']])
    expect(agent.received.find(m => m.method === 'session/set_model')?.params).toEqual({
      sessionId: 'sess-codex-1',
      modelId: 'gpt-5-codex',
    })
    expect(agent.received.find(m => m.id === 99)?.result).toEqual({
      outcome: { outcome: 'selected', optionId: 'reject-1' },
    })
    expect(agent.received.find(m => m.id === 100)?.error).toMatchObject({ code: -32601 })
  })

  it('sends session/cancel on AbortSignal and classifies auth and context errors', async () => {
    const controller = new AbortController()
    const cancelAgent = createFakeAgent((msg, h) => {
      if (msg.method === 'initialize') h.send({ id: msg.id, result: { protocolVersion: 1 } })
      else if (msg.method === 'session/new') h.send({ id: msg.id, result: { sessionId: 'sess-cancel' } })
      else if (msg.method === 'session/prompt') {
        h.send({
          method: 'session/update',
          params: { sessionId: 'sess-cancel', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '前半段' } } },
        })
        controller.abort()
      }
    })

    const onError = vi.fn()
    await new AcpProvider({ resolveSpawnTarget: () => dummyTarget, spawnImpl: cancelAgent.spawnImpl })
      .generateStream(acpModel(), [{ role: 'user', content: '写长文' }], {
        temperature: undefined,
        maxTokens: 2048,
        signal: controller.signal,
        visibleOnly: true,
        onChunk: vi.fn(),
        onDone: vi.fn(),
        onError,
      })

    expect(cancelAgent.received.some(m => m.method === 'session/cancel')).toBe(true)
    expect(onError).toHaveBeenCalledWith('LLM_CANCELLED', '前半段', undefined)

    const authAgent = createFakeAgent((msg, h) => {
      if (msg.method === 'initialize') h.send({ id: msg.id, result: { protocolVersion: 1 } })
      else if (msg.method === 'session/new') {
        h.send({ id: msg.id, error: { code: -32000, message: 'Authentication required' } })
      }
    })
    const authResult = await new AcpProvider({ resolveSpawnTarget: () => dummyTarget, spawnImpl: authAgent.spawnImpl })
      .generate(acpModel({ provider: 'acp-claude', baseUrl: 'acp://claude' }), [{ role: 'user', content: 'hi' }], {
        temperature: undefined,
        maxTokens: 256,
      })
    expect(authResult).toMatchObject({ success: false, error: 'LLM_ACP_AUTH_REQUIRED' })
    expect(usage.finish.mock.calls).toEqual([['cancelled'], ['failure']])
  })

  it('discovers models from grouped configOptions and closes the process afterwards', async () => {
    const agent = createFakeAgent((msg, h) => {
      if (msg.method === 'initialize') h.send({ id: msg.id, result: { protocolVersion: 1 } })
      else if (msg.method === 'session/new') {
        h.send({
          id: msg.id,
          result: {
            sessionId: 'sess-discover',
            configOptions: [
              {
                id: 'model',
                category: 'model',
                options: [
                  {
                    group: 'recommended',
                    name: 'Recommended',
                    options: [
                      { value: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5' },
                      { value: 'claude-opus-4-5', name: 'Claude Opus 4.5' },
                    ],
                  },
                ],
              },
            ],
          },
        })
      }
    })

    const discovered = await AcpClient.discoverModels(dummyTarget, { spawnImpl: agent.spawnImpl, configWaitMs: 0 })
    expect(discovered).toEqual([
      { id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5', value: 'claude-sonnet-4-5' },
      { id: 'claude-opus-4-5', name: 'Claude Opus 4.5', value: 'claude-opus-4-5' },
    ])
    expect(agent.killed()).toBe(true)
  })

  it('forwards configured MCP servers into ACP session/new and adjusts prompt directive', async () => {
    let seenMcpServers: unknown
    const agent = createFakeAgent((msg, h) => {
      if (msg.method === 'initialize') {
        h.send({ id: msg.id, result: { protocolVersion: 1 } })
      } else if (msg.method === 'session/new') {
        seenMcpServers = msg.params?.mcpServers
        h.send({ id: msg.id, result: { sessionId: 'sess-mcp' } })
      } else if (msg.method === 'session/prompt') {
        h.send({
          method: 'session/update',
          params: {
            sessionId: 'sess-mcp',
            update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '联动正文' } },
          },
        })
        h.send({ id: msg.id, result: { stopReason: 'end_turn' } })
      }
    })

    const provider = new AcpProvider({
      resolveSpawnTarget: () => dummyTarget,
      spawnImpl: agent.spawnImpl,
      resolveMcpServers: () => [
        { name: 'pagekin', command: 'electron', args: ['pagekin-mcp-server.js'], env: [{ name: 'ELECTRON_RUN_AS_NODE', value: '1' }] },
      ],
    })
    const res = await provider.generate(
      acpModel(),
      [
        { role: 'system', content: '小说助手' },
        { role: 'user', content: '参考角色设定续写一段' },
      ],
      { temperature: undefined, maxTokens: 256 },
    )
    expect(res).toMatchObject({ success: true, content: '联动正文' })
    expect(seenMcpServers).toEqual([
      { name: 'pagekin', command: 'electron', args: ['pagekin-mcp-server.js'], env: [{ name: 'ELECTRON_RUN_AS_NODE', value: '1' }] },
    ])
    const promptReq = agent.received.find(r => r.method === 'session/prompt')
    expect(JSON.stringify(promptReq?.params)).toContain('attached MCP tools')
  })
})
