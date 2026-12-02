import type { ApiSettings, OpenAIChatMessage } from '@/types/tavern';
import { buildThinkingBody } from '@/utils/thinking-request';
import type { WireProtocol } from './auth';

export type LlmRequestAdapter = {
  protocol: WireProtocol;
  endpoint(baseUrl: string): string;
  buildBody(input: {
    model: string;
    messages: OpenAIChatMessage[];
    temperature: number;
    maxTokens: number;
    streaming: boolean;
    thinkingDisabled: boolean;
    modelCapability?: ApiSettings['modelCapability'];
    thinkingConfigured?: boolean;
    apiSettings: ApiSettings;
  }): Record<string, unknown>;
};

const root = (baseUrl: string) => baseUrl.trim().replace(/\/+$/, '');
const v1 = (baseUrl: string) => /\/v1$/i.test(root(baseUrl)) ? root(baseUrl) : `${root(baseUrl)}/v1`;

function openAiCompatible(): LlmRequestAdapter {
  return {
    protocol: 'openai-compatible',
    endpoint: (baseUrl) => `${root(baseUrl)}/chat/completions`,
    buildBody: ({ model, messages, temperature, maxTokens, streaming, apiSettings, thinkingDisabled }) => ({
      model, messages, temperature, max_tokens: maxTokens, stream: streaming,
      ...(streaming ? { stream_options: { include_usage: true } } : {}),
      ...buildThinkingBody(apiSettings.providerId, model, thinkingDisabled, apiSettings.thinkingConfigured, apiSettings.thinkingParameter),
    }),
  };
}

function anthropic(): LlmRequestAdapter {
  return {
    protocol: 'anthropic-messages',
    endpoint: (baseUrl) => `${v1(baseUrl)}/messages`,
    buildBody: ({ model, messages, maxTokens, temperature, streaming, thinkingDisabled }) => {
      const system = messages.filter((message) => message.role === 'system').map((message) => message.content.trim()).filter(Boolean);
      const input = messages.filter((message) => message.role !== 'system').map((message) => ({ role: message.role === 'assistant' ? 'assistant' : 'user', content: message.content }));
      return { model, ...(system.length ? { system: system.join('\n\n') } : {}), messages: input.length ? input : [{ role: 'user', content: '（继续）' }], max_tokens: maxTokens, temperature, stream: streaming, thinking: thinkingDisabled ? { type: 'disabled' } : { type: 'adaptive' } };
    },
  };
}

function responses(): LlmRequestAdapter {
  return {
    protocol: 'openai-responses',
    endpoint: (baseUrl) => `${v1(baseUrl)}/responses`,
    buildBody: ({ model, messages, maxTokens, streaming, thinkingDisabled, modelCapability, thinkingConfigured }) => {
      const instructions = messages.filter((message) => message.role === 'system').map((message) => message.content.trim()).filter(Boolean).join('\n\n');
      const input = messages.filter((message) => message.role !== 'system').map((message) => ({ role: message.role, content: message.content }));
      return { model, ...(instructions ? { instructions } : {}), input, max_output_tokens: maxTokens, ...(thinkingConfigured || (modelCapability?.reasoning && modelCapability.reasoning !== 'unknown') ? { reasoning: thinkingDisabled ? { effort: 'none' as const } : { effort: 'medium' as const, summary: 'auto' as const } } : {}), stream: streaming };
    },
  };
}

const adapters: Record<Exclude<WireProtocol, 'google-generate-content'>, LlmRequestAdapter> = {
  'openai-compatible': openAiCompatible(),
  'anthropic-messages': anthropic(),
  'openai-responses': responses(),
};

export function getLlmAdapter(protocol: WireProtocol): LlmRequestAdapter | undefined {
  return protocol === 'google-generate-content' ? undefined : adapters[protocol];
}
