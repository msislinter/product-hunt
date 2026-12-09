import { config as loadEnv } from 'dotenv';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const currentDir = dirname(fileURLToPath(import.meta.url));
let envLoaded = false;

export const DEFAULT_DECISION_MODEL = 'gemini-decision-1';
export const DEFAULT_COMPILER_MODEL = 'gemini-3.5-flash-lite';
export const DEFAULT_COPYWRITER_MODEL = 'gemini-3.5-flash-lite';
export const FALLBACK_GENERATIVE_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-flash-lite-latest',
] as const;

export function ensureEnvLoaded(): void {
  if (envLoaded) return;
  envLoaded = true;
  if (!process.env.GEMINI_API_KEY || !process.env.DATABASE_URL) {
    loadEnv({ path: resolve(currentDir, '../../../.env'), quiet: true });
  }
}

export interface AiModelConfig {
  apiKey: string | undefined;
  decisionModel: string;
  compilerModel: string;
  copywriterModel: string;
}

export function getAiModelConfig(overrides?: Partial<AiModelConfig>): AiModelConfig {
  ensureEnvLoaded();
  return {
    apiKey: overrides?.apiKey ?? process.env.GEMINI_API_KEY,
    decisionModel:
      overrides?.decisionModel ??
      process.env.GEMINI_DECISION_MODEL ??
      DEFAULT_DECISION_MODEL,
    compilerModel:
      overrides?.compilerModel ??
      process.env.GEMINI_COMPILER_MODEL ??
      DEFAULT_COMPILER_MODEL,
    copywriterModel:
      overrides?.copywriterModel ??
      process.env.GEMINI_COPYWRITER_MODEL ??
      DEFAULT_COPYWRITER_MODEL,
  };
}
