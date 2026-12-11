import {
  InBandReasoningStream,
  type ILLMProvider,
  type LLMGenerateOptions,
  type LLMResponse,
  type LLMStreamOptions,
} from './provider.interface'
import type { LLMFinishReason, ModelProfile, TokenUsage } from '../../src/shared/ipc-channels'
import { VisibleStreamFilter } from './visible-stream'
import { StreamTransportDiagnostics } from './transport-diagnostics'
import { AcpClient, AcpClientError, type AcpMcpServerSpec, type AcpSpawnFn } from './acp-client'
import { resolveAcpSpawnTarget, type ResolveAcpSpawnOptions } from './acp-executable'
import { startProtocolCall } from '../services/protocol-usage'
import { isAcpProvider } from '../../src/shared/acp-config'
import type { UsageOutcome } from '../../src/shared/protocol-usage'

const SESSION_CONFIG_WAIT_MS = 250

type AcpMcpServerResolver = () => AcpMcpServerSpec[]

let registeredAcpMcpServerResolver: AcpMcpServerResolver | null = null

/** 由主进程 MCP 桥接注册当前可用的 ACP MCP 服务器解析器，保持 LLM 模块与 Electron 运行时解耦。 */
export function registerAcpMcpServerResolver(resolver: AcpMcpServerResolver | null): void {
  registeredAcpMcpServerResolver = resolver
}

export interface AcpProviderDependencies {
  resolveSpawnTarget?: (options: ResolveAcpSpawnOptions) => ReturnType<typeof resolveAcpSpawnTarget>
  spawnImpl?: AcpSpawnFn
  configWaitMs?: number
  resolveMcpServers?: AcpMcpServerResolver
}

function normalizeAcpStopReason(reason: string | null | undefined): LLMFinishReason {
  if (reason === 'end_turn') return 'stop'
  if (reason === 'max_tokens' || reason === 'max_turn_requests') return 'length'
  if (reason === 'refusal') return 'content_filter'
  if (reason === 'cancelled') return 'cancelled'
  return 'unknown'
}

function stripThinking(content: string): string {
  return content
    .replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, '')
    .replace(/^[\s\S]*?<\/think>\s*/i, '')
    .replace(/<\/?think>/gi, '')
    .trim()
}

/**
 * 将 Pagekin 的多角色对话消息（system/user/assistant）拼装为 ACP session/prompt 的文本载荷。
 *
 * 编码代理默认具备工具调用与开场白倾向；此处显式约束其作为纯文本生成器直接输出目标内容，
 * 并在单条 user 消息（如连接测试）时保持轻量格式以降低延迟。
 */
export function formatAcpPrompt(
  messages: Array<{ role: string; content: string }>,
  opts: Pick<LLMGenerateOptions, 'responseFormat'> & { hasMcpServers?: boolean },
): string {
  const nonEmpty = messages.filter(message => typeof message.content === 'string' && message.content.length > 0)
  const systemMessages = nonEmpty.filter(message => message.role === 'system')
  const turns = nonEmpty.filter(message => message.role !== 'system')

  if (systemMessages.length === 0 && turns.length === 1 && turns[0]!.role === 'user' && opts.responseFormat?.type !== 'json_object') {
    return turns[0]!.content
  }

  const sections: string[] = [
    opts.hasMcpServers
      ? 'Respond as a focused writing assistant. You may call the attached MCP tools when needed to inspect Pagekin settings, writing skills, or project context, but do not run shell commands or edit local files directly. Output only the requested response with no conversational preamble or meta-commentary.'
      : 'Respond directly as a text generator. Do not call tools, read or write files, or run commands. Output only the requested response with no conversational preamble or meta-commentary.',
  ]

  if (opts.responseFormat?.type === 'json_object') {
    sections.push('Output strictly valid JSON matching the requested schema, with no surrounding commentary.')
  }

  if (systemMessages.length > 0) {
    sections.push(
      '<system_instructions>\n'
      + systemMessages.map(message => message.content).join('\n\n')
      + '\n</system_instructions>',
    )
  }

  if (turns.length === 1 && turns[0]!.role === 'user') {
    sections.push(`<user_request>\n${turns[0]!.content}\n</user_request>`)
  } else if (turns.length > 0) {
    const formattedTurns = turns.map(turn => {
      const tag = turn.role === 'assistant' ? 'assistant' : 'user'
      return `<${tag}>\n${turn.content}\n</${tag}>`
    }).join('\n\n')
    sections.push(`<conversation>\n${formattedTurns}\n</conversation>`)
  }

  return sections.join('\n\n')
}

export class AcpProvider implements ILLMProvider {
  constructor(private readonly deps: AcpProviderDependencies = {}) {}

  private resolveTarget(model: ModelProfile) {
    const resolve = this.deps.resolveSpawnTarget ?? resolveAcpSpawnTarget
    return resolve({
      provider: model.provider,
      acpConfig: model.acpConfig,
      apiKey: model.apiKey,
    })
  }

  private resolveMcpServers(): AcpMcpServerSpec[] {
    const resolver = this.deps.resolveMcpServers ?? registeredAcpMcpServerResolver
    if (!resolver) return []
    try {
      const list = resolver()
      return Array.isArray(list) ? list : []
    } catch {
      return []
    }
  }

  async generate(
    model: ModelProfile,
    messages: Array<{ role: string; content: string }>,
    opts: LLMGenerateOptions,
  ): Promise<LLMResponse> {
    const finish = opts.connectionTest ? null : startProtocolCall('acp', isAcpProvider(model.provider) ? model.provider : 'acp-custom')
    let outcome: UsageOutcome = 'failure'
    let client: AcpClient | undefined
    try {
      const target = this.resolveTarget(model)
      const mcpServers = this.resolveMcpServers()
      client = new AcpClient(target, { spawnImpl: this.deps.spawnImpl })
      await client.initialize({ signal: opts.signal })
      const needsModelSwitch = Boolean(model.modelName.trim()) && model.modelName.trim().toLowerCase() !== 'default'
      const session = await client.newSession({
        signal: opts.signal,
        waitForConfigUpdateMs: needsModelSwitch ? (this.deps.configWaitMs ?? SESSION_CONFIG_WAIT_MS) : 0,
        mcpServers,
      })
      await client.applySessionModel(session, model.modelName, model.reasoningOverride, { signal: opts.signal })

      const chunks: string[] = []
      const promptText = formatAcpPrompt(messages, { ...opts, hasMcpServers: mcpServers.length > 0 })
      const result = await client.prompt(session.sessionId, promptText, {
        signal: opts.signal,
        onMessageChunk: (chunk) => { chunks.push(chunk) },
      })

      const finalContent = stripThinking(chunks.join(''))
      const finishReason = normalizeAcpStopReason(result.stopReason)
      outcome = finishReason === 'stop' ? 'success' : finishReason === 'cancelled' ? 'cancelled' : 'failure'
      if (finishReason === 'stop') {
        return {
          success: true,
          content: finalContent,
          finishReason,
          usage: result.usage,
        }
      }
      return {
        success: false,
        content: finalContent,
        finishReason,
        error: finishReason === 'cancelled' ? 'LLM_CANCELLED' : 'LLM_RESPONSE_INCOMPLETE',
        usage: result.usage,
      }
    } catch (error) {
      if (opts.signal?.aborted) {
        return { success: false, content: '', finishReason: 'cancelled', error: 'LLM_CANCELLED' }
      }
      if (error instanceof AcpClientError) {
        if (error.code === 'LLM_CANCELLED') outcome = 'cancelled'
        return {
          success: false,
          content: '',
          finishReason: error.code === 'LLM_CANCELLED' ? 'cancelled' : 'error',
          error: error.code,
          ...(error.detail ? { acpFailure: { code: error.code, detail: error.detail } } : {}),
        }
      }
      const code = (error as { code?: unknown } | null)?.code
      if (code === 'LLM_ACP_COMMAND_NOT_FOUND' || code === 'LLM_ACP_CONFIG_INVALID') {
        const command = (error as { command?: unknown } | null)?.command
        return {
          success: false,
          content: '',
          finishReason: 'error',
          error: code,
          ...(typeof command === 'string' ? { acpFailure: { code, detail: command } } : {}),
        }
      }
      return {
        success: false,
        content: '',
        finishReason: 'error',
        error: 'LLM_ACP_PROCESS_FAILED',
        acpFailure: {
          code: 'LLM_ACP_PROCESS_FAILED',
          detail: error instanceof Error ? error.message : String(error),
        },
      }
    } finally {
      finish?.(opts.signal?.aborted ? 'cancelled' : outcome)
      client?.close()
    }
  }

  async generateStream(
    model: ModelProfile,
    messages: Array<{ role: string; content: string }>,
    opts: LLMStreamOptions,
  ): Promise<void> {
    const finish = opts.connectionTest ? null : startProtocolCall('acp', isAcpProvider(model.provider) ? model.provider : 'acp-custom')
    let outcome: UsageOutcome = 'failure'
    const transport = new StreamTransportDiagnostics(opts.onDiagnostics)
    let fullText = ''
    const visible = new VisibleStreamFilter()
    const reasoning = (chunk: string) => {
      transport.output('reasoningEvents')
      opts.onReasoning?.(chunk)
    }
    const inBandReasoning = new InBandReasoningStream(reasoning)
    let isThinking = false
    let usage: TokenUsage | undefined
    let client: AcpClient | undefined

    const fail = (errorCode: string) => {
      outcome = errorCode === 'LLM_CANCELLED' ? 'cancelled' : 'failure'
      const visibleCandidate = opts.visibleOnly ? visible.text : stripThinking(fullText)
      opts.onError(errorCode, visibleCandidate || undefined, usage)
    }

    const recordUsage = (nextUsage: TokenUsage) => {
      usage = nextUsage
      opts.onUsageEvidence?.({
        usage: nextUsage,
        reasoningTokens: null,
        accounting: 'unknown',
        totalIncludesReasoning: false,
        protocol: 'acp',
      })
    }

    try {
      const target = this.resolveTarget(model)
      const mcpServers = this.resolveMcpServers()
      client = new AcpClient(target, { spawnImpl: this.deps.spawnImpl })
      await client.initialize({ signal: opts.signal })
      const needsModelSwitch = Boolean(model.modelName.trim()) && model.modelName.trim().toLowerCase() !== 'default'
      const session = await client.newSession({
        signal: opts.signal,
        waitForConfigUpdateMs: needsModelSwitch ? (this.deps.configWaitMs ?? SESSION_CONFIG_WAIT_MS) : 0,
        mcpServers,
      })
      await client.applySessionModel(session, model.modelName, model.reasoningOverride, { signal: opts.signal })

      transport.streaming()
      const promptText = formatAcpPrompt(messages, { ...opts, hasMcpServers: mcpServers.length > 0 })
      const result = await client.prompt(session.sessionId, promptText, {
        signal: opts.signal,
        onActivity: () => transport.recordActivity(),
        onUsage: recordUsage,
        onThoughtChunk: (thought) => {
          if (!thought) return
          if (opts.visibleOnly) {
            reasoning(thought)
            return
          }
          if (!isThinking) {
            isThinking = true
            const openTag = '<think>\n'
            fullText += openTag
            opts.onChunk(openTag)
          }
          fullText += thought
          opts.onChunk(thought)
        },
        onMessageChunk: (text) => {
          if (!text) return
          inBandReasoning.push(text)
          if (opts.visibleOnly) {
            const chunk = visible.push(text)
            if (chunk) {
              transport.output('visibleEvents')
              opts.onChunk(chunk)
            }
            return
          }
          if (isThinking) {
            isThinking = false
            const closeTag = '\n</think>\n\n'
            fullText += closeTag
            opts.onChunk(closeTag)
          }
          transport.output('visibleEvents')
          fullText += text
          opts.onChunk(text)
        },
      })

      if (result.usage) recordUsage(result.usage)

      if (isThinking) {
        const closeTag = '\n</think>\n\n'
        fullText += closeTag
        opts.onChunk(closeTag)
      }

      const finishReason = normalizeAcpStopReason(result.stopReason)
      if (finishReason === 'cancelled' || opts.signal.aborted) {
        transport.interrupted(new Error('LLM_CANCELLED'), true)
        fail('LLM_CANCELLED')
        return
      }

      transport.completed()
      opts.onDone(opts.visibleOnly ? visible.text : stripThinking(fullText), usage, finishReason)
      if (finishReason === 'stop') outcome = 'success'
    } catch (error) {
      transport.interrupted(error, opts.signal.aborted)
      if (opts.signal.aborted) {
        fail('LLM_CANCELLED')
        return
      }
      if (error instanceof AcpClientError) {
        transport.errorCode(error.code)
        fail(error.code)
        return
      }
      const code = (error as { code?: unknown } | null)?.code
      if (code === 'LLM_ACP_COMMAND_NOT_FOUND' || code === 'LLM_ACP_CONFIG_INVALID') {
        transport.errorCode(code)
        fail(code)
        return
      }
      fail('LLM_ACP_PROCESS_FAILED')
    } finally {
      finish?.(opts.signal.aborted ? 'cancelled' : outcome)
      client?.close()
    }
  }
}
