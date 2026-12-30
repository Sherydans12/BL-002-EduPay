import {
  isDiscountAmount,
  isDiscountPercent,
  percentToAmount,
  prepaymentDueDates,
  prepaymentOffer,
  quotePrepayment,
} from './annual-prepayment.offer';

describe('annual prepayment terms', () => {
  it('charges ten installments of 223.200 and waives the enrollment fee', () => {
    expect(quotePrepayment(false)).toEqual({
      normalAnnualAmount: 2_400_000,
      discountPercent: 7,
      discountAmount: 168_000,
      enrollmentFeeAmount: 240_000,
      enrollmentFeeCredited: 0,
      installmentAmount: 223_200,
      totalAmount: 2_232_000,
    });
  });

  it('deducts an enrollment fee that was already paid', () => {
    expect(quotePrepayment(true)).toMatchObject({
      enrollmentFeeCredited: 240_000,
      installmentAmount: 199_200,
      totalAmount: 1_992_000,
    });
  });

  it.each([
    [10, 240_000, 2_160_000],
    [15, 360_000, 2_040_000],
    [8.2, 196_800, 2_203_200],
    [12.35, 296_400, 2_103_600],
    [50, 1_200_000, 1_200_000],
  ])('applies a sibling discount of %s%%', (percent, discount, total) => {
    const quote = quotePrepayment(false, percentToAmount(percent));
    expect(quote).toMatchObject({
      discountPercent: percent,
      discountAmount: discount,
      totalAmount: total,
    });
    expect(quote.installmentAmount * 10).toBe(total);
  });

  it('limits the sibling discount and its decimals', () => {
    for (const valid of [1, 7, 8.2, 12.35, 50])
      expect(isDiscountPercent(valid)).toBe(true);
    for (const invalid of [0, 0.5, -10, 50.01, 100, 12.345, NaN, Infinity])
      expect(isDiscountPercent(invalid)).toBe(false);
  });

  it('applies an agreed amount exactly and shows its rounded percentage', () => {
    expect(quotePrepayment(false, 350_000)).toMatchObject({
      discountPercent: 14.58,
      discountAmount: 350_000,
      installmentAmount: 205_000,
      totalAmount: 2_050_000,
    });
  });

  it('limits the discount in pesos and keeps equal installments', () => {
    for (const valid of [24_000, 168_000, 350_010, 1_200_000])
      expect(isDiscountAmount(valid)).toBe(true);
    for (const invalid of [0, 23_990, 350_005, 1_200_010, -240_000, 1.5, NaN])
      expect(isDiscountAmount(invalid)).toBe(false);
  });

  it('bills from March to December on the 5th', () => {
    const dates = prepaymentDueDates('2027');
    expect(dates).toHaveLength(10);
    expect([dates[0], dates[9]]).toEqual(['2027-03-05', '2027-12-05']);
  });
});

describe('prepaymentOffer', () => {
  const offer = {
    year: '2027',
    deadline: '2027-01-15',
    concept: 'Mensualidad',
  };
  const raw = (value: unknown) => JSON.stringify({ school: value });

  it('is off unless the school has an offer', () => {
    expect(prepaymentOffer('school', undefined)).toBeNull();
    expect(prepaymentOffer('school', '')).toBeNull();
    expect(prepaymentOffer('other', raw(offer))).toBeNull();
    expect(prepaymentOffer('constructor', raw(offer))).toBeNull();
    expect(prepaymentOffer('school', raw(offer))).toEqual(offer);
  });

  it.each([
    ['not json', '{'],
    ['no deadline', raw({ ...offer, deadline: undefined })],
    ['impossible date', raw({ ...offer, deadline: '2027-02-30' })],
    ['no concept', raw({ ...offer, concept: ' ' })],
    ['numeric year', raw({ ...offer, year: 2027 })],
    ['null offer', raw(null)],
  ])('stays off with %s', (_name, value) => {
    expect(prepaymentOffer('school', value)).toBeNull();
  });
});
