import { describe, expect, it } from "vitest";
import type { CoursePlanStudent, Discount, PaymentConcept } from "./api";
import {
  billingTerms,
  commonPrice,
  describePlan,
  monthlyConcepts,
  needsReview,
  parsePercent,
  percentRange,
  priceDiscount,
  priceError,
  priceInput,
  pricePercent,
  reasonName,
  repeatPrevious,
  withDiscount,
  withDiscountAmount,
  withListAmount,
  withPercent,
} from "./monthly-plan";

const normal = { listAmount: 240_000, discountId: null, amount: 240_000 };
const sibling: Discount = {
  id: 1,
  name: "Segundo hijo",
  percent: 15,
  isActive: true,
};
const custom: Discount = { id: 2, name: "Beca", percent: null, isActive: true };

describe("parsePercent", () => {
  it("acepta coma, punto y el signo, y nada fuera de 0 a 100", () => {
    expect(["15", "12,5", "12.5", " 7 % ", "100"].map(parsePercent)).toEqual([
      15, 12.5, 12.5, 7, 100,
    ]);
    for (const text of ["", "101", "-5", "1,234", "quince"])
      expect(parsePercent(text)).toBeNull();
  });
});

describe("precio de una cuota", () => {
  it("aplica el porcentaje del descuento y permite ajustarlo", () => {
    const discounted = withDiscount(normal, sibling);
    expect(discounted).toEqual({
      listAmount: 240_000,
      discountId: 1,
      amount: 204_000,
    });
    expect(withPercent(discounted, 12.5).amount).toBe(210_000);
    expect(withDiscount(discounted, null)).toEqual(normal);
  });

  it("deja el monto a la espera si el descuento no trae porcentaje", () => {
    const waiting = withDiscount(normal, custom);
    expect(waiting).toEqual({ ...normal, discountId: 2 });
    expect(priceError(waiting)).toContain("Falta la rebaja");
  });

  it("conserva el porcentaje al cambiar el monto normal", () => {
    const next = withListAmount(withDiscount(normal, sibling), 200_000);
    expect(next.amount).toBe(170_000);
    expect(pricePercent(next)).toBe(15);
    expect(withListAmount(normal, 250_000).amount).toBe(250_000);
  });

  it("parte del monto actual cuando el normal no se registró", () => {
    const legacy = { listAmount: null, discountId: null, amount: 220_000 };
    expect(priceError(legacy)).toBeUndefined();
    expect(priceInput(legacy)).toEqual({ amount: 220_000 });
    expect(withDiscount(legacy, sibling)).toMatchObject({
      listAmount: 220_000,
      amount: 187_000,
    });
  });

  it("exige un motivo para rebajar y no deja la matrícula en $0", () => {
    expect(priceError(normal)).toBeUndefined();
    expect(priceError({ ...normal, amount: 180_000 })).toContain("descuento");
    expect(priceError({ ...normal, amount: 250_000 })).toContain("Supera");
    const free = { ...normal, amount: 0, discountId: 2 };
    expect(priceError(free)).toBeUndefined();
    expect(priceError(free, true)).toContain("matrícula");
  });

  it("no envía un motivo si paga lo normal", () => {
    expect(priceInput({ ...normal, discountId: 2 })).toEqual({
      amount: 240_000,
      listAmount: 240_000,
    });
  });
});

const student = (fields: Partial<CoursePlanStudent>): CoursePlanStudent => ({
  enrollmentId: 1,
  studentId: 1,
  name: "Alumno",
  guardianName: "Apoderado",
  hasGuardian: true,
  plan: null,
  siblings: [],
  previous: null,
  ...fields,
});
const previous = {
  yearLabel: "2026",
  amount: 187_000,
  normalAmount: 220_000,
  percent: 15,
  reason: "Descuento Funcionario",
};
const plan = {
  installments: 10,
  minAmount: 204_000,
  maxAmount: 204_000,
  totalAmount: 2_040_000,
  paidAmount: 0,
  discountName: "Segundo hijo",
  discountPercent: 15,
  isPromotion: false,
};

describe("curso", () => {
  it("pide revisar a quien pagó menos o tiene hermanos, si falta su plan", () => {
    expect(needsReview(student({ previous }))).toBe(true);
    expect(needsReview(student({ previous, plan }))).toBe(false);
    expect(needsReview(student({ previous: { ...previous, percent: 0 } }))).toBe(
      false,
    );
  });

  it("repite la rebaja del año anterior sin suponer el motivo", () => {
    const staff = { ...sibling, id: 3, name: "descuento funcionario" };
    expect(repeatPrevious(normal, previous, [sibling, staff])).toEqual({
      listAmount: 240_000,
      discountId: 3,
      amount: 204_000,
    });
    // Mismo porcentaje, pero otro motivo: queda por elegir.
    const open = repeatPrevious(normal, previous, [sibling]);
    expect(open).toMatchObject({ discountId: null, amount: 204_000 });
    expect(priceError(open)).toContain("Elige el descuento");
    // Al elegirlo se conserva el monto, no el porcentaje sugerido.
    expect(
      withDiscount(open, { ...sibling, percent: 10 }),
    ).toMatchObject({ discountId: 1, amount: 204_000 });
  });

  it("toma como monto del plan el que más se repite", () => {
    const usual = { listAmount: 240_000, discountId: 1, amount: 210_000 };
    expect(commonPrice([{ ...usual, amount: 180_000 }, usual, usual])).toEqual(
      usual,
    );
    expect(commonPrice([])).toBeUndefined();
  });

  it("rescata el motivo escrito en el concepto antiguo", () => {
    expect(
      ["Mensualidad Segundo Hijo", "Mensualidad 2026", "Becada"].map(
        reasonName,
  repeatPrevious,
      ),
    ).toEqual(["Segundo Hijo", "", "Becada"]);
  });

  it("describe el plan, también con meses distintos", () => {
    expect(describePlan(plan)).toBe(
      "10 cuotas de $204.000 · Segundo hijo 15%",
    );
    expect(
      describePlan({ ...plan, minAmount: 180_000, discountName: null }),
    ).toBe("10 cuotas de $180.000 a $204.000");
  });

  it("deja primero el concepto del año y fuera la matrícula", () => {
    const concept = (id: number, name: string, isActive = true) =>
      ({ id, name, isActive }) as PaymentConcept;
    expect(
      monthlyConcepts(
        [
          concept(1, "Mensualidad General"),
          concept(2, "Mensualidad 2027"),
          concept(3, "Matrícula y mensualidad"),
          concept(4, "Mensualidad antigua", false),
        ],
        "2027",
      ).map(({ id }) => id),
    ).toEqual([2, 1]);
  });
});

describe("billingTerms", () => {
  it("suma por motivo y deja fuera lo anulado", () => {
    const pricing = (percent: number) => ({
      listAmount: 240_000,
      discountAmount: 2_400 * percent,
      percent,
      name: "Segundo hijo",
      isPromotion: false,
    });
    const terms = billingTerms([
      { amount: 240_000, status: "PAID", pricing: null },
      { amount: 204_000, status: "PENDING", pricing: pricing(15) },
      { amount: 216_000, status: "OVERDUE", pricing: pricing(10) },
      { amount: 204_000, status: "CANCELLED", pricing: pricing(15) },
    ]);
    expect(terms).toEqual({
      listAmount: 720_000,
      discountAmount: 60_000,
      billedAmount: 660_000,
      items: [
        { name: "Segundo hijo", percents: [10, 15], count: 2, amount: 60_000 },
      ],
    });
    expect(percentRange(terms.items[0].percents)).toBe("10% a 15%");
    expect(percentRange([15, 15])).toBe("15%");
  });
});

describe("discount typed in pesos", () => {
  const price = { listAmount: 240_000, discountId: null, amount: 240_000 };
  const discount = { id: 3, name: "Hermano", percent: 14.58, isActive: true };

  it("computes the percentage and what is billed", () => {
    const next = withDiscountAmount(price, 35_000);
    expect(next.amount).toBe(205_000);
    expect(priceDiscount(next)).toBe(35_000);
    expect(pricePercent(next)).toBe(14.58);
    // Un cargo antiguo sin monto normal parte de lo que cobra.
    expect(
      withDiscountAmount({ ...price, listAmount: null }, 40_000),
    ).toMatchObject({ listAmount: 240_000, amount: 200_000 });
    expect(withDiscountAmount(price, 300_000).amount).toBe(0);
  });

  it("keeps the exact amount when the discount is created with it", () => {
    expect(withDiscount(price, discount as Discount, 35_000)).toMatchObject({
      discountId: 3,
      amount: 205_000,
    });
  });

  it("does not round it when the normal amount stays the same", () => {
    const next = withDiscountAmount(price, 35_000);
    expect(withListAmount(next, 240_000)).toBe(next);
  });
});
