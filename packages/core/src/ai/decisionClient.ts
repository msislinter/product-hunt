import { GoogleGenAI, type Decisions } from '@google/genai';
import { getAiModelConfig, DEFAULT_DECISION_MODEL } from '../env.js';

export type DecisionAnswer = Decisions.Answer;
export type DecisionNoulAnswer = Decisions.NoulAnswer;
export type DecisionChoiceAnswer = Decisions.ChoiceAnswer;
export type DecisionScoreAnswer = Decisions.ScoreAnswer;
export type DecisionQuestion = Decisions.Question;
export type DecisionInputBlock = Decisions.DecisionInputContent;

export interface DecisionUsage {
  inputTokens: number;
  outputTokens: number;
  byModality: Array<{ modality: string; tokens: number }>;
}

export interface DecisionCallRequest {
  model?: string;
  input: DecisionInputBlock | DecisionInputBlock[] | string;
  questions: Record<string, DecisionQuestion>;
}

export interface DecisionCallResult {
  answers: Record<string, DecisionAnswer>;
  usage: DecisionUsage;
  modelId: string;
  blockedBySafety: boolean;
  safetyReason?: string;
}

export interface DecisionClient {
  createDecision(req: DecisionCallRequest): Promise<DecisionCallResult>;
}

export interface GeminiDecisionClientOptions {
  apiKey?: string;
  model?: string;
  maxRetries?: number;
  baseDelayMs?: number;
}

const SAFETY_ERROR_CODES = new Set([
  'safety',
  'prohibited_content',
  'blocklist',
  'image_safety',
  'content_blocked',
]);

const ALLOWED_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/bmp',
]);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractErrorInfo(err: unknown): {
  status?: number;
  code?: string;
  message: string;
} {
  if (err && typeof err === 'object') {
    const e = err as Record<string, unknown>;
    const status = typeof e.status === 'number' ? e.status : undefined;
    const message = typeof e.message === 'string' ? e.message : String(err);
    let code: string | undefined;
    if (typeof e.code === 'string') {
      code = e.code;
    } else if (message.includes('{')) {
      try {
        const jsonStart = message.indexOf('{');
        const parsed = JSON.parse(message.slice(jsonStart)) as {
          error?: { code?: string | number; status?: string };
        };
        if (typeof parsed.error?.code === 'string') {
          code = parsed.error.code;
        }
      } catch {
        // Ignore parse failures
      }
    }
    return { status, code, message };
  }
  return { message: String(err) };
}

function isRetryableError(info: { status?: number; message: string }): boolean {
  if (info.status === 429 || info.status === 500 || info.status === 502 || info.status === 503 || info.status === 504) {
    return true;
  }
  const msg = info.message.toLowerCase();
  return (
    msg.includes('rate limit') ||
    msg.includes('temporarily unavailable') ||
    msg.includes('high demand') ||
    msg.includes('econnreset') ||
    msg.includes('etimedout') ||
    msg.includes('fetch failed')
  );
}

/**
 * Strips any SDK-attached non-answer metadata and returns plain serializable answer objects.
 */
function sanitizeAnswers(
  raw: Record<string, DecisionAnswer> | undefined,
): Record<string, DecisionAnswer> {
  if (!raw) return {};
  const clean: Record<string, DecisionAnswer> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!v || typeof v !== 'object') continue;
    if (v.type === 'noul') {
      clean[k] = { type: 'noul', noul: v.noul, confidence: v.confidence };
    } else if (v.type === 'choice') {
      clean[k] = {
        type: 'choice',
        choice: v.choice,
        probabilities: { ...v.probabilities },
        confidence: v.confidence,
      };
    } else if (v.type === 'score') {
      clean[k] = {
        type: 'score',
        score: v.score,
        probabilities: { ...v.probabilities },
        legend: { ...v.legend },
        confidence: v.confidence,
      };
    }
  }
  return clean;
}

export class GeminiDecisionClient implements DecisionClient {
  private readonly ai: GoogleGenAI;
  private readonly defaultModel: string;
  private readonly maxRetries: number;
  private readonly baseDelayMs: number;

  constructor(options: GeminiDecisionClientOptions = {}) {
    const cfg = getAiModelConfig({
      apiKey: options.apiKey,
      decisionModel: options.model,
    });
    if (!cfg.apiKey) {
      throw new Error(
        'GEMINI_API_KEY is not configured. Set GEMINI_API_KEY in .env or pass apiKey to GeminiDecisionClient.',
      );
    }
    this.ai = new GoogleGenAI({
      apiKey: cfg.apiKey,
      httpOptions: { apiVersion: 'v1beta' },
    });
    this.defaultModel = cfg.decisionModel || DEFAULT_DECISION_MODEL;
    this.maxRetries = options.maxRetries ?? 3;
    this.baseDelayMs = options.baseDelayMs ?? 600;
  }

  async createDecision(req: DecisionCallRequest): Promise<DecisionCallResult> {
    const modelId = req.model ?? this.defaultModel;
    let lastError: unknown;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        const res = await this.ai.decisions.create({
          model: modelId,
          input: req.input,
          questions: req.questions,
        });

        const byModality = (res.usage?.input_tokens_by_modality ?? []).map(
          (m) => ({
            modality: String(m.modality ?? 'unknown'),
            tokens: typeof m.tokens === 'number' ? m.tokens : 0,
          }),
        );

        return {
          answers: sanitizeAnswers(res.answers),
          usage: {
            inputTokens: res.usage?.total_input_tokens ?? res.usage?.total_tokens ?? 0,
            outputTokens: res.usage?.total_output_tokens ?? 0,
            byModality,
          },
          modelId,
          blockedBySafety: false,
        };
      } catch (err) {
        lastError = err;
        const info = extractErrorInfo(err);
        if (
          info.status === 400 &&
          info.code &&
          SAFETY_ERROR_CODES.has(info.code)
        ) {
          return {
            answers: {},
            usage: { inputTokens: 0, outputTokens: 0, byModality: [] },
            modelId,
            blockedBySafety: true,
            safetyReason: info.code,
          };
        }

        if (attempt < this.maxRetries && isRetryableError(info)) {
          const jitter = Math.floor(Math.random() * 250);
          await sleep(this.baseDelayMs * Math.pow(2, attempt) + jitter);
          continue;
        }
        throw err;
      }
    }

    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }
}

export function createDecisionClient(
  options?: GeminiDecisionClientOptions,
): DecisionClient {
  return new GeminiDecisionClient(options);
}

/**
 * Safely downloads an image URL and returns an inline base64 ImageContent block
 * for Gemini Decision 1. Returns null if the URL is invalid, unreachable, or too large.
 */
export async function fetchImageAsDecisionBlock(
  imageUrl: string,
  resolution: 'low' | 'medium' | 'high' = 'low',
  fetchFn: typeof fetch = fetch,
): Promise<DecisionInputBlock | null> {
  try {
    const parsed = new URL(imageUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }

    const resp = await fetchFn(imageUrl, {
      signal: AbortSignal.timeout(5000),
      headers: {
        Accept: 'image/jpeg,image/png,image/webp,*/*;q=0.8',
        'User-Agent': 'Mozilla/5.0 (compatible; product-hunt/1.0; +https://github.com/msislinter/product-hunt)',
      },
    });
    if (!resp.ok) return null;

    const rawMime = (resp.headers.get('content-type') ?? '')
      .split(';')[0]
      ?.trim()
      .toLowerCase();

    const inferredMime =
      rawMime && ALLOWED_IMAGE_MIMES.has(rawMime)
        ? rawMime
        : imageUrl.toLowerCase().endsWith('.png')
          ? 'image/png'
          : imageUrl.toLowerCase().endsWith('.webp')
            ? 'image/webp'
            : 'image/jpeg';

    const arrayBuf = await resp.arrayBuffer();
    // Cap at 4 MiB per image
    if (arrayBuf.byteLength === 0 || arrayBuf.byteLength > 4 * 1024 * 1024) {
      return null;
    }

    return {
      type: 'image',
      data: Buffer.from(arrayBuf).toString('base64'),
      mime_type: inferredMime as 'image/jpeg' | 'image/png' | 'image/webp',
      resolution,
    };
  } catch {
    return null;
  }
}
