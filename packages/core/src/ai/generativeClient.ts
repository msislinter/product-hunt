import { GoogleGenAI, type Schema } from '@google/genai';
import {
  DEFAULT_COMPILER_MODEL,
  FALLBACK_GENERATIVE_MODELS,
  getAiModelConfig,
} from '../env.js';

export interface StructuredGenerateRequest {
  model?: string;
  systemInstruction?: string;
  prompt: string;
  responseSchema: Schema;
  temperature?: number;
  timeoutMs?: number;
}

export interface StructuredGenerateResult<T = unknown> {
  data: T;
  rawText: string;
  modelId: string;
  inputTokens: number;
  outputTokens: number;
}

export interface GenerativeClient {
  generateStructuredJson<T = unknown>(
    req: StructuredGenerateRequest,
  ): Promise<StructuredGenerateResult<T>>;
}

export interface GeminiGenerativeClientOptions {
  apiKey?: string;
  defaultModel?: string;
  fallbackModels?: string[];
  maxRetriesPerModel?: number;
  baseDelayMs?: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getStatus(err: unknown): number | undefined {
  if (err && typeof err === 'object' && 'status' in err) {
    const s = (err as { status?: unknown }).status;
    return typeof s === 'number' ? s : undefined;
  }
  return undefined;
}

function isTransient(err: unknown): boolean {
  const status = getStatus(err);
  if (status === 429 || status === 500 || status === 502 || status === 503 || status === 504) {
    return true;
  }
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    msg.includes('high demand') ||
    msg.includes('unavailable') ||
    msg.includes('aborted') ||
    msg.includes('timeout') ||
    msg.includes('rate limit')
  );
}

function isModelUnavailable(err: unknown): boolean {
  const status = getStatus(err);
  if (status === 404) return true;
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return msg.includes('no longer available') || msg.includes('not found');
}

export class GeminiGenerativeClient implements GenerativeClient {
  private readonly ai: GoogleGenAI;
  private readonly defaultModel: string;
  private readonly fallbackModels: string[];
  private readonly maxRetriesPerModel: number;
  private readonly baseDelayMs: number;

  constructor(options: GeminiGenerativeClientOptions = {}) {
    const cfg = getAiModelConfig({
      apiKey: options.apiKey,
      compilerModel: options.defaultModel,
    });
    if (!cfg.apiKey) {
      throw new Error(
        'GEMINI_API_KEY is not configured. Set GEMINI_API_KEY in .env or pass apiKey.',
      );
    }
    this.ai = new GoogleGenAI({
      apiKey: cfg.apiKey,
      httpOptions: { apiVersion: 'v1beta' },
    });
    this.defaultModel = options.defaultModel ?? cfg.compilerModel ?? DEFAULT_COMPILER_MODEL;
    this.fallbackModels = options.fallbackModels ?? [...FALLBACK_GENERATIVE_MODELS];
    this.maxRetriesPerModel = options.maxRetriesPerModel ?? 2;
    this.baseDelayMs = options.baseDelayMs ?? 500;
  }

  async generateStructuredJson<T = unknown>(
    req: StructuredGenerateRequest,
  ): Promise<StructuredGenerateResult<T>> {
    const candidates = Array.from(
      new Set([req.model ?? this.defaultModel, ...this.fallbackModels].filter(Boolean)),
    );

    let lastError: unknown;

    for (const modelId of candidates) {
      for (let attempt = 0; attempt <= this.maxRetriesPerModel; attempt++) {
        try {
          const resp = await this.ai.models.generateContent({
            model: modelId,
            contents: req.prompt,
            config: {
              systemInstruction: req.systemInstruction,
              responseMimeType: 'application/json',
              responseSchema: req.responseSchema,
              temperature: req.temperature ?? 0.2,
              abortSignal: AbortSignal.timeout(req.timeoutMs ?? 25_000),
            },
          });

          const rawText = resp.text ?? '';
          if (!rawText.trim()) {
            throw new Error(`Empty JSON response from ${modelId}`);
          }

          const data = JSON.parse(rawText) as T;
          return {
            data,
            rawText,
            modelId,
            inputTokens: resp.usageMetadata?.promptTokenCount ?? 0,
            outputTokens: resp.usageMetadata?.candidatesTokenCount ?? 0,
          };
        } catch (err) {
          lastError = err;
          if (isModelUnavailable(err)) {
            // Immediately try next fallback model (e.g. if .env still had deprecated gemini-2.5-flash)
            break;
          }
          if (attempt < this.maxRetriesPerModel && isTransient(err)) {
            await sleep(this.baseDelayMs * Math.pow(2, attempt));
            continue;
          }
          if (isTransient(err)) {
            // Move to next fallback model after exhausting retries on this model
            break;
          }
          throw err;
        }
      }
    }

    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }
}

export function createGenerativeClient(
  options?: GeminiGenerativeClientOptions,
): GenerativeClient {
  return new GeminiGenerativeClient(options);
}
