import { flattenError } from "zod"
import { ACCOUNT_CHANGE_HOLD_ERROR } from "@/lib/account-change-hold"
import { NextResponse } from "next/server"
import { createGatewayTransactionAndToken, PaymentInitiateSchema } from "@/app/api/payments/_shared"
import { requireAuthUser } from "@/lib/request-auth"
import { db } from "@/lib/db"
import {
  sendProviderPushPayment,
  ProviderPushPayloadSchema,
  isProviderPushSuccess,
} from "@/lib/provider-encryption"
import { decryptPayload } from "@/lib/jwe"
import { withMerchantSecret } from "@/lib/merchant-secret"
import { auditSecurityEvent, enforceReplayProtection, verifyHmacSignature, ReplayProtectionError, requireCsrf } from "@/lib/request-security"
import crypto from "crypto"
import { writeAuditLog } from "@/lib/audit-log"
import { maskAccount, maskPhone } from "@/lib/utils"

export async function POST(request: Request) {
  let actorUserId: string | null = null
  let merchantIdForLog: string | null = null
  try {
    const body = await request.json().catch(() => ({}))

    let authenticatedMerchantId: string | null = null
    let initiatedBy: { id: string; name?: string } | undefined
    let paymentInput: any = null

    const sessionUser = await requireAuthUser(request)
    if (sessionUser) {
      // Browser (cookie) session: same-origin requests only.
      const csrfError = requireCsrf(request)
      if (csrfError) return csrfError
      // Payments are created by the merchant's own users; back-office staff
      // (all role ADMIN) are not allowed to raise them for arbitrary merchants.
      if (sessionUser.role !== "MERCHANT" && sessionUser.role !== "SALES") {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 })
      }
      const parsed = PaymentInitiateSchema.safeParse(body)
      if (!parsed.success) {
        return NextResponse.json({ error: "Invalid payload", details: flattenError(parsed.error) }, { status: 400 })
      }

      const isAssignedMerchant =
        sessionUser.merchantId === parsed.data.merchantId ||
        sessionUser.assignedMerchantIds?.includes(parsed.data.merchantId)

      if (
        (sessionUser.role === 'MERCHANT' && sessionUser.merchantId !== parsed.data.merchantId) ||
        (sessionUser.role === 'SALES' && !isAssignedMerchant)
      ) {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
      }
      
      authenticatedMerchantId = parsed.data.merchantId
      paymentInput = parsed.data
      const salesTeamMemberId = (sessionUser as { teamMemberId?: string }).teamMemberId
      initiatedBy = {
        id:
          sessionUser.role === "SALES" && salesTeamMemberId
            ? salesTeamMemberId
            : sessionUser.id,
        name: sessionUser.name ?? undefined,
      }
      actorUserId = sessionUser.id
      merchantIdForLog = parsed.data.merchantId
    } else {
      const merchantIdHeader = request.headers.get("x-merchant-id")
      const signatureHeader = request.headers.get("x-signature")
      const timestampHeader = request.headers.get("x-timestamp")
      const nonceHeader = request.headers.get("x-nonce")
      const encryptedPayload = request.headers.get("x-encrypted-payload")

      if (merchantIdHeader && signatureHeader && timestampHeader && nonceHeader && encryptedPayload) {
        await enforceReplayProtection(merchantIdHeader, nonceHeader, timestampHeader)

        const merchant = await db.getMerchantByIdLean(merchantIdHeader, { includeSecret: true })
        if (!merchant) {
          return NextResponse.json({ error: "Merchant not found" }, { status: 404 })
        }
        const { authenticatedMerchantId: authId, paymentInput: input, initiatedBy: initBy, actorUserId: actorId, merchantIdForLog: logId, errorResponse } = await withMerchantSecret(merchant.jweSecret, async (merchantSecret) => {
          const path = new URL(request.url).pathname
          if (
            !verifyHmacSignature({
              method: request.method,
              path,
              timestamp: timestampHeader,
              nonce: nonceHeader,
              encryptedPayload,
              merchantSecret,
              signature: signatureHeader,
            })
          ) {
            await auditSecurityEvent({ action: "PAYMENT_API_SIGNATURE_INVALID", merchantId: merchant.id, detail: { path } })
            return { errorResponse: NextResponse.json({ error: "Invalid signature" }, { status: 401 }) }
          }

          const decrypted = await decryptPayload(encryptedPayload, merchantSecret)
          const parsed = PaymentInitiateSchema.safeParse(decrypted)
          if (!parsed.success) {
            return { errorResponse: NextResponse.json({ error: "Invalid encrypted payload", details: flattenError(parsed.error) }, { status: 400 }) }
          }
          if (merchantIdHeader !== parsed.data.merchantId) {
            return { errorResponse: NextResponse.json({ error: "Merchant ID mismatch" }, { status: 400 }) }
          }

          return {
            authenticatedMerchantId: merchant.id,
            paymentInput: parsed.data,
            initiatedBy: { id: `api_${merchant.id}`, name: `API (${merchant.name})` },
            actorUserId: `api_${merchant.id}`,
            merchantIdForLog: parsed.data.merchantId
          }
        })

        if (errorResponse) return errorResponse
        authenticatedMerchantId = authId!
        paymentInput = input!
        initiatedBy = initBy!
        actorUserId = actorId!
        merchantIdForLog = logId!
      } else {
        return NextResponse.json({
          error: "Missing required security headers. Required: x-merchant-id, x-signature, x-timestamp, x-nonce, x-encrypted-payload",
        }, { status: 401 })
      }
    }

    if (!authenticatedMerchantId) {
      return NextResponse.json({ error: 'Unauthorized: Session or valid signature required' }, { status: 401 })
    }

    const result = await createGatewayTransactionAndToken(paymentInput, {
      initiatedBy,
      allowLoyaltyReward: !!sessionUser,
    })

    if (!result.ok) {
      const status =
        result.error === "Merchant not found"
          ? 404
          : result.error === "Merchant account is not active" || result.error === ACCOUNT_CHANGE_HOLD_ERROR
            ? 403
            : result.error === "Transaction ID already exists"
              ? 409
              : 400

      return NextResponse.json({ error: result.error, limit: (result as any).limit }, { status })
    }

    if (paymentInput.method === "TELEBIRR") {
      console.log('Telebirr push requested (not yet available)')
      await db.updateTransactionStatus(result.tx.id, "pending")
      return NextResponse.json({ 
        message: "Telebirr integration is coming soon.",
        transactionReference: result.transactionReference,
        status: "pending"
      }, { status: 202 })
    }

    const providerPayload = ProviderPushPayloadSchema.parse({
      transactionRef: result.transactionReference,
      customerPhone: result.tx.userCredentials.phone,
      creditAccount: result.merchant.accountNumber,
      amount: result.tx.amount,
      company: "NTMerchant",
      description: paymentInput.serviceDescription || "Payment for services",
      merchantName: result.merchant.name,
    })
    
    console.log("Starting provider push request...", {
      transactionRef: providerPayload.transactionRef,
      amount: providerPayload.amount,
      customerPhone: maskPhone(providerPayload.customerPhone),
      creditAccount: maskAccount(providerPayload.creditAccount),
    })

    const providerResponse = await sendProviderPushPayment(providerPayload)
    console.log("Provider push response status:", providerResponse.statusCode)

    if (!isProviderPushSuccess(providerResponse)) {
      console.error('All provider flows failed:', providerResponse)
      await db.updateTransactionStatus(result.tx.id, "failed")

      await writeAuditLog({
        request,
        userId: actorUserId,
        action: "PAYMENT_PUSH",
        entityType: "TRANSACTION",
        entityId: result.tx.id,
        newValue: {
          result: "failed",
          reason: "PROVIDER_REJECTED",
          statusCode: providerResponse.statusCode,
          merchantId: result.merchant.id,
          merchantName: result.merchant.name,
          transactionId: result.tx.id,
          transactionReference: result.transactionReference,
          amount: result.tx.amount,
        },
      })

      return NextResponse.json({ 
        error: providerResponse.message || "Provider rejected the request",
      }, { status: 400 })
    }

    if (providerResponse.sharedSecret) {
      await db.updateTransaction(result.tx.id, {
        userCredentials: {
          ...result.tx.userCredentials,
          providerSharedSecret: providerResponse.sharedSecret
        }
      })
    }
    await db.updateTransactionStatus(result.tx.id, "awaiting_pin")

    await writeAuditLog({
      request,
      userId: actorUserId,
      action: "PAYMENT_PUSH",
      entityType: "TRANSACTION",
      entityId: result.tx.id,
      newValue: {
        result: "success",
        status: "awaiting_pin",
        merchantId: result.merchant.id,
        merchantName: result.merchant.name,
        transactionId: result.tx.id,
        transactionReference: result.transactionReference,
        amount: result.tx.amount,
        loyalty: result.tx.userCredentials.loyalty,
        itemsReceived: paymentInput.items ?? null,
        itemsPersisted: result.itemsPersisted,
      },
    })

    return NextResponse.json({
      transactionId: result.tx.id,
      transactionReference: result.transactionReference,
      status: "awaiting_pin",
      amount: result.tx.amount,
      ussdInitiatedTo: result.tx.userCredentials.phone,
      message: providerResponse.details || "Push payment request initiated successfully.",
    })
  } catch (error) {
    // Only replay-protection rejections are echoed; any other error text could
    // expose internals (e.g. a database error that mentions a "timestamp" column).
    if (error instanceof ReplayProtectionError) {
      return NextResponse.json({ error: error.message }, { status: 401 })
    }
    console.error('Push payment error:', error)

    await writeAuditLog({
      request,
      userId: actorUserId,
      action: "PAYMENT_PUSH",
      entityType: "TRANSACTION",
      entityId: null,
      newValue: {
        result: "failed",
        reason: "INTERNAL_ERROR",
        merchantId: merchantIdForLog,
      },
    })

    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
