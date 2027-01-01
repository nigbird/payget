import { createHash } from "crypto"

/**
 * Client for the YagoutPay merchant API (https://portal.yagoutpay.com/docs).
 *
 * Kept free of database and app imports so scripts/yagout-selftest.mjs can run
 * it directly.
 */

/** Smallest amount YagoutPay accepts for a checkout session. */
export const YAGOUT_MIN_AMOUNT = 1

const LIVE_BASE_URL = "https://portal.yagoutpay.com/api/v1"
const SANDBOX_BASE_URL = "https://portal.yagoutpay.com/api/sandbox/v1"

const REQUEST_TIMEOUT_MS = 15_000
/** Renew a token this long before it expires, so one never lapses mid-request. */
const TOKEN_RENEWAL_MARGIN_MS = 60_000

export type YagoutMode = "live" | "sandbox"

export type YagoutCredentials = {
  publishableKey: string
  secretKey: string
}

/**
 * Keys name their own environment, and YagoutPay rejects a key on the wrong
 * one, so the base URL follows from the keys instead of being configured
 * separately. Null when the pair is malformed or mixes the two environments.
 */
export function yagoutModeOf(credentials: YagoutCredentials): YagoutMode | null {
  const publishable = /^yp_pk_(live|test)_\S+$/.exec(credentials.publishableKey)
  const secret = /^yp_sk_(live|test)_\S+$/.exec(credentials.secretKey)
  if (!publishable || !secret || publishable[1] !== secret[1]) return null
  return publishable[1] === "live" ? "live" : "sandbox"
}

export class YagoutApiError extends Error {
  /** HTTP status, or 0 when no usable response arrived. */
  readonly httpStatus: number
  /** YagoutPay's error code, e.g. "customer_phone_required". */
  readonly code: string

  constructor(httpStatus: number, code: string, message: string) {
    super(message)
    this.name = "YagoutApiError"
    this.httpStatus = httpStatus
    this.code = code
  }
}

export type YagoutSession = {
  sessionId: string
  requestId: string
  amount: number | null
  currency: string
  /** open | pending | completed | failed | expired | cancelled */
  status: string
  checkoutUrl: string | null
  paymentMethod: string | null
}

/** One request to YagoutPay and its answer, unmasked: observers must strip secrets. */
export type YagoutCall = {
  step: "auth" | "checkout" | "lookup"
  method: "GET" | "POST"
  endpoint: string
  /** 0 when no response arrived. */
  httpStatus: number
  request: unknown
  response: unknown
  error?: { code: string; message: string }
}

/** Told about each call as it finishes. Must not throw. */
export type YagoutObserver = (call: YagoutCall) => void

type CallInput = Pick<YagoutCall, "step" | "method" | "endpoint"> & {
  /** Sent as JSON on a POST; on a GET it only describes the lookup to observers. */
  payload: Record<string, unknown>
  headers?: Record<string, string>
}

function baseUrlFor(credentials: YagoutCredentials): string {
  const mode = yagoutModeOf(credentials)
  if (!mode) {
    throw new YagoutApiError(0, "invalid_keys", "YagoutPay keys are malformed or mix test and live")
  }
  return mode === "live" ? LIVE_BASE_URL : SANDBOX_BASE_URL
}

async function call(
  credentials: YagoutCredentials,
  input: CallInput,
  observe?: YagoutObserver,
): Promise<Record<string, any>> {
  const { step, method, endpoint, payload } = input
  const url = `${baseUrlFor(credentials)}${endpoint}`
  const report = (httpStatus: number, response: unknown, error?: YagoutApiError) =>
    observe?.({
      step,
      method,
      endpoint,
      httpStatus,
      request: payload,
      response,
      ...(error ? { error: { code: error.code, message: error.message } } : {}),
    })

  let response: Response
  let text: string
  try {
    response = await fetch(url, {
      method,
      headers: { ...input.headers, ...(method === "POST" ? { "Content-Type": "application/json" } : {}) },
      ...(method === "POST" ? { body: JSON.stringify(payload) } : {}),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    text = await response.text()
  } catch (error) {
    const detail = error instanceof Error ? error.message : "network error"
    const failure = new YagoutApiError(0, "network_error", `Could not reach YagoutPay: ${detail}`)
    report(0, null, failure)
    throw failure
  }

  let body: any = null
  try {
    body = JSON.parse(text)
  } catch {
    // Handled below: an unreadable body is an error whatever the status says.
  }

  if (!response.ok || !body || typeof body !== "object" || body.success === false) {
    const code = typeof body?.error === "string" ? body.error : "unexpected_response"
    const message =
      typeof body?.message === "string" ? body.message : `YagoutPay returned HTTP ${response.status} (${code})`
    const failure = new YagoutApiError(response.status, code, message)
    report(response.status, body ?? { unreadableBody: text.slice(0, 2000) }, failure)
    throw failure
  }
  report(response.status, body)
  return body
}

/** Exchanges the key pair for an access token. Never cached; see accessToken. */
export async function requestYagoutToken(
  credentials: YagoutCredentials,
  observe?: YagoutObserver,
): Promise<{ token: string; expiresInSeconds: number }> {
  const body = await call(
    credentials,
    {
      step: "auth",
      method: "POST",
      endpoint: "/auth/token",
      payload: { client_id: credentials.publishableKey, client_secret: credentials.secretKey },
    },
    observe,
  )
  if (typeof body.access_token !== "string" || !body.access_token) {
    throw new YagoutApiError(200, "unexpected_response", "YagoutPay returned no access token")
  }
  const expiresIn = Number(body.expires_in)
  return {
    token: body.access_token,
    expiresInSeconds: Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : 3600,
  }
}

type CachedToken = { token: Promise<string>; renewAt: number }
const tokenCache = new Map<string, CachedToken>()

/** Keyed on both halves, so a rotated secret never reuses the old one's token. */
function cacheKey(credentials: YagoutCredentials): string {
  return createHash("sha256")
    .update(`${credentials.publishableKey}\n${credentials.secretKey}`)
    .digest("hex")
}

/** YagoutPay rate-limits token requests, so one token is shared until it nears expiry. */
function accessToken(credentials: YagoutCredentials, observe?: YagoutObserver): Promise<string> {
  const key = cacheKey(credentials)
  const cached = tokenCache.get(key)
  if (cached && Date.now() < cached.renewAt) return cached.token

  const entry: CachedToken = {
    renewAt: Date.now() + REQUEST_TIMEOUT_MS,
    token: requestYagoutToken(credentials, observe).then(
      ({ token, expiresInSeconds }) => {
        entry.renewAt = Date.now() + expiresInSeconds * 1000 - TOKEN_RENEWAL_MARGIN_MS
        return token
      },
      (error) => {
        if (tokenCache.get(key) === entry) tokenCache.delete(key)
        throw error
      },
    ),
  }
  tokenCache.set(key, entry)
  return entry.token
}

async function authorized(
  credentials: YagoutCredentials,
  input: Omit<CallInput, "headers">,
  observe?: YagoutObserver,
): Promise<Record<string, any>> {
  const send = async () =>
    call(
      credentials,
      { ...input, headers: { Authorization: `Bearer ${await accessToken(credentials, observe)}` } },
      observe,
    )

  try {
    return await send()
  } catch (error) {
    // A cached token can be revoked early; one fresh token settles which it is.
    if (!(error instanceof YagoutApiError) || error.httpStatus !== 401) throw error
    tokenCache.delete(cacheKey(credentials))
    return send()
  }
}

function toSession(body: Record<string, any>): YagoutSession {
  const data = body.data
  if (!data || typeof data.sessionId !== "string" || typeof data.requestId !== "string" || typeof data.status !== "string") {
    throw new YagoutApiError(200, "unexpected_response", "YagoutPay returned an unreadable checkout session")
  }
  const amount = data.amount === null || data.amount === undefined || data.amount === "" ? NaN : Number(data.amount)
  return {
    sessionId: data.sessionId,
    requestId: data.requestId,
    amount: Number.isFinite(amount) ? amount : null,
    currency: typeof data.currency === "string" ? data.currency.trim().toUpperCase() : "",
    status: data.status.trim().toLowerCase(),
    checkoutUrl: typeof data.checkoutUrl === "string" ? data.checkoutUrl : null,
    paymentMethod: typeof data.paymentMethod === "string" ? data.paymentMethod : null,
  }
}

/** Local form YagoutPay documents (0912345678), or null if it is not an Ethiopian mobile. */
export function normalizeYagoutPhone(phone: string | null | undefined): string | null {
  const match = /^(?:\+?251|0)?([79]\d{8})$/.exec((phone ?? "").replace(/[\s-]/g, ""))
  return match ? `0${match[1]}` : null
}

export async function createYagoutSession(
  credentials: YagoutCredentials,
  input: {
    requestId: string
    amount: number
    description?: string
    customerPhone?: string | null
    successUrl: string
    failUrl: string
    cancelUrl: string
  },
  observe?: YagoutObserver,
): Promise<YagoutSession> {
  const phone = normalizeYagoutPhone(input.customerPhone)
  const body = await authorized(
    credentials,
    {
      step: "checkout",
      method: "POST",
      endpoint: "/checkout/sessions",
      payload: {
        requestId: input.requestId,
        amount: Number(input.amount.toFixed(2)),
        ...(input.description?.trim() ? { description: input.description.trim().slice(0, 500) } : {}),
        ...(phone ? { customerPhone: phone } : {}),
        successUrl: input.successUrl,
        failUrl: input.failUrl,
        cancelUrl: input.cancelUrl,
      },
    },
    observe,
  )
  return toSession(body)
}

/** The session's current state, or null when YagoutPay has none for this requestId. */
export async function getYagoutSession(
  credentials: YagoutCredentials,
  requestId: string,
  observe?: YagoutObserver,
): Promise<YagoutSession | null> {
  try {
    const body = await authorized(
      credentials,
      {
        step: "lookup",
        method: "GET",
        endpoint: `/checkout/sessions/by-request/${encodeURIComponent(requestId)}`,
        payload: { requestId },
      },
      observe,
    )
    return toSession(body)
  } catch (error) {
    if (error instanceof YagoutApiError && error.httpStatus === 404) return null
    throw error
  }
}

/** Only a YagoutPay https page may receive the customer. */
export function isYagoutCheckoutUrl(value: string | null | undefined): value is string {
  if (!value) return false
  try {
    const url = new URL(value)
    return url.protocol === "https:" && /(^|\.)yagoutpay\.com$/i.test(url.hostname)
  } catch {
    return false
  }
}
