import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { formatPaymentDate } from "./format-payment-date";

describe("formatPaymentDate", () => {
  const original = process.env.TZ;
  beforeAll(() => {
    process.env.TZ = "America/Santiago";
  });
  afterAll(() => {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  });

  it("conserva el día de vencimiento en la hora de Chile", () => {
    const dueDate = "2027-03-05T00:00:00.000Z";
    expect(new Date(dueDate).getDate()).toBe(4);
    expect(formatPaymentDate(dueDate)).toBe("05-03-2027");
    expect(
      formatPaymentDate(dueDate, { day: "2-digit", month: "short" }),
    ).toContain("05");
  });
});
