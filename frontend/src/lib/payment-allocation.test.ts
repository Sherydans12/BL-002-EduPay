import { describe, expect, it } from "vitest";
import { allocatePayment } from "./payment-allocation";

const charge = (id: number, dueDate: string, paidAmount = 0, amount = 100) => ({
  id,
  amount,
  paidAmount,
  dueDate: `${dueDate}T00:00:00.000Z`,
});
const ids = (result: ReturnType<typeof allocatePayment<ReturnType<typeof charge>>>) =>
  result.lines.map(({ charge: { id }, amount }) => [id, amount]);

describe("allocatePayment", () => {
  // Dos hermanos: las cuotas llegan agrupadas por alumno.
  const family = [
    charge(1, "2027-03-05", 40),
    charge(2, "2027-04-05"),
    charge(3, "2027-03-05"),
    charge(4, "2026-12-05"),
  ];

  it("covers the oldest charges first and leaves the last one with a balance", () => {
    const result = allocatePayment(family, 200);
    expect(ids(result)).toEqual([
      [4, 100],
      [1, 60],
      [3, 40],
    ]);
    expect(result.left).toBe(0);
  });

  it("never exceeds a balance and reports what is left over", () => {
    const result = allocatePayment(family, 500);
    expect(ids(result)).toEqual([
      [4, 100],
      [1, 60],
      [3, 100],
      [2, 100],
    ]);
    expect(result.left).toBe(140);
  });

  it("skips settled charges and an empty amount", () => {
    expect(ids(allocatePayment([charge(1, "2027-03-05", 100)], 50))).toEqual([]);
    expect(ids(allocatePayment(family, 0))).toEqual([]);
  });
});
