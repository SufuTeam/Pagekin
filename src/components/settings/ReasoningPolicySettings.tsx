import { useId, useState } from 'react'

import type { ModelProfile } from '../../shared/ipc-channels'
import { projectSessionContextFromProject } from '../../shared/project-session-context'
import { resolveReasoningPolicy } from '../../shared/reasoning-policy'
import { MODEL_VALUE_SOURCE_LABELS, modelCapabilitySource } from '../../shared/model-profile-draft'
import { resolveModelProfileReasoningMapping } from '../../shared/provider-presets'
import { REASONING_EFFORTS, isReasoningMapping, reasoningAdapterFitsProtocol } from '../../shared/reasoning-types'
import type { LocalizedText } from '../../i18n/core'
import type {
  CreativeStrategy,
  ReasoningEffort,
  ReasoningOverride,
  ReasoningResolutionStatus,
} from '../../shared/reasoning-types'
import { useLocaleStore } from '../../stores/locale-store'
import { useProjectStore } from '../../stores/project-store'
import ProjectSettingsLock from './ProjectSettingsLock'
import { Label } from '../ui/Label'
import { NativeSelect } from '../ui/NativeSelect'
import { SETTINGS_AREA, SETTINGS_FIELD } from './settings-field'
import { cn } from '../../lib/utils'

export function ModelCapabilitySources({ model }: { model: ModelProfile }) {
  const text = useLocaleStore(state => state.text)
  const sourceWord = (key: 'maxOutputTokens' | 'reasoning' | 'structuredOutput' | 'usage') => {
    const source = modelCapabilitySource(model, key)
    return text(...MODEL_VALUE_SOURCE_LABELS[source === 'unknown' ? 'default' : source])
  }
  return <div className="text-xs text-[var(--ink-3)]" data-capability-sources>
    {([
      ['maxOutputTokens', text('模型输出容量', 'Model output capacity', 'モデルの出力容量')],
      ['reasoning', text('推理能力', 'Reasoning capability', '推論能力')], ['structuredOutput', text('结构化输出', 'Structured output', '構造化出力')],
      ['usage', text('用量报告', 'Usage reporting', '使用量レポート')],
    ] as const).map(([key, label]) => <span className="mr-3" key={key}>{label}{text('：', ': ', '：')}{sourceWord(key)}</span>)}
  </div>
}

export function ProjectCreativeStrategySettings() {
  const text = useLocaleStore(state => state.text)
  const currentProject = useProjectStore(state => state.currentProject)
  const updateNovelConfig = useProjectStore(state => state.updateNovelConfig)
  const saveProject = useProjectStore(state => state.saveProject)
  const [projectSaveState, setProjectSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const creativeStrategy = currentProject?.novelConfig.creativeStrategy ?? 'auto'
  const updateCreativeStrategy = async (value: CreativeStrategy) => {
    const session = projectSessionContextFromProject(currentProject)
    if (!session) return
    setProjectSaveState('saving')
    updateNovelConfig({ creativeStrategy: value }, session)
    const saved = await saveProject(session)
    setProjectSaveState(saved ? 'saved' : 'error')
  }

  return (
    <div className="rounded-lg border border-[var(--rule)] p-3">
      <ProjectSettingsLock>
        <Label>{text('创作策略（当前项目）', 'Creative strategy (current project)', '執筆方針（このプロジェクト）')}</Label>
        <NativeSelect className={SETTINGS_FIELD}
          value={creativeStrategy}
          disabled={!currentProject || projectSaveState === 'saving'}
          onChange={event => { void updateCreativeStrategy(event.target.value as CreativeStrategy) }}
          aria-label={text('创作策略（当前项目）', 'Creative strategy (current project)', '執筆方針（このプロジェクト）')}
        >
          <option value="auto">{text('自动', 'Auto', '自動')}</option>
          <option value="fluent-drafting">{text('流畅起草', 'Fluent drafting', 'テンポよく起草')}</option>
          <option value="consistency-first">{text('一致性优先', 'Consistency first', '一貫性を優先')}</option>
          <option value="deep-planning">{text('深度规划', 'Deep planning', '綿密に計画')}</option>
        </NativeSelect>
        <p className="mt-1 text-[0.7rem] text-[var(--ink-3)]">
          {!currentProject
            ? text('打开项目后可配置；该设置跟随项目，不随模型切换。', 'Open a project to configure this. It follows the project, not the selected model.', 'プロジェクトを開くと設定できます。方針はプロジェクトごとに保存され、モデルを切り替えても変わりません。')
            : projectSaveState === 'saving'
              ? text('正在保存项目策略…', 'Saving project strategy…', 'プロジェクトの執筆方針を保存中…')
              : projectSaveState === 'error'
                ? text('项目策略保存失败。', 'Could not save the project strategy.', 'プロジェクトの執筆方針を保存できませんでした。')
                : text('该设置跟随项目，不随模型切换。', 'This setting follows the project and does not change with the model.', '方針はプロジェクトごとに保存され、モデルを切り替えても変わりません。')}
        </p>
      </ProjectSettingsLock>
    </div>
  )
}

function effortLabel(text: LocalizedText, value: ReasoningEffort | null): string {
  if (value === null) return '—'
  return {
    off: text('关闭', 'Off', 'オフ'), low: text('低', 'Low', '低'),
    medium: text('中', 'Medium', '中'), high: text('高', 'High', '高'),
    xhigh: text('极高', 'Extra high', '非常に高い'), max: text('最高', 'Max', '最高'),
  }[value]
}

type ModelThinkingProps = { model: ModelProfile, onModelChange: (model: ModelProfile) => void }

export function ModelThinkingSetting({ model, onModelChange }: ModelThinkingProps) {
  const text = useLocaleStore(s => s.text)
  const id = useId()
  const mapping = resolveModelProfileReasoningMapping(model)
  const current = model.reasoningOverride ?? 'auto'
  const switchOnly = mapping?.adapter === 'deepseek-v4-thinking'
    && Object.values(mapping.providerValues).every(value => value === 'enabled' || value === 'disabled')
  const options = REASONING_EFFORTS.filter(effort => mapping?.supportedEfforts.includes(effort)
    || effort === 'off' && mapping?.adapter === 'gemini-thinking-level' || effort === current)
  const canUseStandardEffort = !mapping && model.protocol === 'openai' && model.provider !== 'novelai' && model.modelName.trim() !== ''
  return (
    <div className="rounded-lg border border-[var(--color-border)] p-3">
      <Label htmlFor={id} className="text-[var(--color-text)]">{text('思考强度', 'Thinking effort', '思考の強さ')}</Label>
      <NativeSelect id={id} className="appearance-auto" value={current} disabled={!options.length} aria-describedby={`${id}-hint`}
        onChange={event => onModelChange({ ...model, reasoningOverride: event.target.value as ReasoningOverride })}>
        <option value="auto">{mapping ? text('自动（按创作阶段）', 'Automatic (by writing stage)', '自動（執筆段階に合わせる）')
          : text('服务商默认', 'Provider default', '提供元の既定値')}</option>
        {options.map(effort => <option key={effort} value={effort}>{effort === 'off' && mapping?.adapter === 'gemini-thinking-level'
          ? text('最低思考', 'Minimum thinking', '最小限の思考')
          : switchOnly && effort !== 'off' ? text('开启', 'On', 'オン') : effortLabel(text, effort)}</option>)}
      </NativeSelect>
      <p id={`${id}-hint`} className="mt-1 text-xs text-[var(--color-text-secondary)]">
        {mapping
          ? text('起草可选较低强度，梳理伏笔或检查情节漏洞可调高。思考越多，等待通常越久。',
            'Use less thinking for drafts and more for planning or checking plot continuity. Higher effort usually takes longer.',
            '下書きには低め、伏線や展開の矛盾の確認には高めが目安です。強くするほど通常は時間がかかります。')
          : !model.modelName.trim() ? text('选择模型后显示可用的思考档位。', 'Choose a model to see its thinking options.', 'モデルを選ぶと利用可能な段階が表示されます。')
          : text('当前按服务商默认方式思考。', 'This model currently uses the provider’s thinking defaults.', '現在は提供元の既定の思考設定を使います。')}
      </p>
      {canUseStandardEffort && <button type="button" className="mt-1 text-xs text-[var(--color-accent)] hover:underline"
        onClick={() => onModelChange({ ...model, reasoningOverride: 'medium', reasoningMapping: {
          adapter: 'openai-reasoning-effort', supportedEfforts: ['low', 'medium', 'high'],
          providerValues: { low: 'low', medium: 'medium', high: 'high' },
        } })}>
        {text('接口支持 reasoning_effort？启用标准档位', 'Endpoint supports reasoning_effort? Enable standard levels',
          'reasoning_effort 対応の接続先で標準の段階を有効にする')}
      </button>}
      {model.reasoningMapping && <button type="button" className="mt-1 text-xs text-[var(--color-accent)] hover:underline"
        onClick={() => onModelChange({ ...model, reasoningOverride: 'auto', reasoningMapping: undefined })}>
        {text('恢复自动匹配', 'Restore automatic matching', '自動判定に戻す')}
      </button>}
    </div>
  )
}

export function ModelReasoningDetails({
  model,
  onModelChange,
}: {
  model: ModelProfile
  onModelChange: (model: ModelProfile) => void
}) {
  const text = useLocaleStore(state => state.text)
  const creativeStrategy = useProjectStore(state => state.currentProject?.novelConfig.creativeStrategy ?? 'auto')
  const mapping = resolveModelProfileReasoningMapping(model)
  const switchOnly = mapping?.adapter === 'deepseek-v4-thinking'
    && Object.values(mapping.providerValues).every(value => value === 'enabled' || value === 'disabled')
  const [mappingDraft, setMappingDraft] = useState<string | null>(null)
  const [mappingError, setMappingError] = useState(false)
  const applyMapping = () => {
    try {
      const raw = mappingDraft ?? JSON.stringify(model.reasoningMapping ?? null, null, 2)
      const value: unknown = raw.trim() ? JSON.parse(raw) : undefined
      if (value !== undefined && value !== null && (!isReasoningMapping(value)
        || !reasoningAdapterFitsProtocol(model.protocol, value.adapter))) throw new Error('mapping')
      onModelChange({ ...model, reasoningMapping: value == null ? undefined : value as ModelProfile['reasoningMapping'] })
      setMappingDraft(null)
      setMappingError(false)
    } catch { setMappingError(true) }
  }
  const drafting = resolveReasoningPolicy({ model, creativeStrategy, stage: 'drafting' })
  const planning = resolveReasoningPolicy({
    model,
    creativeStrategy,
    stage: 'planning',
  })
  const review = resolveReasoningPolicy({
    model,
    creativeStrategy,
    stage: 'review',
  })

  const statusLabel = (status: ReasoningResolutionStatus) => ({
    mapped: text('已映射', 'Mapped', 'マッピング済み'),
    capped: text('已限制', 'Capped', '制限あり'),
    forced: text('模型强制', 'Model-forced', 'モデルが固定'),
    unsupported: text('未发送 / 供应商默认', 'Not sent / provider default', '未送信 / プロバイダーのデフォルト'),
  }[status])

  const outcome = (
    label: string,
    resolution: typeof drafting,
  ) => (
    <div className="flex items-center justify-between gap-3 text-xs" data-reasoning-status={resolution.status}>
      <span className="text-[var(--color-text-muted)]">{label}</span>
      <span className="text-right text-[var(--color-text)]">
        {effortLabel(text, resolution.requested)} → {effortLabel(text, resolution.effective)}
        <span className="ml-1 text-[var(--color-text-muted)]">({statusLabel(resolution.status)})</span>
        {resolution.providerDirective && <span className="ml-1" data-reasoning-wire>
          {resolution.providerDirective.adapter === 'openai-thinking-budget'
            ? `enable_thinking=${resolution.providerDirective.thinkingBudget > 0}${resolution.providerDirective.thinkingBudget > 0 ? `; thinking_budget=${resolution.providerDirective.thinkingBudget}` : ''}`
            : resolution.providerDirective.adapter === 'gemini-thinking-budget'
            ? `thinking_budget=${resolution.providerDirective.thinkingBudget}`
            : resolution.providerDirective.adapter === 'gemini-thinking-level'
            ? `thinking_level=${resolution.providerDirective.thinkingLevel}`
            : resolution.providerDirective.adapter === 'deepseek-v4-thinking'
              ? `thinking=${resolution.providerDirective.thinking}${resolution.providerDirective.thinking === 'enabled' && resolution.providerDirective.reasoningEffort ? `; reasoning_effort=${resolution.providerDirective.reasoningEffort}` : ''}`
              : `${resolution.providerDirective.adapter === 'siliconflow-v4-thinking' ? 'enable_thinking=true; ' : ''}reasoning_effort=${resolution.providerDirective.reasoningEffort}`}
        </span>}
      </span>
    </div>
  )

  return (
    <div className="space-y-3" data-model-reasoning-override-settings>
      {mapping?.adapter === 'gemini-thinking-level' && (
        <p className="mt-1 text-[0.7rem] text-[var(--color-text-muted)]">
          {text('Gemini 3 无法完全关闭思考。「最低思考」会使用模型支持的最低一档。',
            'Gemini 3 cannot turn thinking fully off. Minimum thinking uses the lowest level this model supports.', 'Gemini 3 で思考を完全に無効にはできません。「最小」を選ぶと対応する最低の強度を使います。')}
        </p>
      )}
      <details>
        <summary className="text-xs cursor-pointer">{text('高级参数映射', 'Advanced parameter mapping', '詳細なパラメーターのマッピング')}</summary>
        <p className="text-xs">{text('仅按服务文档填写现有适配器映射；应用后再保存配置。清空恢复自动匹配。', 'Use documented adapter mappings. Apply, then save the profile. Clear to restore automatic matching.', 'サービスのドキュメントに従って既存アダプターのマッピングを入力し、適用してから設定を保存してください。空にすると自動判定に戻ります。')}</p>
        <textarea aria-label={text('推理参数映射 JSON', 'Reasoning mapping JSON', '推論パラメーターのマッピング JSON')} className={cn("w-full font-mono text-xs", SETTINGS_AREA)} rows={6}
          value={mappingDraft ?? JSON.stringify(model.reasoningMapping ?? null, null, 2)}
          onChange={event => { setMappingDraft(event.target.value); setMappingError(false) }} />
        <button type="button" onClick={applyMapping}>{text('应用映射', 'Apply mapping', 'マッピングを適用')}</button>
        {mappingError && <p role="alert">{text('映射无效，未应用。请检查适配器、档位和值类型。', 'Invalid mapping; not applied. Check adapter, efforts and value types.', 'マッピングが無効なため適用できませんでした。アダプター、レベル、値の型を確認してください。')}</p>}
      </details>

      <div className="space-y-1.5 rounded-md bg-[var(--surface)] p-2" aria-label={text('实际生效推理强度', 'Effective reasoning effort', '実際に適用される推論強度')}>
        <p className="text-xs">{model.reasoningMapping ? text('手动设置', 'Manual setting', '手動設定')
          : mapping ? text('资料匹配', 'Catalog match', '資料に基づく判定') : text('未识别 / 服务默认', 'Unknown / provider default', '未認識 / サービスのデフォルト')}</p>
        {switchOnly && <p className="text-xs">{text('仅支持思考开关', 'Thinking toggle only', '思考のオン・オフのみ対応')}</p>}
        {mapping?.adapter === 'openai-thinking-budget' && <p className="text-xs">{text(
          '数字预算是应用映射，不是服务对同名档位的定义。思考预算与最终回答上限分别发送。',
          'The numeric budget is an application mapping, not a provider-defined effort. Thinking and final-answer limits are sent separately.',
          '数値の予算はアプリが各レベルに割り当てたもので、サービスが定めた同名レベルの値とは異なります。思考の予算と最終回答の上限は別々に送信します。',
        )}</p>}
        {outcome(text('章节起草', 'Chapter drafting', '章の起草'), drafting)}
        {outcome(text('故事规划', 'Story planning', '物語の計画'), planning)}
        {outcome(text('审稿与修订', 'Review and revision', 'レビューと改稿'), review)}
      </div>
      <p className="text-[0.7rem] text-[var(--ink-3)]">
        {text(
          '原始推理不会作为章节正文或写入小说长期记忆。',
          'Raw reasoning is not treated as chapter prose or persisted into long-term novel memory.',
          '推論の生データは章の本文にも作品の長期記憶にも保存しません。',
        )}
      </p>
    </div>
  )
}

export default function ReasoningPolicySettings(props: {
  model: ModelProfile
  onModelChange: (model: ModelProfile) => void
}) {
  return (
    <div className="space-y-3 rounded-lg border border-[var(--rule)] p-3" data-reasoning-policy-settings>
      <ProjectCreativeStrategySettings />
      <ModelThinkingSetting {...props} />
      <ModelReasoningDetails {...props} />
    </div>
  )
}
