/**
 * Per-merchant order settings (merchant portal → Configuration → Orders).
 * Shared by the settings API, the QR checkout and the dashboard so they agree
 * on defaults and limits.
 */

export type OrderSettings = {
  /** Ask QR customers for their table number. */
  qrTableEnabled: boolean
  /** Show the Print Order button on the dashboard. */
  printEnabled: boolean
  /** Show paid QR payments in the dashboard's "New orders" panel. */
  newBadgeEnabled: boolean
  /** How long a QR order stays flagged as new. */
  newBadgeMinutes: number
}

export const DEFAULT_ORDER_SETTINGS: OrderSettings = {
  qrTableEnabled: false,
  printEnabled: true,
  newBadgeEnabled: false,
  newBadgeMinutes: 30,
}

/**
 * QR orders stay on the dashboard's New orders panel until someone marks them served.
 * This is only a safety net, so a forgotten order doesn't sit at the top for hours.
 */
export const NEW_ORDERS_MAX_MINUTES = 120
export const NEW_BADGE_MINUTES_MIN = 5
export const NEW_BADGE_MINUTES_MAX = 240

/** Matches OrderPrintInfo's 20-character limit on the print-info route. */
export const TABLE_NO_MAX_LENGTH = 20
/** Letters, digits, spaces and - / # (e.g. "10", "A3", "Patio 2", "VIP-1"). */
export const TABLE_NO_PATTERN = /^[\p{L}\p{N}][\p{L}\p{N} \-/#]*$/u

/** Trims and validates a customer-entered table number; null when invalid or empty. */
export function normalizeTableNo(raw: unknown): string | null {
  if (typeof raw !== "string" && typeof raw !== "number") return null
  const value = String(raw).trim().replace(/\s+/g, " ")
  if (!value || value.length > TABLE_NO_MAX_LENGTH || !TABLE_NO_PATTERN.test(value)) return null
  return value
}

type MerchantOrderFields = {
  orderQrTableEnabled?: boolean | null
  orderPrintEnabled?: boolean | null
  orderNewBadgeEnabled?: boolean | null
  orderNewBadgeMinutes?: number | null
}

export function orderSettingsFromMerchant(m: MerchantOrderFields | null | undefined): OrderSettings {
  return {
    qrTableEnabled: m?.orderQrTableEnabled ?? DEFAULT_ORDER_SETTINGS.qrTableEnabled,
    printEnabled: m?.orderPrintEnabled ?? DEFAULT_ORDER_SETTINGS.printEnabled,
    newBadgeEnabled: m?.orderNewBadgeEnabled ?? DEFAULT_ORDER_SETTINGS.newBadgeEnabled,
    newBadgeMinutes: m?.orderNewBadgeMinutes ?? DEFAULT_ORDER_SETTINGS.newBadgeMinutes,
  }
}
