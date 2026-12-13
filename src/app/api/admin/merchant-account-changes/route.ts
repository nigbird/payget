import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { requireAuthUser, userHasPermission } from "@/lib/request-auth"

/** Merchant settlement-account change requests, newest first. */
export async function GET(request: Request) {
  const user = await requireAuthUser(request)
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  if (!userHasPermission(user, "MERCHANT_APPROVE")) {
    return NextResponse.json({ error: "Permission denied" }, { status: 403 })
  }

  const requests = await prisma.merchantAccountChangeRequest.findMany({
    include: {
      merchant: { select: { id: true, name: true, accountNumber: true } },
      checker: { select: { name: true, email: true } },
    },
    orderBy: { createdAt: "desc" },
    take: 200,
  })

  return NextResponse.json({
    requests: requests.map((r) => ({
      id: r.id,
      merchantId: r.merchantId,
      merchantName: r.merchant.name,
      currentAccountNumber: r.merchant.accountNumber,
      previousAccountNumber: r.previousAccountNumber,
      requestedAccountNumber: r.requestedAccountNumber,
      reason: r.reason,
      status: r.status,
      requestedByName: r.requestedByName,
      checkerName: r.checker?.name || r.checker?.email || null,
      comments: r.comments,
      createdAt: r.createdAt.toISOString(),
      checkedAt: r.checkedAt?.toISOString() ?? null,
    })),
  })
}
