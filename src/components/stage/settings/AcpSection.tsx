import { useEffect, useState, type ReactNode } from 'react'
import { Plus, RefreshCw, Terminal } from 'lucide-react'
import {
  ACP_PLATFORM_IDS,
  getAcpPlatformPreset,
  type AcpPlatformDetection,
  type AcpPlatformId,
} from '../../../shared/acp-config'
import type { ModelProfile } from '../../../shared/ipc-channels'
import { createAcpProfileDraft } from '../../../shared/model-profile-draft'
import { BUILTIN_PRESETS } from '../../../shared/provider-presets'
import { useLLMStore } from '../../../stores/llm-store'
import { useLocaleStore } from '../../../stores/locale-store'
import { randomUUID } from '../../../utils/id'
import { ModelForm } from '../../settings/ModelForm'
import { useUnsavedSettings } from '../../settings/unsaved-settings'
import { useModelSection } from '../../settings/use-model-section'
import { Button } from '../../ui/Button'
import { DangerConfirm } from '../../ui/DangerConfirm'
import AcpInstallGuide from './AcpInstallGuide'
import ModelProfileList from './ModelProfileList'

const ACP_PURPOSES: ModelProfile['purposes'] = ['generation', 'refinement', 'summary']
const PLATFORM_NAMES: Record<AcpPlatformId, string> = {
  'acp-codex': 'Codex',
  'acp-claude': 'Claude',
  'acp-antigravity': 'Antigravity',
}

const STATUS_LABELS = {
  checking: ['检测中…', 'Checking…', '検出中…'],
  unknown: ['待检测', 'Not checked', '未確認'],
  ready: ['已检测到工具', 'CLI detected', 'ツールを検出'],
  npx: ['首次启动会下载适配器', 'Downloads adapter on first launch', '初回起動時にアダプターをダウンロード'],
  missing: ['需要安装', 'Installation needed', 'インストールが必要'],
} as const

function PlatformStatus({ detection, detecting }: { detection?: AcpPlatformDetection; detecting: boolean }) {
  const text = useLocaleStore(s => s.text)
  const tone = detecting ? 'checking'
    : !detection ? 'unknown'
      : !detection.available ? 'missing'
        : detection.resolution === 'npx' ? 'npx' : 'ready'
  const [zh, en, ja] = STATUS_LABELS[tone]
  return <span className="stage-acp-status" data-tone={tone}>{text(zh, en, ja)}</span>
}

export default function AcpSection({ header }: { header: (action: ReactNode) => ReactNode }) {
  const text = useLocaleStore(s => s.text)
  const section = useModelSection(ACP_PURPOSES, { protocolFilter: 'acp' })
  useUnsavedSettings(section.editingDirty)
  const detectAcpPlatforms = useLLMStore(s => s.detectAcpPlatforms)
  const [detections, setDetections] = useState<AcpPlatformDetection[]>([])
  const [detecting, setDetecting] = useState(true)
  const [detectionGeneration, setDetectionGeneration] = useState(0)
  const [choosing, setChoosing] = useState(false)
  const [deleting, setDeleting] = useState<ModelProfile | null>(null)

  useEffect(() => {
    let active = true
    void detectAcpPlatforms()
      .then((results) => {
        if (active) setDetections(Array.isArray(results) ? results : [])
      })
      .catch(() => {
        if (active) setDetections([])
      })
      .finally(() => {
        if (active) setDetecting(false)
      })
    return () => { active = false }
  }, [detectAcpPlatforms, detectionGeneration])

  const recheck = (
    <Button variant="secondary" size="sm" disabled={detecting} onClick={() => {
      setDetecting(true)
      setDetectionGeneration(generation => generation + 1)
    }}>
      <RefreshCw size={14} aria-hidden="true" />
      {detecting ? text('检测中…', 'Checking…', '検出中…') : text('重新检测', 'Re-check', '再検出')}
    </Button>
  )

  const openNewPlatform = (provider: AcpPlatformId | 'custom') => {
    setChoosing(false)
    section.addDraft(createAcpProfileDraft({ id: randomUUID(), provider }))
  }

  const detectionByProvider = new Map(detections.map(item => [item.provider, item]))

  if (section.editingModel) {
    const model = section.editingModel
    const preset = getAcpPlatformPreset(model.provider)
    const detection = preset && detectionByProvider.get(preset.provider)
    const usesPresetCommand = preset
      && (model.acpConfig?.command ?? preset.defaultCommand).trim() === preset.defaultCommand
      && !Object.keys(model.acpConfig?.env ?? {}).some(key => key.toLowerCase() === 'path')
    const needsInstall = usesPresetCommand && detection?.available === false
    const existing = section.models.some(item => item.id === model.id)
    const setup = preset && {
      title: existing ? model.name || preset.displayName
        : text(`接入 ${PLATFORM_NAMES[preset.provider]}`, `Connect ${PLATFORM_NAMES[preset.provider]}`, `${PLATFORM_NAMES[preset.provider]} に接続`),
      content: (
        <>
          <div className="stage-acp-controls" role="group" aria-label={text('本机工具检测', 'Local tool detection', 'この端末のツールを検出')}>
            {usesPresetCommand && <PlatformStatus detection={detection} detecting={detecting} />}
            {recheck}
          </div>
          {needsInstall ? (
            <section className="stage-acp-help" aria-label={text('安装与登录', 'Installation and sign-in', 'インストールとログイン')}>
              <h4>{text('安装与登录', 'Installation and sign-in', 'インストールとログイン')}</h4>
              <AcpInstallGuide provider={preset.provider} />
            </section>
          ) : (
            <details className="stage-acp-help">
              <summary>{text('安装与登录帮助', 'Installation and sign-in help', 'インストールとログインのヘルプ')}</summary>
              <AcpInstallGuide provider={preset.provider} />
            </details>
          )}
        </>
      ),
    }

    return (
      <>
        {header(null)}
        <div className="stage-set-legacy">
          <ModelForm
            key={model.id}
            model={model}
            onChange={section.setEditingModel}
            onSave={() => void section.save()}
            onCancel={section.cancelEdit}
            saving={section.saving}
            purposeOptions={ACP_PURPOSES}
            presets={BUILTIN_PRESETS}
            mode="acp"
            acpSetup={setup}
          />
        </div>
      </>
    )
  }

  const hasAgents = section.models.length > 0
  const deletingName = deleting ? deleting.name || deleting.modelName : ''

  return (
    <>
      {header(hasAgents && (
        <Button variant="secondary" size="sm" aria-expanded={choosing} onClick={() => setChoosing(open => !open)}>
          {!choosing && <Plus size={14} aria-hidden="true" />}
          {choosing ? text('收起选项', 'Hide options', '選択肢を閉じる') : text('添加代理', 'Add agent', 'エージェントを追加')}
        </Button>
      ))}

      {hasAgents && (
        <ModelProfileList
          models={section.models}
          defaultId={section.defaultId}
          label={text('ACP 代理', 'ACP agents', 'ACP エージェント')}
          onEdit={section.edit}
          onSetDefault={modelId => void section.setDefault(modelId)}
          onDelete={setDeleting}
        />
      )}

      {(choosing || !hasAgents) && (
        <section className="stage-acp-block" aria-label={text('选择要接入的代理', 'Choose an agent', '接続するエージェントを選択')}>
          <div className="stage-acp-controls">
            <h2 className="stage-acp-section-title">{text('选择要接入的代理', 'Choose an agent', '接続するエージェントを選択')}</h2>
            {recheck}
          </div>
          <ul className="stage-acp-platforms">
            {ACP_PLATFORM_IDS.map(provider => {
              const name = PLATFORM_NAMES[provider]
              const detection = detectionByProvider.get(provider)
              const needsInstall = detection?.available === false
              return (
                <li key={provider} className="stage-acp-platform" data-acp-platform={provider}>
                  <span className="stage-acp-card-mark" aria-hidden="true"><Terminal size={15} /></span>
                  <div className="stage-acp-platform-name">
                    <strong>{name}</strong>
                    <PlatformStatus detection={detection} detecting={detecting} />
                  </div>
                  <Button variant="secondary" size="sm" onClick={() => openNewPlatform(provider)}
                    aria-label={needsInstall ? text(`${name} 安装指引`, `Installation guide for ${name}`, `${name} のインストール手順`) : text(`接入 ${name}`, `Connect ${name}`, `${name} に接続`)}>
                    {needsInstall ? text('安装指引', 'Installation guide', 'インストール手順') : text('接入', 'Connect', '接続')}
                  </Button>
                </li>
              )
            })}
          </ul>
          <div>
            <Button variant="text" size="sm" onClick={() => openNewPlatform('custom')}>
              {text('自定义命令', 'Custom command', 'カスタムコマンド')}
            </Button>
          </div>
        </section>
      )}

      <DangerConfirm
        open={deleting !== null}
        onOpenChange={open => { if (!open) setDeleting(null) }}
        title={text(`删除「${deletingName}」？`, `Delete “${deletingName}”?`, `「${deletingName}」を削除しますか？`)}
        consequence={deleting?.id === section.defaultId
          ? text('删除当前默认写作模型后，请另选一个默认模型。', 'Choose another default writing model after deleting this one.', '現在のデフォルトの執筆モデルを削除したら、別のモデルを選んでください。')
          : text('删除此代理在书童里的配置。', 'Remove this agent’s configuration from Pagekin.', '書童からこのエージェントの設定を削除します。')}
        recoverability={text('需要时可重新添加。', 'You can add the agent again when needed.', '必要なときは再度追加できます。')}
        cancelLabel={text('取消', 'Cancel', 'キャンセル')}
        confirmLabel={text('删除代理', 'Delete agent', 'エージェントを削除')}
        onConfirm={() => { if (deleting) void section.remove(deleting.id) }}
      />
    </>
  )
}
