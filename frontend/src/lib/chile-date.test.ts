import { describe, expect, it } from "vitest";
import { civilDay, periodStart, todayInChile } from "./chile-date";
import { formatPaymentDate } from "./format-payment-date";

describe("fechas en Chile", () => {
  it("mantiene el día de hoy después de las 21:00", () => {
    expect(todayInChile(new Date("2027-01-01T01:30:00.000Z"))).toBe("2026-12-31");
    expect(todayInChile(new Date("2027-01-01T03:00:00.000Z"))).toBe("2027-01-01");
  });

  it("calcula el inicio de la semana, el mes y el año", () => {
    expect(periodStart("week", "2027-01-03")).toBe("2026-12-28");
    expect(periodStart("week", "2026-12-28")).toBe("2026-12-28");
    expect(periodStart("month", "2026-12-31")).toBe("2026-12-01");
    expect(periodStart("year", "2026-12-31")).toBe("2026-01-01");
  });

  it("muestra el día en que entró cada pago", () => {
    expect(civilDay("2027-01-01T00:00:00.000Z")).toBe("2027-01-01");
    expect(civilDay("2027-01-01T01:30:00.000Z")).toBe("2026-12-31");
    expect(formatPaymentDate("2027-01-01T01:30:00.000Z")).toBe(
      formatPaymentDate("2026-12-31T00:00:00.000Z"),
    );
  });
});
