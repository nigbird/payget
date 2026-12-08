import { db } from "@/lib/db"
import {
  findSelfTeamMember,
  isQrCustomerTransaction,
  transactionMatchesTeamMember,
} from "@/lib/transaction-initiator"

type InitiatedTransaction = Parameters<typeof isQrCustomerTransaction>[0]

/**
 * Which of a merchant's transactions a portal user may see. Plain sales users get
 * their own plus QR customer payments; sales admins and account admins get all.
 */
export async function transactionVisibility(
  user: { id: string; role?: string | null; teamMemberId?: string | null },
  merchantId: string
): Promise<(tx: InitiatedTransaction) => boolean> {
  if (user.role !== "SALES") return () => true

  const members = await db.getMerchantTeamMembersByMerchantId(merchantId)
  const selfMember = findSelfTeamMember(members, user)
  if (selfMember?.role === "sales_admin") return () => true

  return (tx) =>
    isQrCustomerTransaction(tx) ||
    tx.userCredentials.initiatedById === user.id ||
    (!!selfMember && transactionMatchesTeamMember(tx, selfMember))
}
