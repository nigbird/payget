import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { requireAuthUser, userHasAnyPermission } from "@/lib/request-auth"
import { REWARD_VIEW_PERMISSIONS } from "@/lib/rewards/campaigns"

/** Merchant names for the campaign's "selected merchants" picker. */
export async function GET(request: Request) {
  const user = await requireAuthUser(request)
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  if (!userHasAnyPermission(user, REWARD_VIEW_PERMISSIONS)) {
    return NextResponse.json({ error: "Permission denied" }, { status: 403 })
  }

  const merchants = await prisma.merchant.findMany({
    where: { status: { in: ["APPROVED", "ACTIVE"] } },
    select: { id: true, name: true },
    orderBy: { name: "asc" },
  })
  return NextResponse.json({ merchants })
}
