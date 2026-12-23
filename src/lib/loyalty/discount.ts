import { prisma } from "@/lib/prisma"
import { customerKeyForPhone } from "./customer"
import { calculateDiscount } from "./rules"

export type DiscountLine = { itemId?: string; name: string; price: number; quantity: number }

export type DiscountQuote = {
  rewardId: string
  programId: string
  percent: number
  maxDiscount: number | null
  /** Bill before the reward. */
  originalAmount: number
  discountAmount: number
  /** What the customer pays. */
  amount: number
  expiresAt: Date | null
}

export type DiscountResult = { ok: true; quote: DiscountQuote | null } | { ok: false; error: string }

/**
 * Works out a percent-off reward for a bill. The only place the discount is
 * calculated: the amount area shows this quote, and creating the payment runs
 * it again, so the browser never decides the discount.
 *
 * Bills made of catalog items are priced from the catalog, not from the
 * prices sent in. `quote` is null when the customer has no such reward.
 */
export async function quoteDiscountReward(input: {
  merchantId: string
  phone: string | null | undefined
  amount: number
  items?: DiscountLine[]
  /** Set when creating the payment: exactly this reward, or fail. */
  rewardId?: string
}): Promise<DiscountResult> {
  const customerKey = customerKeyForPhone(input.phone)
  if (!customerKey) return { ok: false, error: "Enter a valid phone number" }

  const reward = await prisma.loyaltyReward.findFirst({
    where: {
      merchantId: input.merchantId,
      customerKey,
      rewardType: "PERCENT_DISCOUNT",
      status: "AVAILABLE",
      OR: [{ expiresAt: null }, { expiresAt: { gte: new Date() } }],
      ...(input.rewardId ? { id: input.rewardId } : {}),
    },
    orderBy: { earnedAt: "asc" },
  })
  if (!reward || !reward.discountPercent) {
    return input.rewardId
      ? { ok: false, error: "This reward has already been used or has expired" }
      : { ok: true, quote: null }
  }

  let originalAmount = input.amount
  if (input.items && input.items.length > 0) {
    const ids = [...new Set(input.items.map((i) => i.itemId).filter((v): v is string => !!v))]
    const catalog = await prisma.merchantItem.findMany({
      where: { id: { in: ids }, merchantId: input.merchantId, isActive: true, currency: "ETB" },
      select: { id: true, price: true },
    })
    const priceById = new Map(catalog.map((i) => [i.id, i.price]))
    let total = 0
    for (const line of input.items) {
      const price = line.itemId ? priceById.get(line.itemId) : undefined
      if (price === undefined) return { ok: false, error: `${line.name} is no longer available. Refresh and try again.` }
      total += price * line.quantity
    }
    originalAmount = Math.round(total * 100) / 100
    if (Math.abs(originalAmount - input.amount) > 0.01) {
      return { ok: false, error: "Item prices have changed. Refresh and try again." }
    }
  }

  const discountAmount = calculateDiscount(originalAmount, reward.discountPercent, reward.maxDiscount)
  const amount = Math.round((originalAmount - discountAmount) * 100) / 100
  if (discountAmount <= 0 || amount < 1) return { ok: false, error: "This bill is too small to use the reward on" }

  return {
    ok: true,
    quote: {
      rewardId: reward.id,
      programId: reward.programId,
      percent: reward.discountPercent,
      maxDiscount: reward.maxDiscount,
      originalAmount,
      discountAmount,
      amount,
      expiresAt: reward.expiresAt,
    },
  }
}
