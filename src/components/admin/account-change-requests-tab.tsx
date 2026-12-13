"use client"

import { useCallback, useEffect, useState } from "react"
import { CheckCircle2, Clock, CreditCard, Loader2, Search, XCircle } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { useToast } from "@/hooks/use-toast"

type Status = "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED"

type AccountChangeItem = {
  id: string
  merchantId: string
  merchantName: string
  currentAccountNumber: string
  previousAccountNumber: string
  requestedAccountNumber: string
  reason: string | null
  status: Status
  requestedByName: string | null
  checkerName: string | null
  comments: string | null
  createdAt: string
  checkedAt: string | null
}

function StatusBadge({ status }: { status: Status }) {
  switch (status) {
    case "APPROVED":
      return <Badge className="bg-emerald-500 gap-1"><CheckCircle2 className="w-3 h-3" /> Approved</Badge>
    case "REJECTED":
      return <Badge className="bg-rose-500 gap-1"><XCircle className="w-3 h-3" /> Rejected</Badge>
    case "CANCELLED":
      return <Badge variant="secondary">Cancelled</Badge>
    default:
      return <Badge variant="outline" className="text-amber-600 border-amber-200 bg-amber-50 gap-1"><Clock className="w-3 h-3" /> Pending</Badge>
  }
}

/** Review & Approvals tab: merchants' requests to change their settlement account. */
export function AccountChangeRequestsTab({ onPendingCount }: { onPendingCount?: (count: number) => void }) {
  const { toast } = useToast()
  const [requests, setRequests] = useState<AccountChangeItem[]>([])
  const [search, setSearch] = useState("")
  const [actingId, setActingId] = useState<string | null>(null)
  const [rejecting, setRejecting] = useState<AccountChangeItem | null>(null)
  const [comments, setComments] = useState("")

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/admin/merchant-account-changes")
      if (!response.ok) return
      const data = await response.json()
      setRequests(data.requests)
      onPendingCount?.(data.requests.filter((r: AccountChangeItem) => r.status === "PENDING").length)
    } catch (error) {
      console.error("Failed to fetch account change requests:", error)
    }
  }, [onPendingCount])

  useEffect(() => {
    load()
  }, [load])

  const decide = async (req: AccountChangeItem, action: "approve" | "reject", note?: string) => {
    setActingId(req.id)
    try {
      const response = await fetch(`/api/admin/merchant-account-changes/${req.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, comments: note }),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) {
        toast({ variant: "destructive", title: "Action failed", description: data.error || "Please try again." })
        return false
      }
      toast(
        action === "approve"
          ? {
              title: "Account number changed",
              description: `${req.merchantName} now receives payments in ${req.requestedAccountNumber}. Re-export the account list for core banking.`,
            }
          : { title: "Request rejected" }
      )
      await load()
      return true
    } finally {
      setActingId(null)
    }
  }

  const filtered = requests.filter((r) => r.merchantName.toLowerCase().includes(search.toLowerCase()))

  return (
    <>
      <Card className="overflow-hidden rounded-2xl border border-black/5 bg-[#FFFDF7] shadow-xs shadow-amber-950/10">
        <CardHeader className="bg-[#FFFDF7] border-b border-black/5">
          <div className="flex items-center gap-2">
            <CreditCard className="w-4 h-4 text-primary" />
            <CardTitle className="text-base tracking-tight">Account number changes</CardTitle>
          </div>
          <CardDescription className="text-slate-600">
            Merchants ask here to move their settlement account. The merchant can&apos;t take payments while a request is
            pending, so decide promptly. Approving switches where their customer payments are credited — confirm the new
            account belongs to the merchant first.
          </CardDescription>
          <div className="relative w-full sm:w-72 pt-2">
            <Search className="absolute left-3 top-1/2 mt-1 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <Input
              placeholder="Search by merchant name..."
              className="h-10 rounded-2xl border-black/10 bg-white pl-9"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {filtered.length === 0 ? (
            <div className="h-40 flex items-center justify-center text-sm text-muted-foreground">
              No account number change requests found.
            </div>
          ) : (
            <div className="divide-y divide-black/5">
              {filtered.map((req) => {
                const isActing = actingId === req.id
                return (
                  <div key={req.id} className="p-4 md:p-5 flex flex-col md:flex-row md:items-center gap-3 md:gap-6">
                    <div className="flex-1 min-w-0 stack-y-1">
                      <div className="flex items-center gap-2">
                        <p className="text-sm font-semibold text-slate-900">{req.merchantName}</p>
                        <StatusBadge status={req.status} />
                      </div>
                      <p className="text-xs font-mono text-slate-600">
                        {req.previousAccountNumber} →{" "}
                        <span className="font-bold text-slate-900">{req.requestedAccountNumber}</span>
                      </p>
                      <p className="text-xs text-slate-500">{req.reason || "No reason provided."}</p>
                      <p className="text-[10px] uppercase tracking-wide text-slate-400">
                        Requested by {req.requestedByName || "merchant"} · {new Date(req.createdAt).toLocaleString()}
                        {req.checkerName && ` · ${req.status === "APPROVED" ? "Approved" : "Rejected"} by ${req.checkerName}`}
                      </p>
                      {req.status === "REJECTED" && req.comments && (
                        <p className="text-xs text-rose-600">{req.comments}</p>
                      )}
                    </div>

                    {req.status === "PENDING" && (
                      <div className="flex items-center gap-2 shrink-0">
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-9 rounded-2xl border-black/10 bg-white hover:bg-rose-50 hover:text-rose-700 hover:border-rose-200"
                          disabled={isActing}
                          onClick={() => {
                            setComments("")
                            setRejecting(req)
                          }}
                        >
                          Reject
                        </Button>
                        <Button size="sm" className="h-9 rounded-2xl" disabled={isActing} onClick={() => decide(req, "approve")}>
                          {isActing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : "Approve"}
                        </Button>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={!!rejecting} onOpenChange={(open) => !open && setRejecting(null)}>
        <DialogContent className="max-w-md rounded-2xl">
          <DialogHeader>
            <DialogTitle>Reject account change</DialogTitle>
            <DialogDescription>
              {rejecting?.merchantName} will see this reason on their configuration page.
            </DialogDescription>
          </DialogHeader>
          <div className="stack-y-2">
            <Label htmlFor="rejectComments">Reason</Label>
            <Textarea id="rejectComments" rows={3} maxLength={500} value={comments} onChange={(e) => setComments(e.target.value)} />
          </div>
          <DialogFooter>
            <Button variant="outline" className="rounded-2xl" onClick={() => setRejecting(null)}>Cancel</Button>
            <Button
              className="rounded-2xl"
              disabled={!comments.trim() || actingId === rejecting?.id}
              onClick={async () => {
                if (rejecting && (await decide(rejecting, "reject", comments.trim()))) setRejecting(null)
              }}
            >
              Reject
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
