import { NextResponse } from "next/server"
import { z } from "zod"
import { db } from "@/lib/db"
import { canAccessMerchant, requireAuthUser } from "@/lib/request-auth"
import { requireCsrf } from "@/lib/request-security"
import { syncYagoutPayment } from "@/lib/yagout-settlement"

const VerifySchema = z.object({
  merchantId: z.string().min(1),
  transactionReference: z.string().min(1),
})

/** Asks YagoutPay for a payment's status now, for the merchant dashboard. */
export async function POST(request: Request) {
  const csrfError = requireCsrf(request)
  if (csrfError) return csrfError

  const user = await requireAuthUser(request)
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

  const parsed = VerifySchema.safeParse(await request.json().catch(() => ({})))
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid payload", details: z.flattenError(parsed.error) }, { status: 400 })
  }
  const { merchantId, transactionReference } = parsed.data
  if (!canAccessMerchant(user, merchantId)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 })
  }

  const tx = await db.getTransactionByReference(transactionReference)
  if (!tx || tx.merchantId !== merchantId || tx.paymentMethod !== "YAGOUT") {
    return NextResponse.json({ error: "Transaction not found" }, { status: 404 })
  }

  try {
    const result = await syncYagoutPayment(transactionReference, {
      source: "yagout_status_check",
      actorUserId: user.id,
      request,
    })
    return NextResponse.json({ transactionReference, ...result })
  } catch (error) {
    console.error("[YAGOUT] Status check failed:", error)
    return NextResponse.json({ error: "Could not reach YagoutPay" }, { status: 502 })
  }
}
