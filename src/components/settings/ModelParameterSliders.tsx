import { useId, useState, type ReactNode } from 'react'
import { RotateCcw } from 'lucide-react'
import type { ModelProfile } from '../../shared/ipc-channels'
import { MODEL_VALUE_SOURCE_LABELS, type ResolvedContextWindow } from '../../shared/model-profile-draft'
import { modelTemperatureLimits } from '../../shared/model-temperature'
import { useLocaleStore } from '../../stores/locale-store'
import { Label } from '../ui/Label'

function ParameterSlider({ label, value, valueText, max, step = 1, low, high, hint, detail, action, disabled, onChange }: {
  label: string
  value: number
  valueText: string
  max: number
  step?: number
  low: string
  high: string
  hint: string
  detail?: ReactNode
  action?: ReactNode
  disabled?: boolean
  onChange: (value: number) => void
}) {
  const id = useId()
  return (
    <div className="rounded-lg border border-[var(--color-border)] p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <Label htmlFor={id} className="mb-0 text-[var(--color-text)]">{label}</Label>
        <span className="flex items-baseline gap-2 text-xs">
          {detail}
          <span className="font-medium tabular-nums text-[var(--color-text)]">{valueText}</span>
        </span>
      </div>
      <input id={id} type="range" min={0} max={max} step={step} value={value}
        aria-label={label} aria-valuetext={valueText} aria-describedby={`${id}-hint`}
        className="mt-1 block h-6 w-full cursor-pointer accent-[var(--color-accent)] disabled:cursor-default"
        disabled={disabled} onChange={event => onChange(event.currentTarget.valueAsNumber)} />
      <div aria-hidden="true" className="flex justify-between text-xs text-[var(--color-text-muted)]">
        <span>{low}</span><span>{high}</span>
      </div>
      <div className="mt-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-xs">
        <p id={`${id}-hint`} className="text-[var(--color-text-secondary)]">{hint}</p>
        {action}
      </div>
    </div>
  )
}

const CONTEXT_SIZES = [1_024, 2_048, 4_096, 8_192, 16_384, 32_768, 65_536, 131_072, 262_144, 524_288, 1_048_576, 2_097_152]

export function ContextWindowSlider({ context, detectedLimit, presetLimit, onChange, onReset }: {
  context: ResolvedContextWindow
  detectedLimit: number | null
  presetLimit?: number
  onChange: (tokens: number) => void
  onReset: () => void
}) {
  const text = useLocaleStore(s => s.text)
  const locale = useLocaleStore(s => s.interfaceLocale)
  // 保留已存的非标准档位，来回拖动时也能重新选回原值。
  const [opening] = useState(context)
  const openingLimit = opening.source !== 'manual' && opening.source !== 'default' ? opening.tokens : null
  const limit = detectedLimit ?? openingLimit ?? presetLimit ?? CONTEXT_SIZES[CONTEXT_SIZES.length - 1]
  const stops = limit <= CONTEXT_SIZES[0] ? [1, 2, 4, 8, 16, 32, 64, 128, 256, 512] : CONTEXT_SIZES
  const sizes = [...new Set([...stops.filter(size => size < limit), limit, context.tokens,
    ...(opening.source === 'manual' || opening.tokens <= limit ? [opening.tokens] : [])])].sort((a, b) => a - b)
  return (
    <ParameterSlider label={text('上下文窗口', 'Context Window', 'コンテキストウィンドウ')}
      value={sizes.indexOf(context.tokens)} valueText={`${context.tokens.toLocaleString(locale)} tokens`}
      max={sizes.length - 1} onChange={index => onChange(sizes[index])} disabled={sizes.length === 1}
      low={text('较少前文', 'Less context', '短い文脈')} high={text('较多前文', 'More context', '長い文脈')}
      hint={text('越往右，每次写作可参考的前文越多。通常使用自动值即可。',
        'Move right to include more earlier text when writing. The automatic size suits most projects.',
        '右に動かすと、執筆時に参照できる前の文章が増えます。通常は自動設定で十分です。')}
      detail={<span className="text-[var(--color-text-muted)]" data-context-window-source={context.source}>
        {text(...MODEL_VALUE_SOURCE_LABELS[context.source])}
      </span>}
      action={context.source === 'manual' && (
        <button type="button" onClick={onReset} className="inline-flex items-center gap-1 text-[var(--color-accent)] hover:underline">
          <RotateCcw size={12} aria-hidden />{text('恢复自动', 'Use automatic size', '自動に戻す')}
        </button>
      )} />
  )
}

export function TemperatureSlider({ model, onChange }: { model: ModelProfile, onChange: (value: number) => void }) {
  const text = useLocaleStore(s => s.text)
  const { fixed, max, validate } = modelTemperatureLimits(model)
  const value = Math.min(model.temperature, max)
  const hint = fixed
    ? text('这个模型由服务商固定控制写作随机性。', 'The provider controls creativity for this model.', 'このモデルの出力の多様さは提供元が管理します。')
    : validate && model.temperature > max
    ? text('已保存的温度超出模型范围。请移动滑块，日常写作建议从 0.7 开始。', 'The saved value exceeds this model’s range. Move the slider to choose a supported value. Try 0.7 for drafting.', '保存値が範囲を超えています。スライダーで選び直してください。執筆には 0.7 が目安です。')
    : value < 0.5
    ? text('措辞更稳定，适合校对、核对设定或按大纲写作。', 'More consistent wording for proofreading, checking continuity, or following an outline.', '表現が安定し、校正や設定の確認、あらすじに沿った執筆に向きます。')
    : value <= 0.9
    ? text('日常写作建议从 0.7 开始，兼顾情节连贯和表达变化。', 'Try 0.7 for everyday drafting to balance continuity and variety.', '日常の執筆は 0.7 を目安にすると、一貫性と表現の幅を両立できます。')
    : text('措辞和情节变化更多，适合构思桥段、尝试不同写法。', 'More varied wording and plot ideas for brainstorming or exploring alternate scenes.', '表現や展開の幅が広がり、場面のアイデア出しや書き分けに向きます。')
  return <ParameterSlider label={text('写作创意（温度）', 'Creativity (temperature)', '表現の多様さ（温度）')}
    low={text('严谨', 'Consistent', '安定')} high={text('发散', 'Inventive', '自由')}
    value={value} max={max} step={0.01} disabled={fixed} onChange={onChange} hint={hint}
    valueText={fixed ? text('模型默认', 'Model default', 'モデル既定') : String(value)} />
}
