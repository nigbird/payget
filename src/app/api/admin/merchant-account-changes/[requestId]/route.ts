import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { requireCsrf } from "@/lib/request-security"
import { requireAuthUser, userHasPermission } from "@/lib/request-auth"
import { writeAuditLog } from "@/lib/audit-log"

class DecisionError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
  }
}

/** Approve (switches Merchant.accountNumber) or reject a pending change. */
export async function POST(request: Request, { params }: { params: Promise<{ requestId: string }> }) {
  const csrfError = requireCsrf(request)
  if (csrfError) return csrfError

  const user = await requireAuthUser(request)
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  if (!userHasPermission(user, "MERCHANT_APPROVE")) {
    return NextResponse.json({ error: "Permission denied" }, { status: 403 })
  }

  try {
    const { requestId } = await params
    const body = await request.json().catch(() => ({}))
    const action = body?.action
    if (action !== "approve" && action !== "reject") {
      return NextResponse.json({ error: "Invalid action" }, { status: 400 })
    }
    const comments = typeof body.comments === "string" ? body.comments.trim().slice(0, 500) : ""
    if (action === "reject" && !comments) {
      return NextResponse.json({ error: "Give the merchant a reason for the rejection." }, { status: 400 })
    }

    const result = await prisma.$transaction(async (tx) => {
      const req = await tx.merchantAccountChangeRequest.findUnique({ where: { id: requestId } })
      if (!req) throw new DecisionError("Request not found", 404)

      // Claim the request first so two reviewers can't both decide it.
      const { count } = await tx.merchantAccountChangeRequest.updateMany({
        where: { id: requestId, status: "PENDING" },
        data: {
          status: action === "approve" ? "APPROVED" : "REJECTED",
          checkerId: user.id,
          checkedAt: new Date(),
          comments: comments || null,
        },
      })
      if (count === 0) throw new DecisionError("This request has already been decided or cancelled.", 409)

      if (action === "approve") {
        const merchant = await tx.merchant.findUnique({ where: { id: req.merchantId }, select: { accountNumber: true } })
        if (!merchant) throw new DecisionError("Merchant not found", 404)
        if (merchant.accountNumber !== req.previousAccountNumber) {
          throw new DecisionError("The merchant's account changed after this request was made. Reject it and ask for a new one.", 409)
        }
        // Inbound credits are matched to a merchant by account number, so two
        // live merchants must never share one.
        const taken = await tx.merchant.findFirst({
          where: {
            accountNumber: req.requestedAccountNumber,
            id: { not: req.merchantId },
            status: { in: ["ACTIVE", "APPROVED"] },
          },
          select: { name: true },
        })
        if (taken) throw new DecisionError(`Account ${req.requestedAccountNumber} already belongs to ${taken.name}.`, 409)

        await tx.merchant.update({
          where: { id: req.merchantId },
          data: { accountNumber: req.requestedAccountNumber },
        })
      }
      return req
    })

    await writeAuditLog({
      request,
      userId: user.id,
      action: action === "approve" ? "MERCHANT_ACCOUNT_CHANGE_APPROVE" : "MERCHANT_ACCOUNT_CHANGE_REJECT",
      entityType: "MERCHANT",
      entityId: result.merchantId,
      oldValue: { accountNumber: result.previousAccountNumber },
      newValue: {
        requestedAccountNumber: result.requestedAccountNumber,
        ...(comments ? { comments } : {}),
      },
    })

    return NextResponse.json({ ok: true })
  } catch (e) {
    if (e instanceof DecisionError) return NextResponse.json({ error: e.message }, { status: e.status })
    console.error("Failed to decide account change request:", e)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
