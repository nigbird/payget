import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { requireAuthUser, canAccessMerchant, isMerchantAccountAdmin } from "@/lib/request-auth"
import { requireCsrf } from "@/lib/request-security"
import { writeAuditLog } from "@/lib/audit-log"
import {
  actorOf,
  CreateProgramSchema,
  expireLoyaltyRewards,
  findCurrentProgram,
  toProgramDto,
  validateReward,
} from "@/lib/loyalty/service"

/** The merchant's current (active or paused) loyalty program, or null. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id: merchantId } = await params
  const user = await requireAuthUser(request)
  if (!user || !canAccessMerchant(user, merchantId)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  await expireLoyaltyRewards(merchantId)
  const program = await findCurrentProgram(merchantId)
  return NextResponse.json({ program: program ? await toProgramDto(program) : null })
}

/** Account admins only. A merchant runs one program at a time: end the current one first. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const csrf = requireCsrf(request)
  if (csrf) return csrf

  const { id: merchantId } = await params
  const user = await requireAuthUser(request)
  if (!user || !canAccessMerchant(user, merchantId)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  if (!(await isMerchantAccountAdmin(user, merchantId))) {
    return NextResponse.json({ error: "Only an account admin can set up a loyalty program" }, { status: 403 })
  }

  const parsed = CreateProgramSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid loyalty program" }, { status: 400 })
  }

  if (await findCurrentProgram(merchantId)) {
    return NextResponse.json({ error: "End the current loyalty program before starting a new one" }, { status: 409 })
  }

  const checked = await validateReward(merchantId, parsed.data)
  if ("error" in checked) return NextResponse.json({ error: checked.error }, { status: 400 })

  const actor = actorOf(user)
  const program = await prisma.loyaltyProgram.create({
    data: {
      ...parsed.data,
      ...checked.reward,
      merchantId,
      status: "ACTIVE",
      activatedAt: new Date(),
      createdById: actor.id,
      createdByName: actor.name,
    },
  })

  await writeAuditLog({
    request,
    userId: actor.auditUserId,
    action: "LOYALTY_PROGRAM_CREATE",
    entityType: "LOYALTY_PROGRAM",
    entityId: program.id,
    newValue: { merchantId, ...parsed.data, ...checked.reward, byTeamMemberId: user.teamMemberId ?? undefined },
  })

  return NextResponse.json({ program: await toProgramDto(program) }, { status: 201 })
}
