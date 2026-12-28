import { describe, expect, it } from "vitest";
import type { AcademicYear, AccountStatementPayment, Charge } from "./api";
import {
  enrollmentFee,
  enrollmentYear,
  otherYearsDebt,
  todayInChile,
  validateDraft,
  type EnrollmentPaymentDraft,
} from "./enrollment-fee";

const year = (id: number, label: string, data: Partial<AcademicYear> = {}) =>
  ({
    id,
    label,
    startDate: `${label}-03-01T00:00:00.000Z`,
    endDate: `${label}-12-15T00:00:00.000Z`,
    status: "DRAFT",
    ...data,
  }) as AcademicYear;

const charge = (id: number, yearId: number, data: Partial<Charge> = {}) =>
  ({
    id,
    amount: 240000,
    paidAmount: 0,
    status: "PENDING",
    isEnrollmentFee: true,
    dueDate: "2026-12-15T00:00:00.000Z",
    enrollment: { academicYear: { id: yearId, label: String(2020 + yearId) } },
    ...data,
  }) as Charge;

describe("enrollmentYear", () => {
  const active = year(6, "2026", { status: "ACTIVE", isInstitutional: true });

  it("chooses the nearest year that has not started", () => {
    const years = [year(8, "2028"), active, year(7, "2027")];
    expect(enrollmentYear(years, "2026-12-28")?.id).toBe(7);
  });

  it("ignores closed years and falls back to the institutional one", () => {
    const years = [year(7, "2027", { status: "CLOSED" }), active];
    expect(enrollmentYear(years, "2026-12-28")?.id).toBe(6);
    expect(enrollmentYear([], "2026-12-28")).toBeUndefined();
  });
});

describe("enrollmentFee", () => {
  it("charges the balance of the fee, not the monthly charges of the year", () => {
    const fee = charge(1, 7, { paidAmount: 40000, status: "PARTIALLY_PAID" });
    const charges = [charge(2, 7, { isEnrollmentFee: false }), fee];
    expect(enrollmentFee({ charges, payments: [] }, 7)).toEqual({
      state: "PAYABLE",
      charge: fee,
      balance: 200000,
    });
  });

  it("does not take the fee of another year, even with a similar due date", () => {
    expect(
      enrollmentFee({ charges: [charge(1, 6)], payments: [] }, 7),
    ).toEqual({ state: "MISSING" });
  });

  it("reports a paid fee with its last payment", () => {
    const fee = charge(1, 7, { paidAmount: 240000, status: "PAID" });
    const payment = { id: 9, chargeId: 1 } as AccountStatementPayment;
    const payments = [{ id: 8, chargeId: 5 } as AccountStatementPayment, payment];
    expect(enrollmentFee({ charges: [fee], payments }, 7)).toEqual({
      state: "PAID",
      charge: fee,
      payment,
    });
  });

  it("ignores cancelled fees and stops when two are live", () => {
    const cancelled = charge(1, 7, { status: "CANCELLED" });
    expect(
      enrollmentFee({ charges: [cancelled], payments: [] }, 7).state,
    ).toBe("MISSING");
    expect(
      enrollmentFee({ charges: [cancelled, charge(2, 7)], payments: [] }, 7)
        .state,
    ).toBe("PAYABLE");
    expect(
      enrollmentFee({ charges: [charge(2, 7), charge(3, 7)], payments: [] }, 7)
        .state,
    ).toBe("DUPLICATED");
  });
});

describe("otherYearsDebt", () => {
  it("adds only what is still owed in other years", () => {
    expect(
      otherYearsDebt(
        [
          charge(1, 7),
          charge(2, 6, { amount: 100000, paidAmount: 30000 }),
          charge(3, 6, { status: "CANCELLED" }),
          charge(4, 5, { paidAmount: 240000, status: "PAID" }),
        ],
        7,
      ),
    ).toEqual({ labels: ["2026"], amount: 70000 });
  });
});

describe("validateDraft", () => {
  const draft: EnrollmentPaymentDraft = {
    method: "TRANSFER",
    paymentDate: "2026-12-28",
    boleta: "PENDING",
    boletaNumber: "",
    boletaFile: null,
  };

  it("accepts a pending receipt without number or file", () => {
    expect(validateDraft(draft, "2026-12-28")).toEqual({});
  });

  it("requires number and PDF when the receipt is attached", () => {
    expect(
      Object.keys(validateDraft({ ...draft, boleta: "ATTACHED" }, "2026-12-28")),
    ).toEqual(["boletaNumber", "boletaFile"]);
  });

  it("requires method and a date that is not in the future", () => {
    expect(
      Object.keys(
        validateDraft(
          { ...draft, method: null, paymentDate: "2026-12-29" },
          "2026-12-28",
        ),
      ),
    ).toEqual(["method", "paymentDate"]);
  });
});

it("uses the Chilean day, also late at night", () => {
  expect(todayInChile(new Date("2026-12-29T02:30:00.000Z"))).toBe("2026-12-28");
});
