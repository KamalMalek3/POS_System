import * as crypto from 'node:crypto';

export function calculateEan13CheckDigit(twelveDigits: string): string {
  if (!/^\d{12}$/.test(twelveDigits)) {
    throw new Error('EAN-13 base must consist of exactly 12 numeric digits');
  }

  let sum = 0;
  for (let i = 0; i < 12; i += 1) {
    const digit = Number(twelveDigits[i]);
    sum += i % 2 === 0 ? digit : digit * 3;
  }

  const checkDigit = (10 - (sum % 10)) % 10;
  return String(checkDigit);
}

export function generateInternalEan13(prefix = '200'): string {
  if (!/^\d{3}$/.test(prefix)) {
    throw new Error('EAN-13 internal prefix must be 3 numeric digits');
  }

  let body = '';
  for (let i = 0; i < 9; i += 1) {
    body += String(crypto.randomInt(0, 10));
  }

  const base12 = `${prefix}${body}`;
  return `${base12}${calculateEan13CheckDigit(base12)}`;
}

export function generateInternalCode128(sku: string): string {
  const cleanedSku = sku
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, '')
    .slice(0, 16);
  const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `INT-${cleanedSku || 'ITEM'}-${suffix}`;
}

export function isValidEan13(code: string): boolean {
  if (!/^\d{13}$/.test(code)) {
    return false;
  }
  const expectedCheck = calculateEan13CheckDigit(code.slice(0, 12));
  return code[12] === expectedCheck;
}

export function slugify(input: string): string {
  const normalized = input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return normalized || 'item';
}
