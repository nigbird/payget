import { db } from "@/lib/db"
import { prisma } from "@/lib/prisma"
import { deliverMerchantCallback } from "@/lib/merchant-callback"

/**
 * Single place where a payment transaction reaches a terminal state.
 *
 * The customer status poll, the admin status check, and manual FT
 * reconciliation go through settleTransaction. The provider callback, Yagout
 * and MPGS record their own detail and notify the merchant themselves. Whoever
 * moves the payment out of its open state owns the downstream effects, so they
 * fire once however many paths confirm the same payment.
 */

export type SettlementSource =
  | "provider_callback"
  | "status_poll"
  | "admin_status_check"
  | "manual_ft_reconciliation"
  | "yagout_return"
  | "yagout_webhook"
  | "yagout_status_check"
  | "yagout_checkout"
  | "inbound_credit"

export type SettlementResult =
  | { ok: true; alreadyTerminal: boolean }
  | { ok: false; error: string; code: "ALREADY_TERMINAL" | "FT_IN_USE" | "NOT_FOUND" }

const TERMINAL_STATUSES = new Set(["success", "failed"])

/**
 * Resolves a transaction to a terminal status and records its FT.
 *
 * - Refuses to move a transaction that is already terminal, including one
 *   another path settles while this is running.
 * - Refuses an FT already claimed by a different transaction, so one bank
 *   receipt can never settle two payments (see onFtConflict).
 * - On success, starts cashback, reward campaigns and loyalty.
 * - Notifies the merchant's registered callback of the outcome.
 */
export async function settleTransaction(options: {
  transactionId: string
  status: "success" | "failed"
  ftNumber?: string | null
  source: SettlementSource
  /** Extra fields to merge into userCredentials (e.g. provider callback detail). */
  userCredentialsPatch?: Record<string, unknown>
  /** Set when the provider callback supplies the payer account. */
  payerAccount?: string | null
  /**
   * What to do when the FT is already on another transaction. "reject" (the
   * default) is for when the FT is the evidence of payment. "omit_column" is
   * for when the provider itself confirmed the payment: it still settles, with
   * the FT kept in userCredentials only.
   */
  onFtConflict?: "reject" | "omit_column"
  /** Provider's own fields, passed on to the merchant. */
  providerTransactionId?: string | null
  providerMessage?: string | null
}): Promise<SettlementResult> {
  const { transactionId, status, source, userCredentialsPatch, payerAccount, onFtConflict = "reject" } = options
  const ftNumber = options.ftNumber?.trim() || null

  const tx = await db.getTransactionById(transactionId)
  if (!tx) return { ok: false, error: "Transaction not found", code: "NOT_FOUND" }

  if (TERMINAL_STATUSES.has(tx.status)) {
    return { ok: false, error: `Transaction is already ${tx.status}`, code: "ALREADY_TERMINAL" }
  }

  let ftForColumn = ftNumber
  if (ftNumber) {
    const holder = await prisma.transaction.findUnique({
      where: { cbsreference: ftNumber },
      select: { id: true, transactionReference: true },
    })
    if (holder && holder.id !== transactionId) {
      const error = `FT ${ftNumber} is already recorded on transaction ${holder.transactionReference}`
      if (onFtConflict === "reject") return { ok: false, error, code: "FT_IN_USE" }
      console.error(`[settlement] ${error}; not writing column for tx ${transactionId}`)
      ftForColumn = null
    }
  }

  // Keep the FT inside userCredentials too — receipt generation and older code
  // paths still read it from there.
  const userCredentials = {
    ...tx.userCredentials,
    ...(userCredentialsPatch ?? {}),
    ...(ftNumber ? { cbsreference: ftNumber } : {}),
  }

  // Conditional, so of two paths confirming the same payment at once only one
  // goes on to pay rewards and notify the merchant.
  const claimed = await prisma.transaction.updateMany({
    where: { id: transactionId, status: { notIn: ["SUCCESS", "FAILED"] } },
    data: {
      status: status === "success" ? "SUCCESS" : "FAILED",
      userCredentials: userCredentials as object,
      ...(ftForColumn ? { cbsreference: ftForColumn } : {}),
      ...(payerAccount !== undefined ? { payerAccount } : {}),
    },
  })
  if (claimed.count === 0) {
    return { ok: false, error: "Transaction was settled by another path", code: "ALREADY_TERMINAL" }
  }

  if (status === "success") {
    await runPostSettlementEffects(transactionId, source)
  }

  // Not awaited: a waiting customer or operator is on the other end. The
  // payment is already settled, so nothing here may fail the caller.
  void notifyMerchant({
    transactionId,
    merchantId: tx.merchantId,
    transactionReference: tx.transactionReference,
    amount: tx.amount,
    status,
    ftNumber,
    providerTransactionId: options.providerTransactionId,
    providerMessage: options.providerMessage,
  }).catch((err) => {
    console.error(`[settlement] Merchant notification failed for tx ${transactionId} (source: ${source}):`, err)
  })

  return { ok: true, alreadyTerminal: false }
}

/** Same fields as the notification the provider callback sends. */
async function notifyMerchant(payment: {
  transactionId: string
  merchantId: string
  transactionReference: string
  amount: number
  status: "success" | "failed"
  ftNumber: string | null
  providerTransactionId?: string | null
  providerMessage?: string | null
}) {
  const merchant = await db.getMerchantByIdLean(payment.merchantId)
  if (!merchant?.callbackUrl) return
  await deliverMerchantCallback(payment.transactionId, payment.merchantId, merchant.callbackUrl, {
    statusCode: payment.status === "success" ? "0" : "1",
    status: payment.status,
    transactionRef: payment.transactionReference,
    transactionId: payment.providerTransactionId || payment.transactionReference,
    cbsreference: payment.ftNumber ?? "",
    statusDesc: payment.providerMessage || null,
    company: "",
    amount: payment.amount,
    transactionReference: payment.transactionReference,
    processedAt: new Date().toISOString(),
  })
}

/**
 * Records the payer account from a provider callback that arrived after another
 * path had already settled the payment, and pays any cashback that was waiting
 * for it. Only the callback carries this account.
 */
export async function recordLatePayerAccount(transactionId: string, payerAccount: string) {
  await prisma.transaction.updateMany({
    where: { id: transactionId, status: "SUCCESS", payerAccount: null },
    data: { payerAccount },
  })
  const { completeCashbackWithLateAccount } = await import("@/lib/cashback/processor")
  void completeCashbackWithLateAccount(transactionId).catch((err) => {
    console.error(`[settlement] Late cashback failed for tx ${transactionId}:`, err)
  })
}

/**
 * Downstream effects of a payment becoming successful.
 *
 * Cashback and reward-campaign payouts run for every settlement source, so a
 * payment recovered by manual FT reconciliation still pays what it earned.
 *
 * Merchant notification is not sent here: each caller sends its own.
 *
 * Exported for the provider callback, the Yagout rail and inbound core-banking
 * credits, which record their own detail and so settle outside
 * settleTransaction; they must still call this or their customers never
 * receive cashback.
 */
export async function runPostSettlementEffects(transactionId: string, source: SettlementSource) {
  const { processCashbackForSettlement } = await import("@/lib/cashback/processor")
  void processCashbackForSettlement(transactionId).catch((err) => {
    console.error(
      `[settlement] Cashback processing failed for tx ${transactionId} (source: ${source}):`,
      err
    )
  })

  const { processRewardsForSettlement } = await import("@/lib/rewards/processor")
  void processRewardsForSettlement(transactionId).catch((err) => {
    console.error(
      `[settlement] Reward campaign processing failed for tx ${transactionId} (source: ${source}):`,
      err
    )
  })

  const { processLoyaltyForSettlement } = await import("@/lib/loyalty/processor")
  void processLoyaltyForSettlement(transactionId).catch((err) => {
    console.error(
      `[settlement] Loyalty processing failed for tx ${transactionId} (source: ${source}):`,
      err
    )
  })
}
