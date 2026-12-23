import { Prisma, type LoyaltyProgram } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { addisDateKey, addisDayEnd } from "@/lib/addis-time"
import { writeAuditLog } from "@/lib/audit-log"
import { addDays, countTowardsGoal } from "./rules"
import { notifyCountedVisit, type CountedVisit } from "./notify"
import { customerFromTransaction, type LoyaltyCustomer } from "./customer"

type ProgramForVisit = Pick<
  LoyaltyProgram,
  | "id"
  | "merchantId"
  | "goalType"
  | "targetVisits"
  | "closedWeekdays"
  | "rewardValidDays"
  | "rewardType"
  | "discountPercent"
  | "maxDiscount"
  | "activatedAt"
  | "notifyWhenRemaining"
>

export type VisitOutcome =
  | { counted: false; reason: "duplicate" | "late" }
  | ({ counted: true } & CountedVisit)

function isUniqueViolation(err: unknown) {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002"
}

/** Counts a visit, then texts the customer if it earned a reward or brought them close to one. */
export async function recordLoyaltyVisit(
  program: ProgramForVisit,
  customer: LoyaltyCustomer,
  visit: { paymentTransactionId: string; visitDate: string; amount: number }
): Promise<VisitOutcome> {
  const outcome = await countVisit(program, customer, visit)
  if (outcome.counted) {
    // Not awaited: a slow SMS gateway must not hold up the till or the settlement.
    void notifyCountedVisit(program, outcome).catch((err) => console.error("[loyalty] SMS failed:", err))
  }
  return outcome
}

/**
 * Records one visit day for a customer and recounts their progress.
 *
 * Idempotent: LoyaltyVisit is unique per payment and per customer per day, so
 * a settlement that runs twice or a second payment on the same day adds
 * nothing. The progress row is locked for the recount, so two settlements for
 * the same customer can't interleave. The count is rebuilt from the cycle's
 * stored visits rather than incremented, so a payment settled days late (manual
 * FT reconciliation) is placed on its own day.
 */
async function countVisit(
  program: ProgramForVisit,
  customer: LoyaltyCustomer,
  visit: { paymentTransactionId: string; visitDate: string; amount: number }
): Promise<VisitOutcome> {
  const progress = await prisma.loyaltyProgress.upsert({
    where: { programId_customerKey: { programId: program.id, customerKey: customer.key } },
    create: {
      programId: program.id,
      merchantId: program.merchantId,
      customerKey: customer.key,
      customerPhone: customer.phone,
      customerAccount: customer.account,
      // Not this visit's day: an earlier payment may still settle after it.
      cycleStartDate: addisDateKey(program.activatedAt.getTime()),
    },
    // Fill in an identifier a later payment knows about; never blank one out.
    update: {
      ...(customer.phone ? { customerPhone: customer.phone } : {}),
      ...(customer.account ? { customerAccount: customer.account } : {}),
    },
    select: { id: true },
  })

  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "LoyaltyProgress" WHERE id = ${progress.id} FOR UPDATE`
      const locked = await tx.loyaltyProgress.findUniqueOrThrow({ where: { id: progress.id } })

      // A visit dated before the current cycle belongs to a cycle that already
      // paid out its reward.
      if (visit.visitDate < locked.cycleStartDate) return { counted: false, reason: "late" } as const

      await tx.loyaltyVisit.create({
        data: {
          programId: program.id,
          merchantId: program.merchantId,
          progressId: locked.id,
          paymentTransactionId: visit.paymentTransactionId,
          visitDate: visit.visitDate,
          cycle: locked.cycle,
          amount: visit.amount,
        },
      })

      const cycleVisits = await tx.loyaltyVisit.findMany({
        where: { progressId: locked.id, cycle: locked.cycle },
        select: { visitDate: true },
      })
      const dates = cycleVisits.map((v) => v.visitDate)
      const count = countTowardsGoal(program.goalType, dates, program.closedWeekdays)
      const lastVisitDate = dates.reduce((max, d) => (d > max ? d : max), dates[0])

      const counted = {
        counted: true as const,
        progressId: locked.id,
        previousCount: locked.currentCount,
        count,
        target: program.targetVisits,
        lastVisitDate,
      }

      if (count < program.targetVisits) {
        await tx.loyaltyProgress.update({
          where: { id: locked.id },
          data: { currentCount: count, lastVisitDate, totalVisits: { increment: 1 } },
        })
        return { ...counted, rewardEarned: false, expiresAt: null }
      }

      const today = addisDateKey(Date.now())
      const expiresAt = program.rewardValidDays ? addisDayEnd(addDays(today, program.rewardValidDays)) : null
      await tx.loyaltyReward.create({
        data: {
          programId: program.id,
          merchantId: program.merchantId,
          progressId: locked.id,
          customerKey: locked.customerKey,
          cycle: locked.cycle,
          earnedTransactionId: visit.paymentTransactionId,
          rewardType: program.rewardType,
          discountPercent: program.discountPercent,
          maxDiscount: program.maxDiscount,
          expiresAt,
        },
      })
      // The next cycle starts the day after the visit that completed this one.
      await tx.loyaltyProgress.update({
        where: { id: locked.id },
        data: {
          cycle: { increment: 1 },
          cycleStartDate: addDays(lastVisitDate, 1),
          currentCount: 0,
          lastVisitDate: null,
          totalVisits: { increment: 1 },
          rewardsEarned: { increment: 1 },
        },
      })
      return { ...counted, rewardEarned: true, expiresAt }
    })
  } catch (err) {
    // Same payment, or another payment the same day, already counted.
    if (isUniqueViolation(err)) return { counted: false, reason: "duplicate" }
    throw err
  }
}

type AppliedReward = { rewardId: string; percent: number; originalAmount: number; discountAmount: number }

/** The percent-off reward the server recorded on a payment when it was created. */
function appliedReward(userCredentials: unknown): AppliedReward | null {
  const loyalty = ((userCredentials ?? {}) as Record<string, unknown>).loyalty as Partial<AppliedReward> | undefined
  if (!loyalty?.rewardId || typeof loyalty.discountAmount !== "number" || typeof loyalty.originalAmount !== "number") return null
  return loyalty as AppliedReward
}

/**
 * Marks the reward applied to a successful payment as used. This is the only
 * moment a percent-off reward is spent: a payment that fails or is never
 * answered leaves it available. A reward that expired while the customer was
 * paying still counts, as they were already given the discount.
 */
async function useAppliedReward(
  tx: { id: string; merchantId: string; userCredentials: unknown },
  applied: AppliedReward
) {
  const creds = (tx.userCredentials ?? {}) as Record<string, unknown>
  const claimed = await prisma.loyaltyReward.updateMany({
    where: { id: applied.rewardId, merchantId: tx.merchantId, status: { in: ["AVAILABLE", "EXPIRED"] } },
    data: {
      status: "REDEEMED",
      redeemedAt: new Date(),
      redeemedTransactionId: tx.id,
      redeemedById: typeof creds.initiatedById === "string" ? creds.initiatedById : null,
      redeemedByName: typeof creds.initiatedByName === "string" ? creds.initiatedByName : null,
      itemName: `${applied.percent}% off`,
      itemValue: applied.discountAmount,
    },
  })

  if (claimed.count === 0) {
    const reward = await prisma.loyaltyReward.findUnique({
      where: { id: applied.rewardId },
      select: { redeemedTransactionId: true },
    })
    // The same payment settling twice: already recorded.
    if (reward?.redeemedTransactionId === tx.id) return
  }

  await writeAuditLog({
    request: new Request("http://localhost/internal/loyalty"),
    userId: null,
    // REUSED: two payments carrying this reward were both paid.
    action: claimed.count === 1 ? "LOYALTY_REWARD_REDEEM" : "LOYALTY_REWARD_REUSED",
    entityType: "LOYALTY_REWARD",
    entityId: applied.rewardId,
    newValue: { merchantId: tx.merchantId, transactionId: tx.id, ...applied },
  })
}

/**
 * Called after a payment settles. Marks any percent-off reward applied to it
 * as used, then counts it as a visit for the merchant's active loyalty
 * program. Safe to run more than once for a payment.
 */
export async function processLoyaltyForSettlement(paymentTransactionId: string) {
  const tx = await prisma.transaction.findUnique({
    where: { id: paymentTransactionId },
    select: {
      id: true,
      merchantId: true,
      amount: true,
      status: true,
      paymentMethod: true,
      timestamp: true,
      payerPhone: true,
      payerAccount: true,
      userCredentials: true,
    },
  })
  if (!tx || tx.status !== "SUCCESS") return
  // Card payments may be in USD and carry no phone; reward redemptions are
  // counted (or not) by the redeem API itself.
  if (tx.paymentMethod === "MPGS" || tx.paymentMethod === "LOYALTY_REWARD") return

  const applied = appliedReward(tx.userCredentials)
  if (applied) await useAppliedReward(tx, applied)

  const program = await prisma.loyaltyProgram.findFirst({
    where: { merchantId: tx.merchantId, status: "ACTIVE" },
    orderBy: { activatedAt: "desc" },
  })
  if (!program) return
  // Never retroactive: payments made before the program started don't count.
  if (tx.timestamp.getTime() < program.activatedAt.getTime()) return
  // Judged on the bill before any reward, so using one can't cost the visit.
  if (program.minAmount != null && (applied?.originalAmount ?? tx.amount) < program.minAmount) return

  const customer = customerFromTransaction(tx)
  if (!customer) return

  const outcome = await recordLoyaltyVisit(program, customer, {
    paymentTransactionId: tx.id,
    visitDate: addisDateKey(tx.timestamp.getTime()),
    amount: tx.amount,
  })

  if (outcome.counted && outcome.rewardEarned) {
    await writeAuditLog({
      request: new Request("http://localhost/internal/loyalty"),
      userId: null,
      action: "LOYALTY_REWARD_EARNED",
      entityType: "LOYALTY_PROGRAM",
      entityId: program.id,
      newValue: { merchantId: tx.merchantId, paymentTransactionId: tx.id, target: outcome.target },
    })
  }
}

/** Fire-and-forget processLoyaltyForSettlement, for the paths that mark a payment paid themselves. */
export function triggerLoyalty(paymentTransactionId: string) {
  void processLoyaltyForSettlement(paymentTransactionId).catch((err) => {
    console.error("[loyalty] Settlement processing failed for tx %s:", paymentTransactionId, err)
  })
}
