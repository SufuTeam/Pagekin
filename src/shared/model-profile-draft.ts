import { DEFAULT_EMBEDDING_OPTIONS } from './embedding-options'
import { DEFAULT_CONTEXT_WINDOW_TOKENS } from './generation-owner-contract'
import type { ModelProfile } from './ipc-channels'
import {
  ACP_DEFAULT_MODEL_NAME,
  acpConfigIdentity,
  acpDefaultContextWindow,
  canonicalAcpBaseUrl,
  defaultAcpConfigForProvider,
  getAcpPlatformPreset,
  isAcpProtocol,
  type AcpPlatformId,
} from './acp-config'
import { createProviderCatalog, isLocalModelEndpoint, resolveModelProfileBudgetCapabilities, resolveModelProfileCapabilities, resolveModelProfileReasoningMapping } from './provider-presets'

export const DEFAULT_GENERATION_OUTPUT_TOKENS = 65_536

export function modelCapabilitySource(model: ModelProfile, key: keyof NonNullable<ModelProfile['capabilities']>) {
  const source = model.capabilitySources?.[key]
  if (source) return source
  const value = model.capabilities?.[key]
  return typeof value === 'boolean' || typeof value === 'number' && Number.isSafeInteger(value) && value > 0
    ? 'manual' : 'unknown'
}

export type ContextWindowSource = 'manual' | 'learned' | 'endpoint' | 'preset' | 'default'
export interface ResolvedContextWindow { tokens: number, source: ContextWindowSource }

export const MODEL_VALUE_SOURCE_LABELS: Record<ContextWindowSource, readonly [string, string, string]> = {
  manual: ['你填的', 'Set by you', '手入力'],
  learned: ['实测', 'Measured', '実測'],
  endpoint: ['来自服务商', 'From provider', 'プロバイダー提供'],
  preset: ['内置资料', 'Built-in data', '組み込み資料'],
  default: ['默认值', 'Default', 'デフォルト値'],
}

const LOCAL_DEFAULT_CONTEXT_WINDOW_TOKENS = 4_096

export function sameModelIdentity(
  a: Pick<ModelProfile, 'provider' | 'protocol' | 'baseUrl' | 'modelName' | 'acpConfig'>,
  b: Pick<ModelProfile, 'provider' | 'protocol' | 'baseUrl' | 'modelName' | 'acpConfig'>,
): boolean {
  if (a.provider !== b.provider || a.protocol !== b.protocol || a.baseUrl !== b.baseUrl || a.modelName !== b.modelName) {
    return false
  }
  if (isAcpProtocol(a.protocol)) {
    return acpConfigIdentity(a.acpConfig, a.provider) === acpConfigIdentity(b.acpConfig, b.provider)
  }
  return true
}

export function resolveContextWindow(model: ModelProfile): ResolvedContextWindow {
  const value = model.capabilities?.contextWindowTokens
  const stored = typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null
  const preset = resolveModelProfileBudgetCapabilities(model)?.contextWindowTokens ?? null
  const recorded = model.capabilitySources?.contextWindowTokens
  const storedSource = recorded === 'endpoint' || recorded === 'preset' ? recorded : !recorded && stored === preset ? 'preset' as const : 'manual' as const
  if (stored !== null && storedSource === 'manual') return { tokens: stored, source: 'manual' }
  const learned = model.learnedContextWindow
  if (learned && sameModelIdentity(learned, model)) return { tokens: learned.tokens, source: 'learned' }
  if (stored !== null) return { tokens: stored, source: storedSource }
  if (preset !== null) return { tokens: preset, source: 'preset' }
  if (isAcpProtocol(model.protocol)) return { tokens: acpDefaultContextWindow(model.provider), source: 'default' }
  return { tokens: isLocalModelEndpoint(model) ? LOCAL_DEFAULT_CONTEXT_WINDOW_TOKENS : DEFAULT_CONTEXT_WINDOW_TOKENS, source: 'default' }
}

export function contextWindowOutputCap(window: ResolvedContextWindow): number {
  return window.source === 'default' ? Infinity : Math.ceil(window.tokens / 2)
}

export function withLearnedContextWindow(model: ModelProfile, tokens: number): ModelProfile {
  const current = resolveContextWindow(model)
  if (current.source === 'manual' || current.source !== 'default' && tokens >= current.tokens) return model
  const { provider, protocol, baseUrl, modelName, acpConfig } = model
  return {
    ...model,
    learnedContextWindow: {
      tokens,
      provider,
      protocol,
      baseUrl,
      modelName,
      ...(isAcpProtocol(protocol) && acpConfig ? { acpConfig } : {}),
    },
  }
}

export function clearContextWindowOverride(model: ModelProfile, discoveredTokens?: number): ModelProfile {
  const capabilitySources: NonNullable<ModelProfile['capabilitySources']> = {}
  for (const key of ['maxOutputTokens', 'reasoning', 'structuredOutput', 'usage'] as const) capabilitySources[key] = modelCapabilitySource(model, key)
  capabilitySources.contextWindowTokens = 'unknown'
  const cleared = applyModelProfileSelection({ ...model, capabilitySources }, {},
    discoveredTokens === undefined ? {} : { contextWindowTokens: discoveredTokens })
  return { ...cleared, maxTokens: model.maxTokens }
}

export function applyModelProfileSelection(model: ModelProfile,
  selection: Partial<Pick<ModelProfile, 'provider' | 'protocol' | 'baseUrl' | 'modelName' | 'acpConfig'>>,
  declared?: Partial<NonNullable<ModelProfile['capabilities']>>): ModelProfile {
  const next = { ...model, ...selection }
  const sameAcp = !isAcpProtocol(next.protocol) && !isAcpProtocol(model.protocol)
    || (isAcpProtocol(next.protocol) && isAcpProtocol(model.protocol)
      && acpConfigIdentity(next.acpConfig, next.provider) === acpConfigIdentity(model.acpConfig, model.provider))
  const sameIdentity = next.modelName === model.modelName && next.baseUrl === model.baseUrl && next.protocol === model.protocol && sameAcp
  if (!declared && sameIdentity) return next
  const capacity = resolveModelProfileBudgetCapabilities(next)
  const features = resolveModelProfileCapabilities(next)
  const previousCap = model.capabilities?.maxOutputTokens
  const maxTokens = typeof previousCap === 'number' && Number.isSafeInteger(previousCap) && previousCap > 0
    ? Math.min(model.maxTokens, previousCap) : model.maxTokens
  const preset = { ...features, ...(capacity ? { contextWindowTokens: capacity.contextWindowTokens,
    maxOutputTokens: capacity.maxOutputTokens } : {}),
    ...(!features && resolveModelProfileReasoningMapping({ ...next, reasoningMapping: undefined }) ? { reasoning: true } : {}) }
  let capabilities = { contextWindowTokens: null, maxOutputTokens: maxTokens,
    reasoning: false, structuredOutput: false, usage: false } as NonNullable<ModelProfile['capabilities']>
  const capabilitySources: NonNullable<ModelProfile['capabilitySources']> = {}
  for (const key of ['contextWindowTokens', 'maxOutputTokens', 'reasoning', 'structuredOutput', 'usage'] as const) {
    const oldSource = modelCapabilitySource(model, key)
    const retainManual = sameIdentity && oldSource === 'manual' && (model.capabilities?.[key] ?? null) !== null
    const retainEndpoint = sameIdentity && oldSource === 'endpoint' && declared?.[key] === undefined
    const value = retainManual || retainEndpoint ? model.capabilities?.[key] : declared?.[key] ?? preset[key]
    capabilitySources[key] = retainManual ? 'manual' : retainEndpoint || declared?.[key] !== undefined ? 'endpoint'
      : preset[key] !== undefined ? 'preset' : 'unknown'
    if (value !== undefined) capabilities = { ...capabilities, [key]: value }
  }
  return { ...next, maxTokens, capabilitySources,
    reasoningOverride: sameIdentity ? model.reasoningOverride : 'auto',
    ...(!sameIdentity && model.reasoningMapping ? { reasoningMapping: undefined } : {}),
    capabilities: Object.values(capabilitySources).some(source => source !== 'unknown') ? capabilities : undefined }
}

export interface CreateModelProfileDraftOptions {
  id: string
  purposes: ModelProfile['purposes']
}

export function createModelProfileDraft({
  id,
  purposes,
}: CreateModelProfileDraftOptions): ModelProfile {
  const isEmbedding = purposes.includes('embedding')
  const isRerank = purposes.includes('rerank')
  const provider = isEmbedding || isRerank ? 'siliconflow' : 'openai'
  const preset = createProviderCatalog().find((candidate) => candidate.provider === provider)
  if (!preset) throw new Error(`Missing built-in provider preset: ${provider}`)

  const modelName = isEmbedding ? (preset.embeddingModels[0] ?? '') : isRerank ? (preset.rerankModels?.[0] ?? '') : ''
  const capabilities = isEmbedding ? preset.embeddingModelCapabilities?.[modelName] : undefined

  return {
    id,
    name: isEmbedding || isRerank ? `${preset.displayName ?? preset.provider} ${modelName}` : '',
    provider,
    protocol: preset.protocol as ModelProfile['protocol'],
    modelName,
    apiKey: '',
    baseUrl: preset.baseUrl,
    temperature: 0.7,
    maxTokens: isEmbedding || isRerank ? capabilities?.maxOutputTokens ?? 4096 : DEFAULT_GENERATION_OUTPUT_TOKENS,
    capabilities: capabilities ? { ...capabilities } : undefined,
    purposes: [...purposes],
    ...(isEmbedding ? { embeddingOptions: { ...DEFAULT_EMBEDDING_OPTIONS } } : {}),
  }
}

export interface CreateAcpProfileDraftOptions {
  id: string
  provider: AcpPlatformId | 'custom'
}

export function createAcpProfileDraft({
  id,
  provider,
}: CreateAcpProfileDraftOptions): ModelProfile {
  const preset = getAcpPlatformPreset(provider)
  const base: ModelProfile = {
    id,
    name: preset?.displayName ?? '',
    provider,
    protocol: 'acp',
    modelName: ACP_DEFAULT_MODEL_NAME,
    apiKey: '',
    baseUrl: canonicalAcpBaseUrl(provider),
    acpConfig: defaultAcpConfigForProvider(provider),
    temperature: 0.7,
    maxTokens: DEFAULT_GENERATION_OUTPUT_TOKENS,
    purposes: ['generation', 'refinement', 'summary'],
  }
  return applyModelProfileSelection(base, {})
}
