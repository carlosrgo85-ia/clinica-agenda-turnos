-- CreateTable
CREATE TABLE "PendingCalendarCleanup" (
    "id" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "professionalId" TEXT NOT NULL,
    "googleEventId" TEXT,
    "icsUid" TEXT,
    "startTime" TIMESTAMP(3) NOT NULL,
    "endTime" TIMESTAMP(3) NOT NULL,
    "service" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "doneAt" TIMESTAMP(3),

    CONSTRAINT "PendingCalendarCleanup_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PendingCalendarCleanup_doneAt_createdAt_idx" ON "PendingCalendarCleanup"("doneAt", "createdAt");
