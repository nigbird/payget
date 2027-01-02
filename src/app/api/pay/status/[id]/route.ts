import { NextResponse } from "next/server"
import { db } from "@/lib/db"
import { checkTransactionStatusAtProvider } from "@/lib/provider-encryption"
import { canReadTransaction } from "@/lib/payer-token"
import { settleTransaction } from "@/lib/payment-settlement"

// In-memory rate limit: only call provider once per 10s per transaction ID.
// Prevents hammering the provider on every 3s poll from the customer page.
const lastProviderCheck = new Map<string, number>()
const PROVIDER_CHECK_INTERVAL_MS = 10_000

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params

  const tx = await db.getTransactionById(id)
  // Payer token (or merchant/staff login) required: this also triggers provider
  // status calls, so it must not be callable for arbitrary ids.
  if (!tx || !(await canReadTransaction(request, tx))) {
    return NextResponse.json({ error: "Transaction not found" }, { status: 404 })
  }

  // Already settled — return immediately without calling provider
  if (tx.status === "success" || tx.status === "failed") {
    return NextResponse.json({ status: tx.status })
  }

  // Not awaiting_pin or no shared secret — nothing we can check
  const sharedSecret = tx.userCredentials?.providerSharedSecret
  if (tx.status !== "awaiting_pin" || !sharedSecret) {
    return NextResponse.json({ status: tx.status })
  }

  // Rate-limit provider calls per transaction
  const now = Date.now()
  const lastCheck = lastProviderCheck.get(id) ?? 0
  if (now - lastCheck < PROVIDER_CHECK_INTERVAL_MS) {
    return NextResponse.json({ status: tx.status })
  }
  lastProviderCheck.set(id, now)

  // Clean up stale entries (keep map bounded)
  if (lastProviderCheck.size > 2000) {
    const cutoff = now - 5 * 60_000
    for (const [key, ts] of lastProviderCheck) {
      if (ts < cutoff) lastProviderCheck.delete(key)
    }
  }

  try {
    const result = await checkTransactionStatusAtProvider(tx.transactionReference, sharedSecret)

    if (!result.ok) {
      // Provider unreachable — return current DB status, don't fail the customer
      return NextResponse.json({ status: tx.status })
    }

    const STATUS_MAP = { PAID: "success", NOT_PAID: "failed", PENDING: null } as const
    const resolved = STATUS_MAP[result.paymentStatus]

    if (resolved) {
      const settlement = await settleTransaction({
        transactionId: tx.id,
        status: resolved,
        ftNumber: result.cbsreference,
        source: "status_poll",
        onFtConflict: "omit_column",
        providerTransactionId: result.transactionId,
        providerMessage: result.message,
      })
      if (settlement.ok) return NextResponse.json({ status: resolved })

      // The provider callback got there first — report what it recorded.
      const latest = await db.getTransactionById(tx.id)
      return NextResponse.json({ status: latest?.status ?? tx.status })
    }

    return NextResponse.json({ status: tx.status })
  } catch {
    return NextResponse.json({ status: tx.status })
  }
}
