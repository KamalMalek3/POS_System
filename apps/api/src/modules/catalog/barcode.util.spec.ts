import { sortInventoryLines } from '../inventory/inventory-engine.service';
import {
  calculateEan13CheckDigit,
  generateInternalEan13,
  isValidEan13,
  slugify,
} from './barcode.util';

describe('Catalog & inventory helpers', () => {
  it('computes valid EAN-13 check digits and generates valid internal EAN-13 barcodes', () => {
    expect(calculateEan13CheckDigit('590123412345')).toBe('7');
    expect(isValidEan13('5901234123457')).toBe(true);
    expect(isValidEan13('5901234123458')).toBe(false);

    const generated = generateInternalEan13();
    expect(generated).toMatch(/^200\d{10}$/);
    expect(isValidEan13(generated)).toBe(true);
  });

  it('normalizes slugs for catalog entities', () => {
    expect(slugify('Classic Cotton T-Shirt (2026)!')).toBe('classic-cotton-t-shirt-2026');
  });

  it('sorts inventory movement lines deterministically by (stockLocationId, variantId)', () => {
    const sorted = sortInventoryLines([
      { stockLocationId: 'loc-b', variantId: 'var-2', qty: 1 },
      { stockLocationId: 'loc-a', variantId: 'var-2', qty: 2 },
      { stockLocationId: 'loc-a', variantId: 'var-1', qty: 3 },
    ]);

    expect(sorted.map((x) => `${x.stockLocationId}:${x.variantId}`)).toEqual([
      'loc-a:var-1',
      'loc-a:var-2',
      'loc-b:var-2',
    ]);
  });
});
