const DAY = 86_400_000;

const chileDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Santiago',
});

/**
 * Civil day a payment belongs to. The cashier registers a day, stored at 00:00
 * UTC; Webpay stores the real instant, which counts as its day in Chile. The
 * same rule in SQL is `PAYMENT_DAY`.
 */
export function paymentDay(date: Date): string {
  return date.getTime() % DAY === 0
    ? date.toISOString().slice(0, 10)
    : chileDate.format(date);
}

/** First instant of a civil day in Chile (UTC-3 or UTC-4). */
function chileDayStart(day: string): Date {
  const midnight = Date.parse(`${day}T00:00:00.000Z`);
  const start = [3, 4]
    .map((hours) => new Date(midnight + hours * 3_600_000))
    .find((instant) => chileDate.format(instant) === day);
  return start ?? new Date(midnight + 4 * 3_600_000);
}

type PaymentDateCondition = {
  paymentDate: { equals?: Date; gte?: Date; lt?: Date; not?: Date };
};

/** Prisma filter for payments whose `paymentDay` is in the range, both included. */
export function paymentDayRange(from?: string, to?: string) {
  const conditions: Array<
    PaymentDateCondition | { OR: PaymentDateCondition[] }
  > = [];
  if (from) {
    const day = from.slice(0, 10);
    conditions.push({
      OR: [
        { paymentDate: { equals: new Date(`${day}T00:00:00.000Z`) } },
        { paymentDate: { gte: chileDayStart(day) } },
      ],
    });
  }
  if (to) {
    const next = new Date(Date.parse(`${to.slice(0, 10)}T00:00:00.000Z`) + DAY);
    conditions.push({
      paymentDate: {
        lt: chileDayStart(next.toISOString().slice(0, 10)),
        not: next,
      },
    });
  }
  return conditions.length > 0 ? { AND: conditions } : {};
}

/** Adds months to a `YYYY-MM` key. */
export function addMonths(month: string, count: number): string {
  const [year, index] = month.split('-').map(Number);
  return new Date(Date.UTC(year, index - 1 + count, 1))
    .toISOString()
    .slice(0, 7);
}

/** Every month between two `YYYY-MM` keys, both included. */
export function monthRange(from: string, to: string): string[] {
  const months: string[] = [];
  for (let month = from; month <= to; month = addMonths(month, 1))
    months.push(month);
  return months;
}
