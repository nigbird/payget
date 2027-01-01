import { writeAuditLog } from "@/lib/audit-log"
import { db, type TransactionStatus } from "@/lib/db"
import { deliverMerchantCallback } from "@/lib/merchant-callback"
import { runPostSettlementEffects, type SettlementSource } from "@/lib/payment-settlement"
import { prisma } from "@/lib/prisma"
import { getYagoutSession, type YagoutSession } from "@/lib/yagout-api"
import { resolveYagoutConfigForTransaction } from "@/lib/yagout-client"
import { yagoutCallLogger } from "@/lib/yagout-log"
import { decideYagoutOutcome, yagoutRequestId } from "@/lib/yagout-outcome"

/**
 * Applies YagoutPay's answer to the transaction it belongs to.
 *
 * Webhooks, the customer's return and the dashboard's status check all only say
 * "look now": the outcome always comes from the status API, asked with the
 * credentials of the account the payment was raised under.
 *
 * These arrive in any order, more than once and at the same time, so each
 * change of status is a conditional update. Only the caller whose update takes
 * effect runs cashback, loyalty and the merchant callback.
 */

export type YagoutSettlementResult = {
  action: "settled" | "failed" | "held_for_review" | "duplicate" | "none" | "not_found"
  status: TransactionStatus
  reason?: string
}

type ApplyOptions = {
  source: Extract<SettlementSource, `yagout_${string}`>
  request?: Request
  actorUserId?: string | null
  /** From the verified webhook, for when the status API leaves it out. */
  paymentMethod?: string | null
}

/** Asks YagoutPay about a payment and records what it says. */
export async function syncYagoutPayment(
  transactionReference: string,
  options: ApplyOptions & { requestId?: string },
): Promise<YagoutSettlementResult> {
  const tx = await db.getTransactionByReference(transactionReference)
  if (!tx || tx.paymentMethod !== "YAGOUT") {
    return { action: "not_found", status: "initiated", reason: "TRANSACTION_NOT_FOUND" }
  }

  const attempts = tx.userCredentials?.yagout?.attempts ?? []
  const known = attempts.map((attempt) => attempt.requestId)
  if (options.requestId && !known.includes(options.requestId)) {
    return { action: "none", status: tx.status, reason: "UNKNOWN_ATTEMPT" }
  }
  if (known.length === 0) return { action: "none", status: tx.status, reason: "NOT_OPENED" }
  // Nothing left to learn, unless a webhook names a session that may be a duplicate.
  if (tx.status === "success" && !options.requestId) {
    return { action: "none", status: tx.status, reason: "ALREADY_SETTLED" }
  }

  const config = await resolveYagoutConfigForTransaction(tx)
  const observe = yagoutCallLogger(tx, config)
  // Newest first, but every session is asked: an older one can be paid late.
  const toCheck = options.requestId ? [options.requestId] : [...known].reverse()
  let result: YagoutSettlementResult = { action: "none", status: tx.status, reason: "SESSION_NOT_FOUND" }
  for (const requestId of toCheck) {
    const session = await getYagoutSession(config, requestId, observe)
    if (!session || session.requestId !== requestId) continue
    const applied = await applyYagoutSession(tx.id, session, options)
    if (applied.action !== "none" || result.reason === "SESSION_NOT_FOUND") result = applied
    if (applied.status === "success") return applied
  }
  return result
}

/** Records one session's state. `session` must come from the status API. */
export async function applyYagoutSession(
  transactionId: string,
  session: YagoutSession,
  options: ApplyOptions,
): Promise<YagoutSettlementResult> {
  const tx = await db.getTransactionById(transactionId)
  if (!tx) return { action: "not_found", status: "initiated", reason: "TRANSACTION_NOT_FOUND" }

  const yagout = tx.userCredentials?.yagout ?? {}
  const decision = decideYagoutOutcome({
    txStatus: tx.status,
    txAmount: tx.amount,
    settledRequestId: yagout.settledRequestId,
    heldForReview: yagout.heldForReview === true,
    latestRequestId: yagout.attempts?.at(-1)?.requestId ?? yagoutRequestId(tx.transactionReference, 1),
    linkExpiresAt: tx.userCredentials?.link?.expiresAt,
    session,
  })

  if (decision.action === "none") return { action: "none", status: tx.status, reason: decision.reason }

  const audit = (newValue: Record<string, unknown>) =>
    writeAuditLog({
      request: options.request,
      userId: options.actorUserId ?? null,
      action: "PAYMENT_STATUS_UPDATE",
      entityType: "TRANSACTION",
      entityId: tx.id,
      oldValue: { status: tx.status },
      newValue: {
        paymentMethod: "YAGOUT",
        source: options.source.toUpperCase(),
        merchantId: tx.merchantId,
        transactionId: tx.id,
        transactionReference: tx.transactionReference,
        amount: tx.amount,
        requestId: session.requestId,
        sessionId: session.sessionId,
        gatewayStatus: session.status,
        gatewayAmount: session.amount,
        gatewayCurrency: session.currency,
        ...newValue,
      },
    })

  if (decision.action === "duplicate") {
    const seen = yagout.duplicateRequestIds ?? []
    if (!seen.includes(session.requestId)) {
      console.error("[YAGOUT] Customer paid twice; one payment needs refunding", {
        transactionReference: tx.transactionReference,
        settledRequestId: yagout.settledRequestId,
        duplicateRequestId: session.requestId,
      })
      await db.updateTransaction(tx.id, {
        userCredentials: {
          ...tx.userCredentials,
          yagout: { ...yagout, duplicateRequestIds: [...seen, session.requestId] },
        },
      })
      await audit({ result: "held_for_review", reason: "DUPLICATE_PAYMENT" })
    }
    return { action: "duplicate", status: tx.status, reason: "DUPLICATE_PAYMENT" }
  }

  const held = decision.action === "hold"
  const succeeded = decision.action === "settle"
  const status: TransactionStatus = held ? "processing" : succeeded ? "success" : "failed"
  const reason = decision.action === "hold" ? decision.reason : undefined
  const now = new Date().toISOString()
  const paymentMethod = session.paymentMethod ?? options.paymentMethod ?? null

  const claimed = await prisma.transaction.updateMany({
    where: {
      id: tx.id,
      // A failure never replaces a decided payment; a success replaces only a failure.
      status: { notIn: decision.action === "fail" ? ["SUCCESS", "FAILED"] : ["SUCCESS"] },
    },
    data: {
      status: held ? "PROCESSING" : succeeded ? "SUCCESS" : "FAILED",
      userCredentials: {
        ...tx.userCredentials,
        yagout: {
          ...yagout,
          pgRef: session.sessionId,
          // The cashback reports read the customer's bank or wallet from pgName.
          pgName: paymentMethod,
          status: session.status,
          gatewayAmount: session.amount,
          gatewayCurrency: session.currency,
          heldForReview: held,
          settledAt: now,
          ...(succeeded ? { settledRequestId: session.requestId } : {}),
        },
        link: {
          ...(tx.userCredentials?.link ?? { expiresAt: now }),
          status: "USED",
          usedAt: now,
        },
      } as object,
    },
  })
  if (claimed.count === 0) {
    const latest = await db.getTransactionById(tx.id)
    return { action: "none", status: latest?.status ?? tx.status, reason: "SETTLED_CONCURRENTLY" }
  }

  await audit({ result: held ? "held_for_review" : "success", status, ...(reason ? { reason } : {}) })

  if (succeeded) await runPostSettlementEffects(tx.id, options.source)

  // A held payment is not an outcome yet; the merchant hears once it is resolved.
  const merchant = held ? null : await db.getMerchantByIdLean(tx.merchantId)
  if (merchant?.callbackUrl) {
    // Not awaited: YagoutPay or a waiting customer is on the other end.
    void deliverMerchantCallback(tx.id, tx.merchantId, merchant.callbackUrl, {
      statusCode: succeeded ? 0 : 1,
      status,
      paymentMethod: "YAGOUT",
      transactionRef: tx.transactionReference,
      transactionId: tx.id,
      transactionReference: tx.transactionReference,
      amount: tx.amount,
      gatewayAmount: session.amount,
      currency: session.currency,
      pgRef: session.sessionId,
      gatewayStatus: session.status,
      processedAt: now,
    }).catch((error) => console.error("[YAGOUT] Merchant callback failed:", error))
  }

  return { action: held ? "held_for_review" : succeeded ? "settled" : "failed", status, reason }
}
