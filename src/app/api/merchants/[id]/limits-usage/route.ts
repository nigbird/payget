import { NextResponse } from "next/server"
import { db } from "@/lib/db"
import { requireAuthUser, canAccessMerchant } from "@/lib/request-auth"

/**
 * Today's successful payments against the merchant's limits, for the portal's
 * Transaction Limits card. "Today" starts the same way as in the limit check
 * itself (createGatewayTransactionAndToken), so the card matches what blocks.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const user = await requireAuthUser(request)
  if (!user || !canAccessMerchant(user, id)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const merchant = await db.getMerchantByIdLean(id)
  if (!merchant) return NextResponse.json({ error: "Merchant not found" }, { status: 404 })

  const startOfDay = new Date()
  startOfDay.setHours(0, 0, 0, 0)
  const { totalAmount, count } = await db.getMerchantSuccessStatsSince(id, startOfDay)

  return NextResponse.json({
    dailyLimit: merchant.dailyLimit,
    dailyCountLimit: merchant.dailyCountLimit,
    transactionLimit: merchant.transactionLimit,
    todayAmount: totalAmount,
    todayCount: count,
  })
}
