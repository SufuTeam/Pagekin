import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'

import type { ModelProfile } from '../../../shared/ipc-channels'
import { BUILTIN_PRESETS } from '../../../shared/provider-presets'
import { useLocaleStore } from '../../../stores/locale-store'
import { ModelForm } from '../ModelForm'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const originalLocaleState = useLocaleStore.getState()
let root: Root | undefined
let container: HTMLDivElement | undefined

const ALL_PROVIDERS = [
  'openai', 'novelai', 'deepseek', 'gemini', 'xai', 'siliconflow', 'ollama',
  'bigmodel', 'bigmodel-anthropic', 'acp-codex', 'acp-claude', 'acp-antigravity', 'custom',
]
const GENERATION_ONLY_PROVIDERS = new Set(['bigmodel-anthropic', 'acp-codex', 'acp-claude', 'acp-antigravity'])

async function renderForm(purposes: ModelProfile['purposes'], mode?: 'api' | 'acp') {
  useLocaleStore.setState({ locale: 'zh-CN' })
  const onChange = vi.fn()
  const model: ModelProfile = mode === 'acp'
    ? {
        id: 'form-model', name: 'Codex (ACP)', provider: 'acp-codex', protocol: 'acp', modelName: 'default',
        apiKey: '', baseUrl: 'acp://codex', acpConfig: { command: 'codex-acp', args: [] },
        temperature: 0.7, maxTokens: 4000, purposes,
      }
    : {
        id: 'form-model', name: 'Form model', provider: 'openai', protocol: 'openai', modelName: 'm',
        apiKey: '', baseUrl: 'http://127.0.0.1:9/v1', temperature: 0.7, maxTokens: 4000, purposes,
      }
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root?.render(
    <ModelForm model={model} onChange={onChange} onSave={vi.fn()} onCancel={vi.fn()} saving={false} purposeOptions={purposes} presets={BUILTIN_PRESETS} mode={mode} />,
  ))
  const providerSelect = container.querySelector('select')!
  return { onChange, providerSelect, values: [...providerSelect.options].map(option => option.value) }
}

afterEach(async () => {
  await act(async () => root?.unmount())
  container?.remove()
  root = undefined
  container = undefined
  useLocaleStore.setState(originalLocaleState, true)
})

it('生成模型表单列出全部服务商，作者能选到 xAI', async () => {
  const { onChange, providerSelect, values } = await renderForm(['generation'])
  expect(values).toEqual(ALL_PROVIDERS)

  await act(async () => { await page.elementLocator(providerSelect).selectOptions('xai') })
  expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ provider: 'xai' }))
})

it('向量模型表单排除仅生成协议服务商后列出其余服务商', async () => {
  const { values } = await renderForm(['embedding'])
  expect(values).toEqual(ALL_PROVIDERS.filter(provider => !GENERATION_ONLY_PROVIDERS.has(provider)))
})

it('API 模型表单仅列出常规 API 服务商，不混入 ACP 平台', async () => {
  const { values } = await renderForm(['generation'], 'api')
  expect(values).toEqual(ALL_PROVIDERS.filter(provider => !provider.startsWith('acp-')))
})

it('ACP 独立表单仅列出 Codex、Claude、Antigravity 与自定义 ACP', async () => {
  const { onChange, providerSelect, values } = await renderForm(['generation'], 'acp')
  expect(values).toEqual(['acp-codex', 'acp-claude', 'acp-antigravity', 'custom'])

  await act(async () => { await page.elementLocator(providerSelect).selectOptions('custom') })
  expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({
    provider: 'custom',
    protocol: 'acp',
    baseUrl: 'acp://custom',
    modelName: 'default',
    acpConfig: { command: '', args: [] },
  }))
})

it('生成模型表单支持选择 Codex、Claude、Antigravity 三个 ACP 平台并填入默认启动配置', async () => {
  const { onChange, providerSelect } = await renderForm(['generation'])

  await act(async () => { await page.elementLocator(providerSelect).selectOptions('acp-codex') })
  expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({
    provider: 'acp-codex',
    protocol: 'acp',
    baseUrl: 'acp://codex',
    modelName: 'default',
    acpConfig: { command: 'codex-acp', args: [] },
  }))

  await act(async () => { await page.elementLocator(providerSelect).selectOptions('acp-claude') })
  expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({
    provider: 'acp-claude',
    protocol: 'acp',
    baseUrl: 'acp://claude',
    modelName: 'default',
    acpConfig: { command: 'claude-agent-acp', args: [] },
  }))

  await act(async () => { await page.elementLocator(providerSelect).selectOptions('acp-antigravity') })
  expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({
    provider: 'acp-antigravity',
    protocol: 'acp',
    baseUrl: 'acp://antigravity',
    modelName: 'default',
    acpConfig: { command: 'agy', args: ['acp'] },
  }))
})
