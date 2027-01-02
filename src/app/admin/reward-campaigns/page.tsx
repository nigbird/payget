"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import {
  AlertCircle,
  CheckCircle2,
  Edit2,
  Gift,
  Landmark,
  ListChecks,
  Loader2,
  MoreHorizontal,
  PlayCircle,
  Plus,
  RefreshCw,
  Search,
  StopCircle,
  XCircle,
} from "lucide-react"
import { useAuth } from "@/lib/auth-context"
import { useToast } from "@/hooks/use-toast"
import { sanitizeSubsidiaryAccountNumberInput } from "@/lib/account-number"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { Switch } from "@/components/ui/switch"
import { Checkbox } from "@/components/ui/checkbox"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"

type CampaignStatus = "PENDING_APPROVAL" | "ACTIVE" | "REJECTED" | "STOPPED"

type Campaign = {
  id: string
  name: string
  description: string | null
  merchantPercent: number
  salesPercent: number
  minTransactionAmount: number | null
  maxRewardPerTransaction: number | null
  allMerchants: boolean
  merchantIds: string[]
  startDate: string | null
  endDate: string | null
  status: CampaignStatus
  expired: boolean
  makerId: string
  makerName: string | null
  checkerName: string | null
  rejectionReason: string | null
  stopReason: string | null
  paidAmount: number
  paidCount: number
  failedCount: number
  unconfirmedCount: number
}

type Payout = {
  id: string
  createdAt: string
  transactionReference: string
  merchantName: string
  beneficiary: "MERCHANT" | "SALES"
  beneficiaryName: string | null
  creditAccount: string | null
  paymentAmount: number
  percent: number
  rewardAmount: number
  status: "PROCESSING" | "COMPLETED" | "FAILED" | "SKIPPED"
  /** The bank may already have sent this; its statement must be checked first. */
  needsCheck: boolean
  failureReason: string | null
  providerRef: string | null
}

type MerchantOption = { id: string; name: string }

type PendingFunding = { account: string; requestedById: string | null; requestedByName: string | null; requestedAt: string | null }

const emptyForm = {
  name: "",
  description: "",
  merchantPercent: "",
  salesPercent: "",
  minTransactionAmount: "",
  maxRewardPerTransaction: "",
  allMerchants: true,
  merchantIds: [] as string[],
  startDate: "",
  endDate: "",
}

const inputClass =
  "h-11 rounded-xl border-slate-200 bg-white shadow-xs focus-visible:ring-slate-200 focus-visible:border-slate-300"
const primaryButtonClass =
  "rounded-2xl border border-white/30 bg-[linear-gradient(135deg,#f4db9f_0%,#f8b513_55%,#754319_140%)] text-white shadow-xs shadow-amber-950/15 hover:shadow-md hover:shadow-amber-950/20 transition-all h-11"
const cancelButtonClass = "rounded-xl border-amber-200 text-amber-900 hover:bg-amber-50 h-11 shadow-xs transition-colors"
const headClass = "py-4 text-xs font-semibold tracking-wide text-slate-700"

const money = (n: number) => `${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ETB`
const formatDate = (key: string | null) => (key ? new Date(`${key}T00:00:00`).toLocaleDateString() : null)

function StatusBadge({ campaign }: { campaign: Pick<Campaign, "status" | "expired"> }) {
  if (campaign.status === "ACTIVE" && campaign.expired) return <Badge variant="secondary">Ended</Badge>
  switch (campaign.status) {
    case "ACTIVE":
      return <Badge className="bg-emerald-500">Active</Badge>
    case "PENDING_APPROVAL":
      return <Badge variant="outline" className="text-orange-500 border-orange-200 bg-orange-50">Pending approval</Badge>
    case "REJECTED":
      return <Badge variant="destructive">Rejected</Badge>
    case "STOPPED":
      return <Badge variant="secondary">Stopped</Badge>
  }
}

function PayoutStatusBadge({ status, needsCheck }: Pick<Payout, "status" | "needsCheck">) {
  if (needsCheck) return <Badge variant="outline" className="text-amber-800 border-amber-300 bg-amber-100">Unconfirmed</Badge>
  switch (status) {
    case "COMPLETED":
      return <Badge className="bg-emerald-500">Paid</Badge>
    case "PROCESSING":
      return <Badge variant="outline" className="text-orange-500 border-orange-200 bg-orange-50">Processing</Badge>
    case "FAILED":
      return <Badge variant="destructive">Failed</Badge>
    case "SKIPPED":
      return <Badge variant="secondary">Skipped</Badge>
  }
}

async function readError(response: Response, fallback: string) {
  const data = await response.json().catch(() => ({}))
  const fieldError = data?.errors ? Object.values(data.errors)[0] : null
  return (typeof fieldError === "string" && fieldError) || data?.error || fallback
}

export default function RewardCampaignsPage() {
  const { user } = useAuth()
  const { toast } = useToast()
  const permissions = useMemo(() => user?.permissions || [], [user])
  const canView = ["reward.campaign.view", "reward.campaign.manage", "reward.campaign.approve"].some((p) => permissions.includes(p))
  const canManage = permissions.includes("reward.campaign.manage")
  const canApprove = permissions.includes("reward.campaign.approve")
  const canSetFunding = permissions.includes("CONFIGURATION_MANAGE")

  const [campaigns, setCampaigns] = useState<Campaign[]>([])
  const [fundingAccount, setFundingAccount] = useState<string | null>(null)
  const [pendingFunding, setPendingFunding] = useState<PendingFunding | null>(null)
  const [fundingReviewing, setFundingReviewing] = useState(false)
  const [isLoading, setIsLoading] = useState(true)

  // Campaign form
  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<Campaign | null>(null)
  const [form, setForm] = useState(emptyForm)
  const [formError, setFormError] = useState<string | null>(null)
  const [merchants, setMerchants] = useState<MerchantOption[]>([])
  const [merchantSearch, setMerchantSearch] = useState("")
  const [isSaving, setIsSaving] = useState(false)

  // Reject / stop reason
  const [reasonAction, setReasonAction] = useState<{ campaign: Campaign; action: "reject" | "stop" } | null>(null)
  const [reason, setReason] = useState("")

  // Funding account
  const [fundingOpen, setFundingOpen] = useState(false)
  const [fundingInput, setFundingInput] = useState("")

  // Payouts
  const [selected, setSelected] = useState<Campaign | null>(null)
  const [payouts, setPayouts] = useState<Payout[]>([])
  const [payoutStatus, setPayoutStatus] = useState("all")
  const [payoutsLoading, setPayoutsLoading] = useState(false)
  const [retrying, setRetrying] = useState<string | null>(null)
  const [resolving, setResolving] = useState<Payout | null>(null)
  const [resolveFt, setResolveFt] = useState("")
  const [notOnStatement, setNotOnStatement] = useState(false)

  const loadCampaigns = useCallback(async () => {
    try {
      const response = await fetch("/api/admin/reward-campaigns")
      if (response.ok) {
        const data = await response.json()
        setCampaigns(data.campaigns)
        setFundingAccount(data.fundingAccount)
        setPendingFunding(data.pendingFunding ?? null)
        setSelected((prev) => (prev ? data.campaigns.find((c: Campaign) => c.id === prev.id) ?? null : null))
      }
    } catch (error) {
      console.error("Failed to load reward campaigns:", error)
    } finally {
      setIsLoading(false)
    }
  }, [])

  const loadPayouts = useCallback(async (campaignId: string, status: string) => {
    setPayoutsLoading(true)
    try {
      const qs = status === "all" ? "" : `?status=${status}`
      const response = await fetch(`/api/admin/reward-campaigns/${campaignId}/payouts${qs}`)
      if (response.ok) setPayouts((await response.json()).payouts)
    } catch (error) {
      console.error("Failed to load payouts:", error)
    } finally {
      setPayoutsLoading(false)
    }
  }, [])

  useEffect(() => {
    if (canView) loadCampaigns()
  }, [canView, loadCampaigns])

  useEffect(() => {
    if (selected) loadPayouts(selected.id, payoutStatus)
  }, [selected?.id, payoutStatus, loadPayouts]) // eslint-disable-line react-hooks/exhaustive-deps

  const openForm = async (campaign: Campaign | null) => {
    setEditing(campaign)
    setFormError(null)
    setMerchantSearch("")
    setForm(
      campaign
        ? {
            name: campaign.name,
            description: campaign.description ?? "",
            merchantPercent: campaign.merchantPercent ? String(campaign.merchantPercent) : "",
            salesPercent: campaign.salesPercent ? String(campaign.salesPercent) : "",
            minTransactionAmount: campaign.minTransactionAmount != null ? String(campaign.minTransactionAmount) : "",
            maxRewardPerTransaction: campaign.maxRewardPerTransaction != null ? String(campaign.maxRewardPerTransaction) : "",
            allMerchants: campaign.allMerchants,
            merchantIds: campaign.merchantIds,
            startDate: campaign.startDate ?? "",
            endDate: campaign.endDate ?? "",
          }
        : emptyForm
    )
    setFormOpen(true)
    if (merchants.length === 0) {
      const response = await fetch("/api/admin/reward-campaigns/merchants").catch(() => null)
      if (response?.ok) setMerchants((await response.json()).merchants)
    }
  }

  const saveCampaign = async (e: React.FormEvent) => {
    e.preventDefault()
    setIsSaving(true)
    setFormError(null)
    try {
      const payload = { ...form, ...(editing ? { action: "update" } : {}) }
      const response = await fetch(editing ? `/api/admin/reward-campaigns/${editing.id}` : "/api/admin/reward-campaigns", {
        method: editing ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      })
      if (!response.ok) {
        setFormError(await readError(response, "Could not save the campaign."))
        return
      }
      setFormOpen(false)
      toast({ title: editing ? "Campaign updated" : "Campaign created", description: "It has been sent for approval." })
      loadCampaigns()
    } finally {
      setIsSaving(false)
    }
  }

  const runAction = async (campaign: Campaign, action: "approve" | "restart" | "reject" | "stop", actionReason?: string) => {
    const response = await fetch(`/api/admin/reward-campaigns/${campaign.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, reason: actionReason }),
    })
    if (!response.ok) {
      toast({ variant: "destructive", title: "Action failed", description: await readError(response, "Please try again.") })
      return false
    }
    const titles = {
      approve: "Campaign approved and active",
      restart: "Restart sent for approval",
      reject: "Campaign rejected",
      stop: "Campaign stopped",
    }
    toast({ title: titles[action] })
    loadCampaigns()
    return true
  }

  const submitReason = async () => {
    if (!reasonAction || !reason.trim()) return
    if (await runAction(reasonAction.campaign, reasonAction.action, reason.trim())) {
      setReasonAction(null)
      setReason("")
    }
  }

  const saveFunding = async () => {
    const response = await fetch("/api/admin/reward-campaigns/funding-account", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fundingAccount: fundingInput }),
    })
    if (!response.ok) {
      toast({ variant: "destructive", title: "Could not save", description: await readError(response, "Please try again.") })
      return
    }
    setFundingOpen(false)
    toast({ title: "Change sent for approval", description: "Payouts keep using the current account until it is approved." })
    loadCampaigns()
  }

  const reviewFunding = async (action: "approve" | "reject") => {
    setFundingReviewing(true)
    try {
      const response = await fetch("/api/admin/reward-campaigns/funding-account", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      })
      if (!response.ok) {
        toast({ variant: "destructive", title: "Action failed", description: await readError(response, "Please try again.") })
        return
      }
      toast({ title: action === "approve" ? "Funding account changed" : "Change rejected" })
      loadCampaigns()
    } finally {
      setFundingReviewing(false)
    }
  }

  const retryPayout = async (payout: Payout, statementChecked = false) => {
    setRetrying(payout.id)
    try {
      const response = await fetch(`/api/admin/reward-campaigns/payouts/${payout.id}/retry`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ statementChecked }),
      })
      if (!response.ok) {
        toast({ variant: "destructive", title: "Retry failed", description: await readError(response, "Please try again.") })
        // The list may be out of date, e.g. it only now needs a statement check.
        if (selected) loadPayouts(selected.id, payoutStatus)
        return
      }
      setResolving(null)
      const result = await response.json()
      toast(
        result.status === "COMPLETED"
          ? { title: "Payout sent" }
          : result.status === "PROCESSING"
          ? { variant: "destructive", title: "Payout unconfirmed", description: "The bank may have sent it. Check the bank statement before trying again." }
          : { variant: "destructive", title: "Payout failed again", description: result.failureReason ?? undefined }
      )
      if (selected) loadPayouts(selected.id, payoutStatus)
      loadCampaigns()
    } finally {
      setRetrying(null)
    }
  }

  const markPaid = async (payout: Payout) => {
    setRetrying(payout.id)
    try {
      const response = await fetch(`/api/admin/reward-campaigns/payouts/${payout.id}/mark-paid`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ftNumber: resolveFt }),
      })
      if (!response.ok) {
        toast({ variant: "destructive", title: "Could not mark as paid", description: await readError(response, "Please try again.") })
        return
      }
      setResolving(null)
      toast({ title: "Payout marked as paid" })
      if (selected) loadPayouts(selected.id, payoutStatus)
      loadCampaigns()
    } finally {
      setRetrying(null)
    }
  }

  const filteredMerchants = merchants.filter((m) => m.name.toLowerCase().includes(merchantSearch.toLowerCase()))
  const toggleMerchant = (id: string, checked: boolean) =>
    setForm((f) => ({ ...f, merchantIds: checked ? [...f.merchantIds, id] : f.merchantIds.filter((x) => x !== id) }))

  if (!canView) {
    return (
      <div className="flex h-[50vh] items-center justify-center">
        <div className="text-center">
          <AlertCircle className="mx-auto h-12 w-12 text-amber-500" />
          <h3 className="mt-4 text-lg font-semibold text-slate-900">Permission Required</h3>
          <p className="mt-2 text-sm text-slate-600">You don&apos;t have access to reward campaigns.</p>
        </div>
      </div>
    )
  }

  if (isLoading) {
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <Loader2 className="h-8 w-8 animate-spin text-amber-600" />
      </div>
    )
  }

  return (
    <div className="stack-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-[#1F2937]">Reward Campaigns</h1>
        <p className="mt-1 text-sm text-[#6B7280]">
          Pay merchants and their salespeople a percentage of each successful payment. Campaigns start after a
          checker approves them and can be stopped at any time.
        </p>
      </div>

      {/* Funding account */}
      <Card className="overflow-hidden rounded-2xl border border-black/5 bg-[#FFFDF7] shadow-xs shadow-amber-950/10">
        <CardContent className="flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-amber-100 bg-amber-50">
              <Landmark className="h-5 w-5 text-amber-600" />
            </div>
            <div>
              <div className="text-sm font-semibold text-slate-950">Funding account</div>
              <div className="text-xs text-slate-600">
                {fundingAccount ? (
                  <>All reward payouts are debited from <span className="font-mono font-semibold text-slate-900">{fundingAccount}</span>.</>
                ) : (
                  <span className="text-red-600">Not set — campaigns cannot be approved until it is.</span>
                )}
              </div>
              {pendingFunding && (
                <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-slate-600">
                  <Badge variant="outline" className="text-orange-500 border-orange-200 bg-orange-50">Pending approval</Badge>
                  <span>
                    Change to <span className="font-mono font-semibold text-slate-900">{pendingFunding.account}</span>
                    {" "}requested by {pendingFunding.requestedByName ?? "—"}
                    {pendingFunding.requestedAt && <> on {new Date(pendingFunding.requestedAt).toLocaleString()}</>}
                  </span>
                </div>
              )}
            </div>
          </div>
          {pendingFunding && canApprove && pendingFunding.requestedById !== user?.id ? (
            <div className="flex gap-2">
              <Button
                variant="outline"
                className="h-10 rounded-2xl border-black/10 bg-white"
                disabled={fundingReviewing}
                onClick={() => reviewFunding("reject")}
              >
                <XCircle className="mr-2 h-4 w-4 text-red-600" /> Reject
              </Button>
              <Button className={primaryButtonClass} disabled={fundingReviewing} onClick={() => reviewFunding("approve")}>
                <CheckCircle2 className="mr-2 h-4 w-4" /> Approve
              </Button>
            </div>
          ) : canSetFunding && !pendingFunding && (
            <Button
              variant="outline"
              className="h-10 rounded-2xl border-black/10 bg-white"
              onClick={() => {
                setFundingInput(fundingAccount ?? "")
                setFundingOpen(true)
              }}
            >
              <Edit2 className="mr-2 h-4 w-4" />
              {fundingAccount ? "Change" : "Set account"}
            </Button>
          )}
        </CardContent>
      </Card>

      {/* Campaigns */}
      <Card className="overflow-hidden rounded-2xl border border-black/5 bg-[#FFFDF7] shadow-xs shadow-amber-950/10">
        <CardHeader className="bg-[#FFFDF7] border-b border-black/5">
          <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            <div className="stack-y-1">
              <CardTitle className="text-base tracking-tight">Campaigns</CardTitle>
              <CardDescription className="text-slate-600">
                Only one campaign applies to a payment: the earliest approved one that covers it.
              </CardDescription>
            </div>
            {canManage && (
              <Button className={primaryButtonClass} onClick={() => openForm(null)}>
                <Plus className="mr-2 h-4 w-4" /> New campaign
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow className="bg-white/95 hover:bg-white/95">
                <TableHead className={`pl-6 ${headClass}`}>Campaign</TableHead>
                <TableHead className={headClass}>Reward</TableHead>
                <TableHead className={headClass}>Merchants</TableHead>
                <TableHead className={headClass}>Period</TableHead>
                <TableHead className={headClass}>Status</TableHead>
                <TableHead className={headClass}>Paid</TableHead>
                <TableHead className={`text-right pr-6 ${headClass}`}>Action</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {campaigns.map((c) => {
                const isOwn = c.makerId === user?.id
                const canReview = canApprove && c.status === "PENDING_APPROVAL" && !isOwn
                const canEdit = canManage && c.status !== "ACTIVE"
                const canRestart = canManage && (c.status === "STOPPED" || c.status === "REJECTED")
                const canStop = (canManage || canApprove) && (c.status === "ACTIVE" || c.status === "PENDING_APPROVAL")
                return (
                  <TableRow
                    key={c.id}
                    className={`bg-[#FFFDF7] transition-all duration-200 hover:bg-amber-50/40 ${selected?.id === c.id ? "bg-amber-50/60" : ""}`}
                  >
                    <TableCell className="pl-6 py-4 align-middle">
                      <div className="flex flex-col">
                        <span className="font-semibold text-slate-950">{c.name}</span>
                        <span className="text-[11px] text-slate-500">
                          {c.status === "PENDING_APPROVAL"
                            ? `Submitted by ${c.makerName ?? "—"}`
                            : c.status === "REJECTED"
                              ? `Rejected: ${c.rejectionReason ?? ""}`
                              : c.status === "STOPPED"
                                ? `Stopped: ${c.stopReason ?? ""}`
                                : `Approved by ${c.checkerName ?? "—"}`}
                        </span>
                      </div>
                    </TableCell>
                    <TableCell className="py-4 align-middle text-xs text-slate-700">
                      <div>Merchant {c.merchantPercent}%</div>
                      <div>Sales {c.salesPercent}%</div>
                    </TableCell>
                    <TableCell className="py-4 align-middle text-xs text-slate-700">
                      {c.allMerchants ? "All merchants" : `${c.merchantIds.length} selected`}
                    </TableCell>
                    <TableCell className="py-4 align-middle text-xs text-slate-600">
                      {formatDate(c.startDate) ?? "On approval"} – {formatDate(c.endDate) ?? "Until stopped"}
                    </TableCell>
                    <TableCell className="py-4 align-middle">
                      <StatusBadge campaign={c} />
                    </TableCell>
                    <TableCell className="py-4 align-middle text-xs text-slate-700">
                      <div className="font-semibold text-slate-950">{money(c.paidAmount)}</div>
                      <div>
                        {c.paidCount} payouts
                        {c.failedCount > 0 && <span className="text-red-600"> · {c.failedCount} not paid</span>}
                        {c.unconfirmedCount > 0 && <span className="text-amber-800"> · {c.unconfirmedCount} to check</span>}
                      </div>
                    </TableCell>
                    <TableCell className="py-4 align-middle text-right pr-6">
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="outline" size="sm" className="h-9 rounded-2xl border-black/10 bg-white hover:bg-amber-50/50">
                            <MoreHorizontal className="h-4 w-4" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="rounded-xl">
                          <DropdownMenuItem onClick={() => { setPayoutStatus("all"); setSelected(c) }}>
                            <ListChecks className="mr-2 h-4 w-4" /> View payouts
                          </DropdownMenuItem>
                          {canReview && (
                            <DropdownMenuItem onClick={() => runAction(c, "approve")}>
                              <CheckCircle2 className="mr-2 h-4 w-4 text-emerald-600" /> Approve
                            </DropdownMenuItem>
                          )}
                          {canReview && (
                            <DropdownMenuItem onClick={() => { setReason(""); setReasonAction({ campaign: c, action: "reject" }) }}>
                              <XCircle className="mr-2 h-4 w-4 text-red-600" /> Reject
                            </DropdownMenuItem>
                          )}
                          {canEdit && (
                            <DropdownMenuItem onClick={() => openForm(c)}>
                              <Edit2 className="mr-2 h-4 w-4" /> Edit
                            </DropdownMenuItem>
                          )}
                          {canRestart && (
                            <DropdownMenuItem onClick={() => runAction(c, "restart")}>
                              <PlayCircle className="mr-2 h-4 w-4" /> Restart
                            </DropdownMenuItem>
                          )}
                          {canStop && (
                            <DropdownMenuItem onClick={() => { setReason(""); setReasonAction({ campaign: c, action: "stop" }) }}>
                              <StopCircle className="mr-2 h-4 w-4 text-red-600" /> Stop
                            </DropdownMenuItem>
                          )}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </TableCell>
                  </TableRow>
                )
              })}
              {campaigns.length === 0 && (
                <TableRow>
                  <TableCell colSpan={7} className="h-40 text-center text-muted-foreground">
                    <Gift className="mx-auto mb-2 h-6 w-6 text-amber-500" />
                    No campaigns yet.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {/* Payouts of the selected campaign */}
      {selected && (
        <Card className="overflow-hidden rounded-2xl border border-black/5 bg-[#FFFDF7] shadow-xs shadow-amber-950/10">
          <CardHeader className="bg-[#FFFDF7] border-b border-black/5">
            <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
              <div className="stack-y-1">
                <CardTitle className="text-base tracking-tight">Payouts — {selected.name}</CardTitle>
                <CardDescription className="text-slate-600">The latest 500 payouts for this campaign.</CardDescription>
              </div>
              <div className="flex items-center gap-2">
                <Select value={payoutStatus} onValueChange={setPayoutStatus}>
                  <SelectTrigger className="h-10 w-40 rounded-2xl border-black/10 bg-white">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="rounded-xl">
                    <SelectItem value="all">All statuses</SelectItem>
                    <SelectItem value="COMPLETED">Paid</SelectItem>
                    <SelectItem value="FAILED">Failed</SelectItem>
                    <SelectItem value="SKIPPED">Skipped</SelectItem>
                    <SelectItem value="PROCESSING">Processing</SelectItem>
                    <SelectItem value="UNCONFIRMED">Unconfirmed</SelectItem>
                  </SelectContent>
                </Select>
                <Button variant="outline" className="h-10 rounded-2xl border-black/10 bg-white" onClick={() => setSelected(null)}>
                  Close
                </Button>
              </div>
            </div>
          </CardHeader>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow className="bg-white/95 hover:bg-white/95">
                  <TableHead className={`pl-6 ${headClass}`}>Date</TableHead>
                  <TableHead className={headClass}>Transaction</TableHead>
                  <TableHead className={headClass}>Paid to</TableHead>
                  <TableHead className={headClass}>Payment</TableHead>
                  <TableHead className={headClass}>Reward</TableHead>
                  <TableHead className={headClass}>Status</TableHead>
                  <TableHead className={`text-right pr-6 ${headClass}`}>Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {payoutsLoading ? (
                  <TableRow>
                    <TableCell colSpan={7} className="h-32 text-center">
                      <Loader2 className="mx-auto h-6 w-6 animate-spin text-amber-600" />
                    </TableCell>
                  </TableRow>
                ) : payouts.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={7} className="h-32 text-center text-muted-foreground">No payouts yet.</TableCell>
                  </TableRow>
                ) : (
                  payouts.map((p) => (
                    <TableRow key={p.id} className="bg-[#FFFDF7] hover:bg-amber-50/40">
                      <TableCell className="pl-6 py-3 text-xs text-slate-600">{new Date(p.createdAt).toLocaleString()}</TableCell>
                      <TableCell className="py-3 text-xs">
                        <div className="font-mono text-slate-900">{p.transactionReference}</div>
                        <div className="text-slate-500">{p.merchantName}</div>
                      </TableCell>
                      <TableCell className="py-3 text-xs">
                        <div className="text-slate-900">{p.beneficiaryName ?? "—"}</div>
                        <div className="text-slate-500">
                          {p.beneficiary === "MERCHANT" ? "Merchant" : "Sales"}
                          {p.creditAccount && <> · <span className="font-mono">{p.creditAccount}</span></>}
                        </div>
                      </TableCell>
                      <TableCell className="py-3 text-xs text-slate-700">{money(p.paymentAmount)}</TableCell>
                      <TableCell className="py-3 text-xs">
                        <div className="font-semibold text-slate-950">{money(p.rewardAmount)}</div>
                        <div className="text-slate-500">{p.percent}%</div>
                      </TableCell>
                      <TableCell className="py-3 text-xs">
                        <PayoutStatusBadge status={p.status} needsCheck={p.needsCheck} />
                        {p.needsCheck && <div className="mt-1 max-w-[220px] text-[11px] text-amber-800">May already be paid. Check the bank statement.</div>}
                        {p.failureReason && <div className="mt-1 max-w-[220px] text-[11px] text-red-600">{p.failureReason}</div>}
                      </TableCell>
                      <TableCell className="py-3 text-right pr-6">
                        {canManage && p.needsCheck && (
                          <Button
                            variant="outline"
                            size="sm"
                            className="h-9 rounded-2xl border-amber-300 bg-white hover:bg-amber-50/50 gap-2"
                            disabled={retrying === p.id}
                            onClick={() => { setResolveFt(""); setNotOnStatement(false); setResolving(p) }}
                          >
                            <AlertCircle className="h-3.5 w-3.5" />
                            Resolve
                          </Button>
                        )}
                        {canManage && !p.needsCheck && (p.status === "FAILED" || p.status === "SKIPPED") && (
                          <Button
                            variant="outline"
                            size="sm"
                            className="h-9 rounded-2xl border-black/10 bg-white hover:bg-amber-50/50 gap-2"
                            disabled={retrying === p.id}
                            onClick={() => retryPayout(p)}
                          >
                            {retrying === p.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                            Retry
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      {/* Create / edit campaign */}
      <Dialog open={formOpen} onOpenChange={setFormOpen}>
        <DialogContent className="max-w-lg border border-slate-100 bg-white p-0 rounded-2xl shadow-xs max-h-[90vh] overflow-hidden flex flex-col">
          <DialogHeader className="p-6 border-b border-slate-50">
            <DialogTitle className="text-xl font-medium text-slate-800">{editing ? "Edit Campaign" : "New Campaign"}</DialogTitle>
            <DialogDescription className="text-slate-500">
              Saving sends the campaign to a checker. It starts paying once approved.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={saveCampaign} className="stack-y-4 px-4 sm:px-6 py-4 overflow-y-auto">
            <div className="stack-y-1.5">
              <Label htmlFor="name" className="text-xs font-medium text-slate-500">Campaign Name</Label>
              <Input id="name" className={inputClass} maxLength={100} required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </div>
            <div className="stack-y-1.5">
              <Label htmlFor="description" className="text-xs font-medium text-slate-500">Description (optional)</Label>
              <Textarea id="description" className="rounded-xl border-slate-200" maxLength={500} rows={2} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="stack-y-1.5">
                <Label htmlFor="merchantPercent" className="text-xs font-medium text-slate-500">Merchant Reward (%)</Label>
                <Input id="merchantPercent" type="number" min="0" max="100" step="0.01" placeholder="0" className={inputClass} value={form.merchantPercent} onChange={(e) => setForm({ ...form, merchantPercent: e.target.value })} />
              </div>
              <div className="stack-y-1.5">
                <Label htmlFor="salesPercent" className="text-xs font-medium text-slate-500">Sales Reward (%)</Label>
                <Input id="salesPercent" type="number" min="0" max="100" step="0.01" placeholder="0" className={inputClass} value={form.salesPercent} onChange={(e) => setForm({ ...form, salesPercent: e.target.value })} />
              </div>
              <div className="stack-y-1.5">
                <Label htmlFor="minTransactionAmount" className="text-xs font-medium text-slate-500">Min Payment (optional)</Label>
                <Input id="minTransactionAmount" type="number" min="0" step="0.01" placeholder="ETB" className={inputClass} value={form.minTransactionAmount} onChange={(e) => setForm({ ...form, minTransactionAmount: e.target.value })} />
              </div>
              <div className="stack-y-1.5">
                <Label htmlFor="maxRewardPerTransaction" className="text-xs font-medium text-slate-500">Max Reward per Payment (optional)</Label>
                <Input id="maxRewardPerTransaction" type="number" min="0" step="0.01" placeholder="ETB" className={inputClass} value={form.maxRewardPerTransaction} onChange={(e) => setForm({ ...form, maxRewardPerTransaction: e.target.value })} />
              </div>
              <div className="stack-y-1.5">
                <Label htmlFor="startDate" className="text-xs font-medium text-slate-500">Start Date (optional)</Label>
                <Input id="startDate" type="date" className={inputClass} value={form.startDate} onChange={(e) => setForm({ ...form, startDate: e.target.value })} />
              </div>
              <div className="stack-y-1.5">
                <Label htmlFor="endDate" className="text-xs font-medium text-slate-500">End Date (optional)</Label>
                <Input id="endDate" type="date" className={inputClass} value={form.endDate} onChange={(e) => setForm({ ...form, endDate: e.target.value })} />
              </div>
            </div>
            <p className="text-[11px] text-slate-500">
              The sales reward goes to the team member who initiated the payment, to the account set on their profile.
              Card (MPGS) payments are not rewarded.
            </p>
            <div className="flex items-center justify-between rounded-xl border border-slate-100 px-3 py-2.5">
              <Label htmlFor="allMerchants" className="text-sm text-slate-700">Apply to all merchants</Label>
              <Switch id="allMerchants" checked={form.allMerchants} onCheckedChange={(v) => setForm({ ...form, allMerchants: v })} />
            </div>
            {!form.allMerchants && (
              <div className="stack-y-2 rounded-xl border border-slate-100 p-3">
                <div className="relative">
                  <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
                  <Input placeholder="Search merchants..." className="h-10 rounded-xl border-slate-200 pl-9" value={merchantSearch} onChange={(e) => setMerchantSearch(e.target.value)} />
                </div>
                <div className="max-h-44 overflow-y-auto stack-y-1">
                  {filteredMerchants.map((m) => (
                    <label key={m.id} className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-amber-50/50">
                      <Checkbox checked={form.merchantIds.includes(m.id)} onCheckedChange={(v) => toggleMerchant(m.id, v === true)} />
                      {m.name}
                    </label>
                  ))}
                  {filteredMerchants.length === 0 && <p className="px-2 py-1.5 text-xs text-slate-500">No merchants found.</p>}
                </div>
                <p className="text-[11px] text-slate-500">{form.merchantIds.length} selected</p>
              </div>
            )}
            {formError && <p className="text-xs text-red-500 font-medium">{formError}</p>}
            <DialogFooter className="pt-2 pb-2 flex-col sm:flex-row">
              <Button type="button" variant="outline" onClick={() => setFormOpen(false)} className={cancelButtonClass}>Cancel</Button>
              <Button type="submit" disabled={isSaving} className={primaryButtonClass}>
                {isSaving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Submit for Approval
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Reject / stop reason */}
      <Dialog open={!!reasonAction} onOpenChange={(open) => !open && setReasonAction(null)}>
        <DialogContent className="max-w-md border border-slate-100 bg-white p-0 rounded-2xl shadow-xs">
          <DialogHeader className="p-6 border-b border-slate-50">
            <DialogTitle className="text-xl font-medium text-slate-800">
              {reasonAction?.action === "stop" ? "Stop Campaign" : "Reject Campaign"}
            </DialogTitle>
            <DialogDescription className="text-slate-500">
              {reasonAction?.action === "stop"
                ? `${reasonAction.campaign.name} stops paying rewards immediately. Restarting it needs approval again.`
                : `${reasonAction?.campaign.name} goes back to its maker.`}
            </DialogDescription>
          </DialogHeader>
          <div className="stack-y-1.5 px-4 sm:px-6 py-4">
            <Label htmlFor="reason" className="text-xs font-medium text-slate-500">Reason</Label>
            <Textarea id="reason" className="rounded-xl border-slate-200" maxLength={500} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
          <DialogFooter className="px-4 sm:px-6 pb-6 flex-col sm:flex-row">
            <Button type="button" variant="outline" onClick={() => setReasonAction(null)} className={cancelButtonClass}>Cancel</Button>
            <Button type="button" disabled={!reason.trim()} onClick={submitReason} className={primaryButtonClass}>
              {reasonAction?.action === "stop" ? "Stop Campaign" : "Reject"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Unconfirmed payout */}
      <Dialog open={!!resolving} onOpenChange={(open) => !open && !retrying && setResolving(null)}>
        <DialogContent className="max-w-md border border-slate-100 bg-white p-0 rounded-2xl shadow-xs">
          <DialogHeader className="p-6 border-b border-slate-50">
            <DialogTitle className="text-xl font-medium text-slate-800">Resolve Unconfirmed Payout</DialogTitle>
            <DialogDescription className="text-slate-500">
              We don&apos;t know if the bank sent this money. Look for it on the funding account&apos;s statement first.
            </DialogDescription>
          </DialogHeader>
          {resolving && (
            <div className="stack-y-4 px-4 sm:px-6 py-4">
              <div className="rounded-xl bg-slate-50 p-3 text-xs text-slate-700">
                <div className="font-semibold text-slate-950">{money(resolving.rewardAmount)}</div>
                <div>To {resolving.beneficiaryName ?? "—"}{resolving.creditAccount && <> · <span className="font-mono">{resolving.creditAccount}</span></>}</div>
                <div>Created {new Date(resolving.createdAt).toLocaleString()}</div>
              </div>
              <div className="stack-y-1.5">
                <Label htmlFor="resolveFt" className="text-xs font-medium text-slate-500">It is on the statement: FT number</Label>
                <Input id="resolveFt" className={inputClass} maxLength={100} value={resolveFt} onChange={(e) => setResolveFt(e.target.value)} />
                <Button type="button" disabled={!resolveFt.trim() || !!retrying} onClick={() => markPaid(resolving)} className={primaryButtonClass}>
                  Mark as Paid
                </Button>
              </div>
              <div className="stack-y-1.5 border-t border-slate-100 pt-4">
                <label className="flex items-start gap-2 text-xs text-slate-700">
                  <Checkbox checked={notOnStatement} onCheckedChange={(v) => setNotOnStatement(v === true)} />
                  I checked the statement and this money was not sent.
                </label>
                <Button type="button" variant="outline" disabled={!notOnStatement || !!resolveFt.trim() || !!retrying} onClick={() => retryPayout(resolving, true)} className={cancelButtonClass}>
                  {retrying === resolving.id && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  Send Again
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Funding account */}
      <Dialog open={fundingOpen} onOpenChange={setFundingOpen}>
        <DialogContent className="max-w-md border border-slate-100 bg-white p-0 rounded-2xl shadow-xs">
          <DialogHeader className="p-6 border-b border-slate-50">
            <DialogTitle className="text-xl font-medium text-slate-800">Reward Funding Account</DialogTitle>
            <DialogDescription className="text-slate-500">
              The bank account every reward payout is debited from. The change takes effect once a checker approves it.
            </DialogDescription>
          </DialogHeader>
          <div className="stack-y-1.5 px-4 sm:px-6 py-4">
            <Label htmlFor="fundingAccount" className="text-xs font-medium text-slate-500">Account Number</Label>
            <Input
              id="fundingAccount"
              className={inputClass}
              maxLength={16}
              value={fundingInput}
              onChange={(e) => setFundingInput(sanitizeSubsidiaryAccountNumberInput(e.target.value))}
            />
          </div>
          <DialogFooter className="px-4 sm:px-6 pb-6 flex-col sm:flex-row">
            <Button type="button" variant="outline" onClick={() => setFundingOpen(false)} className={cancelButtonClass}>Cancel</Button>
            <Button type="button" disabled={!fundingInput.trim()} onClick={saveFunding} className={primaryButtonClass}>Submit for Approval</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
