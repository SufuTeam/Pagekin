import { ILLMProvider } from './provider.interface'
import { ModelProfile } from '../../src/shared/ipc-channels'
import { OpenAIProvider } from './openai-provider'
import { GeminiProvider } from './gemini-provider'
import { AnthropicProvider } from './anthropic-provider'
import { AcpProvider } from './acp-provider'

export class LLMFactory {
  static getProvider(model: ModelProfile): ILLMProvider {
    if (model.protocol === 'gemini') {
      return new GeminiProvider()
    }
    if (model.protocol === 'anthropic') {
      return new AnthropicProvider()
    }
    if (model.protocol === 'acp') {
      return new AcpProvider()
    }
    return new OpenAIProvider()
  }
}
