import {
  closeDb,
  createHunt,
  createHuntTarget,
  deleteHunt,
  getDb,
  listOffersByHunt,
  upsertOfferCard,
  type Database,
} from '@product-hunt/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { recomputeHuntTop5 } from './leaderboard.js';
import {
  classifySeller,
  clusterOfferClones,
  isOfferAllowedBySellerPreference,
  type CloneClusterOfferInput,
} from './sellerClassifier.js';

describe('classifySeller', () => {
  it('classifies official retail sources cleanly', () => {
    for (const sourceId of ['eponuda', 'ananas', 'gigatron']) {
      const res = classifySeller({
        sourceId,
        title: 'Sony Alpha A6700 Body',
        conditionRaw: 'Novo',
      });
      expect(res.sellerType).toBe('official_retail');
      expect(res.hasStalePriceWarning).toBe(false);
    }

    const customRetail = classifySeller({
      sourceId: 'bcgroup',
      sourceType: 'retail_store',
      title: 'Elegoo Centauri Carbon 2',
    });
    expect(customRetail.sellerType).toBe('official_retail');
  });

  it('classifies KP import shops via KP Izlog, shop names, boilerplate, and high reviews + Novo', () => {
    // 1. KP Izlog shop flag
    const izlog = classifySeller({
      sourceId: 'kp',
      seller: { name: 'Marko', isShop: true, positiveReviews: 50 },
      title: 'Bambu Lab A1 Mini',
    });
    expect(izlog.sellerType).toBe('kp_import_shop');
    expect(izlog.sellerSignals).toContain('kp_izlog_shop');

    // 2. Shop username token (e.g. ivanapc, Balkan Tehnika)
    const ivanapc = classifySeller({
      sourceId: 'kp',
      seller: { name: 'ivanapc', isShop: false, positiveReviews: 210 },
      title: 'Sony A6700 novo',
      conditionRaw: 'Novo',
    });
    expect(ivanapc.sellerType).toBe('kp_import_shop');
    expect(ivanapc.sellerSignals).toContain('seller_name_token:pc');

    const balkanShop = classifySeller({
      sourceId: 'kp',
      seller: { name: 'Balkan Tehnika Online' },
      title: 'RTX 5070 Ti',
    });
    expect(balkanShop.sellerType).toBe('kp_import_shop');
    expect(balkanShop.sellerSignals).toContain('seller_name_token:balkan');
    expect(balkanShop.sellerSignals).toContain('seller_name_token:tehnika');

    // 3. Import reseller boilerplate in Serbian description
    const boilerplate = classifySeller({
      sourceId: 'kp',
      seller: { name: 'Zoran', positiveReviews: 90, isShop: false },
      title: 'Bambu Lab P2S Combo - 3D štampač',
      description:
        'Svi naši proizvodi su potpuno novi i neotpakovani, fabrički zapakovano. Nabavka iz Mađarske po porudžbini. Molimo vas da nam se javite porukom pre poručivanja da proverite cenu.',
      conditionRaw: 'Novo',
    });
    expect(boilerplate.sellerType).toBe('kp_import_shop');
    expect(boilerplate.hasStalePriceWarning).toBe(true);
    expect(boilerplate.stalePriceSignals).toContain('pre porucivanja');
    expect(boilerplate.stalePriceSignals).toContain('po porudzbini');
    expect(boilerplate.stalePriceSignals).toContain('proverite cenu');
    expect(boilerplate.stalePriceSignals).toContain(
      'molimo vas da nam se javite porukom',
    );

    // 4. High review count (>= 350) + Novo condition
    const highReviewsNew = classifySeller({
      sourceId: 'kp',
      seller: { name: 'Pro Alati I Bike Oprema', positiveReviews: 1405, isShop: false },
      title: 'Bambu Lab P2S Combo',
      conditionRaw: 'Novo',
    });
    expect(highReviewsNew.sellerType).toBe('kp_import_shop');
    expect(highReviewsNew.sellerSignals).toContain('high_reviews_new:1405');
  });

  it('classifies private owners accurately without false-positiving on normal names', () => {
    const privateUsed = classifySeller({
      sourceId: 'kp',
      seller: { name: 'Petar Petrovic', positiveReviews: 14, negativeReviews: 0, isShop: false },
      title: 'ELEGOO Mars 5 3D printer',
      description:
        'Polovno, kratko korišćen oko 2 meseca. Prodajem svoj štampač, razlog prodaje prelazak na veći model. Lično preuzimanje u Beogradu.',
      conditionRaw: 'Polovno',
    });
    expect(privateUsed.sellerType).toBe('private_owner');
    expect(privateUsed.hasStalePriceWarning).toBe(false);

    // High reviews on a used item from a private seller should NOT trigger high_reviews_new shop signal
    const veteranPrivate = classifySeller({
      sourceId: 'kp',
      seller: { name: 'Dragan', positiveReviews: 410, isShop: false },
      title: 'Sony A6700 telo',
      description: 'Prodajem moj fotoaparat, kupljen prošle godine, malo korišćen.',
      conditionRaw: 'Polovno',
    });
    expect(veteranPrivate.sellerType).toBe('private_owner');
  });

  it('returns unknown when KP card lacks both shop and private signals', () => {
    const unknownCard = classifySeller({
      sourceId: 'kp',
      seller: null,
      title: 'Sony A6700',
      conditionRaw: 'Kao novo',
    });
    expect(unknownCard.sellerType).toBe('unknown');
    expect(unknownCard.hasStalePriceWarning).toBe(false);
  });

  it('detects all Serbian stale-price and order-on-request disclaimers regardless of diacritics', () => {
    const cases = [
      'Pitajte za trenutnu cenu u poruci',
      'Cena nije ažurna zbog kursa',
      'Proveriti cenu i proveriti dostupnost',
      'Rok isporuke 5-7 radnih dana, čeka se nabavka',
      'Trenutno nema na stanju, cena na upit',
      'Cene su podložne promeni bez najave',
    ];
    for (const desc of cases) {
      const res = classifySeller({
        sourceId: 'kp',
        title: 'Sony A6700',
        description: desc,
      });
      expect(res.hasStalePriceWarning, `Expected stale warning for: ${desc}`).toBe(true);
      expect(res.stalePriceSignals.length).toBeGreaterThan(0);
    }
  });

  it('enforces sellerPreference filtering rules cleanly', () => {
    expect(isOfferAllowedBySellerPreference('kp_import_shop', 'all')).toBe(true);
    expect(isOfferAllowedBySellerPreference('kp_import_shop', 'prefer_private')).toBe(true);
    expect(isOfferAllowedBySellerPreference('private_owner', 'private_only')).toBe(true);
    expect(isOfferAllowedBySellerPreference('unknown', 'private_only')).toBe(true);
    expect(isOfferAllowedBySellerPreference('kp_import_shop', 'private_only')).toBe(false);
    expect(isOfferAllowedBySellerPreference('official_retail', 'private_only')).toBe(false);
    expect(isOfferAllowedBySellerPreference('official_retail', 'official_retail_only')).toBe(true);
    expect(isOfferAllowedBySellerPreference('private_owner', 'official_retail_only')).toBe(false);
    expect(isOfferAllowedBySellerPreference('kp_import_shop', 'official_retail_only')).toBe(false);
  });
});

describe('clusterOfferClones', () => {
  const baseTime = new Date('2026-12-01T10:00:00Z');

  function makeInput(
    overrides: Partial<CloneClusterOfferInput> & { id: string },
  ): CloneClusterOfferInput {
    return {
      sourceId: 'kp',
      title: 'Sony Alpha A6700 Body Novo',
      priceEur: 1200,
      photoHash: null,
      status: 'inspected',
      sellerType: 'kp_import_shop',
      huntUtilityScore: 80,
      firstSeenAt: baseTime,
      ...overrides,
    };
  }

  it('clusters 3 cross-account clones via photoHash (hamming <= 6) + 12% price band and picks highest utility winner', () => {
    const offers: CloneClusterOfferInput[] = [
      makeInput({
        id: 'clone-bg',
        title: 'Sony A6700 novo Beograd',
        priceEur: 1200,
        photoHash: '0123456789abcdef',
        huntUtilityScore: 84,
      }),
      makeInput({
        id: 'clone-ns',
        title: 'Sony A6700 novo Novi Sad',
        priceEur: 1250, // ~4% delta
        photoHash: '0123456789abcdee', // hamming 1 from bg
        huntUtilityScore: 81,
      }),
      makeInput({
        id: 'clone-ni',
        title: 'Sony A6700 novo Nis',
        priceEur: 1180,
        photoHash: '0123456789abcdec', // hamming 1 from ns, 2 from bg
        huntUtilityScore: 84, // tied score -> lower price €1180 wins!
      }),
      makeInput({
        id: 'standalone-private',
        title: 'Sony A6700 polovno korisceno telo',
        priceEur: 1050,
        photoHash: 'ffffffffffffffff',
        sellerType: 'private_owner',
        huntUtilityScore: 89,
      }),
    ];

    const assignments = clusterOfferClones(offers);
    const bg = assignments.get('clone-bg')!;
    const ns = assignments.get('clone-ns')!;
    const ni = assignments.get('clone-ni')!;
    const priv = assignments.get('standalone-private')!;

    expect(bg.cloneGroupId).toMatch(/^cg_[0-9a-f]{12}$/);
    expect(ns.cloneGroupId).toBe(bg.cloneGroupId);
    expect(ni.cloneGroupId).toBe(bg.cloneGroupId);
    expect(ni.isCloneRepresentative).toBe(true);
    expect(bg.isCloneRepresentative).toBe(false);
    expect(ns.isCloneRepresentative).toBe(false);
    expect(ni.clusterSize).toBe(3);

    expect(priv.cloneGroupId).toBeNull();
    expect(priv.isCloneRepresentative).toBe(true);
    expect(priv.clusterSize).toBe(1);
  });

  it('clusters cross-account KP import shops by high title similarity (>= 0.85) + 8% price band without photoHash', () => {
    const offers: CloneClusterOfferInput[] = [
      makeInput({
        id: 'shop-1',
        title: 'Bambu Lab P1S Combo AMS 3D Stampac',
        priceEur: 740,
        photoHash: null,
        sellerType: 'kp_import_shop',
        huntUtilityScore: 82,
      }),
      makeInput({
        id: 'shop-2',
        title: 'Bambu Lab P1S Combo AMS 3D Stampac novo',
        priceEur: 760, // ~2.6% delta
        photoHash: null,
        sellerType: 'kp_import_shop',
        huntUtilityScore: 79,
      }),
    ];

    const assignments = clusterOfferClones(offers);
    expect(assignments.get('shop-1')?.cloneGroupId).toBeTruthy();
    expect(assignments.get('shop-1')?.cloneGroupId).toBe(
      assignments.get('shop-2')?.cloneGroupId,
    );
    expect(assignments.get('shop-1')?.isCloneRepresentative).toBe(true);
    expect(assignments.get('shop-2')?.isCloneRepresentative).toBe(false);
  });

  it('does NOT collapse distinct sources or two private owners without matching photos', () => {
    const offers: CloneClusterOfferInput[] = [
      makeInput({
        id: 'kp-priv-1',
        sourceId: 'kp',
        title: 'Sony Alpha A6700 Body',
        priceEur: 1100,
        photoHash: null,
        sellerType: 'private_owner',
      }),
      makeInput({
        id: 'kp-priv-2',
        sourceId: 'kp',
        title: 'Sony Alpha A6700 Body',
        priceEur: 1120,
        photoHash: null,
        sellerType: 'private_owner',
      }),
      makeInput({
        id: 'retail-1',
        sourceId: 'ananas',
        title: 'Sony Alpha A6700 Body',
        priceEur: 1110,
        photoHash: '0123456789abcdef',
        sellerType: 'official_retail',
      }),
      makeInput({
        id: 'kp-shop-photo',
        sourceId: 'kp',
        title: 'Sony Alpha A6700 Body',
        priceEur: 1110,
        photoHash: '0123456789abcdef',
        sellerType: 'kp_import_shop',
      }),
    ];

    const assignments = clusterOfferClones(offers);
    // kp-priv-1 & kp-priv-2 match kp-shop-photo via title because kp-shop-photo is kp_import_shop!
    // Check cross-source isolation first: retail-1 (ananas) must NEVER cluster with kp!
    expect(assignments.get('retail-1')?.cloneGroupId).toBeNull();
    expect(assignments.get('retail-1')?.isCloneRepresentative).toBe(true);

    // Pure private-only pair without photoHash must stay unclustered
    const privOnly = clusterOfferClones(offers.slice(0, 2));
    expect(privOnly.get('kp-priv-1')?.cloneGroupId).toBeNull();
    expect(privOnly.get('kp-priv-2')?.cloneGroupId).toBeNull();
  });

  it('clusters same-source retail multi-merchant stock photos picking inspected/cheapest winner, never clusters distinct private sellers or cross-source retail', () => {
    const offers: CloneClusterOfferInput[] = [
      makeInput({
        id: 'ananas-bigbang',
        sourceId: 'ananas',
        title: 'Xiaomi G30 Max',
        priceEur: 319.57,
        photoHash: '262626252d2c0c0d',
        sellerType: 'official_retail',
        sellerJson: { name: 'BIG BANG' },
        status: 'inspected',
        huntUtilityScore: 76,
      }),
      makeInput({
        id: 'ananas-pinshop',
        sourceId: 'ananas',
        title: 'Xiaomi G30 Max',
        priceEur: 302.72,
        photoHash: '262626252d2c0c0d',
        sellerType: 'official_retail',
        sellerJson: { name: 'PIN SHOP' },
        status: 'inspected',
        huntUtilityScore: 76, // same utility -> cheaper €302.72 wins!
      }),
      makeInput({
        id: 'ananas-unscored',
        sourceId: 'ananas',
        title: 'Xiaomi G30 Max',
        priceEur: 299.0,
        photoHash: '262626252d2c0c0d',
        sellerType: 'official_retail',
        sellerJson: { name: 'Unscored Shop' },
        status: 'discovered',
        huntUtilityScore: null, // unscored discovered offer must NEVER beat scored inspected offer
      }),
      makeInput({
        id: 'eponuda-bazzar',
        sourceId: 'eponuda',
        title: 'Xiaomi G30 Max',
        priceEur: 282.77,
        photoHash: '262626252d2c0c0d',
        sellerType: 'official_retail',
        sellerJson: { name: 'Bazzar' },
        status: 'inspected',
        huntUtilityScore: 78,
      }),
      makeInput({
        id: 'kp-priv-a',
        sourceId: 'kp',
        title: 'Xiaomi G30 Max polovan',
        priceEur: 250,
        photoHash: '0404040c08080808',
        sellerType: 'private_owner',
        sellerJson: { id: 'p-1', name: 'Petar' },
        status: 'inspected',
        huntUtilityScore: 80,
      }),
      makeInput({
        id: 'kp-priv-b',
        sourceId: 'kp',
        title: 'Xiaomi G30 Max koriscen',
        priceEur: 260,
        photoHash: '0404040c08080808',
        sellerType: 'private_owner',
        sellerJson: { id: 'p-2', name: 'Jovan' },
        status: 'inspected',
        huntUtilityScore: 79,
      }),
    ];

    const assignments = clusterOfferClones(offers);
    // Ananas merchants cluster together and PIN SHOP (€302.72, inspected) wins
    const groupAnanas = assignments.get('ananas-pinshop')?.cloneGroupId;
    expect(groupAnanas).toMatch(/^cg_/);
    expect(assignments.get('ananas-bigbang')?.cloneGroupId).toBe(groupAnanas);
    expect(assignments.get('ananas-unscored')?.cloneGroupId).toBe(groupAnanas);
    expect(assignments.get('ananas-pinshop')?.isCloneRepresentative).toBe(true);
    expect(assignments.get('ananas-bigbang')?.isCloneRepresentative).toBe(false);
    expect(assignments.get('ananas-unscored')?.isCloneRepresentative).toBe(false);

    // Cross-source ePonuda stays completely separate
    expect(assignments.get('eponuda-bazzar')?.cloneGroupId).toBeNull();
    expect(assignments.get('eponuda-bazzar')?.isCloneRepresentative).toBe(true);

    // Distinct private owners on KP sharing a stock photo are NOT collapsed
    expect(assignments.get('kp-priv-a')?.cloneGroupId).toBeNull();
    expect(assignments.get('kp-priv-b')?.cloneGroupId).toBeNull();
  });
});

describe('recomputeHuntTop5 clone clustering & sellerPreference (Postgres)', () => {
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

  it('groups ivanapc Beograd + Novi Sad clones into 1 Top 5 slot with 1 sibling persisted', async () => {
    const hunt = await createHunt(db, {
      title: 'Clone Grouping Top 5 Test',
      userPrompt: 'Sony A6700',
      sellerPreference: 'all',
      status: 'active',
    });
    createdHuntIds.push(hunt.id);

    const target = await createHuntTarget(db, {
      huntId: hunt.id,
      slug: 'target_sony_a6700',
      modelName: 'Sony A6700',
      role: 'primary',
      referencePriceEur: 1450,
      maxBudgetEur: 1350,
      alertThreshold: 78,
    });

    const cloneBg = (
      await upsertOfferCard(db, {
        huntId: hunt.id,
        matchedTargetId: target.id,
        sourceId: 'kp',
        externalId: 'ivanapc-bg',
        fingerprint: 'fp-ivanapc-bg',
        url: 'https://www.kupujemprodajem.com/oglasi/ivanapc-bg',
        title: 'Sony Alpha A6700 Body Novo Garancija',
        priceEur: 1220,
        location: 'Beograd',
        sellerJson: { id: 's-bg', name: 'ivanapc' },
        sellerType: 'kp_import_shop',
        photoHash: 'aabbccdd11223344',
        status: 'inspected',
        modelDealScore: 86,
        huntUtilityScore: 86,
      })
    ).offer;

    const cloneNs = (
      await upsertOfferCard(db, {
        huntId: hunt.id,
        matchedTargetId: target.id,
        sourceId: 'kp',
        externalId: 'ivanapc-ns',
        fingerprint: 'fp-ivanapc-ns',
        url: 'https://www.kupujemprodajem.com/oglasi/ivanapc-ns',
        title: 'Sony Alpha A6700 Body Novo Garancija',
        priceEur: 1240,
        location: 'Novi Sad',
        sellerJson: { id: 's-ns', name: 'ivanapc2' },
        sellerType: 'kp_import_shop',
        photoHash: 'aabbccdd11223345', // hamming distance 1
        status: 'inspected',
        modelDealScore: 83,
        huntUtilityScore: 83,
      })
    ).offer;

    const privateOffer = (
      await upsertOfferCard(db, {
        huntId: hunt.id,
        matchedTargetId: target.id,
        sourceId: 'kp',
        externalId: 'priv-1',
        fingerprint: 'fp-priv-1',
        url: 'https://www.kupujemprodajem.com/oglasi/priv-1',
        title: 'Sony A6700 licno koriscen 3000 okidanja',
        priceEur: 1120,
        location: 'Beograd',
        sellerJson: { id: 's-priv', name: 'Nikola', positiveReviews: 25 },
        sellerType: 'private_owner',
        photoHash: '1111222233334444',
        status: 'inspected',
        modelDealScore: 90,
        huntUtilityScore: 90,
      })
    ).offer;

    const res = await recomputeHuntTop5(db, hunt.id, 5);
    expect(res.top5.map((o) => o.id)).toEqual([privateOffer.id, cloneBg.id]);

    const persisted = await listOffersByHunt(db, hunt.id);
    const persistedBg = persisted.find((o) => o.id === cloneBg.id)!;
    const persistedNs = persisted.find((o) => o.id === cloneNs.id)!;
    const persistedPriv = persisted.find((o) => o.id === privateOffer.id)!;

    expect(persistedBg.cloneGroupId).toMatch(/^cg_/);
    expect(persistedNs.cloneGroupId).toBe(persistedBg.cloneGroupId);
    expect(persistedBg.isCloneRepresentative).toBe(true);
    expect(persistedNs.isCloneRepresentative).toBe(false);
    expect(persistedNs.status).toBe('inspected'); // sibling stays out of top_ranked!
    expect(persistedPriv.cloneGroupId).toBeNull();
    expect(persistedPriv.isCloneRepresentative).toBe(true);
  });

  it('excludes kp_import_shop and official_retail from Top 5 when sellerPreference is private_only', async () => {
    const hunt = await createHunt(db, {
      title: 'Private Only Preference Test',
      userPrompt: 'Sony A6700 private only',
      sellerPreference: 'private_only',
      status: 'active',
    });
    createdHuntIds.push(hunt.id);

    const shopOffer = (
      await upsertOfferCard(db, {
        huntId: hunt.id,
        sourceId: 'kp',
        externalId: 'shop-1',
        fingerprint: 'fp-shop-1',
        url: 'https://kp.example/shop-1',
        title: 'Sony A6700 shop',
        priceEur: 1180,
        sellerType: 'kp_import_shop',
        status: 'inspected',
        modelDealScore: 92,
        huntUtilityScore: 92,
      })
    ).offer;

    const retailOffer = (
      await upsertOfferCard(db, {
        huntId: hunt.id,
        sourceId: 'gigatron',
        externalId: 'ret-1',
        fingerprint: 'fp-ret-1',
        url: 'https://gigatron.example/ret-1',
        title: 'Sony A6700 Gigatron',
        priceEur: 1350,
        sellerType: 'official_retail',
        status: 'inspected',
        modelDealScore: 85,
        huntUtilityScore: 85,
      })
    ).offer;

    const privOffer = (
      await upsertOfferCard(db, {
        huntId: hunt.id,
        sourceId: 'kp',
        externalId: 'priv-only-1',
        fingerprint: 'fp-priv-only-1',
        url: 'https://kp.example/priv-only-1',
        title: 'Sony A6700 polovno licno',
        priceEur: 1150,
        sellerType: 'private_owner',
        status: 'inspected',
        modelDealScore: 88,
        huntUtilityScore: 88,
      })
    ).offer;

    const res = await recomputeHuntTop5(db, hunt.id, 5);
    expect(res.top5.map((o) => o.id)).toEqual([privOffer.id]);
    expect(res.top5.some((o) => o.id === shopOffer.id)).toBe(false);
    expect(res.top5.some((o) => o.id === retailOffer.id)).toBe(false);
  });
});
