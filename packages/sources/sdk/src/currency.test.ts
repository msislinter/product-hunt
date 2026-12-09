import { describe, expect, it } from 'vitest';
import {
  DEFAULT_EUR_TO_RSD_RATE,
  eurToRsd,
  isCatalogPlaceholderPrice,
  normalizeCurrency,
  parsePrice,
  parseSerbianInteger,
  parseSerbianNumber,
  rsdToEur,
} from './currency.js';

describe('currency & Serbian number parser', () => {
  it('parses Serbian thousands separators in integers', () => {
    expect(parseSerbianInteger('1.405')).toBe(1405);
    expect(parseSerbianInteger('20.000')).toBe(20000);
    expect(parseSerbianInteger('0')).toBe(0);
    expect(parseSerbianInteger('1.250.300')).toBe(1250300);
    expect(parseSerbianInteger('')).toBeNull();
  });

  it('parses Serbian decimal & thousands price formats alongside standard decimals', () => {
    expect(parseSerbianNumber('55.990,00 din')).toBe(55990);
    expect(parseSerbianNumber('50.398,56 din')).toBe(50398.56);
    expect(parseSerbianNumber('20.000 din')).toBe(20000);
    expect(parseSerbianNumber('1.350 €')).toBe(1350);
    expect(parseSerbianNumber('50398.56')).toBe(50398.56);
    expect(parseSerbianNumber('3508.44')).toBe(3508.44);
    expect(parseSerbianNumber('420')).toBe(420);
  });

  it('normalizes currencies and converts EUR <-> RSD cleanly', () => {
    expect(normalizeCurrency('€')).toBe('EUR');
    expect(normalizeCurrency('eur')).toBe('EUR');
    expect(normalizeCurrency('din')).toBe('RSD');
    expect(normalizeCurrency('RSD')).toBe('RSD');
    expect(rsdToEur(55990, 117.65)).toBe(475.9);
    expect(eurToRsd(500, 117.65)).toBe(58825);
    expect(DEFAULT_EUR_TO_RSD_RATE).toBe(117.2);
  });

  it('handles Kontakt, Dogovor, Pozovite, and 1 EUR catalog bait', () => {
    const kontakt = parsePrice({ text: 'Kontakt', priceNumber: '', currencyHint: 'eur' });
    expect(kontakt).toEqual({
      priceRaw: null,
      currency: null,
      priceEur: null,
      isNegotiable: true,
      isPlaceholderPrice: false,
    });

    const dogovor = parsePrice({ text: 'Dogovor' });
    expect(dogovor.isNegotiable).toBe(true);
    expect(dogovor.priceEur).toBeNull();

    const oneEur = parsePrice({ text: '1 €', priceNumber: 1, currencyHint: 'eur' });
    expect(oneEur.priceRaw).toBe(1);
    expect(oneEur.currency).toBe('EUR');
    expect(oneEur.priceEur).toBe(1);
    expect(oneEur.isNegotiable).toBe(false);
    expect(oneEur.isPlaceholderPrice).toBe(true);

    const rsdAd = parsePrice({ text: '55.990,00 din', currencyHint: 'rsd', rsdPerEur: 117.65 });
    expect(rsdAd.priceRaw).toBe(55990);
    expect(rsdAd.currency).toBe('RSD');
    expect(rsdAd.priceEur).toBe(475.9);
    expect(rsdAd.isPlaceholderPrice).toBe(false);
    expect(isCatalogPlaceholderPrice(1, 'RSD', 0.01)).toBe(true);
  });
});
