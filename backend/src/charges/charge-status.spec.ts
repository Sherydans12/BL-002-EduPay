import { chargeStatus } from './charge-status';

describe('chargeStatus', () => {
  const past = new Date('2020-03-05');
  const future = new Date('2099-03-05');
  const charge = (status: string, dueDate = past) =>
    ({ amount: 1000, status, dueDate }) as Parameters<typeof chargeStatus>[0];

  it('keeps an overdue charge overdue while it has debt', () => {
    expect(chargeStatus(charge('OVERDUE'), 400)).toBe('OVERDUE');
    expect(chargeStatus(charge('OVERDUE'), 0)).toBe('OVERDUE');
    expect(chargeStatus(charge('OVERDUE'), 1000)).toBe('PAID');
  });

  it('leaves the first overdue mark to the daily process', () => {
    expect(chargeStatus(charge('PENDING'), 400)).toBe('PARTIALLY_PAID');
    expect(chargeStatus(charge('PENDING'), 0)).toBe('PENDING');
    expect(chargeStatus(charge('PAID'), 0)).toBe('PENDING');
  });

  it('is no longer overdue when its due date moves forward', () => {
    expect(chargeStatus(charge('OVERDUE', future), 0)).toBe('PENDING');
    expect(chargeStatus(charge('OVERDUE', future), 400)).toBe('PARTIALLY_PAID');
  });

  it('never revives a cancelled charge', () => {
    expect(chargeStatus(charge('CANCELLED'), 1000)).toBe('CANCELLED');
  });
});
