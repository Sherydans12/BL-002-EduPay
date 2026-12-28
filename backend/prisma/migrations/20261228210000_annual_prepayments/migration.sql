-- AlterTable
ALTER TABLE "charges" ADD COLUMN     "prepaymentId" INTEGER;

-- CreateTable
CREATE TABLE "annual_prepayments" (
    "id" SERIAL NOT NULL,
    "tenantId" TEXT NOT NULL,
    "studentId" INTEGER NOT NULL,
    "enrollmentId" INTEGER NOT NULL,
    "paymentGroupId" INTEGER NOT NULL,
    "monthlyAmount" INTEGER NOT NULL,
    "installments" INTEGER NOT NULL,
    "discountAmount" INTEGER NOT NULL,
    "enrollmentFeeAmount" INTEGER NOT NULL,
    "enrollmentFeeCredited" INTEGER NOT NULL,
    "paidAmount" INTEGER NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdByName" VARCHAR(200) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "revokedById" TEXT,
    "revokedByName" VARCHAR(200),

    CONSTRAINT "annual_prepayments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "annual_prepayments_tenantId_studentId_idx" ON "annual_prepayments"("tenantId", "studentId");

-- CreateIndex
CREATE INDEX "annual_prepayments_enrollmentId_idx" ON "annual_prepayments"("enrollmentId");

-- CreateIndex
CREATE INDEX "annual_prepayments_paymentGroupId_idx" ON "annual_prepayments"("paymentGroupId");

-- CreateIndex
CREATE INDEX "charges_prepaymentId_idx" ON "charges"("prepaymentId");

-- AddForeignKey
ALTER TABLE "charges" ADD CONSTRAINT "charges_prepaymentId_fkey" FOREIGN KEY ("prepaymentId") REFERENCES "annual_prepayments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "annual_prepayments" ADD CONSTRAINT "annual_prepayments_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "annual_prepayments" ADD CONSTRAINT "annual_prepayments_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "students"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "annual_prepayments" ADD CONSTRAINT "annual_prepayments_enrollmentId_fkey" FOREIGN KEY ("enrollmentId") REFERENCES "enrollments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "annual_prepayments" ADD CONSTRAINT "annual_prepayments_paymentGroupId_fkey" FOREIGN KEY ("paymentGroupId") REFERENCES "payment_groups"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
