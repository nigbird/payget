import type { YagoutSession } from "@/lib/yagout-api"

export const YAGOUT_CURRENCY = "ETB"

/**
 * What a YagoutPay session means for the transaction it was opened for. Pure,
 * so every ordering of events can be tested without a database.
 */

export type YagoutAttempt = {
  requestId: string
  sessionId?: string
  checkoutUrl?: string
  createdAt?: string
}

/**
 * A session lasts about 10 minutes but our link lives longer, so one payment
 * can need several sessions. Each needs its own requestId: the first is the
 * transaction reference itself, later ones add "-2", "-3" and so on.
 */
export function yagoutRequestId(reference: string, attemptNumber: number): string {
  return attemptNumber <= 1 ? reference : `${reference}-${attemptNumber}`
}

export function referenceFromYagoutRequestId(requestId: string): string {
  return requestId.trim().replace(/-\d+$/, "")
}

export type YagoutDecision =
  | { action: "settle" }
  /** Paid, but not what we asked for: a person must look before it counts. */
  | { action: "hold"; reason: "AMOUNT_MISMATCH" | "CURRENCY_MISMATCH" }
  | { action: "fail" }
  /** A second session was paid for a transaction that is already paid. */
  | { action: "duplicate" }
  | { action: "none"; reason: string }

export function decideYagoutOutcome(input: {
  txStatus: string
  txAmount: number
  /** requestId that settled the transaction, once one has. */
  settledRequestId?: string | null
  heldForReview?: boolean
  latestRequestId: string
  linkExpiresAt?: string | null
  session: Pick<YagoutSession, "requestId" | "status" | "amount" | "currency">
  nowMs?: number
}): YagoutDecision {
  const { session } = input

  if (session.status === "completed") {
    if (input.txStatus === "success") {
      return input.settledRequestId && input.settledRequestId !== session.requestId
        ? { action: "duplicate" }
        : { action: "none", reason: "ALREADY_SETTLED" }
    }
    if (input.heldForReview) return { action: "none", reason: "HELD_FOR_REVIEW" }
    if (session.amount === null || Math.abs(session.amount - input.txAmount) >= 0.005) {
      return { action: "hold", reason: "AMOUNT_MISMATCH" }
    }
    if (session.currency !== YAGOUT_CURRENCY) return { action: "hold", reason: "CURRENCY_MISMATCH" }
    // Applies to a "failed" transaction too: YagoutPay can confirm a payment
    // hours after first reporting it as failed or expired.
    return { action: "settle" }
  }

  if (input.txStatus === "success") return { action: "none", reason: "ALREADY_SETTLED" }
  if (input.txStatus === "failed") return { action: "none", reason: "ALREADY_FAILED" }
  if (input.heldForReview) return { action: "none", reason: "HELD_FOR_REVIEW" }
  if (session.requestId !== input.latestRequestId) return { action: "none", reason: "SUPERSEDED_ATTEMPT" }

  if (session.status === "failed" || session.status === "cancelled") return { action: "fail" }

  if (session.status === "expired") {
    // The customer can still reopen a live link, which starts a new session.
    const linkExpiry = Date.parse(input.linkExpiresAt ?? "")
    const linkIsLive = Number.isFinite(linkExpiry) && (input.nowMs ?? Date.now()) < linkExpiry
    return linkIsLive ? { action: "none", reason: "SESSION_EXPIRED" } : { action: "fail" }
  }

  return { action: "none", reason: "AWAITING_PAYMENT" }
}
