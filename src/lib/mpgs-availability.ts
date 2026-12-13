/**
 * Card payments (MPGS) are held back on purpose for now: the merchant portal
 * shows the Mastercard option as "Coming soon" and the payment-link API
 * refuses new MPGS payments. Flip to true to switch card payments back on.
 */
export const MPGS_ENABLED = false

export const MPGS_UNAVAILABLE_ERROR = "Card payments (Mastercard) are coming soon and not available yet"
