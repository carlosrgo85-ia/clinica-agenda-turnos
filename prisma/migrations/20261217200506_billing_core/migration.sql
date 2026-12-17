-- CreateEnum
CREATE TYPE "ClinicBillingState" AS ENUM ('sin_cobro', 'al_corriente', 'pago_fallido', 'suspendida', 'inactiva');

-- CreateTable
CREATE TABLE "ClinicBilling" (
    "id" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "state" "ClinicBillingState" NOT NULL DEFAULT 'sin_cobro',
    "provider" TEXT,
    "providerCustomerId" TEXT,
    "providerSubscriptionId" TEXT,
    "cardBrand" TEXT,
    "cardLast4" TEXT,
    "paidThrough" TIMESTAMP(3),
    "firstFailureAt" TIMESTAMP(3),
    "lastFailureAt" TIMESTAMP(3),
    "failureCount" INTEGER NOT NULL DEFAULT 0,
    "suspendedAt" TIMESTAMP(3),
    "inactivatedAt" TIMESTAMP(3),
    "lastNoticeStage" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClinicBilling_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BillingEvent" (
    "id" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "providerEventId" TEXT,
    "amount" DECIMAL(12,2),
    "currency" TEXT,
    "details" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BillingEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ClinicBilling_clinicId_key" ON "ClinicBilling"("clinicId");

-- CreateIndex
CREATE UNIQUE INDEX "BillingEvent_providerEventId_key" ON "BillingEvent"("providerEventId");

-- CreateIndex
CREATE INDEX "BillingEvent_clinicId_createdAt_idx" ON "BillingEvent"("clinicId", "createdAt");

-- AddForeignKey
ALTER TABLE "ClinicBilling" ADD CONSTRAINT "ClinicBilling_clinicId_fkey" FOREIGN KEY ("clinicId") REFERENCES "Clinic"("id") ON DELETE CASCADE ON UPDATE CASCADE;
