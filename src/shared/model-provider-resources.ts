export const MODEL_PROVIDER_RESOURCE_URLS = {
  'siliconflow-invite': 'https://cloud.siliconflow.cn/i/klFgdwZa',
  'siliconflow-console': 'https://cloud.siliconflow.cn',
  'siliconflow-docs': 'https://docs.siliconflow.cn',
  'node-download': 'https://nodejs.org/en/download',
  'antigravity-cli-install': 'https://antigravity.google/docs/getting-started?tab=cli',
} as const

export type ModelProviderResourceId = keyof typeof MODEL_PROVIDER_RESOURCE_URLS

export function isModelProviderResourceId(value: unknown): value is ModelProviderResourceId {
  return typeof value === 'string'
    && Object.prototype.hasOwnProperty.call(MODEL_PROVIDER_RESOURCE_URLS, value)
}
