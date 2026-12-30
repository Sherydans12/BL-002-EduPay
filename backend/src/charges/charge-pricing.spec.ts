import { chargePricing, chargeTerms } from './charge-pricing';

const base = {
  amount: 204_000,
  listAmount: 240_000,
  isEnrollmentFee: false,
  discountId: 1,
  discount: { name: 'Segundo hijo' },
  prepayment: null,
};
const prepayment = {
  monthlyAmount: 240_000,
  installments: 10,
  discountAmount: 168_000,
  enrollmentFeeAmount: 240_000,
};

describe('chargePricing', () => {
  it('explains the discount, and nothing at the normal or an unknown amount', () => {
    expect(chargePricing(base)).toEqual({
      listAmount: 240_000,
      discountAmount: 36_000,
      percent: 15,
      name: 'Segundo hijo',
      isPromotion: false,
    });
    expect(chargePricing({ ...base, amount: 240_000 })).toBeNull();
    expect(chargePricing({ ...base, listAmount: null })).toBeNull();
    // One third does not split exactly: two decimals are enough to show.
    expect(chargePricing({ ...base, amount: 160_000 })?.percent).toBe(33.33);
  });

  it('keeps the agreed percentage when the promotion deducted a paid fee', () => {
    const promotion = { ...base, listAmount: null, discount: null, prepayment };
    expect(chargePricing({ ...promotion, amount: 199_200 })).toMatchObject({
      discountAmount: 40_800,
      percent: 7,
      isPromotion: true,
    });
    const fee = { ...promotion, isEnrollmentFee: true };
    expect(chargePricing({ ...fee, amount: 0 })?.percent).toBe(100);
    expect(chargePricing({ ...fee, amount: 240_000 })).toBeNull();
  });
});

describe('chargeTerms', () => {
  const active = new Set([1]);

  it('never bills an enrollment fee at $0 nor an unexplained $0', () => {
    expect(() =>
      chargeTerms({ amount: 0, listAmount: 1, discountId: 1 }, true, active),
    ).toThrow('matrícula');
    expect(() => chargeTerms({ amount: 0 }, false, active)).toThrow('$0');
  });

  it('drops the reason at the normal amount', () => {
    expect(
      chargeTerms({ amount: 5, listAmount: 5, discountId: 1 }, false, active),
    ).toEqual({ listAmount: 5, discountId: null });
  });

  it('forgets the normal amount when an older screen changes the amount', () => {
    const current = { amount: 204_000, listAmount: 240_000, discountId: 1 };
    expect(chargeTerms({ amount: 204_000 }, false, active, current)).toEqual({
      listAmount: 240_000,
      discountId: 1,
    });
    expect(chargeTerms({ amount: 200_000 }, false, active, current)).toEqual({
      listAmount: null,
      discountId: null,
    });
  });
});
