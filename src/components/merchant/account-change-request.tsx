"use client"

import { useCallback, useEffect, useState } from "react"
import { Clock, Edit3, Loader2, XCircle } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { useToast } from "@/hooks/use-toast"
import { getAccountNumberValidationError, sanitizeAccountNumberInput } from "@/lib/account-number"

type ChangeRequest = {
  id: string
  requestedAccountNumber: string
  status: "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED"
  comments: string | null
  createdAt: string
  checkedAt: string | null
}

/**
 * Under the read-only account number: lets the merchant's account admin ask
 * the bank to change it, and shows where that request stands.
 */
export function AccountChangeRequest({
  merchantId,
  currentAccountNumber,
  canRequest,
}: {
  merchantId: string
  currentAccountNumber: string
  canRequest: boolean
}) {
  const { toast } = useToast()
  const [pending, setPending] = useState<ChangeRequest | null>(null)
  const [last, setLast] = useState<ChangeRequest | null>(null)
  const [open, setOpen] = useState(false)
  const [accountNumber, setAccountNumber] = useState("")
  const [reason, setReason] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const response = await fetch(`/api/merchants/${merchantId}/account-change`).catch(() => null)
    if (!response?.ok) return
    const data = await response.json()
    setPending(data.pending)
    setLast(data.last)
  }, [merchantId])

  useEffect(() => {
    load()
  }, [load])

  const submit = async () => {
    const formatError = getAccountNumberValidationError(accountNumber)
    if (formatError) return setError(formatError)
    if (accountNumber === currentAccountNumber) return setError("This is already your account number.")
    if (!reason.trim()) return setError("Please give a reason for the change.")

    setBusy(true)
    setError(null)
    try {
      const response = await fetch(`/api/merchants/${merchantId}/account-change`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "request", accountNumber, reason: reason.trim() }),
      })
      if (!response.ok) {
        const data = await response.json().catch(() => ({}))
        return setError(data.error || "Could not send the request.")
      }
      setOpen(false)
      toast({ title: "Request sent", description: "The bank will review your new account number." })
      load()
    } finally {
      setBusy(false)
    }
  }

  const cancel = async () => {
    setBusy(true)
    try {
      const response = await fetch(`/api/merchants/${merchantId}/account-change`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "cancel" }),
      })
      if (response.ok) {
        toast({ title: "Request cancelled" })
        load()
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      {pending ? (
        <div className="flex flex-col gap-2 rounded-2xl border border-amber-200 bg-amber-50/70 p-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-2 text-xs text-[#5b371f]">
            <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
            <span>
              Change to <span className="font-mono font-semibold">{pending.requestedAccountNumber}</span> is waiting for
              bank approval. <span className="font-semibold">All new payments are paused</span> until the bank approves or
              rejects it, or you cancel the request.
            </span>
          </div>
          {canRequest && (
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={cancel}
              className="h-8 shrink-0 text-[11px] font-bold text-rose-600 hover:bg-rose-50 hover:text-rose-700"
            >
              <XCircle className="mr-1 h-3.5 w-3.5" /> Cancel request
            </Button>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-xs text-muted-foreground">
            {canRequest
              ? "To change it, send a request — the bank approves it before payments go to the new account."
              : "Only account admins can request a change to the account number."}
          </p>
          {canRequest && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setAccountNumber("")
                setReason("")
                setError(null)
                setOpen(true)
              }}
              className="h-8 shrink-0 text-[11px] font-bold text-amber-600 hover:bg-amber-50 hover:text-amber-700"
            >
              <Edit3 className="mr-1 h-3.5 w-3.5" /> Request change
            </Button>
          )}
        </div>
      )}

      {!pending && last?.status === "REJECTED" && (
        <p className="text-xs text-rose-600">
          Your request to change to {last.requestedAccountNumber} was rejected
          {last.comments ? `: ${last.comments}` : "."}
        </p>
      )}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-md rounded-2xl border-none bg-white shadow-2xl">
          <DialogHeader>
            <DialogTitle className="text-xl font-bold text-slate-900">Change Account Number</DialogTitle>
            <DialogDescription className="text-slate-500">
              Customer payments will go to the new account once the bank approves it. Until the bank decides,
              you won&apos;t be able to receive any new payments.
            </DialogDescription>
          </DialogHeader>
          <div className="stack-y-4">
            <div className="stack-y-2">
              <Label htmlFor="newAccountNumber">New Account Number</Label>
              <Input
                id="newAccountNumber"
                inputMode="numeric"
                maxLength={13}
                placeholder="7000123456789"
                value={accountNumber}
                onChange={(e) => setAccountNumber(sanitizeAccountNumberInput(e.target.value))}
                className="h-11 rounded-2xl"
              />
            </div>
            <div className="stack-y-2">
              <Label htmlFor="changeReason">Reason</Label>
              <Textarea
                id="changeReason"
                maxLength={500}
                rows={3}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                className="rounded-2xl"
              />
            </div>
            {error && <p className="text-xs text-rose-600">{error}</p>}
          </div>
          <DialogFooter className="gap-3 pt-2 sm:flex-row">
            <Button variant="outline" onClick={() => setOpen(false)} className="flex-1 rounded-xl border-slate-200 text-slate-700 hover:bg-slate-50">
              Cancel
            </Button>
            <Button
              onClick={submit}
              disabled={busy}
              className="flex-1 rounded-xl border border-white/20 bg-linear-to-r from-[#f8b513] to-[#754319] text-white hover:opacity-95"
            >
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Send for Approval
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
