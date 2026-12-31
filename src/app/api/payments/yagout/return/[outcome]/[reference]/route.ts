import { NextResponse } from "next/server"
import { db } from "@/lib/db"
import { syncYagoutPayment } from "@/lib/yagout-settlement"

/**
 * Where YagoutPay sends the customer back: /success, /fail or /cancel.
 *
 * Anyone can open these URLs, so the outcome in the path decides nothing. It
 * only prompts a status check, and the person always ends on a page.
 */
async function handleReturn(
  request: Request,
  { params }: { params: Promise<{ outcome: string; reference: string }> },
) {
  const baseUrl = (process.env.NEXT_PUBLIC_BASE_URL || new URL(request.url).origin).replace(/\/$/, "")
  const { outcome, reference } = await params

  try {
    const result = await syncYagoutPayment(reference, { source: "yagout_return", request })
    console.log("[YAGOUT] Customer returned", { outcome, reference, ...result })
  } catch (error) {
    // The webhook or the dashboard's own check will settle it.
    console.error("[YAGOUT] Status check on return failed:", error)
  }

  // The merchant pays from their own dashboard, which shows this reference's
  // result in a modal. This cross-site arrival carries no SameSite=Strict
  // cookies, so the proxy sends the page through /session-resume first.
  const tx = await db.getTransactionByReference(reference).catch(() => null)
  const destination = tx?.paymentMethod === "YAGOUT"
    ? `${baseUrl}/merchant/${encodeURIComponent(tx.merchantId)}?yagoutRef=${encodeURIComponent(reference)}`
    : process.env.YAGOUTPAY_ERROR_URL?.trim() || `${baseUrl}/payment-error`
  return NextResponse.redirect(destination, { status: 303 })
}

export { handleReturn as GET, handleReturn as POST }
