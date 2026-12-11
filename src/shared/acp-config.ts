export const ACP_PLATFORM_IDS = [
  'acp-codex',
  'acp-claude',
  'acp-antigravity',
] as const

export type AcpPlatformId = typeof ACP_PLATFORM_IDS[number]

export interface AcpModelConfig {
  /** 启动 ACP Agent 的可执行命令（例如 codex-acp、claude-agent-acp、agy、npx 或绝对路径）。 */
  command: string
  /** 传给命令的参数列表（例如 Antigravity 为 ['acp']）。 */
  args: string[]
  /** 可选的工作目录；留空时使用隔离的空临时目录，避免编码代理扫描或修改小说项目文件。 */
  cwd?: string
  /** 可选的附加环境变量（覆盖或补充当前进程环境）。 */
  env?: Record<string, string>
}

export interface AcpPlatformPreset {
  provider: AcpPlatformId
  displayName: string
  label: readonly [string, string, string]
  baseUrl: string
  defaultCommand: string
  defaultArgs: readonly string[]
  alternateCommands?: readonly string[]
  fallbackNpxPackage?: string
  defaultContextWindowTokens: number
  apiKeyEnvVar?: string
  setupHint: readonly [string, string, string]
}

export interface AcpPlatformDetection {
  provider: AcpPlatformId
  available: boolean
  resolution: 'direct' | 'alternate' | 'npx' | 'missing'
  resolvedCommand?: string
}

export const ACP_DEFAULT_MODEL_NAME = 'default'
export const ACP_CUSTOM_BASE_URL = 'acp://custom'
export const ACP_CUSTOM_DEFAULT_CONTEXT_WINDOW_TOKENS = 200_000

export const ACP_PLATFORM_PRESETS: Readonly<Record<AcpPlatformId, AcpPlatformPreset>> = {
  'acp-codex': {
    provider: 'acp-codex',
    displayName: 'Codex (ACP)',
    label: ['Codex（ACP）', 'Codex (ACP)', 'Codex (ACP)'],
    baseUrl: 'acp://codex',
    defaultCommand: 'codex-acp',
    defaultArgs: [],
    fallbackNpxPackage: '@agentclientprotocol/codex-acp',
    defaultContextWindowTokens: 200_000,
    apiKeyEnvVar: 'OPENAI_API_KEY',
    setupHint: [
      '通过 ACP 协议连接本机 Codex。优先调用 PATH 中的 codex-acp，未全局安装时自动回退到 npx -y @agentclientprotocol/codex-acp。默认复用本机 Codex 登录态。',
      'Connects to local Codex over ACP. Uses codex-acp from PATH when installed, or falls back to npx -y @agentclientprotocol/codex-acp. Reuses your local Codex login by default.',
      'PATH の codex-acp を使い、未インストールなら npx でアダプターを起動します。既存の Codex ログインを使います。',
    ],
  },
  'acp-claude': {
    provider: 'acp-claude',
    displayName: 'Claude (ACP)',
    label: ['Claude（ACP）', 'Claude (ACP)', 'Claude (ACP)'],
    baseUrl: 'acp://claude',
    defaultCommand: 'claude-agent-acp',
    defaultArgs: [],
    alternateCommands: ['claude-code-acp'],
    fallbackNpxPackage: '@agentclientprotocol/claude-agent-acp',
    defaultContextWindowTokens: 200_000,
    apiKeyEnvVar: 'ANTHROPIC_API_KEY',
    setupHint: [
      '通过 ACP 协议连接本机 Claude Code。优先调用 PATH 中的 claude-agent-acp / claude-code-acp，未全局安装时自动回退到 npx -y @agentclientprotocol/claude-agent-acp。默认复用本机 Claude 登录态。',
      'Connects to local Claude Code over ACP. Uses claude-agent-acp / claude-code-acp from PATH when installed, or falls back to npx -y @agentclientprotocol/claude-agent-acp. Reuses your local Claude login by default.',
      'PATH の claude-agent-acp または claude-code-acp を使います。見つからなければ npx で起動し、既存の Claude ログインを使います。',
    ],
  },
  'acp-antigravity': {
    provider: 'acp-antigravity',
    displayName: 'Antigravity (ACP)',
    label: ['Antigravity（ACP）', 'Antigravity (ACP)', 'Antigravity (ACP)'],
    baseUrl: 'acp://antigravity',
    defaultCommand: 'agy',
    defaultArgs: ['acp'],
    defaultContextWindowTokens: 1_000_000,
    apiKeyEnvVar: 'GEMINI_API_KEY',
    setupHint: [
      '通过原生 ACP 服务（agy acp）连接本机 Google Antigravity CLI。请先安装 Antigravity CLI 并完成登录。',
      'Connects to local Google Antigravity CLI via its built-in ACP server (agy acp). Install the Antigravity CLI and sign in first.',
      'Antigravity CLI にログインしてから、内蔵の agy acp で接続します。',
    ],
  },
}

export function isAcpProtocol(protocol: unknown): protocol is 'acp' {
  return protocol === 'acp'
}

export function isAcpProvider(provider: unknown): provider is AcpPlatformId {
  return typeof provider === 'string' && Object.hasOwn(ACP_PLATFORM_PRESETS, provider)
}

export function getAcpPlatformPreset(provider: unknown): AcpPlatformPreset | undefined {
  return isAcpProvider(provider) ? ACP_PLATFORM_PRESETS[provider] : undefined
}

export function canonicalAcpBaseUrl(provider: unknown): string {
  return getAcpPlatformPreset(provider)?.baseUrl ?? ACP_CUSTOM_BASE_URL
}

export function acpDefaultContextWindow(provider: unknown): number {
  return getAcpPlatformPreset(provider)?.defaultContextWindowTokens ?? ACP_CUSTOM_DEFAULT_CONTEXT_WINDOW_TOKENS
}

export function defaultAcpConfigForProvider(provider: unknown): AcpModelConfig {
  const preset = getAcpPlatformPreset(provider)
  if (!preset) {
    return { command: '', args: [] }
  }
  return {
    command: preset.defaultCommand,
    args: [...preset.defaultArgs],
  }
}

function hasControlChar(value: string): boolean {
  for (const ch of value) {
    const code = ch.codePointAt(0)
    if (code !== undefined && (code <= 0x1f || code === 0x7f)) return true
  }
  return false
}

const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/u

export function isValidAcpConfig(value: unknown): value is AcpModelConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const candidate = value as Partial<AcpModelConfig>
  if (typeof candidate.command !== 'string' || !candidate.command.trim() || hasControlChar(candidate.command)) {
    return false
  }
  if (candidate.args !== undefined) {
    if (!Array.isArray(candidate.args) || candidate.args.some(arg => typeof arg !== 'string' || hasControlChar(arg))) {
      return false
    }
  }
  if (candidate.cwd !== undefined) {
    if (typeof candidate.cwd !== 'string' || hasControlChar(candidate.cwd)) return false
  }
  if (candidate.env !== undefined) {
    if (!candidate.env || typeof candidate.env !== 'object' || Array.isArray(candidate.env)) return false
    for (const [key, entry] of Object.entries(candidate.env)) {
      if (!ENV_KEY_PATTERN.test(key) || typeof entry !== 'string' || entry.includes('\0')) return false
    }
  }
  return true
}

export function normalizeAcpConfig(
  config: Partial<AcpModelConfig> | undefined,
  provider?: unknown,
): AcpModelConfig {
  const fallback = defaultAcpConfigForProvider(provider)
  const command = typeof config?.command === 'string' ? config.command.trim() : fallback.command
  const args = Array.isArray(config?.args)
    ? config.args.filter((item): item is string => typeof item === 'string')
    : [...fallback.args]
  const cwd = typeof config?.cwd === 'string' && config.cwd.trim() ? config.cwd.trim() : undefined
  const envEntries = config?.env && typeof config.env === 'object' && !Array.isArray(config.env)
    ? Object.entries(config.env).filter(([key, value]) => ENV_KEY_PATTERN.test(key) && typeof value === 'string')
    : []
  const env = envEntries.length > 0 ? Object.fromEntries(envEntries) : undefined
  return {
    command,
    args,
    ...(cwd ? { cwd } : {}),
    ...(env ? { env } : {}),
  }
}

export function acpConfigIdentity(
  config: Partial<AcpModelConfig> | undefined,
  provider?: unknown,
): string {
  const normalized = normalizeAcpConfig(config, provider)
  return JSON.stringify({
    command: normalized.command,
    args: normalized.args,
    cwd: normalized.cwd ?? '',
  })
}

/** 将命令行参数字符串解析为参数数组，支持单引号、双引号及反斜杠转义引号。 */
export function parseAcpArgsText(input: string): string[] {
  const args: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  let hasToken = false

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]!
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < input.length && (input[i + 1] === '"' || input[i + 1] === '\\')) {
        current += input[i + 1]!
        i += 1
        continue
      }
      if (ch === quote) {
        quote = null
      } else {
        current += ch
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      hasToken = true
      continue
    }
    if (/\s/u.test(ch)) {
      if (hasToken) {
        args.push(current)
        current = ''
        hasToken = false
      }
      continue
    }
    current += ch
    hasToken = true
  }
  if (hasToken) args.push(current)
  return args
}

export function formatAcpArgsText(args: readonly string[] | undefined): string {
  if (!args || args.length === 0) return ''
  return args.map(arg => {
    if (arg === '') return '""'
    if (!/[\s"']/u.test(arg)) return arg
    return `"${arg.replace(/\\/gu, '\\\\').replace(/"/gu, '\\"')}"`
  }).join(' ')
}

/** 将每行 KEY=VALUE 形式的文本解析为环境变量映射；忽略空行和 # 注释行。 */
export function parseAcpEnvText(input: string): Record<string, string> | undefined {
  const env: Record<string, string> = {}
  for (const rawLine of input.split(/\r?\n/u)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const key = line.slice(0, eq).trim()
    if (!ENV_KEY_PATTERN.test(key)) continue
    env[key] = line.slice(eq + 1)
  }
  return Object.keys(env).length > 0 ? env : undefined
}

export function formatAcpEnvText(env: Record<string, string> | undefined): string {
  if (!env) return ''
  return Object.entries(env).map(([key, value]) => `${key}=${value}`).join('\n')
}
