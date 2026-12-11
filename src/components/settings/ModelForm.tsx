import { useCallback, useState, useEffect, useEffectEvent, useId, useLayoutEffect, useRef, type ReactNode } from 'react'
import { Save, Settings2, Zap, Eye, EyeOff, ChevronDown, RotateCcw } from 'lucide-react'
import { useLLMStore } from '../../stores/llm-store'
import type { DiscoveredModel, ModelDiscoveryErrorCode, ModelProfile } from '../../shared/ipc-channels'
import { LOW_VRAM_EMBEDDING_OPTIONS, normalizeEmbeddingOptions } from '../../shared/embedding-options'
import type { ModelCapabilities, ProviderPreset } from '../../shared/provider-presets'
import { hasRequiredApiKey, isLocalModelEndpoint, parseHttpEndpoint, resolveModelProfileBudgetCapabilities } from '../../shared/provider-presets'
import {
  ACP_DEFAULT_MODEL_NAME,
  canonicalAcpBaseUrl,
  defaultAcpConfigForProvider,
  formatAcpArgsText,
  formatAcpEnvText,
  getAcpPlatformPreset,
  isAcpProtocol,
  isAcpProvider,
  normalizeAcpConfig,
  parseAcpArgsText,
  parseAcpEnvText,
  type AcpModelConfig,
} from '../../shared/acp-config'
import { applyModelProfileSelection, clearContextWindowOverride, DEFAULT_GENERATION_OUTPUT_TOKENS, MODEL_VALUE_SOURCE_LABELS, modelCapabilitySource, resolveContextWindow, sameModelIdentity } from '../../shared/model-profile-draft'
import { newestModelSuggestions } from '../../shared/model-suggestion-order'
import { Button } from '../ui/Button'
import { Input } from '../ui/Input'
import { Label } from '../ui/Label'
import { NativeSelect } from '../ui/NativeSelect'
import { cn } from '../../lib/utils'
import { currentInterfaceLocale, useLocaleStore } from '../../stores/locale-store'
import { failureText, resultFailure } from '../../i18n/app-errors'
import type { Failure } from '../../shared/failure'
import { ModelThinkingSetting, ModelReasoningDetails, ModelCapabilitySources, ProjectCreativeStrategySettings } from './ReasoningPolicySettings'
import { ContextWindowSlider, TemperatureSlider } from './ModelParameterSliders'
import { openModelProviderResource } from './model-provider-resource'
import { ModelNameField } from './ModelNameField'
import { SETTINGS_FIELD } from './settings-field'

const AUTO_DISCOVERY_DELAY_MS = 500

const DISCOVERY_NOTICES: Record<ModelDiscoveryErrorCode, readonly [string, string, string]> = {
  auth: ['鉴权失败：请检查 API Key。手工模型 ID 仍可使用。', 'Authentication failed. Check the API key. Manual model IDs remain available.', '認証に失敗しました。API Key を確認するか、モデル ID を手入力してください。'],
  unsupported: ['该端点不支持标准模型列表接口。请继续手工填写模型 ID。', 'This endpoint does not support the standard model-list API. Continue with a manual model ID.', 'このエンドポイントは標準のモデル一覧 API に対応していません。モデル ID を手入力してください。'],
  network: ['网络请求失败，请检查端点或网络后重试。手工模型 ID 仍可使用。', 'The network request failed. Check the endpoint or network and retry. Manual model IDs remain available.', 'ネットワークに接続できませんでした。エンドポイントとネットワークを確認して再試行するか、モデル ID を手入力してください。'],
  proxy: ['连不上「网络代理」里设置的代理。请检查「主机地址」和「端口」，打开代理软件，或关掉「启用代理」。手工模型 ID 仍可使用。', 'Could not reach the proxy set in Network proxy. Check the Host and Port, start your proxy app, or turn off Use a proxy. Manual model IDs remain available.', '「ネットワークプロキシ」で指定したプロキシに接続できませんが、モデル ID は手入力できます。「ホストアドレス」と「ポート」を確認し、プロキシアプリを起動するか「プロキシを有効にする」をオフにしてください。'],
  invalid_response: ['端点返回了无法识别的模型列表。请继续手工填写模型 ID。', 'The endpoint returned an invalid model list. Continue with a manual model ID.', 'エンドポイントが返したモデル一覧を読み取れませんでした。モデル ID を手入力してください。'],
  no_models: ['端点没有返回任何模型。请继续手工填写模型 ID。', 'The endpoint returned no models. Continue with a manual model ID.', 'エンドポイントからモデルが返されませんでした。モデル ID を手入力してください。'],
  no_suitable_models: ['端点返回的模型都不适合当前用途。请继续手工填写模型 ID。', 'None of the endpoint models fit this purpose. Continue with a manual model ID.', 'エンドポイントにこの用途に適したモデルがありません。モデル ID を手入力してください。'],
  acp_command_not_found: ['未找到 ACP 启动命令，请检查命令路径或确认本机已安装对应 CLI / npx。', 'ACP command not found. Check the command path or verify the CLI / npx is installed locally.', 'ACP の起動コマンドが見つかりません。コマンドのパスまたは CLI と npx を確認してください。'],
}

type ModelDiscoveryState =
  | { status: 'idle' }
  | { status: 'loading', previous: DiscoveredModel[] }
  | { status: 'loaded', models: DiscoveredModel[] }
  | { status: 'failed', errorCode: ModelDiscoveryErrorCode }

const PROVIDER_OPTIONS: ReadonlyArray<{ provider: ModelProfile['provider'], label: readonly [string, string, string] }> = [
  { provider: 'openai', label: ['OpenAI', 'OpenAI', 'OpenAI'] },
  { provider: 'novelai', label: ['NovelAI', 'NovelAI', 'NovelAI'] },
  { provider: 'deepseek', label: ['DeepSeek', 'DeepSeek', 'DeepSeek'] },
  { provider: 'gemini', label: ['Google Gemini', 'Google Gemini', 'Google Gemini'] },
  { provider: 'xai', label: ['xAI(Grok)', 'xAI(Grok)', 'xAI(Grok)'] },
  { provider: 'siliconflow', label: ['SiliconFlow', 'SiliconFlow', 'SiliconFlow'] },
  { provider: 'ollama', label: ['Ollama（本地）', 'Ollama (local)', 'Ollama（ローカル）'] },
  { provider: 'bigmodel', label: ['BigModel（智谱）', 'BigModel (Zhipu)', 'BigModel（智譜）'] },
  { provider: 'bigmodel-anthropic', label: ['BigModel（智谱 Anthropic）', 'BigModel (Zhipu Anthropic)', 'BigModel（智譜 Anthropic）'] },
  { provider: 'acp-codex', label: ['Codex（ACP）', 'Codex (ACP)', 'Codex (ACP)'] },
  { provider: 'acp-claude', label: ['Claude（ACP）', 'Claude (ACP)', 'Claude (ACP)'] },
  { provider: 'acp-antigravity', label: ['Antigravity（ACP）', 'Antigravity (ACP)', 'Antigravity (ACP)'] },
  { provider: 'custom', label: ['自定义', 'Custom', 'カスタム'] },
]

type ModelUsage = 'generation' | 'embedding' | 'rerank'

const modelUsage = (model: ModelProfile): ModelUsage =>
  model.purposes.includes('rerank') ? 'rerank' : model.purposes.includes('embedding') ? 'embedding' : 'generation'

const readsLocalWindow = (model: ModelProfile) => model.protocol === 'openai' && isLocalModelEndpoint(model)

function windowLookupIdentity(model: ModelProfile): string | null {
  if (isAcpProtocol(model.protocol) || !model.modelName.trim() || modelUsage(model) !== 'generation') return null
  return JSON.stringify([model.id, model.provider, model.protocol, model.baseUrl, model.apiKey, model.modelName])
}

interface WindowLookup {
  identity: string | null
  modelName: string
  active: boolean
  fetchesList: boolean
  delayMs: number
}

type WindowRead = number | 'unavailable' | 'pending'

function windowLookupFor(model: ModelProfile, fetchesList: boolean, delayMs: number): WindowLookup {
  const identity = windowLookupIdentity(model)
  return { identity, modelName: model.modelName, active: identity !== null, fetchesList, delayMs }
}

function settleWindow(local: boolean, read: WindowRead, listed: number | null, listMissesModel: boolean): WindowRead {
  if (!local) return listed ?? (listMissesModel ? 'unavailable' : 'pending')
  return read === 'unavailable' ? listed ?? read : read
}

function shownModels(state: ModelDiscoveryState): DiscoveredModel[] {
  if (state.status === 'loaded') return state.models
  if (state.status === 'loading') return state.previous
  return []
}

export function ModelForm({
  model, onChange, onSave, onCancel, saving, presets, mode, acpSetup,
}: {
  model: ModelProfile
  onChange: (m: ModelProfile) => void
  onSave: () => void
  onCancel: () => void
  saving: boolean
  purposeOptions: ModelProfile['purposes']
  presets: ProviderPreset[]
  /** 表单模式：api 仅展示 HTTP API 服务商与协议；acp 仅展示 ACP 平台与自定义 ACP。 */
  mode?: 'api' | 'acp'
  acpSetup?: { title: string; content: ReactNode }
}) {
  const text = useLocaleStore(s => s.text)
  const [showKey, setShowKey] = useState(false)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const saveHintId = useId()
  const isAcp = isAcpProtocol(model.protocol)
  const acpPreset = getAcpPlatformPreset(model.provider)
  const defaultAcpConfig = defaultAcpConfigForProvider(model.provider)
  const acpCommandValue = model.acpConfig?.command ?? defaultAcpConfig.command
  const acpCwdValue = model.acpConfig?.cwd ?? ''
  const acpConfig = normalizeAcpConfig(model.acpConfig, model.provider)
  const [acpArgsDraft, setAcpArgsDraft] = useState(() => formatAcpArgsText(acpConfig.args))
  const [acpEnvDraft, setAcpEnvDraft] = useState(() => formatAcpEnvText(acpConfig.env))

  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<{ success: boolean, failure?: Failure } | null>(null)
  const testFailure = testResult && !testResult.success ? failureText(currentInterfaceLocale(), resultFailure(testResult)) : ''
  const testConnection = useLLMStore(s => s.testConnection)
  const discoverModels = useLLMStore(s => s.discoverModels)
  const discoverLocalContextWindow = useLLMStore(s => s.discoverLocalContextWindow)
  const [discovery, setDiscovery] = useState<ModelDiscoveryState>({ status: 'idle' })
  const [lastListedModels, setLastListedModels] = useState<DiscoveredModel[]>([])
  const discoveryRevision = useRef(0)
  const recordListedModels = useCallback((revision: number, models: DiscoveredModel[]) => {
    if (discoveryRevision.current === revision) setLastListedModels(models)
  }, [])
  const currentDiscoveryConfig = useRef({
    id: model.id,
    provider: model.provider,
    protocol: model.protocol,
    baseUrl: model.baseUrl,
    apiKey: model.apiKey,
    acpConfig: model.acpConfig,
  })

  useLayoutEffect(() => {
    currentDiscoveryConfig.current = {
      id: model.id,
      provider: model.provider,
      protocol: model.protocol,
      baseUrl: model.baseUrl,
      apiKey: model.apiKey,
      acpConfig: model.acpConfig,
    }
  }, [model.acpConfig, model.apiKey, model.baseUrl, model.id, model.protocol, model.provider])

  const latestModel = useRef<ModelProfile | null>(model)
  useLayoutEffect(() => {
    latestModel.current = model
    return () => { latestModel.current = null }
  })

  const autoDiscoveryTimer = useRef<number | undefined>(undefined)
  useEffect(() => () => {
    discoveryRevision.current += 1
    window.clearTimeout(autoDiscoveryTimer.current)
  }, [])

  const canDiscover = (config: Pick<ModelProfile, 'provider' | 'protocol' | 'baseUrl' | 'apiKey' | 'acpConfig'>) => {
    if (isAcpProtocol(config.protocol)) {
      return Boolean(normalizeAcpConfig(config.acpConfig, config.provider).command.trim())
    }
    return parseHttpEndpoint(config.baseUrl) !== null && hasRequiredApiKey(config)
  }

  /** 端点配置一改，旧列表作废；HTTP 端点停止输入后自动再取一次，ACP 仅在手动刷新或展开列表时拉取。 */
  const invalidateDiscovery = () => {
    discoveryRevision.current += 1
    setDiscovery({ status: 'idle' })
    setLastListedModels([])
    window.clearTimeout(autoDiscoveryTimer.current)
    autoDiscoveryTimer.current = window.setTimeout(() => {
      const current = currentDiscoveryConfig.current
      if (!isAcpProtocol(current.protocol) && canDiscover(current)) void handleDiscoverModels()
    }, AUTO_DISCOVERY_DELAY_MS)
  }

  const usage = modelUsage(model)
  const isGeneration = usage === 'generation'
  const embeddingOptions = normalizeEmbeddingOptions(model.embeddingOptions)
  const presetMap = new Map(presets.map((p) => [p.provider, p]))
  const preset = presetMap.get(model.provider)
  const providerOptions = mode === 'acp'
    ? PROVIDER_OPTIONS
      .filter(({ provider }) => isAcpProvider(provider) || provider === 'custom')
      .map(option => option.provider === 'custom'
        ? { ...option, label: ['自定义（ACP）', 'Custom (ACP)', 'カスタム（ACP）'] as const }
        : option)
    : PROVIDER_OPTIONS.filter(({ provider }) => {
      if (mode === 'api' && isAcpProvider(provider)) return false
      return usage === 'rerank'
        ? provider === 'custom' || Boolean(presetMap.get(provider)?.rerankModels?.length)
        : usage === 'generation' || (provider !== 'bigmodel-anthropic' && !isAcpProvider(provider))
    })

  const setRetrievalModelName = (modelName: string) => {
    if (modelName === model.modelName) return
    const capabilities = preset?.embeddingModelCapabilities?.[modelName]
    onChange(capabilities
      ? { ...model, modelName, maxTokens: capabilities.maxOutputTokens, capabilities: { ...capabilities }, capabilitySources: undefined }
      : { ...model, modelName, capabilities: undefined, capabilitySources: undefined })
  }

  const up = <K extends keyof ModelProfile>(key: K, val: ModelProfile[K]) => {
    setTestResult(null)
    if (key === 'provider' || key === 'protocol' || key === 'baseUrl' || key === 'apiKey' || key === 'acpConfig') {
      invalidateDiscovery()
    }
    if (!isGeneration && key === 'modelName') {
      setRetrievalModelName(val as string)
      return
    }
    if (key === 'protocol') {
      const nextProtocol = val as ModelProfile['protocol']
      if (isAcpProtocol(nextProtocol)) {
        const nextAcp = normalizeAcpConfig(model.acpConfig, model.provider)
        setAcpArgsDraft(formatAcpArgsText(nextAcp.args))
        setAcpEnvDraft(formatAcpEnvText(nextAcp.env))
        onChange(applyModelProfileSelection(model, {
          protocol: 'acp',
          baseUrl: model.baseUrl.startsWith('acp://') ? model.baseUrl : canonicalAcpBaseUrl(model.provider),
          acpConfig: nextAcp,
          modelName: model.modelName.trim() ? model.modelName : ACP_DEFAULT_MODEL_NAME,
        }))
        return
      }
      if (isAcpProtocol(model.protocol)) {
        const nextBaseUrl = model.baseUrl.startsWith('acp://') ? (preset?.protocol === nextProtocol ? preset.baseUrl : '') : model.baseUrl
        onChange(applyModelProfileSelection(model, {
          protocol: nextProtocol,
          baseUrl: nextBaseUrl,
          acpConfig: undefined,
          modelName: model.modelName === ACP_DEFAULT_MODEL_NAME ? '' : model.modelName,
        }))
        return
      }
    }
    onChange(isGeneration && ['modelName', 'baseUrl', 'protocol', 'provider', 'acpConfig'].includes(key)
      ? applyModelProfileSelection(model, { [key]: val }) : { ...model, [key]: val })
  }

  const updateAcpConfig = (patch: Partial<AcpModelConfig>) => {
    const base: AcpModelConfig = {
      command: acpCommandValue,
      args: model.acpConfig?.args ?? defaultAcpConfig.args,
      ...(model.acpConfig?.cwd !== undefined ? { cwd: model.acpConfig.cwd } : {}),
      ...(model.acpConfig?.env ? { env: model.acpConfig.env } : {}),
    }
    const nextConfig: AcpModelConfig = { ...base, ...patch }
    if (nextConfig.cwd === '') delete nextConfig.cwd
    if (!nextConfig.env || Object.keys(nextConfig.env).length === 0) delete nextConfig.env
    up('acpConfig', nextConfig)
  }

  const currentCapabilities: ModelCapabilities = {
    contextWindowTokens: model.capabilities?.contextWindowTokens ?? null,
    maxOutputTokens: model.capabilities?.maxOutputTokens ?? model.maxTokens,
    reasoning: model.capabilities?.reasoning ?? false,
    structuredOutput: model.capabilities?.structuredOutput ?? false,
    usage: model.capabilities?.usage ?? false,
  }
  const providerBudget = resolveModelProfileBudgetCapabilities(model)
  const providerOutputLimit = providerBudget?.maxOutputTokens
  const outputLimits = [model.maxTokens, currentCapabilities.maxOutputTokens, providerOutputLimit]
    .filter((value): value is number => Number.isSafeInteger(value) && Number(value) > 0)
  const effectiveOutputLimit = outputLimits.length ? Math.min(...outputLimits) : null

  const updateCapabilities = (next: Partial<ModelCapabilities>) => {
    const capabilities = { ...currentCapabilities, ...next }
    const capabilitySources: NonNullable<ModelProfile['capabilitySources']> = {}
    for (const key of Object.keys(currentCapabilities) as Array<keyof ModelCapabilities>) {
      capabilitySources[key] = key in next ? 'manual' : modelCapabilitySource(model, key)
    }
    onChange({ ...model, capabilities, capabilitySources })
  }

  const resetAdvancedSettings = () => {
    const defaultMaxOutputTokens = Math.min(providerOutputLimit ?? DEFAULT_GENERATION_OUTPUT_TOKENS, DEFAULT_GENERATION_OUTPUT_TOKENS)
    const capabilitySources: NonNullable<ModelProfile['capabilitySources']> = {}
    for (const key of Object.keys(currentCapabilities) as Array<keyof ModelCapabilities>) {
      capabilitySources[key] = modelCapabilitySource(model, key)
    }
    onChange({
      ...model,
      temperature: 0.7,
      maxTokens: defaultMaxOutputTokens,
      capabilities: { ...currentCapabilities, maxOutputTokens: providerOutputLimit ?? DEFAULT_GENERATION_OUTPUT_TOKENS },
      capabilitySources: { ...capabilitySources, maxOutputTokens: providerOutputLimit === undefined ? 'unknown' : 'preset' },
      reasoningOverride: 'auto',
      reasoningMapping: undefined,
    })
  }

  const handleProviderChange = (provider: ModelProfile['provider']) => {
    const p = presetMap.get(provider)
    setTestResult(null)
    invalidateDiscovery()
    const nextProtocol = (mode === 'acp' ? 'acp' : (p?.protocol ?? 'openai')) as ModelProfile['protocol']
    const nextAcp = isAcpProtocol(nextProtocol) ? defaultAcpConfigForProvider(provider) : undefined
    if (nextAcp) {
      setAcpArgsDraft(formatAcpArgsText(nextAcp.args))
      setAcpEnvDraft(formatAcpEnvText(nextAcp.env))
    } else {
      setAcpArgsDraft('')
      setAcpEnvDraft('')
    }
    const selection = {
      provider,
      protocol: nextProtocol,
      baseUrl: isAcpProtocol(nextProtocol) ? canonicalAcpBaseUrl(provider) : (p?.baseUrl ?? ''),
      apiKey: '',
      acpConfig: nextAcp,
      modelName: isAcpProtocol(nextProtocol)
        ? ACP_DEFAULT_MODEL_NAME
        : usage === 'rerank' ? p?.rerankModels?.[0] ?? '' : '',
    }
    onChange(isGeneration ? applyModelProfileSelection(model, selection) : { ...model, ...selection, capabilities: undefined, capabilitySources: undefined })
  }

  const readContextWindow = useEffectEvent(async (target: ModelProfile, fetchesList: boolean): Promise<WindowRead | DiscoveredModel[]> => {
    if (readsLocalWindow(target)) return await discoverLocalContextWindow(target).catch(() => null) ?? 'unavailable'
    if (!fetchesList || discovery.status === 'loading' || discovery.status === 'loaded' || !canDiscover(target)) return 'pending'
    const { provider, protocol, baseUrl, apiKey, purposes } = target
    const result = await discoverModels({ provider, protocol, baseUrl, apiKey, purposes })
    return result.success ? result.models : 'pending'
  })

  const applySettledWindow = useEffectEvent((tokens: WindowRead) => {
    const current = latestModel.current
    if (!current || tokens === 'pending') return
    const next = tokens !== 'unavailable'
      ? { ...applyModelProfileSelection(current, {}, { contextWindowTokens: tokens }), maxTokens: current.maxTokens }
      : modelCapabilitySource(current, 'contextWindowTokens') === 'endpoint' ? clearContextWindowOverride(current) : current
    if (next.capabilities?.contextWindowTokens === current.capabilities?.contextWindowTokens
      && modelCapabilitySource(next, 'contextWindowTokens') === modelCapabilitySource(current, 'contextWindowTokens')) return
    onChange(next)
  })

  const windowIdentity = windowLookupIdentity(model)
  const [windowLookup, setWindowLookup] = useState<WindowLookup>({ ...windowLookupFor(model, false, AUTO_DISCOVERY_DELAY_MS), active: false })
  const [windowRead, setWindowRead] = useState<{ lookup: WindowLookup, tokens: WindowRead } | null>(null)
  if (windowLookup.identity !== windowIdentity) setWindowLookup(windowLookupFor(model, windowLookup.modelName !== model.modelName, AUTO_DISCOVERY_DELAY_MS))
  const requestWindowLookup = (target: ModelProfile) => setWindowLookup(windowLookupFor(target, true, 0))

  useEffect(() => {
    const target = latestModel.current
    if (!windowLookup.active || !target) return
    let superseded = false
    const timer = window.setTimeout(() => {
      const revision = discoveryRevision.current
      void readContextWindow(target, windowLookup.fetchesList).catch((): WindowRead => 'pending').then(read => {
        if (superseded) return
        if (Array.isArray(read)) recordListedModels(revision, read)
        else setWindowRead({ lookup: windowLookup, tokens: read })
      })
    }, windowLookup.delayMs)
    return () => {
      superseded = true
      window.clearTimeout(timer)
    }
  }, [windowLookup, recordListedModels])

  const listedModel = lastListedModels.find(candidate => candidate.value === model.modelName)
  const listedWindow = listedModel?.capabilities?.contextWindowTokens ?? null
  const settledWindow = windowLookup.active
    ? settleWindow(readsLocalWindow(model), windowRead?.lookup === windowLookup ? windowRead.tokens : 'pending', listedWindow, lastListedModels.length > 0 && !listedModel)
    : 'pending'
  useEffect(() => { applySettledWindow(settledWindow) }, [windowLookup, settledWindow])

  const handleModelSelect = ({ value, capabilities }: DiscoveredModel) => {
    if (!isGeneration) {
      setRetrievalModelName(value)
      return
    }
    const selected = applyModelProfileSelection(model, { modelName: value }, capabilities)
    onChange(selected)
    if (readsLocalWindow(selected)) requestWindowLookup(selected)
  }

  const resetContextWindow = () => {
    const declared = readsLocalWindow(model) ? undefined : listedWindow ?? undefined
    onChange(clearContextWindowOverride(model, declared))
    if (declared === undefined) requestWindowLookup(model)
  }

  const handleTest = async () => {
    setTesting(true)
    setTestResult(null)
    const result = await testConnection(model)
    setTestResult(result)
    setTesting(false)
    if (result.success) {
      setTimeout(() => setTestResult(current => current === result ? null : current), 5000)
    }
  }

  const handleDiscoverModels = async () => {
    window.clearTimeout(autoDiscoveryTimer.current)
    const requestRevision = discoveryRevision.current + 1
    discoveryRevision.current = requestRevision
    const requestConfig = { ...currentDiscoveryConfig.current }
    const isCurrentRequest = () => {
      const current = currentDiscoveryConfig.current
      return discoveryRevision.current === requestRevision
        && current.id === requestConfig.id
        && current.provider === requestConfig.provider
        && current.protocol === requestConfig.protocol
        && current.baseUrl === requestConfig.baseUrl
        && current.apiKey === requestConfig.apiKey
        && JSON.stringify(current.acpConfig ?? null) === JSON.stringify(requestConfig.acpConfig ?? null)
    }
    setDiscovery(current => ({ status: 'loading', previous: shownModels(current) }))
    try {
      const result = await discoverModels({
        provider: requestConfig.provider,
        protocol: requestConfig.protocol,
        baseUrl: requestConfig.baseUrl,
        apiKey: requestConfig.apiKey,
        ...(requestConfig.acpConfig ? { acpConfig: requestConfig.acpConfig } : {}),
        purposes: model.purposes,
      })
      if (!isCurrentRequest()) return
      if (result.success) {
        recordListedModels(requestRevision, result.models)
        const models = isGeneration && !isAcp ? newestModelSuggestions(result.models) : result.models
        setDiscovery({ status: 'loaded', models })
      } else {
        setDiscovery({ status: 'failed', errorCode: result.reason })
      }
    } catch {
      if (isCurrentRequest()) setDiscovery({ status: 'failed', errorCode: 'network' })
    }
  }

  const handleModelListOpen = () => {
    if (discovery.status === 'idle' && canDiscover(model)) void handleDiscoverModels()
  }

  const modelNameStatus = (): { tone: 'muted' | 'error', text: string } | null => {
    if (discovery.status === 'loading') {
      return {
        tone: 'muted',
        text: isAcp
          ? text('正在连接本机 ACP 代理获取模型列表…', 'Connecting to the local ACP agent to fetch models…', 'ローカル ACP エージェントからモデル一覧を取得中…')
          : text('正在获取端点模型列表…', 'Fetching the endpoint model list…', 'エンドポイントからモデル一覧を取得中…'),
      }
    }
    if (discovery.status === 'failed') return { tone: 'error', text: text(...DISCOVERY_NOTICES[discovery.errorCode]) }
    if (discovery.status === 'loaded') {
      return { tone: 'muted', text: text(`已从端点获取 ${discovery.models.length} 个模型。`, `Fetched ${discovery.models.length} models from the endpoint.`, `エンドポイントから${discovery.models.length}件のモデルを取得しました。`) }
    }
    if (isAcp) {
      return canDiscover(model)
        ? { tone: 'muted', text: text('点击右侧按钮可从本机 ACP 代理获取模型列表，或保持 default 使用代理默认模型。', 'Click refresh to fetch models from the local ACP agent, or keep default to use the agent default.', '右のボタンで ACP のモデル一覧を取得できます。default ではエージェントの既定モデルを使います。') }
        : { tone: 'muted', text: text('填写 ACP 启动命令后可获取模型列表。', 'Enter the ACP command to fetch available models.', 'ACP の起動コマンドを入力するとモデル一覧を取得できます。') }
    }
    if (canDiscover(model)) return null
    return isLocalModelEndpoint(model)
      ? { tone: 'muted', text: text('填写 base_url 后获取模型列表。', 'Enter the base_url to fetch the model list.', 'base_url を入力するとモデル一覧を取得できます。') }
      : { tone: 'muted', text: text('填写 base_url 和 API Key 后获取模型列表。', 'Enter the base_url and API key to fetch the model list.', 'base_url と API Key を入力するとモデル一覧を取得できます。') }
  }

  const contextWindow = isGeneration ? resolveContextWindow(model) : null
  const learned = model.learnedContextWindow
  const detectedWindow = learned && sameModelIdentity(learned, model) ? learned.tokens
    : typeof settledWindow === 'number' ? settledWindow : listedWindow
  const keyMissing = !hasRequiredApiKey(model)
  const missingForSave = (isAcp
    ? [
        !acpConfig.command.trim() && text('ACP 启动命令', 'ACP command', 'ACP 起動コマンド'),
        !model.modelName.trim() && text('模型名称', 'model name', 'モデル名'),
      ]
    : [
        !model.baseUrl.trim() && 'base_url',
        keyMissing && 'API Key',
        !model.modelName.trim() && text('模型名称', 'model name', 'モデル名'),
      ]
  ).filter((field): field is string => Boolean(field))

  const fields = (
    <>
      {/* 显示名称 */}
      <div>
        <Label>{text('显示名称', 'Display name', '表示名')}</Label>
        <Input className={SETTINGS_FIELD}
          value={model.name}
          onChange={(e) => up('name', e.target.value)}
          placeholder={isAcp
            ? text('如：Codex 写作代理 / Claude 主力 / Antigravity', 'e.g. Codex writer / Claude primary / Antigravity', '例：執筆用 Codex / メインの Claude / Antigravity')
            : text('如：DeepSeek 主力 / GPT-4o 备用', 'e.g. DeepSeek primary / GPT-4o backup', '例：DeepSeek メイン / GPT-4o 予備')}
        />
      </div>

      {/* 服务商 + 协议 */}
      <div className={usage === 'rerank' || mode === 'acp' ? undefined : 'grid grid-cols-2 gap-3'}>
        <div>
          <Label>{mode === 'acp' ? text('ACP 平台', 'ACP platform', 'ACP プラットフォーム') : text('服务商', 'Provider', 'プロバイダー')}</Label>
          <NativeSelect className={SETTINGS_FIELD}
            value={model.provider}
            onChange={(e) => handleProviderChange(e.target.value as ModelProfile['provider'])}
          >
            {providerOptions.map(({ provider, label }) => <option key={provider} value={provider}>{text(...label)}</option>)}
          </NativeSelect>
        </div>
        {usage !== 'rerank' && mode !== 'acp' && (
          <div>
            <Label>{text('调用协议', 'Protocol', '通信プロトコル')}</Label>
            <NativeSelect className={SETTINGS_FIELD}
              value={model.protocol}
              onChange={(e) => up('protocol', e.target.value as ModelProfile['protocol'])}
            >
              <option value="openai">OpenAI</option>
              <option value="gemini">Gemini</option>
              {isGeneration && <option value="anthropic">Anthropic</option>}
              {isGeneration && mode !== 'api' && <option value="acp">ACP</option>}
            </NativeSelect>
          </div>
        )}
      </div>

      {isAcp ? (
        <div className="space-y-3" data-acp-settings>
          {!acpSetup && (
            <div className="rounded-lg p-3" style={{ border: '1px solid var(--color-border)', backgroundColor: 'var(--color-hover)' }}>
              <p className="text-xs" style={{ color: 'var(--color-text-secondary)' }}>
                {acpPreset
                  ? text(...acpPreset.setupHint)
                  : text(
                    '通过本地子进程标准输入输出（stdio）JSON-RPC 2.0 连接任意兼容 Agent Client Protocol 的代理。',
                    'Connects to any local Agent Client Protocol agent over stdio JSON-RPC 2.0.', '標準入出力の JSON-RPC 2.0 を介して、Agent Client Protocol に対応するローカルエージェントに接続します。',
                  )}
              </p>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>{text('ACP 启动命令', 'ACP command', 'ACP 起動コマンド')}</Label>
              <Input
                aria-label={text('ACP 启动命令', 'ACP command', 'ACP 起動コマンド')}
                value={acpCommandValue}
                onChange={(e) => updateAcpConfig({ command: e.target.value })}
                placeholder={acpPreset?.defaultCommand ?? 'npx'}
                spellCheck={false}
              />
            </div>
            <div>
              <Label>{text('ACP 命令参数', 'ACP arguments', 'ACP コマンド引数')}</Label>
              <Input
                aria-label={text('ACP 命令参数', 'ACP arguments', 'ACP コマンド引数')}
                value={acpArgsDraft}
                onChange={(e) => {
                  const raw = e.target.value
                  setAcpArgsDraft(raw)
                  updateAcpConfig({ args: parseAcpArgsText(raw) })
                }}
                placeholder={acpPreset?.defaultArgs.length ? formatAcpArgsText(acpPreset.defaultArgs) : text('可选，空格分隔', 'Optional, space-separated', '任意、スペースで区切る')}
                spellCheck={false}
              />
            </div>
          </div>
        </div>
      ) : (
        <>
          {/* Base URL */}
          <div>
            <Label>{text('base_url', 'base_url', 'base_url')}</Label>
            <Input
              value={model.baseUrl}
              onChange={(e) => up('baseUrl', e.target.value)}
              placeholder="https://api.openai.com"
            />
            {model.provider !== 'custom' && (
              <p className="text-xs mt-1" style={{ color: 'var(--color-text-muted)' }}>
                {text(`已自动填入 ${model.provider} 官方地址，如使用中转地址可手动修改`, `The official ${model.provider} URL was filled automatically. Edit it when using a gateway.`, `${model.provider} の公式アドレスを自動入力しました。中継先を使う場合は変更できます。`)}
              </p>
            )}
          </div>

          {/* API Key */}
          <div>
            <Label>{text('API Key', 'API Key', 'API Key')}</Label>
            <div className="relative">
              <Input
                type={showKey ? 'text' : 'password'}
                value={model.apiKey}
                onChange={(e) => up('apiKey', e.target.value)}
                placeholder={isLocalModelEndpoint(model) ? text('本地部署可留空', 'Optional for local deployment', 'ローカル環境では省略可') : 'sk-...'}
                className="pr-9"
              />
              <button
                type="button"
                onClick={() => setShowKey(!showKey)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)] hover:text-[var(--color-text)] transition-colors"
              >
                {showKey ? <EyeOff size={14} /> : <Eye size={14} />}
              </button>
            </div>
          </div>
        </>
      )}

      <ModelNameField
        value={model.modelName}
        placeholder={isAcp
          ? text('默认填 default，或点右侧刷新获取 ACP 模型列表', 'Use default, or refresh to list ACP models', 'default を使用するか、右の更新ボタンで ACP のモデル一覧を取得')
          : text('从列表选择，或直接输入模型名称', 'Pick from the list or type a model name', '一覧から選択するか、モデル名を入力')}
        candidates={shownModels(discovery)}
        newestFirst={isGeneration && !isAcp}
        refreshing={discovery.status === 'loading'}
        status={modelNameStatus()}
        onInput={(value) => up('modelName', value)}
        onSelect={handleModelSelect}
        onOpen={handleModelListOpen}
        onRefresh={() => { if (canDiscover(model)) void handleDiscoverModels() }}
      />

      {isGeneration && !isAcp && <ModelThinkingSetting model={model} onModelChange={onChange} />}

      {usage === 'embedding' && model.provider === 'siliconflow' && model.modelName === 'BAAI/bge-m3' && (
        <div className="rounded-lg p-3 space-y-2" style={{ border: '1px solid var(--rule)', backgroundColor: 'var(--sunken)' }}>
          <p className="text-xs" style={{ color: 'var(--ink-2)' }}>
            {text('BAAI/bge-m3 目前在 SiliconFlow 免费，实名认证后可用，有固定速率限制。', 'BAAI/bge-m3 is currently free on SiliconFlow. Verification is required; fixed rate limits still apply.', 'SiliconFlow の BAAI/bge-m3 は現在無料です。本人確認後に利用でき、固定のレート制限があります。')}
          </p>
          <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
            <button type="button" onClick={() => void openModelProviderResource('siliconflow-invite', text)} className="text-[var(--accent)] hover:underline">
              {text('邀请注册链接', 'Invitation registration link', '招待リンクから登録')}
            </button>
            <button type="button" onClick={() => void openModelProviderResource('siliconflow-console', text)} className="text-[var(--accent)] hover:underline">
              {text('官方控制台', 'Official console', '公式コンソール')}
            </button>
            <button type="button" onClick={() => void openModelProviderResource('siliconflow-docs', text)} className="text-[var(--accent)] hover:underline">
              {text('官方文档', 'Official documentation', '公式ドキュメント')}
            </button>
          </div>
        </div>
      )}

      {contextWindow && !isAcp ? (
        <ContextWindowSlider key={windowIdentity} context={contextWindow} detectedLimit={detectedWindow} presetLimit={providerBudget?.contextWindowTokens}
          onChange={tokens => updateCapabilities({ contextWindowTokens: tokens })} onReset={resetContextWindow} />
      ) : usage !== 'rerank' && (
        <div>
          <div className="flex items-baseline justify-between gap-3">
            <Label>{text('上下文窗口', 'Context Window', 'コンテキストウィンドウ')}</Label>
            {contextWindow && (
              <span className="text-xs text-[var(--ink-3)]" data-context-window-source={contextWindow.source}>
                {text(...MODEL_VALUE_SOURCE_LABELS[contextWindow.source])}
              </span>
            )}
          </div>
          <Input className={SETTINGS_FIELD}
            aria-label={text('上下文窗口', 'Context Window', 'コンテキストウィンドウ')}
            type="number"
            min={0}
            value={contextWindow?.source === 'learned' ? contextWindow.tokens : model.capabilities?.contextWindowTokens ?? ''}
            placeholder={contextWindow ? String(contextWindow.tokens) : text('可选', 'Optional', '任意')}
            onChange={event => {
              const value = event.currentTarget.valueAsNumber
              const tokens = Number.isSafeInteger(value) && value > 0 ? value : null
              if (isGeneration && tokens === null) resetContextWindow()
              else updateCapabilities({ contextWindowTokens: tokens })
            }}
          />
        </div>
      )}

      {isGeneration && (
        <ProjectCreativeStrategySettings />
      )}
      {isGeneration && <ModelCapabilitySources model={model} />}

      {isGeneration && (
        <div className="rounded-lg border border-[var(--rule)]" data-model-advanced-settings>
          <button
            type="button"
            aria-label={text('高级设置', 'Advanced settings', '詳細設定')}
            aria-expanded={advancedOpen}
            onClick={() => setAdvancedOpen(open => !open)}
            className="flex w-full items-center gap-2 p-3 text-left"
          >
            <Settings2 size={14} style={{ color: 'var(--accent)' }} />
            <span className="flex-1">
              <span className="block text-xs font-medium text-[var(--ink)]">
                {text('高级设置', 'Advanced settings', '詳細設定')}
              </span>
              <span className="mt-0.5 block text-[0.7rem] text-[var(--ink-3)]">
                {text('仅作用于当前模型；未调整时使用产品与服务商默认行为。', 'Applies only to this model. Unchanged values use product and provider defaults.', 'このモデルにのみ適用します。変更しない項目にはアプリとプロバイダーのデフォルト設定を使います。')}
              </span>
            </span>
            <ChevronDown size={14} className={cn(advancedOpen && 'rotate-180')} />
          </button>

          {advancedOpen && (
            <div className="space-y-4 border-t border-[var(--rule)] p-3">
              <div className="flex items-center justify-between gap-3">
                <p className="text-[0.7rem] text-[var(--color-text-muted)]">
                  {text('恢复默认值也会将当前模型的思考强度设回自动。', 'Restoring defaults also resets thinking effort to automatic for this model.',
                    '既定値に戻すと、このモデルの思考の強さも自動に戻ります。')}
                </p>
                <Button type="button" size="sm" variant="secondary" onClick={resetAdvancedSettings}>
                  <RotateCcw size={12} />
                  {text('恢复默认值', 'Restore defaults', 'デフォルト値に戻す')}
                </Button>
              </div>
              <TemperatureSlider model={model} onChange={value => up('temperature', value)} />
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label>{text('最大输出 Tokens', 'Max output tokens', '最大出力 token 数')}</Label>
                  <Input className={SETTINGS_FIELD}
                    aria-label={text('最大输出 Tokens', 'Max output tokens', '最大出力 token 数')}
                    type="number"
                    min={0}
                    value={model.maxTokens}
                    onChange={(e) => up('maxTokens', e.target.value === '' ? 0 : parseInt(e.target.value) || 0)}
                  />
                  <p className="mt-1 text-[0.7rem] text-[var(--ink-3)]">
                    {text('作者设置的单次输出限制；实际请求仍受模型容量与任务预算约束。', 'Your per-response limit; model capacity and task budgets still apply.', '1回の応答の出力上限です。実際の出力はモデルの容量とタスクの予算にも制限されます。')}
                  </p>
                </div>
                <div>
                  <Label>{text('模型输出容量', 'Model output capacity', 'モデルの出力容量')}</Label>
                  <Input className={SETTINGS_FIELD} aria-label={text('模型输出容量', 'Model output capacity', 'モデルの出力容量')} type="number" min={1}
                    value={currentCapabilities.maxOutputTokens}
                    onChange={event => updateCapabilities({ maxOutputTokens: Number(event.target.value) })} />
                </div>
              </div>
              <p className="text-xs text-[var(--ink-2)]" data-effective-output-limit={effectiveOutputLimit}>
                {effectiveOutputLimit === null
                  ? text('还没有有效输出额度。请填写最大输出 Tokens 后再生成。',
                    'No effective output allowance yet. Fill in Max output tokens before generating.',
                    '出力上限が未設定です。「最大出力 token 数」を入力してから生成してください。')
                  : text(`当前有效输出额度为 ${effectiveOutputLimit.toLocaleString()}，取你的设置、模型输出容量和已知服务商上限中最小的。新开始的生成每次请求最多发这么多；旧版本开始的运行可能按 32,768 封顶。`,
                    `Effective output allowance: ${effectiveOutputLimit.toLocaleString()}. It is the lowest of your setting, the model output capacity, and a known provider limit. New generations send at most this much per request; runs started by an older version may be capped at 32,768.`,
                    `現在の出力上限は${effectiveOutputLimit.toLocaleString()}で、設定値、モデルの出力容量、既知のプロバイダー上限の最小値です。新しい生成ではリクエストごとにこの上限を使い、旧バージョンで開始した生成では上限が32,768の場合があります。`)}
              </p>
              {isAcp && <ModelThinkingSetting model={model} onModelChange={onChange} />}
              <ModelReasoningDetails model={model} onModelChange={onChange} />
              {isAcp && (
                <div className="space-y-3 border-t border-[var(--color-border)] pt-3" data-acp-advanced-settings>
                  <div>
                    <Label>{text('ACP 工作目录（可选）', 'ACP working directory (optional)', 'ACP 作業フォルダー（任意）')}</Label>
                    <Input
                      aria-label={text('ACP 工作目录（可选）', 'ACP working directory (optional)', 'ACP 作業フォルダー（任意）')}
                      value={acpCwdValue}
                      onChange={(e) => updateAcpConfig({ cwd: e.target.value })}
                      placeholder={text('留空则使用隔离临时目录（推荐）', 'Leave blank for an isolated temp folder (recommended)', '空欄で独立した一時フォルダーを使用（推奨）')}
                      spellCheck={false}
                    />
                  </div>
                  <div>
                    <Label>{text('ACP 环境变量（可选）', 'ACP environment variables (optional)', 'ACP 環境変数（任意）')}</Label>
                    <textarea
                      aria-label={text('ACP 环境变量（可选）', 'ACP environment variables (optional)', 'ACP 環境変数（任意）')}
                      className="w-full rounded-md border border-[var(--color-border)] bg-[var(--color-bg)] px-2.5 py-1.5 font-mono text-xs text-[var(--color-text)]"
                      rows={3}
                      value={acpEnvDraft}
                      onChange={(e) => {
                        const raw = e.target.value
                        setAcpEnvDraft(raw)
                        updateAcpConfig({ env: parseAcpEnvText(raw) })
                      }}
                      placeholder={text('每行一项，格式为 KEY=VALUE（留空则继承本机环境）', 'One KEY=VALUE entry per line (inherits local environment when blank)', '1 行に KEY=VALUE を 1 件。空欄の場合は端末の環境を引き継ぎます')}
                      spellCheck={false}
                    />
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {usage === 'embedding' && (
        <div className="space-y-3 rounded-lg p-3" style={{ border: '1px solid var(--rule)', backgroundColor: 'var(--sunken)' }}>
          <div className="flex items-start justify-between gap-3">
            <div>
              <Label className="mb-0">{text('向量化高级参数', 'Embedding advanced settings', 'ベクトル化の詳細設定')}</Label>
              <p className="text-xs mt-1" style={{ color: 'var(--ink-3)' }}>
                {text('按当前向量模型保存。降低批量数可减少本地显存占用；不会影响生成模型。', 'Saved with this embedding model. Lower batches reduce local VRAM use and do not affect generation models.', 'このベクトルモデルに保存します。バッチサイズを下げると、生成モデルに影響を与えずにローカルのGPUメモリ使用量を減らせます。')}
              </p>
            </div>
            <Button type="button" size="sm" variant="secondary" onClick={() => up('embeddingOptions', LOW_VRAM_EMBEDDING_OPTIONS)}>
              {text('应用低显存推荐', 'Use low-VRAM preset', '低GPUメモリ向けの推奨値を適用')}
            </Button>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <div>
              <Label>{text('分块字符数', 'Chunk characters', 'チャンクの文字数')}</Label>
              <Input className={SETTINGS_FIELD} type="number" min={100} max={4000} value={embeddingOptions.chunkSize}
                onChange={(e) => up('embeddingOptions', normalizeEmbeddingOptions({ ...embeddingOptions, chunkSize: Number(e.target.value) }))} />
            </div>
            <div>
              <Label>{text('重叠字符数', 'Overlap characters', '重複する文字数')}</Label>
              <Input className={SETTINGS_FIELD} type="number" min={0} max={embeddingOptions.chunkSize - 1} value={embeddingOptions.chunkOverlap}
                onChange={(e) => up('embeddingOptions', normalizeEmbeddingOptions({ ...embeddingOptions, chunkOverlap: Number(e.target.value) }))} />
            </div>
            <div>
              <Label>{text('请求批量', 'Request batch', 'リクエストのバッチサイズ')}</Label>
              <Input className={SETTINGS_FIELD} type="number" min={1} max={50} value={embeddingOptions.batchSize}
                onChange={(e) => up('embeddingOptions', normalizeEmbeddingOptions({ ...embeddingOptions, batchSize: Number(e.target.value) }))} />
            </div>
          </div>
        </div>
      )}

    </>
  )

  return (
    <div
      className={cn('rounded-xl p-5 space-y-4', acpSetup && 'stage-acp-connection')}
      style={{ border: acpSetup ? '1px solid var(--color-border)' : '1.5px solid var(--color-accent)', backgroundColor: 'var(--color-panel)' }}
    >
      <h3 className="text-sm font-semibold" style={{ color: 'var(--color-text)' }}>
        {acpSetup?.title ?? (model.name
          ? text(`编辑：${model.name}`, `Edit: ${model.name}`, `編集：${model.name}`)
          : isAcp
            ? text('新建 ACP 代理', 'New ACP agent', 'ACP エージェントを新規作成')
            : text('新建模型配置', 'New model configuration', 'モデル設定を新規作成'))}
      </h3>
      {acpSetup?.content}
      {acpSetup ? (
        <details className="stage-acp-options">
          <summary>{text('手动配置', 'Manual configuration', '手動設定')}</summary>
          <div className="space-y-4">{fields}</div>
        </details>
      ) : fields}

      {missingForSave.length > 0 && (
        <p id={saveHintId} className="text-xs" style={{ color: 'var(--ink-3)' }}>
          {text(`保存前还需填写：${missingForSave.join('、')}。`, `Fill in before saving: ${missingForSave.join(', ')}.`, `保存するには${missingForSave.join('、')}を入力してください。`)}
        </p>
      )}
      <div className="flex items-center gap-2 pt-1">
        <Button
          variant="secondary"
          size="sm"
          onClick={handleTest}
          disabled={testing || missingForSave.length > 0}
        >
          <Zap size={13} />
          {testing ? text('测试中...', 'Testing...', 'テスト中…') : text('测试连接', 'Test connection', '接続をテスト')}
        </Button>
        <Button
          variant="primary"
          size="sm"
          className="flex-1"
          onClick={onSave}
          disabled={saving || missingForSave.length > 0}
          aria-describedby={missingForSave.length > 0 ? saveHintId : undefined}
        >
          <Save size={13} />
          {saving ? text('保存中...', 'Saving...', '保存中…') : text('保存配置', 'Save configuration', '設定を保存')}
        </Button>
        <Button variant="text" size="sm" onClick={onCancel}>{text('取消', 'Cancel', 'キャンセル')}</Button>
      </div>
      {testResult && (
        <div role={testResult.success ? 'status' : 'alert'}
          className={`text-xs p-2 rounded ${testResult.success ? 'bg-green-500/10 text-[var(--color-success-text)] border border-green-500/20' : 'bg-red-500/10 text-[var(--color-error-text)] border border-red-500/20'} break-all`}>
          {testResult.success
            ? text('连接成功', 'Connection succeeded', '接続に成功しました。')
            : text(`连接失败：${testFailure}`, `Connection failed: ${testFailure}`, `接続できませんでした：${testFailure}`)}
        </div>
      )}
    </div>
  )
}
