import { describe, expect, it } from "vitest";
import {
  chargeState,
  conceptWithYear,
  partialPaymentText,
} from "./charge-state";

const today = "2027-04-05";
const charge = (
  status: "PENDING" | "PARTIALLY_PAID" | "PAID" | "OVERDUE" | "CANCELLED",
  paidAmount = 0,
  dueDate = "2027-05-05T00:00:00.000Z",
  amount = 1000,
) => ({ status, paidAmount, dueDate, amount });

describe("chargeState", () => {
  it("keeps the partial payment visible in an overdue charge", () => {
    expect(chargeState(charge("OVERDUE", 400), today)).toMatchObject({
      label: "Vencida con abono",
      overdue: true,
    });
    // Venció ayer y el proceso diario todavía no la marca.
    expect(
      chargeState(
        charge("PARTIALLY_PAID", 400, "2027-04-04T00:00:00.000Z"),
        today,
      ).label,
    ).toBe("Vencida con abono");
  });

  it("is not overdue on its due date", () => {
    const due = "2027-04-05T00:00:00.000Z";
    expect(chargeState(charge("PENDING", 0, due), today).label).toBe(
      "Pendiente",
    );
    expect(chargeState(charge("PARTIALLY_PAID", 1, due), today).label).toBe(
      "Abonada",
    );
  });

  it("names settled, covered and cancelled charges", () => {
    expect(
      [
        charge("PAID", 1000),
        charge("PAID", 0, undefined, 0),
        charge("CANCELLED", 0, "2020-01-01"),
      ].map((item) => chargeState(item, today).label),
    ).toEqual(["Pagada", "Cubierta", "Anulada"]);
  });
});

it("describes only charges with a balance", () => {
  expect(partialPaymentText(charge("OVERDUE", 400))).toBe(
    "Abonado $400 de $1.000, saldo $600",
  );
  expect(partialPaymentText(charge("PAID", 1000))).toBe("");
  expect(partialPaymentText(charge("PENDING"))).toBe("");
});

it("does not repeat a year that the concept already names", () => {
  expect(conceptWithYear("Mensualidad 2027", "2027")).toBe("Mensualidad 2027");
  expect(conceptWithYear("Mensualidad", "2027")).toBe("Mensualidad 2027");
});
