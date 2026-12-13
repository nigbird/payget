import { NextResponse } from "next/server"
import { db } from "@/lib/db"
import { requireAuthUser, canAccessMerchant } from "@/lib/request-auth"
import { requireCsrf } from "@/lib/request-security"
import { writeAuditLog } from "@/lib/audit-log"

/**
 * Marks an order served from the dashboard's New orders panel. Stored on the
 * order (OrderPrintInfo), so it disappears from the panel on every device.
 * Only the merchant's own users (and staff assigned to the merchant) may do it.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const csrfError = requireCsrf(request)
    if (csrfError) return csrfError

    const user = await requireAuthUser(request)
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const { id } = await params
    const tx = await db.getTransactionById(id)
    if (!tx || !canAccessMerchant(user, tx.merchantId)) {
      return NextResponse.json({ error: "Order not found" }, { status: 404 })
    }
    if (tx.status !== "success") {
      return NextResponse.json({ error: "Only paid orders can be marked served" }, { status: 400 })
    }

    const printInfo = await db.markOrderServed(tx.id, user.name?.slice(0, 100) ?? null)

    await writeAuditLog({
      request,
      userId: user.id.startsWith("sales-") ? null : user.id,
      action: "ORDER_SERVED",
      entityType: "TRANSACTION",
      entityId: tx.id,
      newValue: { servedAt: printInfo.servedAt, servedByName: printInfo.servedByName },
    })

    return NextResponse.json(printInfo)
  } catch (error) {
    console.error("Failed to mark order served:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
