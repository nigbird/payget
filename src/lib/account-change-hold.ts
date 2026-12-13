import { prisma } from "@/lib/prisma"

/**
 * While a merchant's settlement-account change is waiting for bank approval,
 * no new payment may start or execute for that merchant: until the bank
 * decides, it isn't settled which account the money should land in.
 * Approving, rejecting or cancelling the request lifts the hold.
 */
export const ACCOUNT_CHANGE_HOLD_ERROR =
  "Payments are paused while this merchant's account number change is waiting for bank approval."

export async function hasPendingAccountChange(merchantId: string): Promise<boolean> {
  const pending = await prisma.merchantAccountChangeRequest.findFirst({
    where: { merchantId, status: "PENDING" },
    select: { id: true },
  })
  return !!pending
}
