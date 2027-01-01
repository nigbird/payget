import { db, type Transaction } from "@/lib/db"
import { prisma } from "@/lib/prisma"
import { createYagoutSession, getYagoutSession, isYagoutCheckoutUrl } from "@/lib/yagout-api"
import { resolveYagoutConfigForTransaction } from "@/lib/yagout-client"
import { yagoutCallLogger } from "@/lib/yagout-log"
import { yagoutRequestId, type YagoutAttempt } from "@/lib/yagout-outcome"
import { applyYagoutSession } from "@/lib/yagout-settlement"

export type YagoutCheckout =
  | { kind: "redirect"; url: string }
  /** The previous session already decided this payment; there is nothing to pay. */
  | { kind: "finished" }

/**
 * Finds or opens the checkout session behind a payment link.
 *
 * Runs when the customer opens the link rather than when the merchant creates
 * it, because a session lasts only about 10 minutes. The previous session is
 * always checked first, so a customer who has paid is never sent to pay again.
 */
export async function openYagoutCheckout(tx: Transaction, baseUrl: string): Promise<YagoutCheckout> {
  const config = await resolveYagoutConfigForTransaction(tx)
  const observe = yagoutCallLogger(tx, config)
  const yagout = tx.userCredentials?.yagout ?? {}
  const attempts: YagoutAttempt[] = yagout.attempts ?? []
  const previous = attempts.at(-1)

  let attemptNumber = Math.max(attempts.length, 1)
  if (previous) {
    const session = await getYagoutSession(config, previous.requestId, observe)
    if (session?.status === "open" || session?.status === "pending") {
      const url = session.checkoutUrl ?? previous.checkoutUrl
      if (isYagoutCheckoutUrl(url)) return { kind: "redirect", url }
      // No URL on record: asking again with the same requestId returns this session.
    } else if (session?.status === "expired") {
      attemptNumber = attempts.length + 1
    } else if (session) {
      await applyYagoutSession(tx.id, session, { source: "yagout_checkout" })
      return { kind: "finished" }
    }
  }

  const requestId = yagoutRequestId(tx.transactionReference, attemptNumber)
  const returnUrl = (outcome: string) =>
    `${baseUrl}/api/payments/yagout/return/${outcome}/${encodeURIComponent(tx.transactionReference)}`

  // Recorded before the session exists, so a crash in between can never leave a
  // payable session this transaction does not know about.
  const attempt: YagoutAttempt = { requestId, createdAt: new Date().toISOString() }
  if (!(await saveAttempt(tx, config.account, attempt))) return { kind: "finished" }

  const session = await createYagoutSession(config, {
    requestId,
    amount: tx.amount,
    description: tx.serviceDescription,
    customerPhone: tx.userCredentials?.phone || tx.payerPhone,
    successUrl: returnUrl("success"),
    failUrl: returnUrl("fail"),
    cancelUrl: returnUrl("cancel"),
  }, observe)
  if (session.requestId !== requestId || !isYagoutCheckoutUrl(session.checkoutUrl)) {
    throw new Error(`YagoutPay returned an unusable session for ${requestId} (status ${session.status})`)
  }

  const saved = await saveAttempt(tx, config.account, {
    ...attempt,
    sessionId: session.sessionId,
    checkoutUrl: session.checkoutUrl,
  })
  if (!saved) return { kind: "finished" }

  return { kind: "redirect", url: session.checkoutUrl }
}

/** Adds or updates one attempt. False when the payment was decided meanwhile. */
async function saveAttempt(tx: Transaction, account: string, attempt: YagoutAttempt): Promise<boolean> {
  // Re-read so details written since `tx` was loaded are kept.
  const current = (await db.getTransactionById(tx.id)) ?? tx
  const yagout = current.userCredentials?.yagout ?? {}
  const others = (yagout.attempts ?? []).filter((a) => a.requestId !== attempt.requestId)
  const saved = await prisma.transaction.updateMany({
    where: { id: tx.id, status: { notIn: ["SUCCESS", "FAILED"] } },
    data: {
      userCredentials: {
        ...current.userCredentials,
        yagout: { ...yagout, account, attempts: [...others, attempt] },
      } as object,
    },
  })
  return saved.count > 0
}
