import { NextResponse } from "next/server"
import { z } from "zod"
import { prisma } from "@/lib/prisma"
import { requireAuthUser, canAccessMerchant, isMerchantAccountAdmin } from "@/lib/request-auth"
import { requireCsrf } from "@/lib/request-security"
import { writeAuditLog } from "@/lib/audit-log"
import {
  NEW_BADGE_MINUTES_MAX,
  NEW_BADGE_MINUTES_MIN,
  orderSettingsFromMerchant,
} from "@/lib/order-settings"

const ORDER_SETTINGS_SELECT = {
  orderQrTableEnabled: true,
  orderPrintEnabled: true,
  orderNewBadgeEnabled: true,
  orderNewBadgeMinutes: true,
} as const

const PatchSchema = z
  .object({
    qrTableEnabled: z.boolean(),
    printEnabled: z.boolean(),
    newBadgeEnabled: z.boolean(),
    newBadgeMinutes: z.number().int().min(NEW_BADGE_MINUTES_MIN).max(NEW_BADGE_MINUTES_MAX),
  })
  .partial()
  .strict()

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id: merchantId } = await params
  const user = await requireAuthUser(request)
  if (!user || !canAccessMerchant(user, merchantId)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const merchant = await prisma.merchant.findUnique({ where: { id: merchantId }, select: ORDER_SETTINGS_SELECT })
  if (!merchant) {
    return NextResponse.json({ error: "Merchant not found" }, { status: 404 })
  }
  return NextResponse.json(orderSettingsFromMerchant(merchant))
}

/** Account admins only: these change what customers see at checkout. */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const csrf = requireCsrf(request)
  if (csrf) return csrf

  const { id: merchantId } = await params
  const user = await requireAuthUser(request)
  if (!user || !canAccessMerchant(user, merchantId)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  if (!(await isMerchantAccountAdmin(user, merchantId))) {
    return NextResponse.json({ error: "Only an account admin can change order settings" }, { status: 403 })
  }

  const parsed = PatchSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid order settings" }, { status: 400 })
  }

  const before = await prisma.merchant.findUnique({ where: { id: merchantId }, select: ORDER_SETTINGS_SELECT })
  if (!before) {
    return NextResponse.json({ error: "Merchant not found" }, { status: 404 })
  }

  const s = parsed.data
  const updated = await prisma.merchant.update({
    where: { id: merchantId },
    data: {
      ...(s.qrTableEnabled !== undefined ? { orderQrTableEnabled: s.qrTableEnabled } : {}),
      ...(s.printEnabled !== undefined ? { orderPrintEnabled: s.printEnabled } : {}),
      ...(s.newBadgeEnabled !== undefined ? { orderNewBadgeEnabled: s.newBadgeEnabled } : {}),
      ...(s.newBadgeMinutes !== undefined ? { orderNewBadgeMinutes: s.newBadgeMinutes } : {}),
    },
    select: ORDER_SETTINGS_SELECT,
  })

  await writeAuditLog({
    request,
    userId: user.id.startsWith("sales-") ? null : user.id,
    action: "MERCHANT_ORDER_SETTINGS_UPDATE",
    entityType: "MERCHANT",
    entityId: merchantId,
    oldValue: orderSettingsFromMerchant(before),
    newValue: orderSettingsFromMerchant(updated),
  })

  return NextResponse.json(orderSettingsFromMerchant(updated))
}
