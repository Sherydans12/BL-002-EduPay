import { describe, expect, it } from "vitest";
import type { Charge, PrepaymentQuote } from "./api";
import {
  appliedPercent,
  deadlineError,
  editablePlanCharges,
  formatPercent,
  isCoveredFee,
  discountError,
  discountPercent,
  percentDiscount,
  standardDiscount,
  previousMonthly,
  summarizeQuotes,
} from "./annual-prepayment";
import { enrollmentFee } from "./enrollment-fee";

const quote = (credited: number): PrepaymentQuote => ({
  normalAnnualAmount: 2_400_000,
  discountPercent: 7,
  discountAmount: 168_000,
  enrollmentFeeAmount: 240_000,
  enrollmentFeeCredited: credited,
  installmentAmount: (2_232_000 - credited) / 10,
  totalAmount: 2_232_000 - credited,
});
const charge = (id: number, label: string, data: Partial<Charge> = {}) =>
  ({
    id,
    amount: 240_000,
    paidAmount: 0,
    status: "PENDING",
    enrollment: { academicYear: { id: Number(label), label } },
    ...data,
  }) as Charge;

describe("summarizeQuotes", () => {
  it("adds up siblings and keeps the saving when a fee is credited", () => {
    expect(summarizeQuotes([quote(0)])).toMatchObject({
      total: 2_232_000,
      waivedFees: 240_000,
      creditedFees: 0,
      saving: 408_000,
    });
    expect(summarizeQuotes([quote(0), quote(240_000)])).toEqual({
      students: 2,
      normalAnnual: 4_800_000,
      discount: 336_000,
      waivedFees: 240_000,
      creditedFees: 240_000,
      total: 4_224_000,
      saving: 816_000,
    });
  });
});

describe("sibling discount", () => {
  const offer = {
    monthlyAmount: 240_000,
    installments: 10,
    discountPercent: 7,
    minDiscountPercent: 1,
    maxDiscountPercent: 50,
  };

  it("turns a percentage into pesos and back", () => {
    expect(standardDiscount(offer)).toBe(168_000);
    for (const percent of [1, 7, 8.2, 12.35, 15, 50])
      expect(discountPercent(offer, percentDiscount(offer, percent))).toBe(
        percent,
      );
    expect(discountPercent(offer, 350_000)).toBe(14.58);
    expect(discountPercent(offer, 0)).toBe(0);
  });

  it("rejects what the server would not accept", () => {
    for (const amount of [24_000, 168_000, 350_010, 1_200_000])
      expect(discountError(offer, amount)).toBeUndefined();
    for (const amount of [-10, 0, 23_990, 1_200_010])
      expect(discountError(offer, amount)).toContain("$24.000");
    expect(discountError(offer, 350_005)).toContain("terminar en 0");
  });

  it("recovers the percentage from a recorded promotion", () => {
    const item = { monthlyAmount: 240_000, installments: 10 };
    expect(
      [168_000, 360_000, 300_000].map((discountAmount) =>
        formatPercent(appliedPercent({ ...item, discountAmount })),
      ),
    ).toEqual(["7%", "15%", "12,5%"]);
  });
});

describe("covered fee", () => {
  const covered = charge(1, "2027", {
    amount: 0,
    status: "PAID",
    isEnrollmentFee: true,
    prepaymentId: 5,
  });

  it("reads as paid, unlike a credited one it has no cost", () => {
    expect(isCoveredFee(covered)).toBe(true);
    expect(isCoveredFee({ ...covered, amount: 240_000 })).toBe(false);
    expect(
      enrollmentFee({ charges: [covered], payments: [] }, 2027).state,
    ).toBe("PAID");
  });

  it("stays out of the plan editor, like the cancelled ones", () => {
    const open = charge(2, "2027");
    expect(
      editablePlanCharges([
        covered,
        open,
        charge(3, "2027", { status: "CANCELLED" }),
      ]),
    ).toEqual([open]);
  });
});

describe("previousMonthly", () => {
  it("takes the usual monthly amount of the latest earlier year", () => {
    const charges = [
      charge(1, "2025", { amount: 100 }),
      charge(2, "2026", { amount: 180_000 }),
      charge(3, "2026", { amount: 180_000 }),
      charge(4, "2026", { amount: 5_000 }),
      charge(5, "2026", { amount: 200_000, isEnrollmentFee: true }),
      charge(6, "2027"),
    ];
    expect(previousMonthly(charges, "2027")).toEqual({
      label: "2026",
      amount: 180_000,
    });
    expect(previousMonthly([charge(6, "2027")], "2027")).toBeNull();
  });
});

describe("deadlineError", () => {
  it("accepts the last day and explains the next one", () => {
    const offer = { deadline: "2027-01-15" };
    expect(deadlineError(offer, "2027-01-15")).toBeUndefined();
    expect(deadlineError(offer, "2027-01-16")).toContain("15-01-2027");
  });
});
