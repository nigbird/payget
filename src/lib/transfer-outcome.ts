import { isMoneyMovedFailure } from "@/lib/provider-outcome"

/**
 * Payout transfers (cashback and campaign rewards) whose result we don't know.
 *
 * The bank's refund API takes no reference of ours and has no status lookup, so
 * when its reply is lost or unclear, or the server stops mid-transfer, only the
 * bank statement can say whether the money moved. Such a payout stays
 * PROCESSING — with a failureReason when we got as far as a reply — and must be
 * checked against the statement before it is sent again or marked paid.
 */

/** Longest we wait for the bank's reply to one transfer. */
export const TRANSFER_TIMEOUT_MS = 90_000

/** A transfer can't still be running after this, so it was interrupted. */
export const TRANSFER_STALE_MS = 5 * 60_000

/**
 * Reasons stored on FAILED payouts before unclear replies were kept apart from
 * refusals. The money may have moved on any of these.
 */
const LEGACY_UNCLEAR_REASONS =
  /fetch failed|terminated|aborted|time(d)?[ -]?out|socket|econnreset|invalid refund provider response|^refund request failed|^refund failed(\.$| with status code)/i

type TransferRow = {
  status: string
  failureReason: string | null
  updatedAt: Date
  /** A bank reference on a payout that isn't COMPLETED means a transfer did go through. */
  providerRef?: string | null
}

/** True while a transfer may genuinely still be waiting for the bank. */
export function isTransferInFlight(row: TransferRow, now = Date.now()): boolean {
  return row.status === "PROCESSING" && !row.failureReason && now - row.updatedAt.getTime() < TRANSFER_STALE_MS
}

/** True when the money may already have been sent, so the statement decides what happens next. */
export function needsStatementCheck(row: TransferRow, now = Date.now()): boolean {
  if (row.status === "PROCESSING") return !isTransferInFlight(row, now)
  if (row.status !== "FAILED" && row.status !== "PENDING") return false
  if (row.providerRef) return true
  return !!row.failureReason && (LEGACY_UNCLEAR_REASONS.test(row.failureReason) || isMoneyMovedFailure(row.failureReason))
}

/** Prisma filter for the PROCESSING half of needsStatementCheck. */
export function unconfirmedTransferWhere(now = Date.now()) {
  return {
    status: "PROCESSING" as const,
    OR: [{ failureReason: { not: null } }, { updatedAt: { lt: new Date(now - TRANSFER_STALE_MS) } }],
  }
}

export const STATEMENT_CHECK_REQUIRED_ERROR =
  "The bank may already have sent this money. Check the bank statement first, then confirm it was not sent."

/** Prefixed to a retry request's reason so the checker sees what the maker confirmed. */
export const STATEMENT_CHECKED_PREFIX = "[Bank statement checked: not sent] "
