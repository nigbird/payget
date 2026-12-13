import type { RewardCampaign } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { addisDateKey, addisDayEnd, addisDayStart } from "@/lib/addis-time"

export const REWARD_VIEW_PERMISSIONS = ["reward.campaign.view", "reward.campaign.manage", "reward.campaign.approve"]

export type RewardCampaignInput = {
  name: string
  description: string | null
  merchantPercent: number
  salesPercent: number
  minTransactionAmount: number | null
  maxRewardPerTransaction: number | null
  allMerchants: boolean
  merchantIds: string[]
  startsAt: Date | null
  endsAt: Date | null
}

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/

function optionalNumber(value: unknown): number | null | "invalid" {
  if (value === undefined || value === null || value === "") return null
  const n = typeof value === "number" ? value : Number(value)
  return Number.isFinite(n) ? n : "invalid"
}

/** Validates the create/edit form body. Dates arrive as Addis Ababa YYYY-MM-DD keys. */
export async function parseCampaignInput(
  body: Record<string, unknown>
): Promise<{ input?: RewardCampaignInput; errors: Record<string, string> }> {
  const errors: Record<string, string> = {}

  const name = typeof body.name === "string" ? body.name.trim() : ""
  if (name.length < 2 || name.length > 100) errors.name = "Name must be 2 to 100 characters."

  const description = typeof body.description === "string" && body.description.trim() ? body.description.trim().slice(0, 500) : null

  const percent = (key: "merchantPercent" | "salesPercent") => {
    const v = optionalNumber(body[key])
    if (v === "invalid" || (v !== null && (v < 0 || v > 100))) {
      errors[key] = "Enter a percentage between 0 and 100."
      return 0
    }
    return v ?? 0
  }
  const merchantPercent = percent("merchantPercent")
  const salesPercent = percent("salesPercent")
  if (!errors.merchantPercent && !errors.salesPercent && merchantPercent <= 0 && salesPercent <= 0) {
    errors.merchantPercent = "Set a merchant or sales percentage."
  }

  const minTransactionAmount = optionalNumber(body.minTransactionAmount)
  if (minTransactionAmount === "invalid" || (minTransactionAmount !== null && minTransactionAmount < 0)) {
    errors.minTransactionAmount = "Enter a valid amount."
  }
  const maxRewardPerTransaction = optionalNumber(body.maxRewardPerTransaction)
  if (maxRewardPerTransaction === "invalid" || (maxRewardPerTransaction !== null && maxRewardPerTransaction <= 0)) {
    errors.maxRewardPerTransaction = "Enter an amount greater than 0."
  }

  const allMerchants = body.allMerchants !== false
  let merchantIds: string[] = []
  if (!allMerchants) {
    const raw = Array.isArray(body.merchantIds) ? body.merchantIds : []
    merchantIds = [...new Set(raw.filter((id): id is string => typeof id === "string" && id.length > 0))]
    if (merchantIds.length === 0) {
      errors.merchantIds = "Select at least one merchant."
    } else {
      const found = await prisma.merchant.count({ where: { id: { in: merchantIds } } })
      if (found !== merchantIds.length) errors.merchantIds = "One or more selected merchants no longer exist."
    }
  }

  const dateKey = (key: "startDate" | "endDate") => {
    const v = body[key]
    if (v === undefined || v === null || v === "") return null
    if (typeof v !== "string" || !DATE_KEY.test(v)) {
      errors[key] = "Enter a valid date."
      return null
    }
    return v
  }
  const startKey = dateKey("startDate")
  const endKey = dateKey("endDate")
  if (startKey && endKey && endKey < startKey) errors.endDate = "End date must be on or after the start date."
  if (endKey && !errors.endDate && endKey < addisDateKey(Date.now())) errors.endDate = "End date is in the past."

  if (Object.keys(errors).length > 0) return { errors }

  return {
    errors,
    input: {
      name,
      description,
      merchantPercent,
      salesPercent,
      minTransactionAmount: minTransactionAmount as number | null,
      maxRewardPerTransaction: maxRewardPerTransaction as number | null,
      allMerchants,
      merchantIds,
      startsAt: startKey ? addisDayStart(startKey) : null,
      endsAt: endKey ? addisDayEnd(endKey) : null,
    },
  }
}

type CampaignWithUsers = RewardCampaign & {
  maker: { name: string | null; email: string | null } | null
  checker: { name: string | null; email: string | null } | null
}

export function toCampaignDto(
  c: CampaignWithUsers,
  totals?: { paidAmount: number; paidCount: number; failedCount: number }
) {
  return {
    id: c.id,
    name: c.name,
    description: c.description,
    merchantPercent: c.merchantPercent,
    salesPercent: c.salesPercent,
    minTransactionAmount: c.minTransactionAmount,
    maxRewardPerTransaction: c.maxRewardPerTransaction,
    allMerchants: c.allMerchants,
    merchantIds: c.merchantIds,
    startDate: c.startsAt ? addisDateKey(c.startsAt.getTime()) : null,
    endDate: c.endsAt ? addisDateKey(c.endsAt.getTime()) : null,
    status: c.status,
    /** An active campaign whose end date has passed pays nothing more. */
    expired: c.status === "ACTIVE" && !!c.endsAt && c.endsAt.getTime() < Date.now(),
    makerId: c.makerId,
    makerName: c.maker?.name || c.maker?.email || null,
    checkerName: c.checker?.name || c.checker?.email || null,
    checkedAt: c.checkedAt?.toISOString() ?? null,
    rejectionReason: c.rejectionReason,
    stoppedAt: c.stoppedAt?.toISOString() ?? null,
    stopReason: c.stopReason,
    createdAt: c.createdAt.toISOString(),
    paidAmount: totals?.paidAmount ?? 0,
    paidCount: totals?.paidCount ?? 0,
    failedCount: totals?.failedCount ?? 0,
  }
}

export const campaignUserInclude = {
  maker: { select: { name: true, email: true } },
  checker: { select: { name: true, email: true } },
} as const
