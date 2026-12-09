export const DEFAULT_EUR_TO_RSD_RATE = 117.2;

export type NormalizedCurrency = 'EUR' | 'RSD';

export interface ParsedPrice {
  priceRaw: number | null;
  currency: NormalizedCurrency | null;
  priceEur: number | null;
  isNegotiable: boolean;
  isPlaceholderPrice: boolean;
}

const NEGOTIABLE_RE = /\b(kontakt|dogovor|po\s+dogovoru|pozovite|na\s+upit)\b/i;

/**
 * Parses a Serbian/European integer string where dots, commas, and spaces are thousands separators.
 * Example: "1.405" -> 1405, "20.000" -> 20000, "0" -> 0.
 */
export function parseSerbianInteger(raw: string | number | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? Math.trunc(raw) : null;
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const cleaned = trimmed.replace(/[\s.,']/g, '');
  if (!/^-?\d+$/.test(cleaned)) return null;
  const parsed = Number.parseInt(cleaned, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Parses Serbian/European or standard decimal numbers cleanly:
 * - "55.990,00" -> 55990
 * - "50.398,56" -> 50398.56
 * - "20.000"    -> 20000
 * - "1.405"     -> 1405
 * - "50398.56"  -> 50398.56
 * - "420"       -> 420
 */
export function parseSerbianNumber(raw: string | number | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : null;
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Extract first numeric token
  const match = trimmed.match(/\d[\d\s.,]*\d|\d/);
  if (!match) return null;
  let token = match[0].replace(/\s+/g, '');

  const hasDot = token.includes('.');
  const hasComma = token.includes(',');

  if (hasDot && hasComma) {
    // Whichever appears last is the decimal separator
    const lastDot = token.lastIndexOf('.');
    const lastComma = token.lastIndexOf(',');
    if (lastComma > lastDot) {
      // European: 55.990,00
      token = token.replace(/\./g, '').replace(',', '.');
    } else {
      // US: 55,990.00
      token = token.replace(/,/g, '');
    }
  } else if (hasComma) {
    const parts = token.split(',');
    const lastPart = parts[parts.length - 1] ?? '';
    if (parts.length === 2 && lastPart.length <= 2) {
      token = token.replace(',', '.');
    } else if (/^\d{1,3}(,\d{3})+$/.test(token)) {
      token = token.replace(/,/g, '');
    } else {
      token = token.replace(',', '.');
    }
  } else if (hasDot) {
    // Exact 3-digit thousands groups (e.g. "1.405", "20.000", "1.250.000") are Serbian thousands
    if (/^\d{1,3}(\.\d{3})+$/.test(token)) {
      token = token.replace(/\./g, '');
    }
  }

  const num = Number(token);
  return Number.isFinite(num) ? num : null;
}

export function normalizeCurrency(raw: string | null | undefined): NormalizedCurrency | null {
  if (!raw) return null;
  const lower = raw.toLowerCase();
  if (lower.includes('€') || /\b(eur|evr[ao]?)\b/i.test(lower)) return 'EUR';
  if (/\b(rsd|din|dinara?)\b/i.test(lower)) return 'RSD';
  return null;
}

export function roundCurrency(value: number): number {
  return Math.round(value * 100) / 100;
}

export function rsdToEur(rsd: number, rsdPerEur: number = DEFAULT_EUR_TO_RSD_RATE): number {
  const rate = rsdPerEur > 0 ? rsdPerEur : DEFAULT_EUR_TO_RSD_RATE;
  return roundCurrency(rsd / rate);
}

export function eurToRsd(eur: number, rsdPerEur: number = DEFAULT_EUR_TO_RSD_RATE): number {
  const rate = rsdPerEur > 0 ? rsdPerEur : DEFAULT_EUR_TO_RSD_RATE;
  return Math.round(eur * rate);
}

/**
 * Flags "1 EUR" / "1 din" multi-item catalog bait prices.
 */
export function isCatalogPlaceholderPrice(
  priceRaw: number | null,
  currency: NormalizedCurrency | null,
  priceEur: number | null,
): boolean {
  if (priceRaw === null || priceRaw <= 0) return false;
  if (currency === 'EUR' && priceRaw <= 2) return true;
  if (currency === 'RSD' && priceRaw <= 200) return true;
  if (priceEur !== null && priceEur <= 2) return true;
  return false;
}

export interface ParsePriceInput {
  text?: string | null;
  priceNumber?: number | string | null;
  currencyHint?: string | null;
  rsdPerEur?: number;
}

export function parsePrice(input: ParsePriceInput): ParsedPrice {
  const rate = input.rsdPerEur && input.rsdPerEur > 0 ? input.rsdPerEur : DEFAULT_EUR_TO_RSD_RATE;
  const text = (input.text ?? '').trim();

  if (text && NEGOTIABLE_RE.test(text)) {
    return {
      priceRaw: null,
      currency: null,
      priceEur: null,
      isNegotiable: true,
      isPlaceholderPrice: false,
    };
  }

  let priceRaw: number | null = null;
  if (typeof input.priceNumber === 'number' && Number.isFinite(input.priceNumber) && input.priceNumber > 0) {
    priceRaw = input.priceNumber;
  } else if (typeof input.priceNumber === 'string' && input.priceNumber.trim() !== '') {
    priceRaw = parseSerbianNumber(input.priceNumber);
  }

  if (priceRaw === null && text) {
    priceRaw = parseSerbianNumber(text);
  }

  if (priceRaw === null || priceRaw <= 0) {
    return {
      priceRaw: null,
      currency: null,
      priceEur: null,
      isNegotiable: text.length > 0 ? NEGOTIABLE_RE.test(text) : true,
      isPlaceholderPrice: false,
    };
  }

  const currency = normalizeCurrency(input.currencyHint) ?? normalizeCurrency(text);
  let priceEur: number | null = null;
  if (currency === 'EUR') {
    priceEur = roundCurrency(priceRaw);
  } else if (currency === 'RSD') {
    priceEur = rsdToEur(priceRaw, rate);
  }

  const isPlaceholderPrice = isCatalogPlaceholderPrice(priceRaw, currency, priceEur);

  return {
    priceRaw: roundCurrency(priceRaw),
    currency,
    priceEur,
    isNegotiable: false,
    isPlaceholderPrice,
  };
}
