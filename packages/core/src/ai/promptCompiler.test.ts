import { describe, expect, it } from 'vitest';
import type { GenerativeClient } from './generativeClient.js';
import {
  compileHuntPrompt,
  deriveShortModelTag,
  enrichShortModelTags,
  extractSkuCodes,
} from './promptCompiler.js';

describe('promptCompiler search tag enrichment', () => {
  it('deriveShortModelTag strips English category filler words while preserving brand + model', () => {
    expect(deriveShortModelTag('Xiaomi Vacuum Cleaner G30 Max')).toBe(
      'Xiaomi G30 Max',
    );
    expect(deriveShortModelTag('Elegoo Centauri Carbon 2 3D Printer')).toBe(
      'Elegoo Centauri Carbon 2',
    );
    expect(deriveShortModelTag('Sony WH-1000XM5 Wireless Headphones')).toBe(
      'Sony WH-1000XM5',
    );
    expect(deriveShortModelTag('Roborock S8 MaxV Ultra Robot Vacuum')).toBe(
      'Roborock S8 MaxV Ultra',
    );
    expect(deriveShortModelTag('Dell Monitor')).toBeNull();
  });

  it('extractSkuCodes extracts uppercase alphanumeric SKU codes without false positives', () => {
    expect(
      extractSkuCodes([
        'Xiaomi Vacuum Cleaner G30 Max',
        'BHR08C6EU',
        'xiaomi g30 max bhr08c6eu',
        'Sony WH-1000XM5',
        'LG 27GR95QE',
        '3D printer',
      ]),
    ).toEqual(['BHR08C6EU', 'WH-1000XM5', '27GR95QE']);
  });

  it('enrichShortModelTags turns "Xiaomi Vacuum Cleaner G30 Max" into "Xiaomi G30 Max", deduplicates case-insensitively, and caps cleanly', () => {
    const tags = enrichShortModelTags(
      'Xiaomi Vacuum Cleaner G30 Max',
      [
        'Xiaomi Vacuum Cleaner G30 Max',
        'xiaomi g30 max',
        'G30 Max',
        'Xiaomi štapni usisivač G30 Max',
        'Tag 5',
        'Tag 6',
        'Tag 7',
        'Tag 8',
        'Tag 9',
      ],
      { extraSkus: ['BHR08C6EU'], maxTags: 8 },
    );

    expect(tags).toContain('Xiaomi G30 Max');
    expect(tags).toContain('BHR08C6EU');
    expect(tags.length).toBeLessThanOrEqual(8);
    // Case-insensitive dedupe: only one variant of "Xiaomi G30 Max"
    const matching = tags.filter((t) => t.toLowerCase() === 'xiaomi g30 max');
    expect(matching).toHaveLength(1);
  });

  it('compileHuntPrompt enriches short model tags and propagates SKU codes from KP to all 4 sources', async () => {
    const mockClient: GenerativeClient = {
      async generateStructuredJson() {
        return {
          data: {
            title: 'Xiaomi G30 Max Hunt',
            referencePriceEur: 320,
            summary: 'Cordless stick vacuum deal hunt',
            mustHaves: ['new or like new'],
            niceToHaves: ['warranty'],
            dealBreakers: ['broken battery'],
            negativeKeywords: ['filter', 'cetka'],
            hardStretchMaxEur: 300,
            relevanceTrueDescription: 'Xiaomi G30 Max cordless vacuum',
            relevanceFalseDescription: 'Filters, brushes, or different models',
            conditionFitInstructions: 'Prefer brand new or sealed',
            promptFitInstructions: 'Matches Xiaomi G30 Max',
            exactVariantInstructions: 'G30 Max only, not G20',
            redFlagsInstructions: 'Missing charger or damaged battery',
            targets: [
              {
                slug: 'xiaomi_g30_max',
                modelName: 'Xiaomi Vacuum Cleaner G30 Max',
                role: 'primary',
                origin: 'prompt',
                referencePriceEur: 320,
                maxBudgetEur: 280,
                alertThreshold: 78,
                kpKeywords: [
                  'Xiaomi Vacuum Cleaner G30 Max',
                  'BHR08C6EU',
                  'xiaomi usisivac g30 max',
                ],
                eponudaKeywords: ['Xiaomi Vacuum Cleaner G30 Max'],
                ananasKeywords: ['Xiaomi Vacuum Cleaner G30 Max'],
                gigatronKeywords: ['Xiaomi Vacuum Cleaner G30 Max'],
              },
            ],
          } as never,
          rawText: '{}',
          modelId: 'gemini-test',
          inputTokens: 120,
          outputTokens: 60,
        };
      },
    };

    const { plan } = await compileHuntPrompt(
      { userPrompt: 'Looking for Xiaomi Vacuum Cleaner G30 Max (BHR08C6EU) under 280 EUR' },
      { generativeClient: mockClient },
    );

    const target = plan.targets[0]!;
    for (const sourceId of ['kp', 'eponuda', 'ananas', 'gigatron'] as const) {
      const kws = target.sourceQueries[sourceId]?.keywords ?? [];
      expect(kws, `${sourceId} should include short tag`).toContain(
        'Xiaomi G30 Max',
      );
      expect(kws, `${sourceId} should include SKU`).toContain('BHR08C6EU');
      expect(kws.length).toBeLessThanOrEqual(8);
    }
  });
});
