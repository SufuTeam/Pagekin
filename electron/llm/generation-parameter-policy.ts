import type { LLMRequest, ModelProfile } from '../../src/shared/ipc-channels'
import type { TaskBudgetCapabilityConstraints } from '../../src/services/generation/task-budget-planner'
import { resolveModelProfileBudgetCapabilities } from '../../src/shared/provider-presets'
import { resolveReasoningPolicy } from '../../src/shared/reasoning-policy'
import { modelTemperatureLimits } from '../../src/shared/model-temperature'
import type {
  CreativeStrategy,
  GenerationReasoningStage,
  ProviderReasoningDirective,
} from '../../src/shared/reasoning-types'

export interface ResolvedGenerationParameters {
  temperature: number | undefined
  maxTokens: number
  responseFormat?: { type: 'json_object' | 'text' }
  reasoning?: ProviderReasoningDirective
}

type GenerationParameterRequest = Pick<LLMRequest, 'maxTokens' | 'responseFormat'> & {
  creativeStrategy?: CreativeStrategy
  reasoningStage?: GenerationReasoningStage
}

function positiveInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
    ? value
    : null
}

export function resolveGenerationCapabilityConstraints(
  model: ModelProfile,
): TaskBudgetCapabilityConstraints {
  const verified = resolveModelProfileBudgetCapabilities(model)
  const modelContextWindowTokens = positiveInteger(verified?.contextWindowTokens)
  const modelMaxOutputTokens = positiveInteger(verified?.maxOutputTokens)
  const userOutputLimits = [positiveInteger(model.capabilities?.maxOutputTokens), positiveInteger(model.maxTokens)]
    .filter((value): value is number => value !== null)
  return Object.freeze({
    modelContextWindowTokens,
    modelMaxOutputTokens,
    modelContextSource: modelContextWindowTokens === null ? 'unknown' : 'verified-provider-preset',
    modelOutputSource: modelMaxOutputTokens === null ? 'unknown' : 'verified-provider-preset',
    userContextWindowTokens: positiveInteger(model.capabilities?.contextWindowTokens),
    userMaxOutputTokens: userOutputLimits.length ? Math.min(...userOutputLimits) : null,
  })
}

export function resolveGenerationParameters(
  model: ModelProfile,
  request: GenerationParameterRequest,
): ResolvedGenerationParameters {
  const temperature = modelTemperatureLimits(model)
  if (temperature.validate && !(Number.isFinite(model.temperature) && model.temperature >= 0 && model.temperature <= temperature.max)) {
    throw new Error('GENERATION_KIMI_TEMPERATURE_INVALID')
  }

  const reasoningResolution = resolveReasoningPolicy({
    model,
    creativeStrategy: request.creativeStrategy,
    stage: request.reasoningStage,
  })
  const limits = resolveGenerationCapabilityConstraints(model)

  return {
    temperature: temperature.fixed ? undefined
      : model.protocol === 'anthropic' ? Math.min(model.temperature, temperature.max) : model.temperature,
    maxTokens: Math.min(request.maxTokens ?? Infinity, limits.userMaxOutputTokens ?? Infinity,
      limits.modelMaxOutputTokens ?? Infinity),
    ...(request.responseFormat ? { responseFormat: request.responseFormat } : {}),
    ...(reasoningResolution.providerDirective
      ? { reasoning: reasoningResolution.providerDirective }
      : {}),
  }
}
