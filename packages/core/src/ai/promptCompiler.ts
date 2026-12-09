import { Type, type Schema } from '@google/genai';
import {
  logDecisionEvaluation,
  TARGET_ROLES,
  type CompiledRubric,
  type Database,
  type HuntGoalProfile,
  type SearchDepth,
  type SellerPreference,
  type SourceQueries,
  type TargetRole,
} from '@product-hunt/db';
import { z } from 'zod';
import { getAiModelConfig } from '../env.js';
import { normalizeSerbianText } from '../fingerprinting/fingerprint.js';
import {
  createGenerativeClient,
  type GenerativeClient,
} from './generativeClient.js';

export interface CompileHuntPromptInput {
  userPrompt: string;
  officialUrl?: string | null;
  referencePriceEur?: number | null;
  goalProfile?: HuntGoalProfile;
  searchDepth?: SearchDepth;
  patienceLevel?: number;
  watchUnpricedLeads?: boolean;
  enabledSources?: string[] | null;
  sellerPreference?: SellerPreference;
}

export interface CompiledTargetPlan {
  slug: string;
  modelName: string;
  role: TargetRole;
  origin: 'prompt' | 'ai_suggested';
  officialUrl: string | null;
  referencePriceEur: number | null;
  maxBudgetEur: number | null;
  alertThreshold: number;
  sourceQueries: SourceQueries;
}

export interface CompiledHuntPlan {
  title: string;
  referencePriceEur: number | null;
  goalProfile: HuntGoalProfile;
  searchDepth: SearchDepth;
  patienceLevel: number;
  watchUnpricedLeads: boolean;
  enabledSources: string[] | null;
  sellerPreference: SellerPreference;
  rubric: CompiledRubric;
  targets: CompiledTargetPlan[];
}

export interface CompileHuntPromptOptions {
  generativeClient?: GenerativeClient;
  model?: string;
  db?: Database;
  huntId?: string;
  planVersion?: number;
  fetchFn?: typeof fetch;
}

const sourceQuerySpecSchema = z.object({
  keywords: z.array(z.string().min(1)).min(1).max(12),
  negativeKeywords: z.array(z.string()).optional(),
  categoryIds: z.array(z.string()).optional(),
  categoryUrls: z.array(z.string()).optional(),
  priceFromEur: z.number().nonnegative().nullable().optional(),
  priceToEur: z.number().positive().nullable().optional(),
});

const compiledTargetSchema = z.object({
  slug: z.string().min(1).max(60),
  modelName: z.string().min(1).max(140),
  role: z.enum(TARGET_ROLES),
  origin: z.enum(['prompt', 'ai_suggested']).default('prompt'),
  officialUrl: z.string().url().nullable().optional(),
  referencePriceEur: z.number().positive().nullable().optional(),
  maxBudgetEur: z.number().positive().nullable().optional(),
  alertThreshold: z.number().int().min(40).max(99),
  kpKeywords: z.array(z.string().min(1)).min(1).max(10),
  kpCategoryHints: z.array(z.string()).optional(),
  eponudaKeywords: z.array(z.string().min(1)).min(1).max(8),
  ananasKeywords: z.array(z.string().min(1)).min(1).max(8).optional(),
  gigatronKeywords: z.array(z.string().min(1)).min(1).max(8).optional(),
});

const compiledPlanWireSchema = z.object({
  title: z.string().min(2).max(120),
  referencePriceEur: z.number().positive().nullable().optional(),
  summary: z.string().min(5).max(500),
  mustHaves: z.array(z.string().min(1)).max(12),
  niceToHaves: z.array(z.string().min(1)).max(12),
  dealBreakers: z.array(z.string().min(1)).max(12),
  negativeKeywords: z.array(z.string().min(1)).max(25),
  hardStretchMaxEur: z.number().positive().nullable().optional(),
  kpCategoryHints: z.array(z.string()).optional(),
  relevanceTrueDescription: z.string().min(5).max(300),
  relevanceFalseDescription: z.string().min(5).max(300),
  conditionFitInstructions: z.string().min(5).max(300),
  promptFitInstructions: z.string().min(5).max(300),
  exactVariantInstructions: z.string().min(5).max(300),
  redFlagsInstructions: z.string().min(5).max(300),
  targets: z.array(compiledTargetSchema).min(1).max(8),
});

const COMPILED_PLAN_RESPONSE_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    title: { type: Type.STRING },
    referencePriceEur: { type: Type.NUMBER, nullable: true },
    summary: { type: Type.STRING },
    mustHaves: { type: Type.ARRAY, items: { type: Type.STRING } },
    niceToHaves: { type: Type.ARRAY, items: { type: Type.STRING } },
    dealBreakers: { type: Type.ARRAY, items: { type: Type.STRING } },
    negativeKeywords: { type: Type.ARRAY, items: { type: Type.STRING } },
    hardStretchMaxEur: { type: Type.NUMBER, nullable: true },
    kpCategoryHints: { type: Type.ARRAY, items: { type: Type.STRING } },
    relevanceTrueDescription: { type: Type.STRING },
    relevanceFalseDescription: { type: Type.STRING },
    conditionFitInstructions: { type: Type.STRING },
    promptFitInstructions: { type: Type.STRING },
    exactVariantInstructions: { type: Type.STRING },
    redFlagsInstructions: { type: Type.STRING },
    targets: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          slug: { type: Type.STRING },
          modelName: { type: Type.STRING },
          role: {
            type: Type.STRING,
            enum: ['primary', 'alternative', 'stretch', 'discovery'],
          },
          origin: {
            type: Type.STRING,
            enum: ['prompt', 'ai_suggested'],
          },
          officialUrl: { type: Type.STRING, nullable: true },
          referencePriceEur: { type: Type.NUMBER, nullable: true },
          maxBudgetEur: { type: Type.NUMBER, nullable: true },
          alertThreshold: { type: Type.INTEGER },
          kpKeywords: { type: Type.ARRAY, items: { type: Type.STRING } },
          kpCategoryHints: { type: Type.ARRAY, items: { type: Type.STRING } },
          eponudaKeywords: { type: Type.ARRAY, items: { type: Type.STRING } },
          ananasKeywords: { type: Type.ARRAY, items: { type: Type.STRING } },
          gigatronKeywords: { type: Type.ARRAY, items: { type: Type.STRING } },
        },
        required: [
          'slug',
          'modelName',
          'role',
          'origin',
          'alertThreshold',
          'kpKeywords',
          'eponudaKeywords',
        ],
      },
    },
  },
  required: [
    'title',
    'summary',
    'mustHaves',
    'niceToHaves',
    'dealBreakers',
    'negativeKeywords',
    'relevanceTrueDescription',
    'relevanceFalseDescription',
    'conditionFitInstructions',
    'promptFitInstructions',
    'exactVariantInstructions',
    'redFlagsInstructions',
    'targets',
  ],
};

function isSafePublicHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '0.0.0.0' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      /^169\.254\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Safely fetches an optional official product page and extracts readable plain text
 * (up to 6,000 chars) to ground MSRP and specs in Stage 0.
 */
export async function fetchOfficialUrlSnippet(
  url: string,
  fetchFn: typeof fetch = fetch,
): Promise<string | null> {
  if (!isSafePublicHttpUrl(url)) return null;
  try {
    const resp = await fetchFn(url, {
      signal: AbortSignal.timeout(8000),
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; product-hunt/1.0; +https://github.com/msislinter/product-hunt)',
        Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9',
      },
    });
    if (!resp.ok) return null;
    const html = await resp.text();
    const cleaned = html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/\s+/g, ' ')
      .trim();
    return cleaned.slice(0, 6000) || null;
  } catch {
    return null;
  }
}

const PRODUCT_CATEGORY_FILLERS = [
  'cordless stick vacuum cleaner',
  'cordless vacuum cleaner',
  'stick vacuum cleaner',
  'robot vacuum cleaner',
  'handheld vacuum cleaner',
  'wireless headphones',
  'gaming laptop',
  'espresso machine',
  'coffee machine',
  'vacuum cleaner',
  'cordless vacuum',
  'stick vacuum',
  'robot vacuum',
  '3d printer',
  'air fryer',
  'smart watch',
  'smartwatch',
  'television',
  'monitor',
  'printer',
] as const;

const SKU_TOKEN_REGEX =
  /\b(?=[A-Z0-9-]{6,20}\b)(?=(?:.*[A-Z]){2,})(?=(?:.*\d){2,})[A-Z0-9]+(?:-[A-Z0-9]+)*\b/g;

function normalizeKeywordKey(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * Extracts uppercase alphanumeric manufacturer SKU/model codes (e.g. "BHR08C6EU", "27GR95QE", "WH-1000XM5")
 * from a list of keyword strings or product names.
 */
export function extractSkuCodes(texts: string[]): string[] {
  const seen = new Set<string>();
  const skus: string[] = [];
  for (const text of texts) {
    if (!text) continue;
    const matches = text.match(SKU_TOKEN_REGEX);
    if (!matches) continue;
    for (const raw of matches) {
      const code = raw.trim();
      const key = code.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        skus.push(code);
      }
    }
  }
  return skus;
}

/**
 * Strips common English product-category filler phrases from a model name
 * (e.g. "Xiaomi Vacuum Cleaner G30 Max" -> "Xiaomi G30 Max") to improve recall
 * on Serbian retail search engines.
 */
export function deriveShortModelTag(modelName: string): string | null {
  let cleaned = modelName.trim().replace(/\s+/g, ' ');
  if (!cleaned) return null;

  for (const filler of PRODUCT_CATEGORY_FILLERS) {
    const escaped = filler.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`\\b${escaped}\\b`, 'gi');
    cleaned = cleaned.replace(re, ' ');
  }

  cleaned = cleaned
    .replace(/\s*[-–—/|,]+\s*$/g, '')
    .replace(/^\s*[-–—/|,]+\s*/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned || cleaned.length < 3) return null;
  const tokens = cleaned.split(/\s+/).filter(Boolean);
  const hasModelToken = tokens.some((tok) => /\d/.test(tok));
  if (tokens.length < 2 && !hasModelToken) {
    return null;
  }
  return cleaned;
}

/**
 * Deterministic Stage 0 post-processing safeguard:
 * - Produces a concise short brand+model tag by stripping English category filler words
 *   (e.g. "Xiaomi Vacuum Cleaner G30 Max" -> "Xiaomi G30 Max")
 * - Ensures the short tag and any known manufacturer SKU codes (e.g. "BHR08C6EU") are present
 * - Deduplicates case-insensitively and caps cleanly at `maxTags` (default 8)
 */
export function enrichShortModelTags(
  modelName: string,
  existingKeywords: string[],
  options: { extraSkus?: string[]; maxTags?: number } = {},
): string[] {
  const maxTags = Math.max(1, options.maxTags ?? 8);
  const shortTag = deriveShortModelTag(modelName);
  const skus = extractSkuCodes([
    modelName,
    ...existingKeywords,
    ...(options.extraSkus ?? []),
  ]);

  const seen = new Set<string>();
  const result: string[] = [];

  const pushUnique = (raw: string | null | undefined) => {
    if (!raw) return;
    const cleaned = raw.trim().replace(/\s+/g, ' ');
    if (!cleaned) return;
    const key = normalizeKeywordKey(cleaned);
    if (seen.has(key)) return;
    seen.add(key);
    result.push(cleaned);
  };

  // Prioritize the stripped short model tag if it removes filler from modelName
  const modelKey = normalizeKeywordKey(modelName);
  if (shortTag && normalizeKeywordKey(shortTag) !== modelKey) {
    pushUnique(shortTag);
  }

  for (const kw of existingKeywords) {
    pushUnique(kw);
  }

  // Fallback if shortTag matched modelName and wasn't in existingKeywords
  if (shortTag) {
    pushUnique(shortTag);
  }

  for (const sku of skus) {
    pushUnique(sku);
  }

  if (result.length <= maxTags) {
    return result;
  }

  // Cap at maxTags while guaranteeing shortTag and extracted SKU codes survive trimming
  const priorityKeys = new Set<string>();
  if (shortTag) priorityKeys.add(normalizeKeywordKey(shortTag));
  for (const sku of skus) priorityKeys.add(normalizeKeywordKey(sku));

  const kept: string[] = [];
  const keptKeys = new Set<string>();

  for (const tag of result) {
    if (kept.length >= maxTags) break;
    kept.push(tag);
    keptKeys.add(normalizeKeywordKey(tag));
  }

  const missingPriority = result.filter(
    (tag) =>
      priorityKeys.has(normalizeKeywordKey(tag)) &&
      !keptKeys.has(normalizeKeywordKey(tag)),
  );

  for (const pTag of missingPriority) {
    // Replace the last non-priority item in kept
    let replaceIdx = -1;
    for (let i = kept.length - 1; i >= 0; i--) {
      if (!priorityKeys.has(normalizeKeywordKey(kept[i]!))) {
        replaceIdx = i;
        break;
      }
    }
    if (replaceIdx >= 0) {
      kept.splice(replaceIdx, 1);
      kept.push(pTag);
      keptKeys.add(normalizeKeywordKey(pTag));
    }
  }

  return kept;
}

function sanitizeSlug(raw: string, fallbackIndex: number): string {
  const norm = normalizeSerbianText(raw).replace(/\s+/g, '_').replace(/[^a-z0-9_-]/g, '');
  const trimmed = norm.slice(0, 48);
  return trimmed.length >= 2 ? `target_${trimmed}` : `target_${fallbackIndex + 1}`;
}

function defaultAlertThresholdForRole(role: TargetRole, patienceLevel: number): number {
  const patienceOffset = Math.max(-6, Math.min(6, (patienceLevel - 3) * 3));
  const base =
    role === 'primary'
      ? 78
      : role === 'alternative'
        ? 84
        : role === 'stretch'
          ? 92
          : 88;
  return Math.max(60, Math.min(97, base + patienceOffset));
}

function toCompiledHuntPlan(
  wire: z.infer<typeof compiledPlanWireSchema>,
  input: CompileHuntPromptInput,
): CompiledHuntPlan {
  const goalProfile: HuntGoalProfile = input.goalProfile ?? 'best_new_deal';
  const searchDepth: SearchDepth = input.searchDepth ?? 'focused';
  const patienceLevel = Math.max(1, Math.min(5, input.patienceLevel ?? 3));
  const watchUnpricedLeads = input.watchUnpricedLeads ?? false;
  const enabledSources =
    Array.isArray(input.enabledSources) && input.enabledSources.length > 0
      ? Array.from(new Set(input.enabledSources))
      : null;
  const sellerPreference: SellerPreference = input.sellerPreference ?? 'all';

  const seenSlugs = new Set<string>();
  const targets: CompiledTargetPlan[] = wire.targets.map((t, idx) => {
    let slug = sanitizeSlug(t.slug || t.modelName, idx);
    while (seenSlugs.has(slug)) {
      slug = `${slug}_${idx + 1}`;
    }
    seenSlugs.add(slug);

    const numericKpCategoryIds = (t.kpCategoryHints ?? [])
      .map((hint) => hint.trim())
      .filter((hint) => /^\d+(?:\/\d+)?$/.test(hint));

    const baseEponuda = t.eponudaKeywords;
    const baseAnanas =
      t.ananasKeywords && t.ananasKeywords.length > 0
        ? t.ananasKeywords
        : baseEponuda;
    const baseGigatron =
      t.gigatronKeywords && t.gigatronKeywords.length > 0
        ? t.gigatronKeywords
        : baseEponuda;

    // Collect manufacturer SKU/model codes found across ANY source list (or modelName)
    // and propagate them across all four marketplace sources.
    const sharedSkus = extractSkuCodes([
      t.modelName,
      ...t.kpKeywords,
      ...baseEponuda,
      ...baseAnanas,
      ...baseGigatron,
    ]);

    const kpKeywords = enrichShortModelTags(t.modelName, t.kpKeywords, {
      extraSkus: sharedSkus,
      maxTags: 8,
    });
    const eponudaKeywords = enrichShortModelTags(t.modelName, baseEponuda, {
      extraSkus: sharedSkus,
      maxTags: 8,
    });
    const ananasKeywords = enrichShortModelTags(t.modelName, baseAnanas, {
      extraSkus: sharedSkus,
      maxTags: 8,
    });
    const gigatronKeywords = enrichShortModelTags(t.modelName, baseGigatron, {
      extraSkus: sharedSkus,
      maxTags: 8,
    });

    const kpSpec = sourceQuerySpecSchema.parse({
      keywords: kpKeywords,
      negativeKeywords: wire.negativeKeywords,
      categoryIds:
        numericKpCategoryIds.length > 0
          ? Array.from(new Set(numericKpCategoryIds))
          : undefined,
      priceToEur: t.maxBudgetEur ?? null,
    });
    const eponudaSpec = sourceQuerySpecSchema.parse({
      keywords: eponudaKeywords,
      priceToEur: t.maxBudgetEur ?? null,
    });
    const ananasSpec = sourceQuerySpecSchema.parse({
      keywords: ananasKeywords,
      priceToEur: t.maxBudgetEur ?? null,
    });
    const gigatronSpec = sourceQuerySpecSchema.parse({
      keywords: gigatronKeywords,
      priceToEur: t.maxBudgetEur ?? null,
    });
    const euShortTag = deriveShortModelTag(t.modelName) ?? t.modelName.trim();
    const euKeywords = enrichShortModelTags(t.modelName, [euShortTag], {
      extraSkus: sharedSkus,
      maxTags: 3,
    });
    const idealoSpec = sourceQuerySpecSchema.parse({
      keywords: euKeywords,
      priceToEur: t.maxBudgetEur ?? null,
    });
    const amazonSpec = sourceQuerySpecSchema.parse({
      keywords: euKeywords,
      priceToEur: t.maxBudgetEur ?? null,
    });
    const kleinanzeigenSpec = sourceQuerySpecSchema.parse({
      keywords: enrichShortModelTags(t.modelName, [t.modelName.trim()], {
        extraSkus: sharedSkus,
        maxTags: 8,
      }),
      negativeKeywords: wire.negativeKeywords,
      priceToEur: t.maxBudgetEur ?? null,
    });

    const threshold =
      t.alertThreshold >= 40 && t.alertThreshold <= 99
        ? t.alertThreshold
        : defaultAlertThresholdForRole(t.role, patienceLevel);

    return {
      slug,
      modelName: t.modelName.trim(),
      role: t.role,
      origin: t.origin,
      officialUrl: t.officialUrl ?? null,
      referencePriceEur: t.referencePriceEur ?? null,
      maxBudgetEur: t.maxBudgetEur ?? null,
      alertThreshold: threshold,
      sourceQueries: {
        kp: kpSpec,
        eponuda: eponudaSpec,
        ananas: ananasSpec,
        gigatron: gigatronSpec,
        idealo_de: idealoSpec,
        amazon_de: amazonSpec,
        kleinanzeigen: kleinanzeigenSpec,
      },
    };
  });

  // Ensure at least one primary target exists
  if (!targets.some((t) => t.role === 'primary') && targets[0]) {
    targets[0].role = 'primary';
  }

  const primaryRef =
    input.referencePriceEur ??
    wire.referencePriceEur ??
    targets.find((t) => t.role === 'primary')?.referencePriceEur ??
    null;

  const rubric: CompiledRubric = {
    summary: wire.summary,
    mustHaves: wire.mustHaves,
    niceToHaves: wire.niceToHaves,
    dealBreakers: wire.dealBreakers,
    negativeKeywords: wire.negativeKeywords,
    hardStretchMaxEur:
      wire.hardStretchMaxEur ??
      (targets.some((t) => t.maxBudgetEur !== null)
        ? Math.max(...targets.map((t) => t.maxBudgetEur ?? 0))
        : null),
    categoryHints: (() => {
      if (!wire.kpCategoryHints || wire.kpCategoryHints.length === 0) {
        return undefined;
      }
      const mapped = Array.from(
        new Set(
          wire.kpCategoryHints
            .map((hint) => {
              const trimmed = hint.trim();
              if (!trimmed) return null;
              if (/^\d+(?:\/\d+)?$/.test(trimmed)) return trimmed;
              const norm = normalizeSerbianText(trimmed);
              if (
                norm.includes('3d') &&
                (norm.includes('stampac') || norm.includes('printer'))
              ) {
                return '10/1381';
              }
              return trimmed;
            })
            .filter((v): v is string => Boolean(v)),
        ),
      );
      return mapped.length > 0 ? { kp: mapped } : undefined;
    })(),
    decisionCriteria: {
      relevance: {
        trueDescription: wire.relevanceTrueDescription,
        falseDescription: wire.relevanceFalseDescription,
      },
      conditionFit: {
        instructions: wire.conditionFitInstructions,
      },
      promptFit: {
        instructions: wire.promptFitInstructions,
      },
      exactVariant: {
        instructions: wire.exactVariantInstructions,
      },
      redFlags: {
        instructions: wire.redFlagsInstructions,
      },
    },
  };

  return {
    title: wire.title.trim(),
    referencePriceEur: primaryRef,
    goalProfile,
    searchDepth,
    patienceLevel,
    watchUnpricedLeads,
    enabledSources,
    sellerPreference,
    rubric,
    targets,
  };
}

const COMPILER_SYSTEM_INSTRUCTION = `You are the Stage 0 Hunt Plan Compiler for Product Hunt, a personal deal-hunting monitor targeting Serbian marketplaces: KupujemProdajem (KP, classifieds), ePonuda (Serbian retail price aggregator), Ananas (Serbian online marketplace/retail), and Gigatron (Serbian electronics retail).

Given a user's natural-language buying prompt (and optional official product page text), compile a structured JSON Hunt Plan:
1. Identify the Primary target model, plus optional Alternative targets and Stretch upgrade targets mentioned or strongly implied by the prompt. If Deep Search is enabled or the prompt is broad, you may include a 'discovery' target.
2. Estimate realistic EUR reference MSRP (referencePriceEur) and maxBudgetEur per target. Use the user's explicit prices when provided.
3. Set alertThreshold (0-100): primary ~76-82, alternative ~82-86, stretch ~90-95, discovery ~88-92 (adjust higher for higher patienceLevel 1..5).
4. Generate practical search queries (search tags) for EVERY target:
   - CRITICAL FOR RECALL ON SERBIAN STORES: Always include concise short brand + model tags (2-4 tokens) that OMIT English product-category filler words such as "Vacuum Cleaner", "3D Printer", "Wireless Headphones", "Gaming Laptop", "Coffee Machine", etc. For example, for "Xiaomi Vacuum Cleaner G30 Max", generate "Xiaomi G30 Max" and "G30 Max" (not just "Xiaomi Vacuum Cleaner G30 Max"); for "Elegoo Centauri Carbon 2 3D Printer", generate "Elegoo Centauri Carbon 2". Include these short tags across ALL retail stores (eponudaKeywords, ananasKeywords, gigatronKeywords) as well as kpKeywords.
   - CRITICAL FOR SKU MATCHING: Whenever a manufacturer SKU / model code is known or present in the prompt or official product page (e.g. "BHR08C6EU", "27GR95QE"), include that exact SKU code across ALL four sources: kpKeywords, eponudaKeywords, ananasKeywords, AND gigatronKeywords — never put SKUs in kpKeywords only.
   - kpKeywords: concise short brand + model tags, model nicknames, known SKU codes, AND Serbian/colloquial variants without diacritics (e.g. "3d stampac", "xiaomi g30 max", "BHR08C6EU") suitable for KupujemProdajem search.
   - kpCategoryHints: ONLY include exact numeric KupujemProdajem IDs in "categoryId" or "categoryId/groupId" format when certain (e.g. "10/1381" for 3D štampači i skeneri); otherwise leave empty — never put free-text Serbian category names into numeric categoryIds.
   - eponudaKeywords: concise short brand + model queries (2-4 tokens, no English filler words) plus known SKU codes for ePonuda (2-5 tags).
   - ananasKeywords: concise short brand + model queries plus Serbian/English variants and known SKU codes for Ananas (2-5 tags).
   - gigatronKeywords: concise short brand + model queries plus known SKU codes for Gigatron electronics store (2-5 tags).
   - negativeKeywords: accessories, consumables, spare parts, services (both English and Serbian, e.g. "filament", "mlaznica", "delovi", "futrola", "kabl", "filter", "cetka").
5. Craft crisp, positively-phrased decision criteria descriptions for Gemini Decision 1 (a calibrated classifier that never sees key names, only instructions & criteria).`;

/**
 * Stage 0: Compiles a natural-language buying prompt (+ optional official URL) into a structured HuntPlan.
 */
export async function compileHuntPrompt(
  input: CompileHuntPromptInput,
  options: CompileHuntPromptOptions = {},
): Promise<{ plan: CompiledHuntPlan; modelId: string; inputTokens: number; outputTokens: number }> {
  const cfg = getAiModelConfig({ compilerModel: options.model });
  const client =
    options.generativeClient ??
    createGenerativeClient({ defaultModel: cfg.compilerModel });

  let officialText: string | null = null;
  if (input.officialUrl) {
    officialText = await fetchOfficialUrlSnippet(input.officialUrl, options.fetchFn);
  }

  const promptParts = [
    `User Buying Prompt:\n${input.userPrompt}`,
    `Goal Profile: ${input.goalProfile ?? 'best_new_deal'}`,
    `Search Depth: ${input.searchDepth ?? 'focused'}`,
    `Patience Level (1=eager, 5=ultra-patient): ${input.patienceLevel ?? 3}`,
    `Watch Unpriced/Kontakt Leads: ${input.watchUnpricedLeads ? 'yes' : 'no'}`,
    `Active Marketplace Sources: ${
      Array.isArray(input.enabledSources) && input.enabledSources.length > 0
        ? input.enabledSources.join(', ')
        : 'all (kp, eponuda, ananas, gigatron)'
    }`,
    `Seller Preference: ${input.sellerPreference ?? 'all'}`,
  ];
  if (input.referencePriceEur) {
    promptParts.push(`User-Provided Reference Price (EUR): ${input.referencePriceEur}`);
  }
  if (input.officialUrl) {
    promptParts.push(`Official Reference URL: ${input.officialUrl}`);
  }
  if (officialText) {
    promptParts.push(`Extracted Official Page Snippet (grounding for specs & MSRP):\n${officialText}`);
  }

  const res = await client.generateStructuredJson<unknown>({
    model: cfg.compilerModel,
    systemInstruction: COMPILER_SYSTEM_INSTRUCTION,
    prompt: promptParts.join('\n\n'),
    responseSchema: COMPILED_PLAN_RESPONSE_SCHEMA,
    temperature: 0.2,
  });

  const validated = compiledPlanWireSchema.parse(res.data);
  const plan = toCompiledHuntPlan(validated, input);

  if (options.db && options.huntId) {
    await logDecisionEvaluation(options.db, {
      huntId: options.huntId,
      offerId: null,
      stage: 'stage0_compile',
      planVersion: options.planVersion ?? 1,
      modelId: res.modelId,
      answersJson: {
        compiledTitle: plan.title,
        targetCount: plan.targets.length,
        targetSlugs: plan.targets.map((t) => t.slug),
      },
      inputTokens: res.inputTokens,
      outputTokens: res.outputTokens,
    });
  }

  return {
    plan,
    modelId: res.modelId,
    inputTokens: res.inputTokens,
    outputTokens: res.outputTokens,
  };
}

/**
 * Conversational refinement of an existing CompiledHuntPlan (Flow 1 step 3 / Flow 3 living prompts).
 */
export async function refineHuntPlan(
  currentPlan: Omit<CompiledHuntPlan, 'sellerPreference'> & {
    sellerPreference?: SellerPreference;
  },
  userFeedback: string,
  options: CompileHuntPromptOptions = {},
): Promise<{ plan: CompiledHuntPlan; modelId: string; inputTokens: number; outputTokens: number }> {
  const cfg = getAiModelConfig({ compilerModel: options.model });
  const client =
    options.generativeClient ??
    createGenerativeClient({ defaultModel: cfg.compilerModel });

  const prompt = [
    `Current Compiled Hunt Plan (JSON):`,
    JSON.stringify(currentPlan, null, 2),
    `User Refinement Request:`,
    userFeedback,
    `Return the full updated Hunt Plan preserving unaffected targets and settings while faithfully applying the user's changes.`,
  ].join('\n\n');

  const res = await client.generateStructuredJson<unknown>({
    model: cfg.compilerModel,
    systemInstruction: COMPILER_SYSTEM_INSTRUCTION,
    prompt,
    responseSchema: COMPILED_PLAN_RESPONSE_SCHEMA,
    temperature: 0.15,
  });

  const validated = compiledPlanWireSchema.parse(res.data);
  const plan = toCompiledHuntPlan(validated, {
    userPrompt: userFeedback,
    referencePriceEur: currentPlan.referencePriceEur,
    goalProfile: currentPlan.goalProfile,
    searchDepth: currentPlan.searchDepth,
    patienceLevel: currentPlan.patienceLevel,
    watchUnpricedLeads: currentPlan.watchUnpricedLeads,
    enabledSources: currentPlan.enabledSources ?? null,
    sellerPreference: currentPlan.sellerPreference ?? 'all',
  });

  if (options.db && options.huntId) {
    await logDecisionEvaluation(options.db, {
      huntId: options.huntId,
      offerId: null,
      stage: 'stage0_compile',
      planVersion: options.planVersion ?? 1,
      modelId: res.modelId,
      answersJson: {
        refined: true,
        feedback: userFeedback,
        compiledTitle: plan.title,
        targetCount: plan.targets.length,
      },
      inputTokens: res.inputTokens,
      outputTokens: res.outputTokens,
    });
  }

  return {
    plan,
    modelId: res.modelId,
    inputTokens: res.inputTokens,
    outputTokens: res.outputTokens,
  };
}
