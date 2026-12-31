import { createHmac, timingSafeEqual } from "crypto"

/** How far a delivery's timestamp may be from now, as YagoutPay recommends. */
const TOLERANCE_SECONDS = 300

/**
 * Checks X-YagoutPay-Signature ("t=<unix>,v1=<hex>"), an HMAC-SHA256 of
 * "{t}.{rawBody}". rawBody must be the bytes as received: re-serialising the
 * parsed JSON changes them and breaks the signature.
 */
export function verifyYagoutWebhook(
  rawBody: string,
  signatureHeader: string | null,
  secret: string,
  nowMs: number = Date.now(),
): boolean {
  if (!signatureHeader || !secret) return false

  let timestamp = ""
  const signatures: string[] = []
  for (const part of signatureHeader.split(",")) {
    const separator = part.indexOf("=")
    if (separator < 0) continue
    const name = part.slice(0, separator).trim()
    const value = part.slice(separator + 1).trim()
    if (name === "t") timestamp = value
    if (name === "v1") signatures.push(value)
  }

  if (!/^\d{1,12}$/.test(timestamp)) return false
  if (Math.abs(nowMs / 1000 - Number(timestamp)) > TOLERANCE_SECONDS) return false

  const expected = createHmac("sha256", secret).update(`${timestamp}.${rawBody}`, "utf8").digest()
  return signatures.some((signature) => {
    if (!/^[0-9a-f]{64}$/i.test(signature)) return false
    return timingSafeEqual(Buffer.from(signature, "hex"), expected)
  })
}
