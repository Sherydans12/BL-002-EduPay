-- AlterTable
ALTER TABLE "charges" ADD COLUMN     "discountId" INTEGER,
ADD COLUMN     "listAmount" INTEGER;

-- CreateTable
CREATE TABLE "discounts" (
    "id" SERIAL NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "percent" DECIMAL(5,2),
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "discounts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "discounts_tenantId_name_key" ON "discounts"("tenantId", "name");

-- CreateIndex
CREATE INDEX "charges_discountId_idx" ON "charges"("discountId");

-- AddForeignKey
ALTER TABLE "charges" ADD CONSTRAINT "charges_discountId_fkey" FOREIGN KEY ("discountId") REFERENCES "discounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "discounts" ADD CONSTRAINT "discounts_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
