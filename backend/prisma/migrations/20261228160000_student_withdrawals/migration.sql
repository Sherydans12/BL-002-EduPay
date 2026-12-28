-- CreateTable
CREATE TABLE "student_withdrawals" (
    "id" SERIAL NOT NULL,
    "tenantId" TEXT NOT NULL,
    "studentId" INTEGER NOT NULL,
    "withdrawalDate" DATE NOT NULL,
    "reason" VARCHAR(500) NOT NULL,
    "cancelledAmount" INTEGER NOT NULL,
    "items" JSONB NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdByName" VARCHAR(200) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "student_withdrawals_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "student_withdrawals_tenantId_studentId_createdAt_idx" ON "student_withdrawals"("tenantId", "studentId", "createdAt");

-- AddForeignKey
ALTER TABLE "student_withdrawals" ADD CONSTRAINT "student_withdrawals_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_withdrawals" ADD CONSTRAINT "student_withdrawals_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "students"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
