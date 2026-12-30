-- AlterTable
ALTER TABLE "charges" ADD COLUMN     "deletedById" TEXT,
ADD COLUMN     "deletedByName" VARCHAR(200),
ADD COLUMN     "deletionReason" VARCHAR(500);

-- AlterTable
ALTER TABLE "payment_groups" ADD COLUMN     "deletedById" TEXT,
ADD COLUMN     "deletedByName" VARCHAR(200),
ADD COLUMN     "deletionReason" VARCHAR(500);
