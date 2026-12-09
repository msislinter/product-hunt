import {
  closeDb,
  createHunt,
  createHuntTarget,
  deleteHunt,
  getDb,
  getOfferById,
  listFeedbackRulesByHunt,
  listOffersByHunt,
  updateOffer,
  upsertOfferCard,
  type Database,
} from '@product-hunt/db';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DecisionCallResult, DecisionClient } from '../ai/decisionClient.js';
import { applyOfferFeedback } from '../pipeline/feedback.js';
import { runHuntScan } from '../pipeline/runHuntScan.js';
import { runTier0Filter, type Tier0Context } from '../pipeline/tier0Filter.js';
import { recomputeHuntTop5 } from '../scoring/leaderboard.js';
import type { NormalizedCard, NormalizedDetail, SourceAdapter } from '../sources/types.js';
import {
  computeDHashFromBuffer,
  computeDHashFromUrl,
  computeTitleSimilarity,
  detectStealthRepost,
  hammingDistance64,
  isPerceptualMatch,
} from './photoHash.js';

/**
 * Generates a rich synthetic RGB image buffer with distinct horizontal/vertical luminance structure
 * so 64-bit dHash captures realistic spatial gradients.
 */
async function createSyntheticImage(
  variant: 'printer_photo' | 'different_scene',
  width = 320,
  height = 240,
): Promise<Buffer> {
  const raw = Buffer.alloc(width * height * 3);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 3;
      const nx = x / width;
      const ny = y / height;

      let r: number;
      let g: number;
      let b: number;

      if (variant === 'printer_photo') {
        // Structured studio-like scene: bright left wall, dark printer body in center, shelf on right
        const wave = Math.sin(nx * Math.PI * 3) * 45 + Math.cos(ny * Math.PI * 2) * 30;
        const inBody = nx > 0.22 && nx < 0.72 && ny > 0.18 && ny < 0.85;
        const inWindow = nx > 0.32 && nx < 0.62 && ny > 0.32 && ny < 0.68;
        const inTopUnit = nx > 0.25 && nx < 0.7 && ny > 0.05 && ny < 0.2;

        if (inWindow) {
          r = 185 + nx * 40;
          g = 195 + ny * 35;
          b = 215;
        } else if (inBody) {
          r = 35 + nx * 30;
          g = 40 + ny * 25;
          b = 48;
        } else if (inTopUnit) {
          r = 210 - nx * 40;
          g = 160 + ny * 30;
          b = 90;
        } else {
          r = 160 + wave + (1 - nx) * 55;
          g = 155 + wave + ny * 35;
          b = 150 + wave;
        }
      } else {
        // Completely different high-contrast inverted / diagonal checkerboard + opposite horizontal gradient
        const checker =
          (Math.floor(nx * 6) + Math.floor(ny * 5)) % 2 === 0 ? 235 : 20;
        const diag = Math.cos(nx * Math.PI * 5 + ny * Math.PI * 3) * 60;
        r = nx * 230 + diag * 0.4;
        g = checker * 0.7 + (1 - ny) * 60;
        b = 240 - checker * 0.6;
      }

      raw[idx] = Math.max(0, Math.min(255, Math.round(r)));
      raw[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
      raw[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
    }
  }

  return sharp(raw, { raw: { width, height, channels: 3 } }).png().toBuffer();
}

describe('Perceptual photo hashing (dHash) and stealth repost detection', () => {
  it('matches identical, resized, recompressed, and slightly cropped images, and rejects completely different images', async () => {
    const originalPng = await createSyntheticImage('printer_photo', 320, 240);
    const differentPng = await createSyntheticImage('different_scene', 320, 240);

    const resizedPng = await sharp(originalPng).resize(160, 120).png().toBuffer();
    const recompressedJpg = await sharp(originalPng)
      .jpeg({ quality: 40 })
      .toBuffer();
    const slightlyCroppedPng = await sharp(originalPng)
      .extract({ left: 8, top: 6, width: 304, height: 228 })
      .png()
      .toBuffer();

    const hashOrig = await computeDHashFromBuffer(originalPng);
    const hashSame = await computeDHashFromBuffer(originalPng);
    const hashResized = await computeDHashFromBuffer(resizedPng);
    const hashJpg = await computeDHashFromBuffer(recompressedJpg);
    const hashCropped = await computeDHashFromBuffer(slightlyCroppedPng);
    const hashDifferent = await computeDHashFromBuffer(differentPng);

    expect(hashOrig).toMatch(/^[0-9a-f]{16}$/);
    expect(hammingDistance64(hashOrig, hashSame)).toBe(0);
    expect(hammingDistance64(hashOrig, hashResized)).toBeLessThanOrEqual(8);
    expect(hammingDistance64(hashOrig, hashJpg)).toBeLessThanOrEqual(8);
    expect(hammingDistance64(hashOrig, hashCropped)).toBeLessThanOrEqual(8);
    expect(isPerceptualMatch(hashOrig, hashResized, 8)).toBe(true);
    expect(isPerceptualMatch(hashOrig, hashJpg, 8)).toBe(true);
    expect(isPerceptualMatch(hashOrig, hashCropped, 8)).toBe(true);

    const diffDist = hammingDistance64(hashOrig, hashDifferent);
    expect(diffDist).toBeGreaterThan(15);
    expect(isPerceptualMatch(hashOrig, hashDifferent, 8)).toBe(false);
  });

  it('computes dHash from URL safely and returns null on network, HTTP, size-cap, or non-image errors', async () => {
    const imgBuf = await createSyntheticImage('printer_photo', 200, 150);
    const expectedHash = await computeDHashFromBuffer(imgBuf);

    const okFetch: typeof fetch = async () =>
      new Response(new Uint8Array(imgBuf), {
        status: 200,
        headers: { 'content-type': 'image/png' },
      });
    expect(
      await computeDHashFromUrl('https://images.example.com/ad1.png', {
        fetchFn: okFetch,
      }),
    ).toBe(expectedHash);

    // HTTP 404
    const notFoundFetch: typeof fetch = async () =>
      new Response('Not found', { status: 404 });
    expect(
      await computeDHashFromUrl('https://images.example.com/missing.jpg', {
        fetchFn: notFoundFetch,
      }),
    ).toBeNull();

    // Non-image content-type
    const htmlFetch: typeof fetch = async () =>
      new Response('<html>blocked</html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      });
    expect(
      await computeDHashFromUrl('https://images.example.com/page', {
        fetchFn: htmlFetch,
      }),
    ).toBeNull();

    // Exceeds maxBytes
    expect(
      await computeDHashFromUrl('https://images.example.com/huge.png', {
        maxBytes: 100,
        fetchFn: okFetch,
      }),
    ).toBeNull();

    // Network rejection
    const errorFetch: typeof fetch = async () => {
      throw new Error('ECONNRESET');
    };
    expect(
      await computeDHashFromUrl('https://images.example.com/fail.jpg', {
        fetchFn: errorFetch,
      }),
    ).toBeNull();
  });

  it('computes Serbian-normalized title similarity and detects stealth reposts across photo, fuzzy title, and in-hunt duplicates', () => {
    const simHigh = computeTitleSimilarity(
      'Elegoo Centauri Carbon 2 Combo - kao nov, hitno!',
      'Prodajem Elegoo Centauri Carbon 2 Combo odlično stanje',
    );
    expect(simHigh).toBeGreaterThanOrEqual(0.75);

    const simLow = computeTitleSimilarity(
      'Elegoo Centauri Carbon 2 Combo',
      'Bambu Lab A1 Mini bez AMS jedinice',
    );
    expect(simLow).toBeLessThan(0.3);

    // 1. Blocked photo hash within Hamming distance <= 8 (2 bits flipped)
    const blockedMatch = detectStealthRepost({
      candidate: {
        title: 'Potpuno drugaciji naslov 3D stampac',
        photoHash: 'ff00ff00ff00ff03',
        priceEur: 400,
      },
      blockedPhotoHashes: [
        { hash: 'ff00ff00ff00ff00', ruleId: 'rule-1', reasonCode: 'damaged' },
      ],
    });
    expect(blockedMatch.isStealthRepost).toBe(true);
    expect(blockedMatch.kind).toBe('blocked_photo_hash');
    expect(blockedMatch.hammingDistance).toBe(2);

    // 2. Same-seller fuzzy title repost without photo hash
    const fuzzyMatch = detectStealthRepost({
      candidate: {
        title: 'Elegoo Centauri Carbon 2 Combo - SNIZENO!',
        sellerId: 'kp-seller-77',
        priceEur: 410,
      },
      rejectedOffers: [
        {
          ruleId: 'rule-2',
          offerId: 'offer-old',
          title: 'Prodajem Elegoo Centauri Carbon 2 Combo kao novo',
          sellerId: 'kp-seller-77',
        },
      ],
    });
    expect(fuzzyMatch.isStealthRepost).toBe(true);
    expect(fuzzyMatch.kind).toBe('same_seller_fuzzy_title');

    // 3. In-hunt duplicate perceptual repost (distance <= 6, same seller/price band)
    const dupMatch = detectStealthRepost({
      candidate: {
        externalId: 'kp-repost-2',
        sourceId: 'kp',
        title: '3D printer hitno',
        photoHash: 'aabbccddeeff0013',
        priceEur: 420,
        sellerId: 'kp-seller-9',
      },
      existingOffers: [
        {
          id: 'offer-orig',
          externalId: 'kp-orig-1',
          sourceId: 'kp',
          title: 'Elegoo Centauri Carbon 2',
          photoHash: 'aabbccddeeff0010',
          priceEur: 415,
          sellerId: 'kp-seller-9',
          status: 'inspected',
        },
      ],
    });
    expect(dupMatch.isStealthRepost).toBe(true);
    expect(dupMatch.kind).toBe('in_hunt_duplicate_photo');
    expect(dupMatch.hammingDistance).toBe(2);

    // 4. Tier 0 filter integrates stealth repost suppression cleanly
    const ctx: Tier0Context = {
      hunt: {
        referencePriceEur: 499,
        searchDepth: 'focused',
        watchUnpricedLeads: false,
        compiledRubricJson: null,
      },
      targets: [
        {
          id: 't1',
          slug: 'target_1',
          modelName: 'Elegoo Centauri Carbon 2 Combo',
          role: 'primary',
          referencePriceEur: 499,
          maxBudgetEur: 480,
          enabled: true,
        },
      ],
      blockedFingerprints: new Set(),
      blockedSellers: new Set(),
      blockedPhotoHashes: [{ hash: 'ff00ff00ff00ff00', ruleId: 'rule-1' }],
      photoHash: 'ff00ff00ff00ff01',
    };
    const t0 = runTier0Filter(
      {
        sourceId: 'kp',
        externalId: 'kp-stealth-99',
        url: 'https://kp.example/99',
        title: 'Novi oglas 3D stampac',
        priceRaw: 400,
        currency: 'EUR',
        isNegotiable: false,
      },
      ctx,
    );
    expect(t0.action).toBe('skip');
    expect(t0.reason).toContain('blocked_photo_hash');
  });

  it('does NOT suppress different sellers sharing an identical manufacturer stock photo, but DOES suppress same-seller duplicate spam', () => {
    const stockHash = '0404040c08080808';

    // Different KP sellers sharing identical Xiaomi G30 Max stock photo (€288 Joker vs €269 Nova Tehnika)
    const diffKpSeller = detectStealthRepost({
      candidate: {
        externalId: '192497570',
        sourceId: 'kp',
        title: 'Xiaomi Vacuum Cleaner G30 Max novo',
        photoHash: stockHash,
        priceEur: 269,
        sellerId: 'kp-nova-tehnika',
        sellerName: 'Nova Tehnika',
      },
      existingOffers: [
        {
          id: 'offer-joker',
          externalId: '193811241',
          sourceId: 'kp',
          title: 'Xiaomi Vacuum Cleaner G30 Max',
          photoHash: stockHash,
          priceEur: 288,
          sellerId: 'kp-joker',
          sellerName: 'Joker',
          status: 'inspected',
        },
      ],
    });
    expect(diffKpSeller.isStealthRepost).toBe(false);

    // Distinct retail merchants on Ananas sharing identical stock photo (€319.57 BIG BANG vs €302.72 PIN SHOP)
    const diffAnanasMerchant = detectStealthRepost({
      candidate: {
        externalId: '7511390',
        sourceId: 'ananas',
        title: 'Xiaomi Štapni usisivač G30 Max',
        photoHash: '262626252d2c0c0d',
        priceEur: 302.72,
        sellerName: 'PIN SHOP',
      },
      existingOffers: [
        {
          id: 'offer-bigbang',
          externalId: '7511300',
          sourceId: 'ananas',
          title: 'Xiaomi Štapni usisivač G30 Max',
          photoHash: '262626252d2c0c0d',
          priceEur: 319.57,
          sellerName: 'BIG BANG',
          status: 'inspected',
        },
      ],
    });
    expect(diffAnanasMerchant.isStealthRepost).toBe(false);

    // Unknown seller on retail store sharing stock photo is never suppressed
    const unknownSellerRetail = detectStealthRepost({
      candidate: {
        externalId: 'ret-2',
        sourceId: 'eponuda',
        title: 'Xiaomi G30 Max',
        photoHash: stockHash,
        priceEur: 282.77,
      },
      existingOffers: [
        {
          id: 'offer-ret-1',
          externalId: 'ret-1',
          sourceId: 'eponuda',
          title: 'Xiaomi G30 Max',
          photoHash: stockHash,
          priceEur: 310,
          status: 'inspected',
        },
      ],
    });
    expect(unknownSellerRetail.isStealthRepost).toBe(false);

    // Same KP seller posting the same photo twice at €288 -> second ad IS suppressed
    const sameSellerSpam = detectStealthRepost({
      candidate: {
        externalId: '193811999',
        sourceId: 'kp',
        title: 'Xiaomi G30 Max novo Beograd',
        photoHash: stockHash,
        priceEur: 288,
        sellerId: 'kp-joker',
        sellerName: 'Joker',
      },
      existingOffers: [
        {
          id: 'offer-joker',
          externalId: '193811241',
          sourceId: 'kp',
          title: 'Xiaomi Vacuum Cleaner G30 Max',
          photoHash: stockHash,
          priceEur: 288,
          sellerId: 'kp-joker',
          sellerName: 'Joker',
          status: 'inspected',
        },
      ],
    });
    expect(sameSellerSpam.isStealthRepost).toBe(true);
    expect(sameSellerSpam.kind).toBe('in_hunt_duplicate_photo');

    // Same KP seller posting a genuinely cheaper listing (€269 vs €288) -> allowed through
    const sameSellerCheaper = detectStealthRepost({
      candidate: {
        externalId: '193812000',
        sourceId: 'kp',
        title: 'Xiaomi G30 Max akcija',
        photoHash: stockHash,
        priceEur: 269,
        sellerId: 'kp-joker',
        sellerName: 'Joker',
      },
      existingOffers: [
        {
          id: 'offer-joker',
          externalId: '193811241',
          sourceId: 'kp',
          title: 'Xiaomi Vacuum Cleaner G30 Max',
          photoHash: stockHash,
          priceEur: 288,
          sellerId: 'kp-joker',
          sellerName: 'Joker',
          status: 'inspected',
        },
      ],
    });
    expect(sameSellerCheaper.isStealthRepost).toBe(false);
  });
});

describe('Stealth repost suppression & Top 5 photo clustering (live Postgres)', () => {
  let db: Database;
  const createdHuntIds: string[] = [];

  beforeAll(() => {
    db = getDb();
  });

  afterAll(async () => {
    for (const id of createdHuntIds) {
      await deleteHunt(db, id);
    }
    await closeDb();
  });

  it('persists blockedPhotoHash on applyOfferFeedback, suppresses stealth repost in runHuntScan, and deduplicates Top 5 clusters', async () => {
    const hunt = await createHunt(db, {
      title: 'Photo Hash Stealth Repost Test Hunt',
      userPrompt: 'Elegoo Centauri Carbon 2 Combo under 470 EUR',
      referencePriceEur: 499,
      goalProfile: 'like_new_open_box',
      searchDepth: 'focused',
      status: 'active',
      compiledRubricJson: {
        summary: 'CoreXY printer',
        mustHaves: ['working'],
        niceToHaves: [],
        dealBreakers: ['broken'],
        negativeKeywords: ['filament'],
        hardStretchMaxEur: 520,
      },
    });
    createdHuntIds.push(hunt.id);

    const target = await createHuntTarget(db, {
      huntId: hunt.id,
      slug: 'target_centauri',
      modelName: 'Elegoo Centauri Carbon 2 Combo',
      role: 'primary',
      referencePriceEur: 499,
      maxBudgetEur: 470,
      alertThreshold: 78,
      sourceQueriesJson: {
        kp: { keywords: ['Elegoo Centauri'] },
      },
      enabled: true,
    });

    const origPhotoPng = await createSyntheticImage('printer_photo', 320, 240);
    const recompressedRepostJpg = await sharp(origPhotoPng)
      .resize(240, 180)
      .jpeg({ quality: 55 })
      .toBuffer();
    const differentPhotoPng = await createSyntheticImage('different_scene', 320, 240);

    const origHash = await computeDHashFromBuffer(origPhotoPng);
    const repostHash = await computeDHashFromBuffer(recompressedRepostJpg);
    const diffHash = await computeDHashFromBuffer(differentPhotoPng);
    expect(hammingDistance64(origHash, repostHash)).toBeLessThanOrEqual(8);
    expect(hammingDistance64(origHash, diffHash)).toBeGreaterThan(15);

    const imageByUrl = new Map<string, { buf: Buffer; mime: string }>([
      ['https://img.kp.test/rejected-orig.png', { buf: origPhotoPng, mime: 'image/png' }],
      ['https://img.kp.test/stealth-repost.jpg', { buf: recompressedRepostJpg, mime: 'image/jpeg' }],
      ['https://img.kp.test/legit-other.png', { buf: differentPhotoPng, mime: 'image/png' }],
    ]);

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      const entry = imageByUrl.get(url);
      if (!entry) return new Response('Not found', { status: 404 });
      return new Response(new Uint8Array(entry.buf), {
        status: 200,
        headers: { 'content-type': entry.mime },
      });
    };

    // 1. Seed an existing offer WITHOUT photoHash yet, then reject via applyOfferFeedback
    const seeded = await upsertOfferCard(db, {
      huntId: hunt.id,
      matchedTargetId: target.id,
      sourceId: 'kp',
      externalId: 'kp-orig-bad',
      fingerprint: 'fp-orig-bad',
      url: 'https://kp.test/orig-bad',
      title: 'Elegoo Centauri Carbon 2 Combo - original ad',
      priceRaw: 410,
      currency: 'EUR',
      priceEur: 410,
      thumbnailUrl: 'https://img.kp.test/rejected-orig.png',
      sellerJson: { id: 'seller-bad', name: 'BadSeller' },
      status: 'top_ranked',
      modelDealScore: 84,
      huntUtilityScore: 84,
    });
    expect(seeded.offer.photoHash).toBeNull();

    const fb = await applyOfferFeedback({
      db,
      offerId: seeded.offer.id,
      scope: 'listing_only',
      reasonCode: 'damaged',
      fetchFn: mockFetch,
    });
    expect(fb.offer.photoHash).toBe(origHash);
    expect(fb.rule.blockedPhotoHash).toBe(origHash);

    const persistedOrig = await getOfferById(db, seeded.offer.id);
    expect(persistedOrig?.photoHash).toBe(origHash);
    const rules = await listFeedbackRulesByHunt(db, hunt.id);
    expect(rules[0]?.blockedPhotoHash).toBe(origHash);

    // 2. Run scan where seller stealth-reposts with new ID, different title, different account,
    //    and a resized+recompressed version of the same photo, alongside a legitimate distinct listing
    let decisionCalls = 0;
    let detailCalls = 0;

    const mockAdapter: SourceAdapter = {
      id: 'kp',
      name: 'Mock KP',
      type: 'classifieds',
      defaultIntervalMinutes: 30,
      capabilities: {
        requiresBrowser: false,
        supportsCategorySweep: false,
        supportsPriceFilter: true,
        hasCardThumbnails: true,
      },
      async search(): Promise<NormalizedCard[]> {
        return [
          {
            sourceId: 'kp',
            externalId: 'kp-stealth-repost-2',
            url: 'https://kp.test/stealth-repost-2',
            title: '3D printer CoreXY super cena',
            priceRaw: 405,
            currency: 'EUR',
            isNegotiable: false,
            thumbnailUrl: 'https://img.kp.test/stealth-repost.jpg',
            seller: { id: 'seller-alt-account', name: 'AltAccount' },
          },
          {
            sourceId: 'kp',
            externalId: 'kp-legit-good',
            url: 'https://kp.test/legit-good',
            title: 'Elegoo Centauri Carbon 2 Combo mint',
            priceRaw: 400,
            currency: 'EUR',
            isNegotiable: false,
            thumbnailUrl: 'https://img.kp.test/legit-other.png',
            seller: { id: 'seller-good', name: 'GoodSeller', positiveReviews: 95, negativeReviews: 0 },
          },
        ];
      },
      async fetchDetails(url, externalId): Promise<NormalizedDetail> {
        detailCalls++;
        return {
          sourceId: 'kp',
          externalId,
          url,
          description: 'Mint condition enclosed CoreXY printer',
          imageUrls: [],
          seller: { id: 'seller-good', name: 'GoodSeller', positiveReviews: 95, negativeReviews: 0 },
        };
      },
      async healthCheck() {
        return { sourceId: 'kp', ok: true, status: 'healthy', latencyMs: 5, checkedAt: new Date() };
      },
    };

    const mockDecisionClient: DecisionClient = {
      async createDecision(req): Promise<DecisionCallResult> {
        decisionCalls++;
        if ('is_relevant_machine' in req.questions) {
          return {
            answers: {
              is_relevant_machine: { type: 'noul', noul: 0.95, confidence: 0.95 },
              worth_opening_page: { type: 'noul', noul: 0.91, confidence: 0.91 },
              matched_target: {
                type: 'choice',
                choice: 'target_centauri',
                probabilities: { target_centauri: 0.96, other: 0.04 },
                confidence: 0.96,
              },
            },
            usage: { inputTokens: 150, outputTokens: 0, byModality: [] },
            modelId: 'gemini-decision-1',
            blockedBySafety: false,
          };
        }
        return {
          answers: {
            is_exact_variant: { type: 'noul', noul: 0.95, confidence: 0.95 },
            condition_fit: { type: 'score', score: 3.8, probabilities: {}, legend: {}, confidence: 0.85 },
            seller_trust: { type: 'score', score: 3.8, probabilities: {}, legend: {}, confidence: 0.85 },
            prompt_fit: { type: 'score', score: 3.8, probabilities: {}, legend: {}, confidence: 0.85 },
            has_red_flags: { type: 'noul', noul: 0.05, confidence: 0.95 },
            visible_photo_damage: { type: 'noul', noul: 0.02, confidence: 0.98 },
          },
          usage: { inputTokens: 300, outputTokens: 0, byModality: [] },
          modelId: 'gemini-decision-1',
          blockedBySafety: false,
        };
      },
    };

    const scanRes = await runHuntScan({
      db,
      huntId: hunt.id,
      adapters: [mockAdapter],
      decisionClient: mockDecisionClient,
      generativeClient: null,
      fetchFn: mockFetch,
    });

    // Stealth repost was suppressed at Tier 0 -> ONLY kp-legit-good reached Stage 2 & Stage 3!
    expect(scanRes.runSummaries[0]?.tier0Skipped).toBe(1);
    expect(scanRes.runSummaries[0]?.stage2Triaged).toBe(1);
    expect(scanRes.runSummaries[0]?.stage3Inspected).toBe(1);
    expect(detailCalls).toBe(1);
    expect(decisionCalls).toBe(2); // Stage 2 + Stage 3 for kp-legit-good only!

    const allOffers = await listOffersByHunt(db, hunt.id);
    const stealthOffer = allOffers.find((o) => o.externalId === 'kp-stealth-repost-2');
    expect(stealthOffer?.status).toBe('triaged_skip');
    expect(stealthOffer?.photoHash).toBe(repostHash);

    const legitOffer = allOffers.find((o) => o.externalId === 'kp-legit-good');
    expect(legitOffer?.status).toBe('top_ranked');
    expect(legitOffer?.photoHash).toBe(diffHash);

    // 3. Top 5 perceptual photo cluster deduplication:
    //    Insert 3 inspected reposts with near-identical photoHash (distance <= 6) + 1 distinct photo
    const clusterBase = '1122334455667780';
    const clusterNear1 = '1122334455667783'; // distance 2
    const clusterNear2 = '1122334455667787'; // distance 3
    const distinctHash = 'eeddccbbaa998877'; // distance > 20

    const spammerSeller = { id: 'seller-spam', name: 'Spammer' };
    const spam1 = await upsertOfferCard(db, {
      huntId: hunt.id,
      matchedTargetId: target.id,
      sourceId: 'kp',
      externalId: 'kp-spam-1',
      fingerprint: 'fp-spam-1',
      url: 'https://kp.test/spam-1',
      title: 'Spammer listing #1',
      priceEur: 390,
      photoHash: clusterBase,
      sellerJson: spammerSeller,
      status: 'inspected',
    });
    const spam2 = await upsertOfferCard(db, {
      huntId: hunt.id,
      matchedTargetId: target.id,
      sourceId: 'kp',
      externalId: 'kp-spam-2',
      fingerprint: 'fp-spam-2',
      url: 'https://kp.test/spam-2',
      title: 'Spammer listing #2',
      priceEur: 392,
      photoHash: clusterNear1,
      sellerJson: spammerSeller,
      status: 'inspected',
    });
    const spam3 = await upsertOfferCard(db, {
      huntId: hunt.id,
      matchedTargetId: target.id,
      sourceId: 'kp',
      externalId: 'kp-spam-3',
      fingerprint: 'fp-spam-3',
      url: 'https://kp.test/spam-3',
      title: 'Spammer listing #3',
      priceEur: 395,
      photoHash: clusterNear2,
      sellerJson: spammerSeller,
      status: 'inspected',
    });
    const otherDistinct = await upsertOfferCard(db, {
      huntId: hunt.id,
      matchedTargetId: target.id,
      sourceId: 'kp',
      externalId: 'kp-distinct-4',
      fingerprint: 'fp-distinct-4',
      url: 'https://kp.test/distinct-4',
      title: 'Distinct listing #4',
      priceEur: 405,
      photoHash: distinctHash,
      status: 'inspected',
    });

    await updateOffer(db, spam1.offer.id, { modelDealScore: 95, huntUtilityScore: 95 });
    await updateOffer(db, spam2.offer.id, { modelDealScore: 94, huntUtilityScore: 94 });
    await updateOffer(db, spam3.offer.id, { modelDealScore: 93, huntUtilityScore: 93 });
    await updateOffer(db, otherDistinct.offer.id, { modelDealScore: 80, huntUtilityScore: 80 });

    const top5Res = await recomputeHuntTop5(db, hunt.id, 5);
    const topExternalIds = top5Res.top5.map((o) => o.externalId);

    // Only the best offer from the same-seller perceptual photo cluster (kp-spam-1) is kept;
    // kp-spam-2 and kp-spam-3 are deduplicated out of Top 5!
    expect(topExternalIds).toContain('kp-spam-1');
    expect(topExternalIds).not.toContain('kp-spam-2');
    expect(topExternalIds).not.toContain('kp-spam-3');
    expect(topExternalIds).toContain('kp-distinct-4');
    expect(topExternalIds).toContain('kp-legit-good');
  });

  it('recomputeHuntTop5 keeps BOTH Gigatron (€341) and ePonuda (€282) when stock photoHash Hamming distance is 2', async () => {
    const hunt = await createHunt(db, {
      title: 'Cross-Source Stock Photo Top 5 Test',
      userPrompt: 'Xiaomi Vacuum Cleaner G30 Max',
      referencePriceEur: 350,
      goalProfile: 'best_new_deal',
      searchDepth: 'focused',
      status: 'active',
    });
    createdHuntIds.push(hunt.id);

    const target = await createHuntTarget(db, {
      huntId: hunt.id,
      slug: 'target_g30_stock',
      modelName: 'Xiaomi G30 Max',
      role: 'primary',
      referencePriceEur: 350,
      maxBudgetEur: 400,
      alertThreshold: 80,
      enabled: true,
    });

    const gigatronHash = '0404060c0c080808';
    const eponudaHash = '0406040c08080808';
    // Verify real-world Hamming distance is <= 6 (in fact 3 bits here; also test distance 2 below)
    const eponudaHashDist2 = '0406060c08080808';
    expect(hammingDistance64(gigatronHash, eponudaHashDist2)).toBe(2);

    const gigatron = await upsertOfferCard(db, {
      huntId: hunt.id,
      matchedTargetId: target.id,
      sourceId: 'gigatron',
      externalId: '488359',
      fingerprint: 'fp-gigatron-488359',
      url: 'https://gigatron.rs/488359',
      title: 'Xiaomi Štapni usisivač G30 Max',
      priceEur: 341.29,
      photoHash: gigatronHash,
      sellerJson: { name: 'Gigatron' },
      sellerType: 'official_retail',
      status: 'inspected',
    });
    const eponuda = await upsertOfferCard(db, {
      huntId: hunt.id,
      matchedTargetId: target.id,
      sourceId: 'eponuda',
      externalId: '42752075',
      fingerprint: 'fp-eponuda-42752075',
      url: 'https://eponuda.com/42752075',
      title: 'Xiaomi G30 Max Bazzar',
      priceEur: 282.77,
      photoHash: eponudaHashDist2,
      sellerJson: { name: 'Bazzar' },
      sellerType: 'official_retail',
      status: 'inspected',
    });
    const kpNova = await upsertOfferCard(db, {
      huntId: hunt.id,
      matchedTargetId: target.id,
      sourceId: 'kp',
      externalId: '192497570',
      fingerprint: 'fp-kp-192497570',
      url: 'https://kp.rs/192497570',
      title: 'Xiaomi G30 Max Nova Tehnika',
      priceEur: 269,
      photoHash: eponudaHash,
      sellerJson: { id: 'kp-nova', name: 'Nova Tehnika' },
      sellerType: 'kp_import_shop',
      status: 'inspected',
    });

    await updateOffer(db, gigatron.offer.id, { modelDealScore: 76.0, huntUtilityScore: 76.0 });
    await updateOffer(db, eponuda.offer.id, { modelDealScore: 75.35, huntUtilityScore: 75.35 });
    await updateOffer(db, kpNova.offer.id, { modelDealScore: 79.0, huntUtilityScore: 79.0 });

    const top5Res = await recomputeHuntTop5(db, hunt.id, 5);
    const topIds = top5Res.top5.map((o) => `${o.sourceId}:${o.externalId}`);

    expect(topIds).toContain('kp:192497570');
    expect(topIds).toContain('gigatron:488359');
    expect(topIds).toContain('eponuda:42752075');
    expect(top5Res.top5).toHaveLength(3);
  });
});
