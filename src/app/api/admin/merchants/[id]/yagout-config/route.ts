import { NextResponse } from "next/server"
import { getClientIp } from "@/lib/client-ip"
import { z } from "zod"
import { db } from "@/lib/db"
import { requireAuthUser, userHasPermission } from "@/lib/request-auth"
import { encryptMerchantSecretAtRest } from "@/lib/merchant-secret"
import { auditSecurityEvent, requireCsrf } from "@/lib/request-security"
import { yagoutWebhookUrl } from "@/lib/yagout-client"
import {
  appBaseUrlFor,
  checkYagoutConfig,
  summarise,
  yagoutConfigFromForm,
  type ConfigCheckReport,
} from "@/lib/gateway-config-check"

/**
 * Per-merchant YagoutPay credentials. A merchant with its own keys here has
 * payments settled to its own Yagout account; merchants without them fall back to
 * the platform-wide YAGOUTPAY_* env credentials. See resolveYagoutConfigForMerchant.
 *
 * The secret key and webhook secret are write-only: they go in encrypted and are
 * never returned, the same contract as mpgsPassword and jweSecret.
 */

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await requireAuthUser(request)
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  if (!userHasPermission(user, "MERCHANT_APPROVE")) {
    return NextResponse.json({ error: "Permission denied: MERCHANT_APPROVE required" }, { status: 403 })
  }

  const { id } = await params
  const stored = await db.getMerchantYagoutCredentials(id)
  if (!stored) return NextResponse.json({ error: "Merchant not found" }, { status: 404 })

  return NextResponse.json({
    configured: Boolean(stored.yagoutPublishableKey && stored.yagoutSecretKey),
    yagoutPublishableKey: stored.yagoutPublishableKey,
    webhookConfigured: Boolean(stored.yagoutWebhookSecret),
    webhookUrl: yagoutWebhookUrl(appBaseUrlFor(request), id),
  })
}

const YagoutConfigSchema = z.object({
  yagoutPublishableKey: z.string().trim().min(1).max(200),
  // Optional on update: omit to keep the currently stored value unchanged.
  yagoutSecretKey: z.string().trim().min(1).max(200).optional(),
  yagoutWebhookSecret: z.string().trim().min(1).max(200).optional(),
})

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const csrfError = await requireCsrf(request)
  if (csrfError) return csrfError

  const user = await requireAuthUser(request)
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  if (!userHasPermission(user, "MERCHANT_APPROVE")) {
    return NextResponse.json({ error: "Permission denied: MERCHANT_APPROVE required" }, { status: 403 })
  }

  const { id } = await params
  const merchant = await db.getMerchantById(id, { includeSecret: true })
  if (!merchant) return NextResponse.json({ error: "Merchant not found" }, { status: 404 })

  const body = await request.json().catch(() => ({}))
  const parsed = YagoutConfigSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid payload", details: z.flattenError(parsed.error) }, { status: 400 })
  }

  if (!parsed.data.yagoutSecretKey && !merchant.yagoutSecretKey) {
    return NextResponse.json(
      { error: "The secret key is required the first time this merchant's gateway is configured." },
      { status: 400 },
    )
  }

  // Never store credentials Yagout rejects: a bad key saved here
  // would only surface as a failed payment for this merchant's next customer.
  const candidate = yagoutConfigFromForm(parsed.data, merchant)
  let report: ConfigCheckReport | undefined
  if (candidate) {
    const checks = await checkYagoutConfig(candidate, appBaseUrlFor(request))
    report = { status: summarise(checks), source: "form", checks }
    if (report.status === "fail") {
      return NextResponse.json(
        {
          error: "Not saved: these settings would not work.",
          report,
        },
        { status: 422 },
      )
    }
  }

  await db.updateMerchant(id, {
    yagoutPublishableKey: parsed.data.yagoutPublishableKey,
    ...(parsed.data.yagoutSecretKey
      ? { yagoutSecretKey: encryptMerchantSecretAtRest(parsed.data.yagoutSecretKey).ciphertext }
      : {}),
    ...(parsed.data.yagoutWebhookSecret
      ? { yagoutWebhookSecret: encryptMerchantSecretAtRest(parsed.data.yagoutWebhookSecret).ciphertext }
      : {}),
  })

  await auditSecurityEvent({
    action: "MERCHANT_YAGOUT_CONFIG_UPDATED",
    merchantId: id,
    userId: user.id,
    ipAddress: getClientIp(request),
    userAgent: request.headers.get("user-agent"),
    detail: {
      yagoutPublishableKey: parsed.data.yagoutPublishableKey,
      keyRotated: Boolean(parsed.data.yagoutSecretKey),
      webhookSecretRotated: Boolean(parsed.data.yagoutWebhookSecret),
    },
  })

  return NextResponse.json({ configured: true, yagoutPublishableKey: parsed.data.yagoutPublishableKey, report })
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const csrfError = await requireCsrf(request)
  if (csrfError) return csrfError

  const user = await requireAuthUser(request)
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  if (!userHasPermission(user, "MERCHANT_APPROVE")) {
    return NextResponse.json({ error: "Permission denied: MERCHANT_APPROVE required" }, { status: 403 })
  }

  const { id } = await params
  const merchant = await db.getMerchantById(id)
  if (!merchant) return NextResponse.json({ error: "Merchant not found" }, { status: 404 })

  // Clears this merchant's own Yagout account; payments fall back to the platform-wide one.
  await db.updateMerchant(id, {
    yagoutPublishableKey: null,
    yagoutSecretKey: null,
    yagoutWebhookSecret: null,
  })

  await auditSecurityEvent({
    action: "MERCHANT_YAGOUT_CONFIG_CLEARED",
    merchantId: id,
    userId: user.id,
    ipAddress: getClientIp(request),
    userAgent: request.headers.get("user-agent"),
  })

  return NextResponse.json({ configured: false })
}
