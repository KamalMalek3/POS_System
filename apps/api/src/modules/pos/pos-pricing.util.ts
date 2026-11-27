export function toCents(amount: number): number {
  return Math.round((amount + Number.EPSILON) * 100);
}

export function fromCents(cents: number): number {
  return Number((cents / 100).toFixed(2));
}

export interface PosPricableLine {
  variantId: string;
  quantity: number;
  unitPrice: number;
  taxRate: number;
  lineDiscountAmount: number;
}

export interface CalculatedPosLine {
  variantId: string;
  quantity: number;
  unitPriceCents: number;
  grossCents: number;
  discountCents: number;
  taxCents: number;
  lineTotalCents: number;
}

export interface CalculatedPosCart {
  lines: CalculatedPosLine[];
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  totalCents: number;
  effectiveDiscountPercent: number;
}

export function calculatePosCartTotals(
  lines: PosPricableLine[],
  orderDiscountAmount = 0,
): CalculatedPosCart {
  if (lines.length === 0) {
    throw new Error('POS cart cannot be empty');
  }

  const orderDiscountCents = toCents(orderDiscountAmount);
  if (orderDiscountCents < 0) {
    throw new Error('Order discount cannot be negative');
  }

  const base = lines.map((line, idx) => {
    const unitPriceCents = toCents(line.unitPrice);
    const grossCents = unitPriceCents * line.quantity;
    const explicitDiscountCents = toCents(line.lineDiscountAmount);
    if (explicitDiscountCents < 0 || explicitDiscountCents > grossCents) {
      throw new Error(`Invalid line discount for variant ${line.variantId}`);
    }
    return {
      idx,
      line,
      unitPriceCents,
      grossCents,
      explicitDiscountCents,
      remainingCapacity: grossCents - explicitDiscountCents,
      extraDiscountCents: 0,
    };
  });

  const totalRemainingCapacity = base.reduce((sum, item) => sum + item.remainingCapacity, 0);
  if (orderDiscountCents > totalRemainingCapacity) {
    throw new Error('Total discount exceeds cart subtotal');
  }

  if (orderDiscountCents > 0 && totalRemainingCapacity > 0) {
    let allocated = 0;
    const withRemainders = base.map((item) => {
      const exactNumerator = orderDiscountCents * item.remainingCapacity;
      const floorShare = Math.floor(exactNumerator / totalRemainingCapacity);
      const capped = Math.min(floorShare, item.remainingCapacity);
      item.extraDiscountCents = capped;
      allocated += capped;
      return {
        item,
        remainder: exactNumerator % totalRemainingCapacity,
      };
    });

    let remainingToDistribute = orderDiscountCents - allocated;
    withRemainders.sort((a, b) => b.remainder - a.remainder);

    let cursor = 0;
    while (remainingToDistribute > 0 && withRemainders.length > 0) {
      const entry = withRemainders[cursor % withRemainders.length];
      if (entry.item.extraDiscountCents < entry.item.remainingCapacity) {
        entry.item.extraDiscountCents += 1;
        remainingToDistribute -= 1;
      }
      cursor += 1;
      if (cursor > withRemainders.length * 4 && remainingToDistribute > 0) {
        break;
      }
    }
  }

  const calculatedLines: CalculatedPosLine[] = base.map((item) => {
    const discountCents = item.explicitDiscountCents + item.extraDiscountCents;
    const netCents = item.grossCents - discountCents;
    const taxCents = Math.round(netCents * item.line.taxRate);
    const lineTotalCents = netCents + taxCents;
    return {
      variantId: item.line.variantId,
      quantity: item.line.quantity,
      unitPriceCents: item.unitPriceCents,
      grossCents: item.grossCents,
      discountCents,
      taxCents,
      lineTotalCents,
    };
  });

  const subtotalCents = calculatedLines.reduce((sum, l) => sum + l.grossCents, 0);
  const discountCents = calculatedLines.reduce((sum, l) => sum + l.discountCents, 0);
  const taxCents = calculatedLines.reduce((sum, l) => sum + l.taxCents, 0);
  const totalCents = subtotalCents - discountCents + taxCents;

  const effectiveDiscountPercent =
    subtotalCents > 0 ? Number(((discountCents / subtotalCents) * 100).toFixed(4)) : 0;

  return {
    lines: calculatedLines,
    subtotalCents,
    discountCents,
    taxCents,
    totalCents,
    effectiveDiscountPercent,
  };
}

export function calculateProportionalReturnLine(
  saleItem: {
    quantity: number;
    unitPrice: number;
    discountAmount: number;
    taxAmount: number;
  },
  returnQty: number,
): {
  refundUnitAmount: number;
  refundTaxAmount: number;
  refundLineTotal: number;
} {
  if (returnQty <= 0 || returnQty > saleItem.quantity) {
    throw new Error('Invalid return quantity');
  }

  const origGrossCents = toCents(saleItem.unitPrice) * saleItem.quantity;
  const origNetCents = origGrossCents - toCents(saleItem.discountAmount);
  const origTaxCents = toCents(saleItem.taxAmount);

  const refundNetCents = Math.round((origNetCents * returnQty) / saleItem.quantity);
  const refundTaxCents = Math.round((origTaxCents * returnQty) / saleItem.quantity);
  const refundLineTotalCents = refundNetCents + refundTaxCents;
  const refundUnitCents = Math.round(refundNetCents / returnQty);

  return {
    refundUnitAmount: fromCents(refundUnitCents),
    refundTaxAmount: fromCents(refundTaxCents),
    refundLineTotal: fromCents(refundLineTotalCents),
  };
}
