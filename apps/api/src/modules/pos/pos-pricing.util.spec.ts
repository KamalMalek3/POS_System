import {
  calculatePosCartTotals,
  calculateProportionalReturnLine,
  fromCents,
} from './pos-pricing.util';

describe('POS pricing & return math utilities', () => {
  it('computes exact cent-level totals with proportional cart discount and 11% tax', () => {
    const result = calculatePosCartTotals(
      [
        { variantId: 'v1', quantity: 2, unitPrice: 50.0, taxRate: 0.11, lineDiscountAmount: 0 },
        { variantId: 'v2', quantity: 1, unitPrice: 25.0, taxRate: 0.11, lineDiscountAmount: 5.0 },
      ],
      10.0,
    );

    expect(fromCents(result.subtotalCents)).toBe(125.0);
    expect(fromCents(result.discountCents)).toBe(15.0);
    expect(result.totalCents).toBe(
      result.subtotalCents - result.discountCents + result.taxCents,
    );
    expect(result.lines.reduce((s, l) => s + l.lineTotalCents, 0)).toBe(result.totalCents);
    expect(fromCents(result.taxCents)).toBe(12.1);
    expect(fromCents(result.totalCents)).toBe(122.1);
  });

  it('rejects discounts exceeding subtotal', () => {
    expect(() =>
      calculatePosCartTotals(
        [{ variantId: 'v1', quantity: 1, unitPrice: 20.0, taxRate: 0.11, lineDiscountAmount: 0 }],
        25.0,
      ),
    ).toThrow('Total discount exceeds cart subtotal');
  });

  it('computes proportional partial return refund amounts', () => {
    const ret = calculateProportionalReturnLine(
      { quantity: 2, unitPrice: 50.0, discountAmount: 0, taxAmount: 11.0 },
      1,
    );
    expect(ret).toEqual({
      refundUnitAmount: 50.0,
      refundTaxAmount: 5.5,
      refundLineTotal: 55.5,
    });
  });
});
