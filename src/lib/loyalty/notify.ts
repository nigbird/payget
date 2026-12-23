import type { LoyaltyProgram } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { ADDIS_TIME_ZONE, addisDateKey } from "@/lib/addis-time"
import { writeAuditLog } from "@/lib/audit-log"
import { sendSms } from "@/lib/sms"
import { effectiveCount } from "./rules"

export type CountedVisit = {
  progressId: string
  /** The customer's count before and after this visit. */
  previousCount: number
  count: number
  target: number
  lastVisitDate: string
  rewardEarned: boolean
  expiresAt: Date | null
}

type ProgramForNotice = Pick<
  LoyaltyProgram,
  "id" | "merchantId" | "goalType" | "closedWeekdays" | "rewardType" | "discountPercent" | "notifyWhenRemaining"
>

const visits = (n: number) => `${n} more visit${n === 1 ? "" : "s"}`

/**
 * The SMS a counted visit calls for, or null. Earning a reward always sends
 * one. The "close" SMS goes out on the visit that brings the customer within
 * notifyWhenRemaining, and not again on the visits after it.
 */
export function visitMessage(program: ProgramForNotice, visit: CountedVisit, merchantName: string, today: string): string | null {
  const name = merchantName.trim().slice(0, 40)
  const reward = program.rewardType === "PERCENT_DISCOUNT" ? `${program.discountPercent}% off one payment` : "a free item"

  if (visit.rewardEarned) {
    const useBy = visit.expiresAt
      ? ` Use it by ${visit.expiresAt.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: ADDIS_TIME_ZONE })}.`
      : ""
    return `You have earned ${reward} at ${name}! Give this phone number on your next visit to use it.${useBy}`
  }

  if (!program.notifyWhenRemaining) return null
  const closeAt = Math.max(1, visit.target - program.notifyWhenRemaining)
  if (visit.previousCount >= closeAt || visit.count < closeAt) return null
  // A payment settled days late may belong to a run that has since been broken.
  if (effectiveCount(program.goalType, visit.count, visit.lastVisitDate, today, program.closedWeekdays) === 0) return null

  return `Only ${visits(visit.target - visit.count)} to earn ${reward} at ${name}. You have ${visit.count} of ${visit.target}.`
}

/** Sends that SMS, if any. Runs after the visit is saved, so a failed SMS changes nothing. */
export async function notifyCountedVisit(program: ProgramForNotice, visit: CountedVisit) {
  const [merchant, progress] = await Promise.all([
    prisma.merchant.findUnique({ where: { id: program.merchantId }, select: { name: true } }),
    prisma.loyaltyProgress.findUnique({ where: { id: visit.progressId }, select: { customerPhone: true } }),
  ])
  // Customers known only by their bank account can't be texted.
  if (!merchant || !progress?.customerPhone) return
  const text = visitMessage(program, visit, merchant.name, addisDateKey(Date.now()))
  if (!text) return

  const result = await sendSms(progress.customerPhone, text)
  await writeAuditLog({
    request: new Request("http://localhost/internal/loyalty"),
    userId: null,
    action: result.ok ? "LOYALTY_SMS_SENT" : "LOYALTY_SMS_FAILED",
    entityType: "LOYALTY_PROGRAM",
    entityId: program.id,
    newValue: { merchantId: program.merchantId, message: visit.rewardEarned ? "REWARD_EARNED" : "CLOSE_TO_REWARD", phone: progress.customerPhone },
  })
}
