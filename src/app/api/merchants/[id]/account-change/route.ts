import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { requireCsrf } from "@/lib/request-security"
import { requireAuthUser, canAccessMerchant, isMerchantAccountAdmin } from "@/lib/request-auth"
import { validateAccountNumberField } from "@/lib/account-number"
import { writeAuditLog } from "@/lib/audit-log"

/**
 * Merchant side of a settlement-account change. The merchant's account admin
 * requests a new account (or cancels their pending request); bank staff decide
 * it under /api/admin/merchant-account-changes. Nothing changes until then.
 */

function toDto(r: {
  id: string
  previousAccountNumber: string
  requestedAccountNumber: string
  reason: string | null
  status: string
  requestedByName: string | null
  comments: string | null
  createdAt: Date
  checkedAt: Date | null
}) {
  return {
    id: r.id,
    previousAccountNumber: r.previousAccountNumber,
    requestedAccountNumber: r.requestedAccountNumber,
    reason: r.reason,
    status: r.status,
    requestedByName: r.requestedByName,
    comments: r.comments,
    createdAt: r.createdAt.toISOString(),
    checkedAt: r.checkedAt?.toISOString() ?? null,
  }
}

/** The pending request, if any, and the most recent decided one. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const user = await requireAuthUser(request)
  if (!user || !canAccessMerchant(user, id)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const [pending, last] = await Promise.all([
    prisma.merchantAccountChangeRequest.findFirst({
      where: { merchantId: id, status: "PENDING" },
      orderBy: { createdAt: "desc" },
    }),
    prisma.merchantAccountChangeRequest.findFirst({
      where: { merchantId: id, status: { in: ["APPROVED", "REJECTED"] } },
      orderBy: { checkedAt: "desc" },
    }),
  ])

  return NextResponse.json({
    pending: pending ? toDto(pending) : null,
    last: last ? toDto(last) : null,
  })
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const csrfError = requireCsrf(request)
  if (csrfError) return csrfError

  const { id } = await params
  const user = await requireAuthUser(request)
  if (!user || !canAccessMerchant(user, id)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  // Only the merchant's own account admin may ask to move its settlement account.
  if (!(await isMerchantAccountAdmin(user, id))) {
    return NextResponse.json({ error: "Only account admins can change the account number." }, { status: 403 })
  }

  try {
    const body = await request.json().catch(() => ({}))
    const requesterId = user.teamMemberId ?? user.id

    if (body?.action === "cancel") {
      const { count } = await prisma.merchantAccountChangeRequest.updateMany({
        where: { merchantId: id, status: "PENDING" },
        data: { status: "CANCELLED" },
      })
      if (count === 0) return NextResponse.json({ error: "There is no pending request to cancel." }, { status: 404 })

      await writeAuditLog({
        request,
        userId: user.role === "MERCHANT" ? user.id : null,
        action: "MERCHANT_ACCOUNT_CHANGE_CANCEL",
        entityType: "MERCHANT",
        entityId: id,
        newValue: { cancelledBy: requesterId },
      })
      return NextResponse.json({ ok: true })
    }

    if (body?.action !== "request") {
      return NextResponse.json({ error: "Invalid action" }, { status: 400 })
    }

    const errors: Record<string, string> = {}
    const requestedAccountNumber = validateAccountNumberField(body.accountNumber, errors, { required: true })
    if (!requestedAccountNumber) {
      return NextResponse.json({ error: errors.accountNumber ?? "Invalid account number", errors }, { status: 400 })
    }
    const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 500) : ""
    if (!reason) return NextResponse.json({ error: "Please give a reason for the change." }, { status: 400 })

    const merchant = await prisma.merchant.findUnique({ where: { id }, select: { accountNumber: true } })
    if (!merchant) return NextResponse.json({ error: "Merchant not found" }, { status: 404 })
    if (merchant.accountNumber === requestedAccountNumber) {
      return NextResponse.json({ error: "This is already your account number." }, { status: 400 })
    }

    const pending = await prisma.merchantAccountChangeRequest.findFirst({
      where: { merchantId: id, status: "PENDING" },
      select: { id: true },
    })
    if (pending) {
      return NextResponse.json({ error: "A change request is already waiting for approval." }, { status: 409 })
    }

    const created = await prisma.merchantAccountChangeRequest.create({
      data: {
        merchantId: id,
        previousAccountNumber: merchant.accountNumber,
        requestedAccountNumber,
        reason,
        requestedById: requesterId,
        requestedByName: user.name ?? null,
      },
    })

    await writeAuditLog({
      request,
      userId: user.role === "MERCHANT" ? user.id : null,
      action: "MERCHANT_ACCOUNT_CHANGE_REQUEST",
      entityType: "MERCHANT",
      entityId: id,
      oldValue: { accountNumber: merchant.accountNumber },
      newValue: { requestedAccountNumber, reason, requestedBy: requesterId },
    })

    return NextResponse.json({ pending: toDto(created) }, { status: 201 })
  } catch (e) {
    console.error("Failed to process account change request:", e)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
