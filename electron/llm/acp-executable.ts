import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  ACP_PLATFORM_IDS,
  ACP_PLATFORM_PRESETS,
  getAcpPlatformPreset,
  isValidAcpConfig,
  normalizeAcpConfig,
  type AcpModelConfig,
  type AcpPlatformDetection,
} from '../../src/shared/acp-config'

export type AcpEnvMap = Record<string, string | undefined>

export interface AcpSpawnTarget {
  /** 实际交给 child_process.spawn 的可执行文件（Windows .cmd/.bat 时为 cmd.exe）。 */
  command: string
  /** 实际交给 child_process.spawn 的参数列表。 */
  args: string[]
  /** 逻辑上解析出的命令路径或名称（用于日志诊断，不含凭据）。 */
  resolvedCommand: string
  /** 是否经由 Windows cmd.exe 包装执行 .cmd/.bat。 */
  windowsVerbatimArguments: boolean
  /** 执行工作目录（隔离的空临时目录或用户显式指定的目录）。 */
  cwd: string
  /** 合并后的环境变量。 */
  env: AcpEnvMap
}

export interface ResolveAcpSpawnOptions {
  provider: string
  acpConfig?: Partial<AcpModelConfig>
  apiKey?: string
  platform?: NodeJS.Platform
  env?: AcpEnvMap
  existsSync?: (filePath: string) => boolean
  mkdirSync?: (dirPath: string, options: { recursive: boolean }) => void
  homeDir?: string
  tempDir?: string
}

const WINDOWS_CMD_EXT = /\.(?:cmd|bat)$/iu

function isPathLike(command: string): boolean {
  return command.includes('/') || command.includes('\\')
}

function wellKnownBinDirs(platform: NodeJS.Platform, env: AcpEnvMap, homeDir: string): string[] {
  const dirs: string[] = []
  if (platform === 'win32') {
    if (env.APPDATA) {
      dirs.push(path.win32.join(env.APPDATA, 'npm'))
      dirs.push(path.win32.join(env.APPDATA, 'Antigravity', 'bin'))
    }
    if (env.LOCALAPPDATA) {
      dirs.push(path.win32.join(env.LOCALAPPDATA, 'agy', 'bin'))
      dirs.push(path.win32.join(env.LOCALAPPDATA, 'pnpm'))
      dirs.push(path.win32.join(env.LOCALAPPDATA, 'Programs', 'antigravity', 'bin'))
    }
    if (homeDir) {
      dirs.push(path.win32.join(homeDir, '.gemini', 'antigravity', 'bin'))
      dirs.push(path.win32.join(homeDir, '.local', 'bin'))
    }
    if (env.ProgramFiles) {
      dirs.push(path.win32.join(env.ProgramFiles, 'nodejs'))
    }
  } else {
    if (homeDir) {
      dirs.push(path.posix.join(homeDir, '.gemini', 'antigravity', 'bin'))
      dirs.push(path.posix.join(homeDir, '.local', 'bin'))
      dirs.push(path.posix.join(homeDir, '.npm-global', 'bin'))
      dirs.push(path.posix.join(homeDir, '.pnpm'))
    }
    dirs.push('/opt/homebrew/bin', '/usr/local/bin', '/usr/bin')
  }
  return dirs
}

function searchPathEntries(platform: NodeJS.Platform, env: AcpEnvMap, homeDir: string): string[] {
  const delimiter = platform === 'win32' ? ';' : ':'
  const rawPath = env.PATH ?? env.Path ?? ''
  const fromEnv = rawPath.split(delimiter).map(item => item.trim()).filter(Boolean)
  const extra = wellKnownBinDirs(platform, env, homeDir)
  const seen = new Set<string>()
  const result: string[] = []
  for (const dir of [...fromEnv, ...extra]) {
    const key = platform === 'win32' ? dir.toLowerCase() : dir
    if (seen.has(key)) continue
    seen.add(key)
    result.push(dir)
  }
  return result
}

function candidateNames(command: string, platform: NodeJS.Platform, env: AcpEnvMap): string[] {
  if (platform !== 'win32') return [command]
  const ext = path.win32.extname(command)
  if (ext) return [command]
  const rawPathExt = env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD'
  const exts = rawPathExt.split(';').map(item => item.trim().toLowerCase()).filter(Boolean)
  // 优先匹配 .exe/.cmd/.bat，避免在 Windows 上命中无扩展名的 POSIX 包装脚本。
  const preferred = ['.exe', '.cmd', '.bat', ...exts]
  const unique = Array.from(new Set(preferred))
  return [...unique.map(suffix => `${command}${suffix}`), command]
}

export function findExecutable(
  command: string,
  platform: NodeJS.Platform,
  env: AcpEnvMap,
  homeDir: string,
  existsSync: (filePath: string) => boolean,
): string | null {
  const trimmed = command.trim()
  if (!trimmed) return null
  const pathApi = platform === 'win32' ? path.win32 : path.posix

  if (isPathLike(trimmed)) {
    for (const candidate of candidateNames(trimmed, platform, env)) {
      if (existsSync(candidate)) return candidate
    }
    return null
  }

  const dirs = searchPathEntries(platform, env, homeDir)
  const names = candidateNames(trimmed, platform, env)
  for (const dir of dirs) {
    for (const name of names) {
      const fullPath = pathApi.join(dir, name)
      if (existsSync(fullPath)) return fullPath
    }
  }
  return null
}

/** Windows cmd.exe /d /s /c 的安全参数转义，防止空格和常见元字符拆断参数。 */
export function quoteWindowsCmdArg(value: string): string {
  if (!value) return '""'
  if (!/[\s"&|<>^()%!]/u.test(value)) return value
  const escaped = value
    .replace(/(\\*)"/gu, '$1$1\\"')
    .replace(/(\\+)$/u, '$1$1')
  return `"${escaped}"`
}

export function buildWindowsCmdInvocation(executable: string, args: readonly string[]): {
  command: string
  args: string[]
  windowsVerbatimArguments: true
} {
  const commandLine = [executable, ...args].map(quoteWindowsCmdArg).join(' ')
  return {
    command: process.env.ComSpec || 'cmd.exe',
    args: ['/d', '/s', '/c', `"${commandLine}"`],
    windowsVerbatimArguments: true,
  }
}

export function resolveAcpSpawnTarget(options: ResolveAcpSpawnOptions): AcpSpawnTarget {
  const platform = options.platform ?? process.platform
  const baseEnv = options.env ?? process.env
  const existsSync = options.existsSync ?? fs.existsSync
  const mkdirSync = options.mkdirSync ?? ((dir, opts) => fs.mkdirSync(dir, opts))
  const homeDir = options.homeDir ?? os.homedir()
  const tempDir = options.tempDir ?? os.tmpdir()

  const normalized = normalizeAcpConfig(options.acpConfig, options.provider)
  if (!isValidAcpConfig(normalized)) {
    throw Object.assign(new Error('LLM_ACP_CONFIG_INVALID'), { code: 'LLM_ACP_CONFIG_INVALID' })
  }

  const preset = getAcpPlatformPreset(options.provider)
  const pathApi = platform === 'win32' ? path.win32 : path.posix

  // 合并环境变量并补充常用 CLI 目录到 PATH，避免 macOS/Windows GUI 启动时找不到命令行工具。
  const delimiter = platform === 'win32' ? ';' : ':'
  const mergedPath = searchPathEntries(platform, baseEnv, homeDir).join(delimiter)
  const env: AcpEnvMap = {
    ...baseEnv,
    PATH: mergedPath,
    ...(platform === 'win32' && 'Path' in baseEnv ? { Path: mergedPath } : {}),
  }
  if (normalized.env) {
    Object.assign(env, normalized.env)
  }
  const trimmedApiKey = options.apiKey?.trim()
  if (trimmedApiKey && preset?.apiKeyEnvVar && !env[preset.apiKeyEnvVar]) {
    env[preset.apiKeyEnvVar] = trimmedApiKey
  }

  let resolvedCommand = findExecutable(normalized.command, platform, env, homeDir, existsSync)
  let effectiveArgs = [...normalized.args]

  // 若用户保持平台默认命令且本机未全局安装独立二进制，按平台回退到备用命令或 npx 适配器。
  if (!resolvedCommand && preset && normalized.command === preset.defaultCommand && !isPathLike(normalized.command)) {
    for (const alternate of preset.alternateCommands ?? []) {
      const foundAlternate = findExecutable(alternate, platform, env, homeDir, existsSync)
      if (foundAlternate) {
        resolvedCommand = foundAlternate
        break
      }
    }
    if (!resolvedCommand && preset.fallbackNpxPackage) {
      const foundNpx = findExecutable('npx', platform, env, homeDir, existsSync)
      if (foundNpx) {
        resolvedCommand = foundNpx
        effectiveArgs = ['-y', preset.fallbackNpxPackage, ...normalized.args]
      }
    }
  }

  if (!resolvedCommand) {
    throw Object.assign(new Error('LLM_ACP_COMMAND_NOT_FOUND'), {
      code: 'LLM_ACP_COMMAND_NOT_FOUND',
      command: normalized.command,
    })
  }

  // 默认工作目录使用独立空临时目录，防止编码代理扫描或修改小说项目目录。
  const defaultCwd = pathApi.join(tempDir, 'pagekin-acp-workspace')
  let cwd = normalized.cwd ?? defaultCwd
  if (!normalized.cwd) {
    try {
      mkdirSync(defaultCwd, { recursive: true })
    } catch {
      cwd = tempDir
    }
  } else if (!existsSync(cwd)) {
    throw Object.assign(new Error('LLM_ACP_CONFIG_INVALID'), { code: 'LLM_ACP_CONFIG_INVALID' })
  }

  if (platform === 'win32' && WINDOWS_CMD_EXT.test(resolvedCommand)) {
    const wrapped = buildWindowsCmdInvocation(resolvedCommand, effectiveArgs)
    return {
      command: wrapped.command,
      args: wrapped.args,
      resolvedCommand,
      windowsVerbatimArguments: true,
      cwd,
      env,
    }
  }

  return {
    command: resolvedCommand,
    args: effectiveArgs,
    resolvedCommand,
    windowsVerbatimArguments: false,
    cwd,
    env,
  }
}

export interface DetectAcpPlatformsOptions {
  platform?: NodeJS.Platform
  env?: AcpEnvMap
  homeDir?: string
  existsSync?: (filePath: string) => boolean
}

/** 快速检查本机是否已安装各内置 ACP 平台对应的 CLI 或 npx 回退环境（纯文件系统探测，不拉起子进程）。 */
export function detectAcpPlatforms(options: DetectAcpPlatformsOptions = {}): AcpPlatformDetection[] {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const homeDir = options.homeDir ?? os.homedir()
  const existsSync = options.existsSync ?? fs.existsSync
  const foundNpx = findExecutable('npx', platform, env, homeDir, existsSync)

  return ACP_PLATFORM_IDS.map((provider) => {
    const preset = ACP_PLATFORM_PRESETS[provider]
    const direct = findExecutable(preset.defaultCommand, platform, env, homeDir, existsSync)
    if (direct) {
      return { provider, available: true, resolution: 'direct', resolvedCommand: direct }
    }
    for (const alternate of preset.alternateCommands ?? []) {
      const foundAlternate = findExecutable(alternate, platform, env, homeDir, existsSync)
      if (foundAlternate) {
        return { provider, available: true, resolution: 'alternate', resolvedCommand: foundAlternate }
      }
    }
    if (preset.fallbackNpxPackage && foundNpx) {
      return {
        provider,
        available: true,
        resolution: 'npx',
        resolvedCommand: `${foundNpx} -y ${preset.fallbackNpxPackage}`,
      }
    }
    return { provider, available: false, resolution: 'missing' }
  })
}
