import { NextResponse } from "next/server"
import { db } from "@/lib/db"
import { resolveYagoutConfigForAccount } from "@/lib/yagout-client"
import { logYagoutWebhook } from "@/lib/yagout-log"
import { referenceFromYagoutRequestId } from "@/lib/yagout-outcome"
import { syncYagoutPayment } from "@/lib/yagout-settlement"
import { verifyYagoutWebhook } from "@/lib/yagout-webhook"

/**
 * YagoutPay's server-to-server notifications. Each YagoutPay account signs with
 * its own secret, so each has its own URL: /webhook/platform or
 * /webhook/{merchantId}.
 *
 * A non-2xx answer makes YagoutPay retry (6 times over about 9 hours), so it is
 * used only where a retry could help.
 */

const MAX_BODY_BYTES = 64 * 1024

export async function POST(
  request: Request,
  { params }: { params: Promise<{ account: string }> },
) {
  const { account } = await params

  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) {
    return NextResponse.json({ error: "Payload too large" }, { status: 413 })
  }
  const rawBody = await request.text()

  const config = await resolveYagoutConfigForAccount(account)
  if (
    !config?.webhookSecret ||
    !verifyYagoutWebhook(rawBody, request.headers.get("x-yagoutpay-signature"), config.webhookSecret)
  ) {
    console.warn("[YAGOUT] Webhook refused", { account, secretConfigured: Boolean(config?.webhookSecret) })
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 })
  }

  let event: any
  try {
    event = JSON.parse(rawBody)
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 })
  }

  const type = typeof event?.type === "string" ? event.type : ""
  const requestId = typeof event?.data?.requestId === "string" ? event.data.requestId : ""

  const notHandled = () => {
    // Refunds and disputes are not handled yet, so leave a trace for support.
    console.warn("[YAGOUT] Webhook not handled", { account, type, id: event?.id, requestId })
    return NextResponse.json({ received: true })
  }
  if (!requestId) return notHandled()

  try {
    const reference = referenceFromYagoutRequestId(requestId)
    const tx = await db.getTransactionByReference(reference)
    // One account's secret must never touch a payment raised under another.
    if (!tx || tx.userCredentials?.yagout?.account !== account) {
      console.warn("[YAGOUT] Webhook for a payment this account does not own", { account, type, requestId })
      return NextResponse.json({ received: true })
    }

    logYagoutWebhook(tx, config, account, event)
    if (!/^(payment|checkout)\./.test(type)) return notHandled()

    const result = await syncYagoutPayment(reference, {
      source: "yagout_webhook",
      requestId,
      paymentMethod: typeof event.data.paymentMethod === "string" ? event.data.paymentMethod : null,
      request,
    })
    console.log("[YAGOUT] Webhook applied", { type, requestId, ...result })
    return NextResponse.json({ received: true })
  } catch (error) {
    console.error("[YAGOUT] Webhook could not be applied:", error)
    return NextResponse.json({ error: "Temporarily unable to process" }, { status: 503 })
  }
}
