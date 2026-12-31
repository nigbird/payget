import crypto from "crypto"
import {
  DEFAULT_MPGS_API_VERSION,
  DEFAULT_MPGS_BASE_URL,
  DEFAULT_MPGS_CURRENCY,
  retrieveMpgsOrder,
  type MpgsConfig,
} from "@/lib/mpgs-client"
import { withMerchantSecret } from "@/lib/merchant-secret"
import { requestYagoutToken, yagoutModeOf, YagoutApiError, type YagoutCredentials } from "@/lib/yagout-api"

/**
 * Checks a gateway configuration against the gateway itself, so an admin learns
 * a credential is wrong on the configuration screen rather than from the first
 * customer whose payment fails.
 */

export type CheckStatus = "pass" | "warn" | "fail"

export type ConfigCheck = {
  label: string
  status: CheckStatus
  detail: string
}

export type ConfigCheckReport = {
  status: CheckStatus
  /** Whose credentials were checked: this merchant's own, or the platform fallback. */
  source: "merchant" | "platform" | "form"
  checks: ConfigCheck[]
}

const REMOTE_TIMEOUT_MS = 10_000

export function summarise(checks: ConfigCheck[]): CheckStatus {
  if (checks.some((c) => c.status === "fail")) return "fail"
  if (checks.some((c) => c.status === "warn")) return "warn"
  return "pass"
}

function parseHttpsUrl(raw: string): URL | null {
  try {
    const url = new URL(raw)
    return url.protocol === "https:" ? url : null
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------
// MPGS
// ---------------------------------------------------------------------------

export async function checkMpgsConfig(config: MpgsConfig): Promise<ConfigCheck[]> {
  const checks: ConfigCheck[] = []

  const baseUrl = parseHttpsUrl(config.baseUrl)
  checks.push(
    baseUrl
      ? { label: "Gateway URL", status: "pass", detail: config.baseUrl }
      : { label: "Gateway URL", status: "fail", detail: `"${config.baseUrl}" is not a valid https URL.` },
  )

  checks.push(
    /^[A-Z]{3}$/.test(config.currency)
      ? { label: "Settlement currency", status: "pass", detail: config.currency }
      : {
          label: "Settlement currency",
          status: "fail",
          detail: `"${config.currency}" is not a 3-letter ISO 4217 code.`,
        },
  )

  if (!baseUrl) return checks

  // No MPGS operation authenticates without side effects, but looking up an order
  // that cannot exist comes close: the gateway checks the credentials first, so
  // "order not found" proves they were accepted and 401 proves they were not.
  const probeOrderId = `payget-verify-${crypto.randomBytes(6).toString("hex")}`
  const result = await retrieveMpgsOrder(config, probeOrderId)

  if (result.ok) {
    checks.push({
      label: "Credentials",
      status: "pass",
      detail: `Gateway accepted merchant ${config.merchantId}.`,
    })
  } else if (result.status === 401 || result.status === 403) {
    checks.push({
      label: "Credentials",
      status: "fail",
      detail: `Gateway rejected merchant ${config.merchantId}: wrong merchant id or password (HTTP ${result.status}).`,
    })
  } else if (result.status === 502) {
    checks.push({
      label: "Credentials",
      status: "fail",
      detail: `Could not get a valid response from ${config.baseUrl}: ${result.error}`,
    })
  } else {
    checks.push({
      label: "Credentials",
      status: "fail",
      detail: `Gateway returned HTTP ${result.status}: ${result.error}`,
    })
  }

  return checks
}

// ---------------------------------------------------------------------------
// YagoutPay
// ---------------------------------------------------------------------------

/** Checks the keys by requesting an access token, which moves no money and opens no session. */
export async function checkYagoutConfig(
  config: YagoutCredentials & { webhookSecret: string | null },
  appBaseUrl: string,
): Promise<ConfigCheck[]> {
  const checks: ConfigCheck[] = []

  const mode = yagoutModeOf(config)
  if (!mode) {
    checks.push({
      label: "Keys",
      status: "fail",
      detail: "Enter a yp_pk_… publishable key and a yp_sk_… secret key, both live or both test.",
    })
    return checks
  }
  checks.push({
    label: "Environment",
    status: mode === "live" ? "pass" : "warn",
    detail: mode === "live"
      ? "Live keys"
      : "Test keys: every payment succeeds and no money moves. Do not use them for a real business.",
  })

  try {
    await requestYagoutToken(config)
    checks.push({ label: "Credentials", status: "pass", detail: "YagoutPay accepted these keys." })
  } catch (error) {
    // Only an outright refusal is the keys' fault; an outage says nothing about them.
    const httpStatus = error instanceof YagoutApiError ? error.httpStatus : 0
    const refused = httpStatus === 400 || httpStatus === 401 || httpStatus === 403
    const detail = error instanceof Error ? error.message : "unknown error"
    checks.push({
      label: "Credentials",
      status: refused ? "fail" : "warn",
      detail: refused ? `YagoutPay refused these keys: ${detail}` : `Could not confirm the keys: ${detail}`,
    })
  }

  checks.push(
    !config.webhookSecret
      ? {
          label: "Webhook secret",
          status: "warn",
          detail: "Not set. Payments are only confirmed when the customer returns or the dashboard checks.",
        }
      : config.webhookSecret.startsWith("whsec_")
        ? { label: "Webhook secret", status: "pass", detail: "Set. Use Send test in the YagoutPay portal to confirm it." }
        : { label: "Webhook secret", status: "fail", detail: "A YagoutPay webhook secret starts with whsec_." },
  )

  checks.push(
    parseHttpsUrl(appBaseUrl)
      ? { label: "Return address", status: "pass", detail: appBaseUrl }
      : { label: "Return address", status: "fail", detail: `YagoutPay needs https, but this app runs at ${appBaseUrl}.` },
  )

  return checks
}

// ---------------------------------------------------------------------------
// Building a config from the admin form, shared by Test and Save
// ---------------------------------------------------------------------------

/** A blank secret on the form means "keep the stored one". */
function formSecret(entered: string | undefined, stored: string | null | undefined): string {
  if (entered) return entered
  return stored ? withMerchantSecret(stored, (plaintext) => plaintext) : ""
}

export function mpgsConfigFromForm(
  form: { mpgsMerchantId: string; mpgsPassword?: string; mpgsBaseUrl?: string; mpgsCurrency?: string },
  storedPassword: string | null | undefined,
): MpgsConfig | null {
  const password = formSecret(form.mpgsPassword, storedPassword)
  if (!password) return null
  return {
    baseUrl: (form.mpgsBaseUrl || process.env.MPGS_BASE_URL?.trim() || DEFAULT_MPGS_BASE_URL).replace(/\/$/, ""),
    apiVersion: process.env.MPGS_API_VERSION?.trim() || DEFAULT_MPGS_API_VERSION,
    merchantId: form.mpgsMerchantId,
    password,
    currency: (form.mpgsCurrency || process.env.MPGS_CURRENCY?.trim() || DEFAULT_MPGS_CURRENCY).toUpperCase(),
  }
}

export function yagoutConfigFromForm(
  form: { yagoutPublishableKey: string; yagoutSecretKey?: string; yagoutWebhookSecret?: string },
  stored: { yagoutSecretKey?: string | null; yagoutWebhookSecret?: string | null },
): (YagoutCredentials & { webhookSecret: string | null }) | null {
  const secretKey = formSecret(form.yagoutSecretKey, stored.yagoutSecretKey)
  if (!secretKey) return null
  return {
    publishableKey: form.yagoutPublishableKey,
    secretKey,
    webhookSecret: formSecret(form.yagoutWebhookSecret, stored.yagoutWebhookSecret) || null,
  }
}

export function appBaseUrlFor(request: Request): string {
  return (process.env.NEXT_PUBLIC_BASE_URL || new URL(request.url).origin).replace(/\/$/, "")
}
