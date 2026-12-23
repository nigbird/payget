import crypto from "crypto"
import { NextResponse } from "next/server"
import { z } from "zod"
import { prisma } from "@/lib/prisma"
import { requireAuthUser } from "@/lib/request-auth"
import { requireCsrf } from "@/lib/request-security"
import { hitRateLimits } from "@/lib/memory-rate-limit"
import { writeAuditLog } from "@/lib/audit-log"
import { addisDateKey } from "@/lib/addis-time"
import { customerKeyForPhone } from "@/lib/loyalty/customer"
import { recordLoyaltyVisit } from "@/lib/loyalty/processor"
import { actorOf, isMerchantOwnUser } from "@/lib/loyalty/service"

const BodySchema = z
  .object({
    rewardId: z.string().min(1).max(64),
    itemId: z.string().min(1).max(64),
    /** The customer's phone again: the reward must belong to it. */
    phone: z.string().trim().min(9).max(20),
  })
  .strict()

class RedeemConflict extends Error {}

const REF_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz"

/**
 * Redeems an earned reward at the till and records the free order.
 *
 * Nothing here comes from the client except which reward, which item and the
 * customer's phone: the amount (0), the item line and the status are set on
 * the server. The reward must belong to this merchant and to that phone, the
 * item must be one of the program's reward items, and the AVAILABLE → REDEEMED
 * move and the transaction are one database transaction with a conditional
 * update, so two users pressing Redeem together give one free item.
 *
 * The record is a Transaction with paymentMethod LOYALTY_REWARD: no push, no
 * settlement, no cashback or reward campaign, no merchant callback, and it is
 * left out of transaction limits.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const csrf = requireCsrf(request)
  if (csrf) return csrf

  const { id: merchantId } = await params
  const user = await requireAuthUser(request)
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  if (!isMerchantOwnUser(user, merchantId)) return NextResponse.json({ error: "Forbidden" }, { status: 403 })

  const limit = hitRateLimits([{ key: `loyalty-redeem:user:${user.id}`, limit: 20, windowMs: 5 * 60 * 1000 }])
  if (!limit.allowed) {
    return NextResponse.json(
      { error: "Too many requests. Please wait a moment and try again." },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } }
    )
  }

  const parsed = BodySchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 })
  const customerKey = customerKeyForPhone(parsed.data.phone)
  if (!customerKey) return NextResponse.json({ error: "Enter a valid phone number" }, { status: 400 })

  const merchant = await prisma.merchant.findUnique({ where: { id: merchantId }, select: { status: true } })
  if (!merchant || (merchant.status !== "ACTIVE" && merchant.status !== "APPROVED")) {
    return NextResponse.json({ error: "Merchant is not active" }, { status: 403 })
  }

  const reward = await prisma.loyaltyReward.findFirst({
    where: { id: parsed.data.rewardId, merchantId, customerKey },
    include: { program: true },
  })
  if (!reward) return NextResponse.json({ error: "Reward not found" }, { status: 404 })
  if (reward.status !== "AVAILABLE" || (reward.expiresAt && reward.expiresAt.getTime() < Date.now())) {
    return NextResponse.json({ error: "This reward has already been used or has expired" }, { status: 409 })
  }

  if (reward.rewardType !== "FREE_ITEM") {
    return NextResponse.json({ error: "Apply this percent-off reward when requesting the payment" }, { status: 400 })
  }

  // The query below still limits this to the merchant's own active ETB items.
  if (!reward.program.rewardAnyItem && !reward.program.rewardItemIds.includes(parsed.data.itemId)) {
    return NextResponse.json({ error: "That item is not a reward for this program" }, { status: 400 })
  }
  const item = await prisma.merchantItem.findFirst({
    where: { id: parsed.data.itemId, merchantId, isActive: true, currency: "ETB" },
    select: { id: true, name: true, price: true, category: { select: { name: true, mainCategory: { select: { name: true } } } } },
  })
  if (!item) return NextResponse.json({ error: "That item is no longer available" }, { status: 400 })

  const actor = actorOf(user)
  const now = new Date()
  const transactionId = `loy_${crypto.randomUUID()}`
  const transactionReference = `ref${Array.from(crypto.randomBytes(9), (b) => REF_ALPHABET[b % 36]).join("")}`
  const phone = customerKey.slice("phone:".length)

  try {
    await prisma.$transaction(async (tx) => {
      const claimed = await tx.loyaltyReward.updateMany({
        where: {
          id: reward.id,
          status: "AVAILABLE",
          OR: [{ expiresAt: null }, { expiresAt: { gte: now } }],
        },
        data: {
          status: "REDEEMED",
          redeemedAt: now,
          redeemedById: actor.id,
          redeemedByName: actor.name,
          redeemedTransactionId: transactionId,
          itemName: item.name,
          itemValue: item.price,
        },
      })
      if (claimed.count !== 1) throw new RedeemConflict()

      await tx.transaction.create({
        data: {
          id: transactionId,
          merchantId,
          amount: 0,
          status: "SUCCESS",
          paymentMethod: "LOYALTY_REWARD",
          callbackUrl: "",
          description: `Loyalty reward: ${reward.program.name}`.slice(0, 255),
          serviceDescription: `Free ${item.name}`.slice(0, 255),
          timestamp: now,
          transactionTimestamp: now,
          payerPhone: phone,
          transactionReference,
          userCredentials: {
            phone,
            initiatedById: actor.id,
            initiatedByName: actor.name ?? undefined,
            loyalty: { rewardId: reward.id, programId: reward.programId, itemValue: item.price },
          },
          // 0 ETB on the line too, so tickets and totals never show a charge.
          items: {
            create: [
              {
                itemId: item.id,
                name: item.name,
                price: 0,
                currency: "ETB",
                quantity: 1,
                categoryName: item.category?.name ?? null,
                mainCategoryName: item.category?.mainCategory?.name ?? null,
              },
            ],
          },
        },
      })
    })
  } catch (err) {
    if (err instanceof RedeemConflict) {
      return NextResponse.json({ error: "This reward has already been used or has expired" }, { status: 409 })
    }
    throw err
  }

  await writeAuditLog({
    request,
    userId: actor.auditUserId,
    action: "LOYALTY_REWARD_REDEEM",
    entityType: "LOYALTY_REWARD",
    entityId: reward.id,
    newValue: {
      merchantId,
      programId: reward.programId,
      transactionId,
      itemId: item.id,
      itemName: item.name,
      itemValue: item.price,
      redeemedById: actor.id,
    },
  })

  if (reward.program.redemptionCountsAsVisit && reward.program.status === "ACTIVE") {
    await recordLoyaltyVisit(
      reward.program,
      { key: customerKey, phone, account: null },
      { paymentTransactionId: transactionId, visitDate: addisDateKey(now.getTime()), amount: 0 }
    ).catch((err) => console.error("[loyalty] Counting the redemption day failed:", err))
  }

  return NextResponse.json({ ok: true, transactionId, transactionReference, itemName: item.name })
}
