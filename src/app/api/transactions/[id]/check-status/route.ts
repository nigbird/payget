import { NextResponse } from "next/server"
import { db } from "@/lib/db"
import { requireAuthUser, userHasPermission } from "@/lib/request-auth"
import { requireCsrf } from "@/lib/request-security"
import { checkTransactionStatusAtProvider } from "@/lib/provider-encryption"
import { writeAuditLog } from "@/lib/audit-log"
import { settleTransaction } from "@/lib/payment-settlement"

const PROVIDER_STATUS_TO_INTERNAL = {
  PAID: "success",
  NOT_PAID: "failed",
  PENDING: null, // no state change
} as const

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  let txId: string | null = null

  try {
    const csrfError = await requireCsrf(request)
    if (csrfError) return csrfError

    const user = await requireAuthUser(request)
    const actorUserId = user?.id ?? null

    if (!user) {
      await writeAuditLog({
        request,
        userId: null,
        action: "TRANSACTION_STATUS_CHECK",
        entityType: "TRANSACTION",
        entityId: null,
        newValue: { result: "failed", reason: "UNAUTHORIZED" },
      })
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const { id } = await params
    txId = id

    const tx = await db.getTransactionById(id)
    if (!tx) {
      await writeAuditLog({
        request,
        userId: actorUserId,
        action: "TRANSACTION_STATUS_CHECK",
        entityType: "TRANSACTION",
        entityId: id,
        newValue: { result: "failed", reason: "TRANSACTION_NOT_FOUND" },
      })
      return NextResponse.json({ error: "Transaction not found" }, { status: 404 })
    }

    txId = tx.id

    // Verify the requesting user has access to this transaction's merchant
    const isAssigned =
      user.merchantId === tx.merchantId ||
      (user.assignedMerchantIds && user.assignedMerchantIds.includes(tx.merchantId))

    // Staff need the reconciliation permission (every staff account has role ADMIN).
    if (!isAssigned && !userHasPermission(user, "payment.reconciliation.manage")) {
      await writeAuditLog({
        request,
        userId: actorUserId,
        action: "TRANSACTION_STATUS_CHECK",
        entityType: "TRANSACTION",
        entityId: tx.id,
        newValue: { result: "failed", reason: "FORBIDDEN" },
      })
      return NextResponse.json({ error: "Forbidden" }, { status: 403 })
    }

    const sharedSecretBase64 = tx.userCredentials.providerSharedSecret
    if (!sharedSecretBase64) {
      await writeAuditLog({
        request,
        userId: actorUserId,
        action: "TRANSACTION_STATUS_CHECK",
        entityType: "TRANSACTION",
        entityId: tx.id,
        newValue: { result: "failed", reason: "NO_SHARED_SECRET" },
      })
      return NextResponse.json(
        { error: "No provider shared secret for this transaction — it may not have been initiated yet" },
        { status: 400 }
      )
    }

    const statusResult = await checkTransactionStatusAtProvider(
      tx.transactionReference,
      sharedSecretBase64
    )

    if (!statusResult.ok) {
      await writeAuditLog({
        request,
        userId: actorUserId,
        action: "TRANSACTION_STATUS_CHECK",
        entityType: "TRANSACTION",
        entityId: tx.id,
        newValue: {
          result: "failed",
          reason: "PROVIDER_STATUS_CHECK_FAILED",
          providerError: statusResult.error,
          providerStatusCode: statusResult.statusCode,
        },
      })
      return NextResponse.json(
        { error: statusResult.error },
        { status: statusResult.statusCode >= 400 && statusResult.statusCode < 600 ? statusResult.statusCode : 502 }
      )
    }

    const internalStatus = PROVIDER_STATUS_TO_INTERNAL[statusResult.paymentStatus]
    const oldStatus = tx.status

    // Only update if provider returned a terminal state and local is not already terminal
    const TERMINAL = new Set(["success", "failed"])
    const settlement =
      internalStatus && !TERMINAL.has(tx.status)
        ? await settleTransaction({
            transactionId: tx.id,
            status: internalStatus,
            ftNumber: statusResult.cbsreference,
            source: "admin_status_check",
            onFtConflict: "omit_column",
            providerTransactionId: statusResult.transactionId,
            providerMessage: statusResult.message,
          })
        : null
    // Not ours to settle: no outcome yet, or another path already recorded one.
    const localStatus = settlement?.ok
      ? internalStatus
      : settlement
        ? (await db.getTransactionById(tx.id))?.status ?? tx.status
        : tx.status

    if (settlement?.ok) {
      await writeAuditLog({
        request,
        userId: actorUserId,
        action: "TRANSACTION_STATUS_CHECK",
        entityType: "TRANSACTION",
        entityId: tx.id,
        oldValue: { status: oldStatus },
        newValue: {
          result: "success",
          status: internalStatus,
          providerPaymentStatus: statusResult.paymentStatus,
          cbsreference: statusResult.cbsreference,
          source: "provider_status_poll",
        },
      })
    } else {
      await writeAuditLog({
        request,
        userId: actorUserId,
        action: "TRANSACTION_STATUS_CHECK",
        entityType: "TRANSACTION",
        entityId: tx.id,
        newValue: {
          result: "success",
          status: localStatus,
          providerPaymentStatus: statusResult.paymentStatus,
          noUpdate: true,
        },
      })
    }

    return NextResponse.json({
      transactionId: statusResult.transactionId,
      customerPhone: statusResult.customerPhone,
      amount: statusResult.amount,
      paymentStatus: statusResult.paymentStatus,
      cbsreference: statusResult.cbsreference,
      message: statusResult.message,
      updatedAt: statusResult.updatedAt,
      localStatus,
    })
  } catch (error) {
    console.error("Transaction status check error:", error)

    await writeAuditLog({
      request,
      userId: null,
      action: "TRANSACTION_STATUS_CHECK",
      entityType: "TRANSACTION",
      entityId: txId,
      newValue: { result: "failed", reason: "INTERNAL_ERROR" },
    })

    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
