import { describe, expect, it } from "vitest";

import type { WithdrawalCharge } from "./api";
import {
  formatCivilDate,
  selectableChargeIds,
  withdrawalTotals,
} from "./withdrawal";

const charge = (
  id: number,
  dueDate: string,
  data: Partial<WithdrawalCharge> = {},
): WithdrawalCharge => ({
  id,
  dueDate,
  conceptName: "Mensualidad",
  academicYearLabel: "2026",
  amount: 1000,
  paidAmount: 0,
  balance: 1000,
  isEnrollmentFee: false,
  cancellable: true,
  ...data,
});

describe("retiro de un alumno", () => {
  const charges = [
    charge(1, "2026-05-05"),
    charge(2, "2026-06-05", { paidAmount: 400, balance: 600 }),
    charge(3, "2026-12-18", { isEnrollmentFee: true, cancellable: false }),
  ];

  it("no selecciona cargos que no se pueden anular", () => {
    expect(selectableChargeIds(charges)).toEqual([1, 2]);
  });

  it("elige solo lo que vence después de la fecha de retiro", () => {
    expect(selectableChargeIds(charges, "2026-05-05")).toEqual([2]);
  });

  it("separa lo que se anula de lo que seguirá como deuda", () => {
    expect(withdrawalTotals(charges, new Set([2]))).toEqual({
      cancelled: 600,
      remaining: 2000,
    });
  });

  it("no corre la fecha por zona horaria", () => {
    expect(formatCivilDate("2026-06-05")).toBe("05-06-2026");
  });
});
