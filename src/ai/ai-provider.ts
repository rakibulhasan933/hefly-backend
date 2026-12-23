import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import type { ConfigService } from '@nestjs/config';
import type { LanguageModel } from 'ai';
import type { AppEnv } from '../config/env.js';

export type ResolvedAiProvider = {
  provider: 'google' | 'openai';
  modelName: string;
  model: LanguageModel;
};

function pickModelName(
  config: ConfigService<AppEnv, true>,
  provider: 'google' | 'openai',
): string {
  const explicitAdmin = config.get('ADMIN_AI_MODEL', { infer: true });
  if (explicitAdmin) return explicitAdmin;

  const sharedModel = config.get('AI_MODEL', { infer: true });
  // Only reuse AI_MODEL if it does not look like a gateway provider/model slug (e.g. nvidia/nemotron-...)
  if (sharedModel && !sharedModel.includes('/')) {
    return sharedModel;
  }

  return provider === 'google' ? 'gemini-2.5-flash' : 'gpt-4o-mini';
}

export function resolveAdminAiModel(
  config: ConfigService<AppEnv, true>,
): ResolvedAiProvider | null {
  const preferred = config.get('AI_PROVIDER', { infer: true }) || 'google';
  const googleKey = config.get('GOOGLE_GENERATIVE_AI_API_KEY', {
    infer: true,
  });
  const openaiKey = config.get('OPENAI_API_KEY', { infer: true });

  const buildGoogle = (): ResolvedAiProvider | null => {
    if (!googleKey) return null;
    const modelName = pickModelName(config, 'google');
    const google = createGoogleGenerativeAI({ apiKey: googleKey });
    return {
      provider: 'google',
      modelName,
      model: google(modelName),
    };
  };

  const buildOpenAi = (): ResolvedAiProvider | null => {
    if (!openaiKey) return null;
    const modelName = pickModelName(config, 'openai');
    const openai = createOpenAI({ apiKey: openaiKey });
    return {
      provider: 'openai',
      modelName,
      model: openai(modelName),
    };
  };

  if (preferred === 'openai') {
    return buildOpenAi() ?? buildGoogle();
  }
  return buildGoogle() ?? buildOpenAi();
}
