import { safeJsonParse } from "@/lib/json-utils"
import { maskAccount } from "@/lib/utils"
import { isMoneyMovedFailure } from "@/lib/provider-outcome"
import { TRANSFER_TIMEOUT_MS } from "@/lib/transfer-outcome"
import type { CashbackTransferProvider, CashbackTransferRequest, CashbackTransferResult } from "./transfer-provider"

export type MerchantRefundResponse = {
  status?: string
  transactionId?: string
  message?: string
  debitAmount?: string
  debitAccount?: string
  creditAccount?: string
  debitAcctNumber?: string
  creditAcctNumber?: string
  status_code?: number
  statusCode?: number
}

export type MerchantRefundProviderConfig = {
  baseUrl: string
  username: string
  password: string
}

function normalizeAccount(value: string | null | undefined): string | null {
  if (!value?.trim()) return null
  const digits = value.replace(/\D/g, "")
  return digits || null
}

/** Network errors raised before the request reached the bank, so nothing was sent. */
const NOT_SENT_CODES = new Set([
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
])

function wasNeverSent(error: unknown): boolean {
  const cause = (error as { cause?: { code?: string; errors?: { code?: string }[] } } | null)?.cause
  if (!cause) return false
  // A host with several addresses reports one error per address tried.
  if (cause.errors?.length) return cause.errors.every((e) => NOT_SENT_CODES.has(e.code ?? ""))
  return NOT_SENT_CODES.has(cause.code ?? "")
}

const REFUSED_STATUSES = new Set(["failed", "failure", "fail", "error", "declined", "rejected"])

/**
 * True only when the reply clearly says the transfer was refused. Server errors
 * and anything unrecognised don't count: the bank may have posted the transfer.
 */
function isClearRefusal(httpStatus: number, status: string, message: string | undefined): boolean {
  if (httpStatus >= 500 || httpStatus === 408 || httpStatus === 409) return false
  if (isMoneyMovedFailure(message)) return false
  return httpStatus >= 400 ? status !== "success" : REFUSED_STATUSES.has(status)
}

function resolveConfig(): MerchantRefundProviderConfig | null {
  const baseUrl = process.env.MERCHANT_REFUND_BASE_URL?.trim() || process.env.PROVIDER_BASE_URL?.trim()
  const username = process.env.MERCHANT_REFUND_USERNAME?.trim() || process.env.PROVIDER_USERNAME?.trim()
  const password = process.env.MERCHANT_REFUND_PASSWORD?.trim() || process.env.PROVIDER_PASSWORD?.trim()

  if (!baseUrl || !username || !password) return null
  return { baseUrl: baseUrl.replace(/\/$/, ""), username, password }
}

/**
 * Calls POST /api/v1/merchant/refund to debit the merchant subsidiary account
 * and credit the customer account resolved from the original push payment.
 */
export class MerchantRefundTransferProvider implements CashbackTransferProvider {
  constructor(private readonly config: MerchantRefundProviderConfig) {}

  async executeTransfer(request: CashbackTransferRequest): Promise<CashbackTransferResult> {
    const debitAccount = request.subsidiaryAccountNumber?.trim() || null
    if (!debitAccount) {
      return {
        success: false,
        error: "Subsidiary funding account is required for cashback refund.",
      }
    }

    const creditAccount = normalizeAccount(request.customerAccount)
    if (!creditAccount) {
      return {
        success: false,
        error: "Customer account is required for cashback refund.",
      }
    }

    if (!Number.isFinite(request.cashbackAmount) || request.cashbackAmount <= 0) {
      return {
        success: false,
        error: "Cashback amount must be greater than zero.",
      }
    }

    const auth = Buffer.from(`${this.config.username}:${this.config.password}`).toString("base64")
    const url = `${this.config.baseUrl}/api/v1/merchant/refund`
    const body = {
      debitAcctNumber: debitAccount,
      creditAcctNumber: creditAccount,
      amount: request.cashbackAmount,
    }

    console.log("[MerchantRefundProvider] Request:", {
      url,
      debitAcctNumber: maskAccount(body.debitAcctNumber),
      creditAcctNumber: maskAccount(body.creditAcctNumber),
      amount: body.amount,
    })

    try {
      const response = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Basic ${auth}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(TRANSFER_TIMEOUT_MS),
      })

      const text = await response.text()
      console.log("[MerchantRefundProvider] Response:", { status: response.status, body: text })
      let data: MerchantRefundResponse
      try {
        data = safeJsonParse(text)
      } catch {
        return {
          success: false,
          unconfirmed: true,
          error: `The bank's reply could not be read (HTTP ${response.status}).`,
        }
      }

      const status = String(data.status ?? "").toLowerCase()
      const providerStatusCode = data.status_code ?? data.statusCode

      if (response.ok && status === "success") {
        const transferRef = data.transactionId?.trim()
        return {
          success: true,
          debitRef: transferRef ?? data.debitAcctNumber ?? data.debitAccount ?? undefined,
          creditRef: transferRef ?? data.creditAcctNumber ?? data.creditAccount ?? undefined,
        }
      }

      const message =
        data.message?.trim() ||
        (providerStatusCode != null
          ? `The bank returned status code ${providerStatusCode}.`
          : `The bank gave no reason (HTTP ${response.status}).`)

      return {
        success: false,
        unconfirmed: !isClearRefusal(response.status, status, data.message),
        error: message,
      }
    } catch (error: unknown) {
      if (wasNeverSent(error)) {
        return { success: false, error: "Could not connect to the bank. The transfer was not sent." }
      }
      console.error("[MerchantRefundProvider] No usable reply:", error)
      return { success: false, unconfirmed: true, error: "The bank did not reply." }
    }
  }
}

export function createMerchantRefundTransferProvider(): CashbackTransferProvider | null {
  const config = resolveConfig()
  if (!config) return null
  return new MerchantRefundTransferProvider(config)
}
