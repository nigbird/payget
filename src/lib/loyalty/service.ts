import { z } from "zod"
import type { LoyaltyProgram } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import type { ResolvedAuthUser } from "@/lib/request-auth"
import {
  LOYALTY_NAME_MAX,
  LOYALTY_NOTIFY_MAX,
  LOYALTY_PERCENT_MAX,
  LOYALTY_PERCENT_MIN,
  LOYALTY_REWARD_ITEMS_MAX,
  LOYALTY_TARGET_MAX,
  LOYALTY_TARGET_MIN,
  LOYALTY_VALID_DAYS_MAX,
  normalizeClosedWeekdays,
} from "./rules"

/**
 * The merchant's own portal users: its password login, or a team member
 * session assigned to it. Bank staff can view a merchant's loyalty data but,
 * as with Push Payment, never act at its till.
 */
export function isMerchantOwnUser(user: ResolvedAuthUser | null, merchantId: string): boolean {
  if (!user || user.passwordChangeRequired) return false
  if (user.role === "MERCHANT") return user.merchantId === merchantId
  if (user.role === "SALES") return user.assignedMerchantIds?.includes(merchantId) ?? false
  return false
}

/** Who did it, for audit logs and the reward record: team member id for OTP sessions. */
export function actorOf(user: ResolvedAuthUser): { id: string; name: string | null; auditUserId: string | null } {
  const isSales = user.role === "SALES"
  return {
    id: isSales && user.teamMemberId ? user.teamMemberId : user.id,
    name: user.name ?? null,
    auditUserId: user.id.startsWith("sales-") ? null : user.id,
  }
}

const closedWeekdays = z
  .array(z.number().int())
  .max(7)
  .transform((v, ctx) => {
    const days = normalizeClosedWeekdays(v)
    if (!days) {
      ctx.addIssue({ code: "custom", message: "Closed days must be 0–6, and at least one day must be open." })
      return z.NEVER
    }
    return days
  })

const programFields = {
  name: z.string().trim().min(2).max(LOYALTY_NAME_MAX),
  goalType: z.enum(["CONSECUTIVE_DAYS", "VISIT_DAYS"]),
  targetVisits: z.number().int().min(LOYALTY_TARGET_MIN).max(LOYALTY_TARGET_MAX),
  minAmount: z.number().finite().min(0).max(10_000_000).nullable(),
  closedWeekdays,
  rewardType: z.enum(["FREE_ITEM", "PERCENT_DISCOUNT"]),
  discountPercent: z.number().finite().min(LOYALTY_PERCENT_MIN).max(LOYALTY_PERCENT_MAX).nullable(),
  maxDiscount: z.number().finite().min(1).max(10_000_000).nullable(),
  rewardAnyItem: z.boolean(),
  rewardItemIds: z.array(z.string().min(1).max(64)).max(LOYALTY_REWARD_ITEMS_MAX),
  notifyWhenRemaining: z.number().int().min(1).max(LOYALTY_NOTIFY_MAX).nullable(),
  rewardValidDays: z.number().int().min(1).max(LOYALTY_VALID_DAYS_MAX).nullable(),
  redemptionCountsAsVisit: z.boolean(),
}

export const CreateProgramSchema = z.object(programFields).strict()

export const UpdateProgramSchema = z
  .object({ ...programFields, status: z.enum(["ACTIVE", "PAUSED", "ENDED"]) })
  .partial()
  .strict()

type RewardSettings = Pick<LoyaltyProgram, "rewardType" | "discountPercent" | "maxDiscount" | "rewardAnyItem" | "rewardItemIds">

/**
 * Checks the reward as a whole and clears the fields its type doesn't use, so
 * a program never holds a half-configured reward.
 */
export async function validateReward(merchantId: string, r: RewardSettings): Promise<{ reward: RewardSettings } | { error: string }> {
  if (r.rewardType === "PERCENT_DISCOUNT") {
    if (r.discountPercent == null) return { error: "Enter the percent off." }
    return { reward: { ...r, rewardAnyItem: false, rewardItemIds: [] } }
  }
  const freeItem = { rewardType: r.rewardType, discountPercent: null, maxDiscount: null }
  if (r.rewardAnyItem) {
    const sellable = await prisma.merchantItem.count({ where: { merchantId, isActive: true, currency: "ETB" } })
    if (sellable === 0) return { error: "Add at least one active ETB item first." }
    return { reward: { ...freeItem, rewardAnyItem: true, rewardItemIds: [] } }
  }
  if (r.rewardItemIds.length === 0) return { error: "Choose at least one free item." }
  const items = await validateRewardItems(merchantId, r.rewardItemIds)
  if ("error" in items) return items
  return { reward: { ...freeItem, rewardAnyItem: false, rewardItemIds: items.ids } }
}

/**
 * Reward items must be this merchant's own, active, ETB catalog items. Returns
 * the de-duplicated ids, or an error message.
 */
async function validateRewardItems(merchantId: string, ids: string[]): Promise<{ ids: string[] } | { error: string }> {
  const unique = [...new Set(ids)]
  const found = await prisma.merchantItem.count({
    where: { id: { in: unique }, merchantId, isActive: true, currency: "ETB" },
  })
  if (found !== unique.length) return { error: "Choose reward items from your active ETB items." }
  return { ids: unique }
}

/** Marks rewards past their expiry as EXPIRED. Cheap: indexed on merchantId + status. */
export async function expireLoyaltyRewards(merchantId: string) {
  await prisma.loyaltyReward.updateMany({
    where: { merchantId, status: "AVAILABLE", expiresAt: { lt: new Date() } },
    data: { status: "EXPIRED" },
  })
}

export async function loadRewardItems(merchantId: string, ids: string[]) {
  if (ids.length === 0) return []
  const items = await prisma.merchantItem.findMany({
    where: { id: { in: ids }, merchantId },
    select: { id: true, name: true, price: true, isActive: true, currency: true },
  })
  // Keep the merchant's chosen order.
  return ids.map((id) => items.find((i) => i.id === id)).filter((i): i is NonNullable<typeof i> => !!i)
}

/** The items a customer can take for a free-item reward from this program, right now. */
export async function claimableItems(
  merchantId: string,
  program: Pick<LoyaltyProgram, "rewardAnyItem" | "rewardItemIds">
) {
  if (!program.rewardAnyItem) {
    return (await loadRewardItems(merchantId, program.rewardItemIds)).filter((i) => i.isActive && i.currency === "ETB")
  }
  return prisma.merchantItem.findMany({
    where: { merchantId, isActive: true, currency: "ETB" },
    select: { id: true, name: true, price: true },
    orderBy: { name: "asc" },
  })
}

export async function toProgramDto(program: LoyaltyProgram) {
  const [items, customers, rewardsByStatus, redeemedValue] = await Promise.all([
    loadRewardItems(program.merchantId, program.rewardItemIds),
    prisma.loyaltyProgress.count({ where: { programId: program.id } }),
    prisma.loyaltyReward.groupBy({ by: ["status"], where: { programId: program.id }, _count: { _all: true } }),
    prisma.loyaltyReward.aggregate({ where: { programId: program.id, status: "REDEEMED" }, _sum: { itemValue: true } }),
  ])
  const rewardCount = (status: string) => rewardsByStatus.find((r) => r.status === status)?._count._all ?? 0

  return {
    id: program.id,
    name: program.name,
    goalType: program.goalType,
    targetVisits: program.targetVisits,
    minAmount: program.minAmount,
    closedWeekdays: program.closedWeekdays,
    rewardType: program.rewardType,
    discountPercent: program.discountPercent,
    maxDiscount: program.maxDiscount,
    rewardAnyItem: program.rewardAnyItem,
    rewardItemIds: program.rewardItemIds,
    rewardItems: items,
    notifyWhenRemaining: program.notifyWhenRemaining,
    rewardValidDays: program.rewardValidDays,
    redemptionCountsAsVisit: program.redemptionCountsAsVisit,
    status: program.status,
    activatedAt: program.activatedAt.toISOString(),
    createdByName: program.createdByName,
    createdAt: program.createdAt.toISOString(),
    stats: {
      customers,
      rewardsAvailable: rewardCount("AVAILABLE"),
      rewardsRedeemed: rewardCount("REDEEMED"),
      rewardsExpired: rewardCount("EXPIRED"),
      redeemedValue: redeemedValue._sum.itemValue ?? 0,
    },
  }
}

export type LoyaltyProgramDto = Awaited<ReturnType<typeof toProgramDto>>

/** The program shown in settings and on the dashboard: the one not yet ended. */
export function findCurrentProgram(merchantId: string) {
  return prisma.loyaltyProgram.findFirst({
    where: { merchantId, status: { in: ["ACTIVE", "PAUSED"] } },
    orderBy: { createdAt: "desc" },
  })
}
