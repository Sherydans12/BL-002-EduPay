import {
  addMonths,
  monthRange,
  paymentDay,
  paymentDayRange,
} from './payment-day';

type Condition = {
  OR?: Condition[];
  paymentDate?: { equals?: Date; gte?: Date; lt?: Date; not?: Date };
};

/** Evaluates the Prisma filter in memory. */
function matches(date: Date, condition: Condition): boolean {
  if (condition.OR) return condition.OR.some((item) => matches(date, item));
  const { equals, gte, lt, not } = condition.paymentDate ?? {};
  return (
    (!equals || date.getTime() === equals.getTime()) &&
    (!gte || date >= gte) &&
    (!lt || date < lt) &&
    (!not || date.getTime() !== not.getTime())
  );
}

describe('day of a payment', () => {
  it('keeps the day the cashier registered and uses Chile for Webpay', () => {
    expect(paymentDay(new Date('2027-01-01T00:00:00.000Z'))).toBe('2027-01-01');
    // 22:30 on December 31 in Chile.
    expect(paymentDay(new Date('2027-01-01T01:30:00.000Z'))).toBe('2026-12-31');
    expect(paymentDay(new Date('2027-01-01T03:00:00.001Z'))).toBe('2027-01-01');
    // Winter time.
    expect(paymentDay(new Date('2026-07-01T03:30:00.000Z'))).toBe('2026-06-30');
  });

  it('filters with the same rule, daylight saving changes included', () => {
    const days = [
      '2026-04-04',
      '2026-04-05',
      '2026-09-05',
      '2026-09-06',
      '2026-12-31',
    ];
    for (const day of days) {
      const { AND } = paymentDayRange(day, day) as { AND: Condition[] };
      const start = Date.parse(`${day}T00:00:00.000Z`) - 86_400_000;
      for (let minutes = 0; minutes <= 4 * 1440; minutes += 30) {
        const instant = new Date(start + minutes * 60_000);
        expect([
          instant.toISOString(),
          AND.every((c) => matches(instant, c)),
        ]).toEqual([instant.toISOString(), paymentDay(instant) === day]);
      }
    }
  });

  it('accepts open ranges', () => {
    expect(paymentDayRange()).toEqual({});
    expect(paymentDayRange('2026-12-01')).toEqual({
      AND: [expect.any(Object)],
    });
  });

  it('lists months across years', () => {
    expect(addMonths('2026-12', 1)).toBe('2027-01');
    expect(monthRange('2026-11', '2027-02')).toEqual([
      '2026-11',
      '2026-12',
      '2027-01',
      '2027-02',
    ]);
  });
});
