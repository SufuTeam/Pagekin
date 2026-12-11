import { describe, expect, it } from 'vitest'

import {
  ACP_PLATFORM_IDS,
  ACP_PLATFORM_PRESETS,
  acpDefaultContextWindow,
  canonicalAcpBaseUrl,
  defaultAcpConfigForProvider,
  formatAcpArgsText,
  formatAcpEnvText,
  isAcpProtocol,
  isAcpProvider,
  isValidAcpConfig,
  parseAcpArgsText,
  parseAcpEnvText,
} from '../acp-config'
import { createProviderCatalog, hasRequiredApiKey } from '../provider-presets'
import { applyModelProfileSelection, createAcpProfileDraft, createModelProfileDraft, resolveContextWindow, sameModelIdentity } from '../model-profile-draft'
import type { ModelProfile } from '../ipc-channels'

describe('ACP platform presets and config helpers', () => {
  it('defines built-in ACP presets for Codex, Claude, and Antigravity', () => {
    expect(ACP_PLATFORM_IDS).toEqual(['acp-codex', 'acp-claude', 'acp-antigravity'])
    const catalog = createProviderCatalog()
    for (const id of ACP_PLATFORM_IDS) {
      const preset = catalog.find(item => item.provider === id)
      expect(preset).toMatchObject({
        provider: id,
        protocol: 'acp',
        baseUrl: ACP_PLATFORM_PRESETS[id].baseUrl,
        embeddingModels: [],
      })
      expect(isAcpProvider(id)).toBe(true)
    }
    expect(defaultAcpConfigForProvider('acp-codex')).toEqual({ command: 'codex-acp', args: [] })
    expect(defaultAcpConfigForProvider('acp-claude')).toEqual({ command: 'claude-agent-acp', args: [] })
    expect(defaultAcpConfigForProvider('acp-antigravity')).toEqual({ command: 'agy', args: ['acp'] })
    expect(canonicalAcpBaseUrl('custom')).toBe('acp://custom')
    expect(isAcpProtocol('acp')).toBe(true)
    expect(isAcpProtocol('openai')).toBe(false)
  })

  it('parses and formats ACP arguments including quoted values', () => {
    const args = parseAcpArgsText('acp --flag "hello world" \'single quoted\' --path=C:\\dir')
    expect(args).toEqual(['acp', '--flag', 'hello world', 'single quoted', '--path=C:\\dir'])
    expect(formatAcpArgsText(args)).toBe('acp --flag "hello world" "single quoted" --path=C:\\dir')
    expect(parseAcpArgsText('   ')).toEqual([])
    expect(formatAcpArgsText([])).toBe('')
  })

  it('parses and formats KEY=VALUE environment blocks while ignoring comments and invalid keys', () => {
    const parsed = parseAcpEnvText([
      '# comment line',
      'OPENAI_API_KEY=sk-test=123',
      'CUSTOM_FLAG=true',
      '123INVALID=ignored',
      'NO_EQUALS',
      '',
    ].join('\n'))
    expect(parsed).toEqual({
      OPENAI_API_KEY: 'sk-test=123',
      CUSTOM_FLAG: 'true',
    })
    expect(formatAcpEnvText(parsed)).toBe('OPENAI_API_KEY=sk-test=123\nCUSTOM_FLAG=true')
    expect(parseAcpEnvText('# only comment\n')).toBeUndefined()
  })

  it('validates ACP configs and rejects empty commands or control characters', () => {
    expect(isValidAcpConfig({ command: 'agy', args: ['acp'] })).toBe(true)
    expect(isValidAcpConfig({ command: 'codex-acp', args: [], cwd: '/tmp/work', env: { FOO: 'bar' } })).toBe(true)
    expect(isValidAcpConfig({ command: '   ', args: [] })).toBe(false)
    expect(isValidAcpConfig({ command: 'agy\nrm', args: [] })).toBe(false)
    expect(isValidAcpConfig({ command: 'agy', args: ['acp\0bad'] })).toBe(false)
    expect(isValidAcpConfig({ command: 'agy', args: [], env: { 'BAD-KEY': '1' } })).toBe(false)
  })

  it('does not require an HTTP API key for ACP profiles and resolves platform default context windows', () => {
    const draft = createModelProfileDraft({ id: 'acp-1', purposes: ['generation'] })
    const antigravity: ModelProfile = {
      ...draft,
      provider: 'acp-antigravity',
      protocol: 'acp',
      baseUrl: 'acp://antigravity',
      apiKey: '',
      modelName: 'default',
      acpConfig: defaultAcpConfigForProvider('acp-antigravity'),
    }
    expect(hasRequiredApiKey(antigravity)).toBe(true)
    expect(resolveContextWindow(antigravity)).toEqual({
      tokens: acpDefaultContextWindow('acp-antigravity'),
      source: 'default',
    })
    expect(resolveContextWindow({ ...antigravity, provider: 'acp-codex', baseUrl: 'acp://codex' })).toEqual({
      tokens: 200_000,
      source: 'default',
    })
  })

  it('tracks ACP command and argument changes in model identity', () => {
    const base: ModelProfile = {
      ...createModelProfileDraft({ id: 'acp-2', purposes: ['generation'] }),
      provider: 'acp-claude',
      protocol: 'acp',
      baseUrl: 'acp://claude',
      modelName: 'default',
      acpConfig: { command: 'claude-agent-acp', args: [] },
    }
    const modified: ModelProfile = {
      ...base,
      acpConfig: { command: 'npx', args: ['-y', '@agentclientprotocol/claude-agent-acp'] },
    }
    expect(sameModelIdentity(base, { ...base })).toBe(true)
    expect(sameModelIdentity(base, modified)).toBe(false)

    const withManualWindow: ModelProfile = {
      ...base,
      capabilities: { contextWindowTokens: 128_000, maxOutputTokens: 8192, reasoning: false, structuredOutput: false, usage: false },
      capabilitySources: { contextWindowTokens: 'manual' },
    }
    const afterCmdChange = applyModelProfileSelection(withManualWindow, { acpConfig: modified.acpConfig })
    expect(afterCmdChange.capabilities).toBeUndefined()
  })

  it('builds ready-to-edit ACP profile drafts for built-in platforms and custom ACP', () => {
    const agyDraft = createAcpProfileDraft({ id: 'draft-agy', provider: 'acp-antigravity' })
    expect(agyDraft).toMatchObject({
      id: 'draft-agy',
      name: 'Antigravity (ACP)',
      provider: 'acp-antigravity',
      protocol: 'acp',
      modelName: 'default',
      baseUrl: 'acp://antigravity',
      acpConfig: { command: 'agy', args: ['acp'] },
      purposes: ['generation', 'refinement', 'summary'],
    })

    const customDraft = createAcpProfileDraft({ id: 'draft-custom', provider: 'custom' })
    expect(customDraft).toMatchObject({
      id: 'draft-custom',
      name: '',
      provider: 'custom',
      protocol: 'acp',
      modelName: 'default',
      baseUrl: 'acp://custom',
      acpConfig: { command: '', args: [] },
    })
  })
})
