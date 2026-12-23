"use client"

import { use, useCallback, useEffect, useMemo, useState, type ComponentType } from "react"
import Link from "next/link"
import Image from "next/image"
import { z } from "zod"
import { Building2, CheckCircle2, ChevronLeft, Loader2, Save, User, Eye, EyeOff, Gift, QrCode, RefreshCw, Download, RotateCw, ListChecks, Package, Speaker, ClipboardList, Award, Upload, ImageIcon } from "lucide-react"
import { CashbackTab } from "@/components/merchant/cashback-tab"
import { EligibleCustomersTab } from "@/components/merchant/eligible-customers-tab"
import { ItemsTab } from "@/components/merchant/items-tab"
import { SoundDevicesTab } from "@/components/merchant/sound-devices-tab"
import { OrdersTab } from "@/components/merchant/orders-tab"
import { LoyaltyTab } from "@/components/merchant/loyalty-tab"
import { AccountChangeRequest } from "@/components/merchant/account-change-request"
import { useAuth } from "@/lib/auth-context"
import { QRCodeCanvas } from "qrcode.react"
import { Switch } from "@/components/ui/switch"
import {
  downloadQrFromCanvasElement,
  downloadQrFromSvgElement,
  triggerBlobDownload,
} from "@/lib/qr-download"
import { resolveAbsoluteImageUrl, useQrLogoImageSettings } from "@/lib/qr-logo"

import type { Merchant } from "@/lib/db"
import { useMerchantPortalRole } from "@/components/merchant/merchant-portal-shell"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Progress } from "@/components/ui/progress"
import { Badge } from "@/components/ui/badge"
import { useToast } from "@/hooks/use-toast"
import { PasswordStrength } from "@/components/auth/password-strength"
import { validatePassword } from "@/lib/password-policy"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"

const callbackUrlSchema = z
  .string()
  .min(1, { message: "Callback URL is required." })
  .url({ message: "Enter a valid URL including protocol (https://...)." })

type FormData = {
  companyName: string
  accountNumber: string
  callbackUrl: string
}

type ProfileData = {
  username: string
  currentPassword: string
  newPassword: string
  confirmPassword: string
}

type TabValue = "system" | "profile" | "cashback" | "eligibility" | "items" | "orders" | "loyalty" | "sound"

// shortLabel is what phones show, so more tabs fit across the screen.
const TABS: { value: TabValue; label: string; shortLabel: string; icon: ComponentType<{ className?: string }> }[] = [
  { value: "system", label: "System Configuration", shortLabel: "System", icon: Building2 },
  { value: "profile", label: "Profile & Security", shortLabel: "Profile", icon: User },
  { value: "cashback", label: "Cashback", shortLabel: "Cashback", icon: Gift },
  { value: "eligibility", label: "Eligible Customers", shortLabel: "Eligibility", icon: ListChecks },
  { value: "items", label: "Items", shortLabel: "Items", icon: Package },
  { value: "orders", label: "Orders", shortLabel: "Orders", icon: ClipboardList },
  { value: "loyalty", label: "Loyalty", shortLabel: "Loyalty", icon: Award },
  { value: "sound", label: "Sound Devices", shortLabel: "Sound", icon: Speaker },
]

const QR_DISPLAY_SIZE = 200
const QR_DOWNLOAD_SIZE = 1024

export default function MerchantConfigurationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params)
  const role = useMerchantPortalRole()
  const { toast } = useToast()
  const { refresh } = useAuth()

  const [merchant, setMerchant] = useState<Merchant | null>(null)
  const [isLogoUploading, setIsLogoUploading] = useState(false)
  const [logoInputKey, setLogoInputKey] = useState(0)
  const [formData, setFormData] = useState<FormData>({
    companyName: "",
    accountNumber: "",
    callbackUrl: "",
  })
  const [initialFormData, setInitialFormData] = useState<FormData>({
    companyName: "",
    accountNumber: "",
    callbackUrl: "",
  })
  const [profileData, setProfileData] = useState<ProfileData>({
    username: "",
    currentPassword: "",
    newPassword: "",
    confirmPassword: "",
  })
  const [initialProfileData, setInitialProfileData] = useState<ProfileData>({
    username: "",
    currentPassword: "",
    newPassword: "",
    confirmPassword: "",
  })
  const [activeTab, setActiveTab] = useState<TabValue>("system")
  const [showPasswords, setShowPasswords] = useState({
    current: false,
    new: false,
    confirm: false,
  })
  const [errors, setErrors] = useState<Partial<Record<keyof FormData | keyof ProfileData, string>>>({})
  const [isSaving, setIsSaving] = useState(false)
  const [saveConfirmed, setSaveConfirmed] = useState(false)
  const [editingLimits, setEditingLimits] = useState(false)
  // Limits as the admin set them, plus today's successful payments counted against them.
  const [limitsUsage, setLimitsUsage] = useState<{
    dailyLimit: number
    dailyCountLimit: number
    transactionLimit: number
    todayAmount: number
    todayCount: number
  } | null>(null)
  const [qrConfig, setQrConfig] = useState<{
    qrEnabled: boolean
    qrLogoUrl: string | null
    merchantLogoUrl?: string | null
    activeQr: { token: string } | null
  }>({
    qrEnabled: false,
    qrLogoUrl: null,
    activeQr: null
  })
  const [isQrLoading, setIsQrLoading] = useState(false)
  const [isDownloadingQr, setIsDownloadingQr] = useState(false)
  const [showRegenConfirm, setShowRegenConfirm] = useState(false)

  const qrUrl = useMemo(() => {
    if (!qrConfig?.activeQr?.token) return ""
    const origin = (
      process.env.NEXT_PUBLIC_BASE_URL?.replace(/\/$/, "") ||
      (typeof window !== "undefined" ? window.location.origin : "")
    )
    return `${origin}/pay/merchant/${qrConfig.activeQr.token}`
  }, [qrConfig?.activeQr?.token])

  const isQrLogoEnabled = !!qrConfig.qrLogoUrl

  const qrLogoSrc = useMemo(() => {
    if (!isQrLogoEnabled) return null
    if (qrConfig.qrLogoUrl === "use-merchant-logo") {
      return merchant?.logoUrl ?? qrConfig.merchantLogoUrl ?? null
    }
    return qrConfig.qrLogoUrl || (merchant?.logoUrl ?? qrConfig.merchantLogoUrl ?? null)
  }, [isQrLogoEnabled, qrConfig.qrLogoUrl, qrConfig.merchantLogoUrl, merchant?.logoUrl])

  const qrDisplayLogoSettings = useQrLogoImageSettings(qrLogoSrc)

  useEffect(() => {
    const fetchQrConfig = async () => {
      try {
        const response = await fetch(`/api/merchants/${id}/qr`)
        if (response.ok) {
          const data = await response.json()
          setQrConfig(data)
        }
      } catch (error) {
        console.error('Failed to fetch QR config:', error)
      }
    }
    fetchQrConfig()
  }, [id])

  useEffect(() => {
    const fetchMerchant = async () => {
      try {
        const response = await fetch(`/api/merchants/${id}`)
        if (response.ok) {
          const m = await response.json()
          setMerchant(m)
          const next = {
            companyName: m.name ?? "",
            accountNumber: m.accountNumber ?? "",
            callbackUrl: m.callbackUrl ?? "",
          }
          setFormData(next)
          setInitialFormData(next)
          fetch(`/api/merchants/${id}/limits-usage`)
            .then((r) => (r.ok ? r.json() : null))
            .then((u) => u && setLimitsUsage(u))
            .catch(() => {})
          setProfileData(prev => ({
            ...prev,
            username: m.contactUsername || "",
          }))
          setInitialProfileData(prev => ({
            ...prev,
            username: m.contactUsername || "",
          }))
        }
      } catch (error) {
        console.error('Failed to fetch merchant:', error)
      }
    }
    fetchMerchant()
  }, [id])

  const canEdit = role === "account_admin"

  const hasSystemChanges = useMemo(() => {
    return (
      formData.companyName !== initialFormData.companyName ||
      formData.accountNumber !== initialFormData.accountNumber ||
      formData.callbackUrl !== initialFormData.callbackUrl
    )
  }, [formData, initialFormData])

  const hasProfileChanges = useMemo(() => {
    return (
      profileData.username !== initialProfileData.username ||
      profileData.currentPassword ||
      profileData.newPassword ||
      profileData.confirmPassword
    )
  }, [profileData, initialProfileData])

  const validateSystem = () => {
    const nextErrors: Partial<Record<keyof FormData, string>> = {}

    if (!formData.companyName.trim()) nextErrors.companyName = "Company Name is required."

    // callbackUrl is optional for this page and not currently editable in the UI.
    if (formData.callbackUrl.trim()) {
      const parsed = callbackUrlSchema.safeParse(formData.callbackUrl.trim())
      if (!parsed.success) {
        nextErrors.callbackUrl = parsed.error.issues[0]?.message ?? "Invalid Callback URL."
      }
    }

    return nextErrors
  }

  const validateProfile = () => {
    const nextErrors: Partial<Record<keyof ProfileData, string>> = {}

    const username = profileData.username.trim()
    if (!username) {
      nextErrors.username = "Username is required."
    } else {
      const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(username)
      const isPhone = /^\+?[\d\s\-\(\)]+$/.test(username)
      if (!isEmail && !isPhone) {
        nextErrors.username = "Use a valid email address or phone number."
      }
    }

    if (profileData.newPassword) {
      if (!profileData.currentPassword) {
        nextErrors.currentPassword = "Current password is required to set a new password."
      }
      
      const policy = validatePassword(profileData.newPassword)
      if (!policy.valid) {
        nextErrors.newPassword = policy.errors[0] ?? "Password does not meet policy requirements."
      }
      
      if (profileData.newPassword !== profileData.confirmPassword) {
        nextErrors.confirmPassword = "Passwords do not match."
      }
    }

    return nextErrors
  }

  const handleSaveSystem = async () => {
    if (!canEdit || !merchant || !hasSystemChanges || isSaving) return

    const nextErrors = validateSystem()
    setErrors(nextErrors)
    setSaveConfirmed(false)
    if (Object.keys(nextErrors).length > 0) return

    try {
      setIsSaving(true)

      const updatePayload: any = {
        name: formData.companyName.trim(),
      }

      if (formData.callbackUrl.trim()) {
        updatePayload.callbackUrl = formData.callbackUrl.trim()
      }

      const response = await fetch(`/api/merchants/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updatePayload)
      })

      if (response.ok) {
        const refreshed = await response.json()
        setMerchant(refreshed)
        const synced = {
          companyName: refreshed.name ?? "",
          accountNumber: refreshed.accountNumber ?? "",
          callbackUrl: refreshed.callbackUrl ?? "",
        }
        setFormData(synced)
        setInitialFormData(synced)
        setSaveConfirmed(true)
        toast({
          title: "System configuration saved",
          description: "Your business and integration settings were updated successfully.",
        })
        window.setTimeout(() => setSaveConfirmed(false), 2800)
      } else {
        throw new Error('Failed to save configuration')
      }
    } catch (error) {
      toast({
        variant: "destructive",
        title: "Save Failed",
        description: "Could not update your configuration at this time."
      })
    } finally {
      setIsSaving(false)
    }
  }

  const fetchMerchantProfile = async (): Promise<Merchant | null> => {
    try {
      const response = await fetch(`/api/merchants/${id}`)
      if (!response.ok) return null
      const m = (await response.json()) as Merchant
      setMerchant(m)
      return m
    } catch {
      return null
    }
  }

  const handleQrAction = async (action: "generate" | "regenerate" | "toggle-logo") => {
    if (!canEdit || isQrLoading) return
    setIsQrLoading(true)

    try {
      const payload: Record<string, unknown> = {}
      if (action === "generate") {
        payload.qrEnabled = true
      } else if (action === "regenerate") {
        payload.regenerate = true
      } else if (action === "toggle-logo") {
        if (qrConfig.qrLogoUrl) {
          payload.qrLogoUrl = null
        } else {
          const profile = merchant?.logoUrl ? merchant : await fetchMerchantProfile()
          const logoUrl = profile?.logoUrl
          if (!logoUrl) {
            toast({
              variant: "destructive",
              title: "No merchant logo",
              description: "Upload a business logo in your profile before enabling it on the QR code.",
            })
            return
          }
          payload.qrLogoUrl = "use-merchant-logo"
        }
      }

      const response = await fetch(`/api/merchants/${id}/qr`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      })

      if (response.ok) {
        const data = await response.json()
        if (action === "regenerate") {
          setQrConfig(prev => ({ ...prev, activeQr: data.activeQr }))
        } else {
          // Refetch to get latest state
          const refreshed = await fetch(`/api/merchants/${id}/qr`).then(r => r.json())
          setQrConfig(refreshed)
        }
        toast({
          title: action === "regenerate" ? "QR Code Regenerated" : "QR Configuration Updated",
          description: "Your payment QR code settings have been updated.",
        })
      }
    } catch (error) {
      toast({
        variant: "destructive",
        title: "QR Action Failed",
        description: "Could not process QR request."
      })
    } finally {
      setIsQrLoading(false)
    }
  }

  const handleSaveProfile = async () => {
    if (!canEdit || !merchant || !hasProfileChanges || isSaving) return

    const nextErrors = validateProfile()
    setErrors(nextErrors)
    setSaveConfirmed(false)
    if (Object.keys(nextErrors).length > 0) return

    try {
      setIsSaving(true)

      const updateData: any = {
        contactUsername: profileData.username.trim(),
      }

      if (profileData.newPassword) {
        updateData.currentPassword = profileData.currentPassword
        updateData.newPassword = profileData.newPassword
      }

      const response = await fetch(`/api/merchants/${id}/profile`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updateData)
      })

      if (response.ok) {
        const refreshed = await response.json()
        
        // Update session to reflect new email or name if changed
        await refresh()

        setProfileData(prev => ({
          ...prev,
          username: refreshed.contactUsername || prev.username,
          currentPassword: "",
          newPassword: "",
          confirmPassword: "",
        }))
        setInitialProfileData(prev => ({
          ...prev,
          username: refreshed.contactUsername || prev.username,
          currentPassword: "",
          newPassword: "",
          confirmPassword: "",
        }))
        setSaveConfirmed(true)
        toast({
          title: "Profile updated",
          description: "Your profile and security settings were updated successfully.",
        })
        window.setTimeout(() => setSaveConfirmed(false), 2800)
      } else {
        throw new Error('Failed to update profile')
      }
    } catch (error) {
      toast({
        variant: "destructive",
        title: "Update Failed",
        description: "Could not update your profile at this time."
      })
    } finally {
      setIsSaving(false)
    }
  }

  const handleLogoUpload = async (file: File) => {
    if (!merchant) return
    setIsLogoUploading(true)
    try {
      const fd = new FormData()
      fd.append("file", file)
      const up = await fetch("/api/uploads/merchant-logo", { method: "POST", body: fd })
      const upData = await up.json().catch(() => ({}))
      if (!up.ok) throw new Error(upData?.error || "Logo upload failed")

      const logoUrl = upData.url as string
      const res = await fetch(`/api/merchants/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ logoUrl }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error || "Could not save logo")

      setMerchant(data)
      if (qrConfig.qrLogoUrl) {
        const refreshed = await fetch(`/api/merchants/${id}/qr`).then((r) => r.json())
        setQrConfig(refreshed)
      }
      toast({ title: "Logo updated", description: "Your merchant logo will appear on hosted payment pages." })
    } catch (e: any) {
      toast({ variant: "destructive", title: "Logo upload failed", description: e?.message || "Try again." })
    } finally {
      setIsLogoUploading(false)
      setLogoInputKey((k) => k + 1)
    }
  }

  const downloadQr = useCallback(async () => {
    if (!merchant) return

    const fileName = `QR-${merchant.name.replace(/[^\w.-]+/g, "_")}.png`
    setIsDownloadingQr(true)

    try {
      const qrElement = document.getElementById("merchant-qr")

      if (qrElement instanceof HTMLCanvasElement) {
        await downloadQrFromCanvasElement(qrElement, {
          fileName,
          outputSize: QR_DOWNLOAD_SIZE,
          waitMs: qrDisplayLogoSettings ? 600 : 100,
        })
        return
      }

      if (qrElement instanceof SVGSVGElement) {
        await downloadQrFromSvgElement(qrElement, {
          fileName,
          outputSize: QR_DOWNLOAD_SIZE,
        })
        return
      }

      const response = await fetch(`/api/merchants/${id}/qr/download`)
      if (!response.ok) {
        throw new Error("Server export failed")
      }
      triggerBlobDownload(await response.blob(), fileName)
    } catch (error) {
      console.error("QR download failed:", error)
      toast({
        variant: "destructive",
        title: "Download Failed",
        description: "Could not export a scannable QR image. Please try again.",
      })
    } finally {
      setIsDownloadingQr(false)
    }
  }, [merchant, qrDisplayLogoSettings, id, toast])

  if (!canEdit) {
    return (
      <Card className="mx-auto max-w-3xl rounded-3xl border-white/60 bg-white/70 shadow-lg backdrop-blur-xs">
        <CardContent className="p-8">
          <p className="font-semibold text-[#5b371f]">Only Account Admin can access Configuration settings.</p>
          <Link href={`/merchant/${id}`} className="mt-3 inline-flex items-center text-sm text-[#754319]">
            <ChevronLeft className="mr-1 h-4 w-4" />
            Back to dashboard
          </Link>
        </CardContent>
      </Card>
    )
  }

  return (
    <div className="mx-auto max-w-5xl stack-y-3 pb-4 md:stack-y-5 md:pb-6">
      <section className="px-1 pt-1 md:rounded-3xl md:border md:border-white/40 md:bg-white/65 md:p-7 md:shadow-xl md:backdrop-blur-md">
        <p className="text-[10px] uppercase tracking-[0.2em] text-[#754319]/70 md:text-xs">Configuration</p>
        <h1 className="mt-1 text-xl font-bold text-[#5b371f] md:mt-2 md:text-3xl">Account Settings</h1>
        <p className="mt-1 text-xs text-[#754319]/70 md:text-sm">
          Manage your system configuration and personal profile in one organized view.
        </p>
      </section>

      <Card className="overflow-hidden rounded-2xl border-white/60 bg-white/70 shadow-md backdrop-blur-xs md:rounded-3xl md:shadow-xl">
        <CardContent className="p-0">
          {/* Tab Navigation */}
          <div className="border-b border-[#754319]/10 bg-white/60 px-1.5 md:px-5">
            <div
              role="tablist"
              aria-label="Configuration sections"
              className="-mb-px flex items-center overflow-x-auto scrollbar-none [&::-webkit-scrollbar]:hidden"
            >
              {TABS.map(({ value, label, shortLabel, icon: Icon }, index) => {
                const active = activeTab === value
                return (
                  <div key={value} className="flex flex-1 shrink-0 items-center">
                    {index > 0 && <span aria-hidden className="h-4 w-px shrink-0 bg-[#754319]/10" />}
                    <button
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setActiveTab(value)}
                      title={label}
                      className={`relative mx-0.5 my-2 flex h-9 w-full items-center justify-center gap-2 whitespace-nowrap rounded-lg px-2.5 text-[13px] md:mx-1 md:px-3 font-medium transition-colors duration-200 after:absolute after:inset-x-3 after:-bottom-2 after:h-0.5 after:rounded-full after:transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[#f8b513]/40 ${
                        active
                          ? "bg-[#fdf6e7] text-[#5b371f] after:bg-[#f8b513]"
                          : "text-[#754319]/60 after:bg-transparent hover:bg-[#fdf6e7]/60 hover:text-[#5b371f]"
                      }`}
                    >
                      <Icon className={`hidden h-4 w-4 shrink-0 md:block ${active ? "text-[#754319]" : "text-[#754319]/50"}`} />
                      <span className="md:hidden">{shortLabel}</span>
                      <span className="hidden md:inline">{label}</span>
                    </button>
                  </div>
                )
              })}
            </div>
          </div>

          <div className="p-3 sm:p-5 md:p-8">
            {activeTab === "system" && (
              <div className="stack-y-3 sm:stack-y-6">
                {/* Transaction Limits Card */}
                <Card className="rounded-2xl border-[#f8b513]/30 bg-linear-to-br from-[#fff9ef] to-[#fdf1d4] shadow-xs">
                  <CardHeader className="p-4 pb-3 sm:p-6 sm:pb-4">
                    <CardTitle className="text-base text-[#5b371f] sm:text-lg">
                      Transaction Limits
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="stack-y-4 p-4 pt-0 sm:p-6 sm:pt-0">
                    {!limitsUsage ? (
                      <div className="flex justify-center py-4">
                        <Loader2 className="h-5 w-5 animate-spin text-[#754319]" />
                      </div>
                    ) : (
                      <div className="grid gap-3">
                        <LimitRow
                          label="Daily amount limit"
                          used={limitsUsage.todayAmount}
                          limit={limitsUsage.dailyLimit}
                          format={(n) => `ETB ${n.toLocaleString()}`}
                        />
                        <LimitRow
                          label="Daily payment count limit"
                          used={limitsUsage.todayCount}
                          limit={limitsUsage.dailyCountLimit}
                          format={(n) => n.toLocaleString()}
                        />
                        <LimitRow
                          label="Maximum per payment"
                          limit={limitsUsage.transactionLimit}
                          format={(n) => `ETB ${n.toLocaleString()}`}
                        />
                      </div>
                    )}
                  </CardContent>
                </Card>

                <div className="grid grid-cols-1 gap-3 sm:gap-6 md:grid-cols-[1fr_2fr]">
                  {/* QR Code Section */}
                  <Card className="rounded-2xl border-white/60 bg-white/80 shadow-xs flex flex-col items-center justify-center p-4 text-center sm:p-6">
                    <CardHeader className="pb-4 w-full text-left p-0 mb-4">
                      <CardTitle className="text-base text-[#5b371f] sm:text-lg">
                        Payment QR
                      </CardTitle>
                    </CardHeader>
                    
                    <div className="flex-1 flex flex-col items-center justify-center stack-y-4 w-full">
                      {qrConfig.activeQr ? (
                        <>
                          <div className="relative p-4 bg-white rounded-3xl shadow-md border border-[#f8b513]/20 group">
                            <QRCodeCanvas
                              key={`${qrConfig.activeQr?.token ?? "qr"}-${qrDisplayLogoSettings?.src ?? "plain"}`}
                              id="merchant-qr"
                              value={qrUrl}
                              size={QR_DISPLAY_SIZE}
                              level="H"
                              includeMargin
                              marginSize={4}
                              bgColor="#FFFFFF"
                              fgColor="#000000"
                              imageSettings={qrDisplayLogoSettings}
                            />
                            <button
                              type="button"
                              onClick={downloadQr}
                              disabled={isDownloadingQr}
                              title="Download QR"
                              className="absolute -top-3 -right-3 h-10 w-10 rounded-full bg-white border border-[#f8b513] text-[#f8b513] shadow-lg flex items-center justify-center hover:bg-amber-50 transition-colors disabled:opacity-60"
                            >
                              {isDownloadingQr ? (
                                <Loader2 className="h-5 w-5 animate-spin" />
                              ) : (
                                <Download className="h-5 w-5" />
                              )}
                            </button>
                          </div>

                          <div className="flex items-center justify-between w-full px-2 pt-4 border-t border-white/40">
                            <div className="flex items-center gap-2">
                              <Switch 
                                checked={isQrLogoEnabled} 
                                onCheckedChange={() => handleQrAction("toggle-logo")}
                                disabled={isQrLoading}
                              />
                              <span className="text-xs font-medium text-[#754319]">Enable Logo</span>
                            </div>
                            
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => setShowRegenConfirm(true)}
                              disabled={isQrLoading}
                              className="h-8 text-[11px] font-bold text-amber-600 hover:text-amber-700 hover:bg-amber-50 gap-1.5"
                            >
                              <RefreshCw className={`h-3 w-3 ${isQrLoading ? 'animate-spin' : ''}`} />
                              Regenerate
                            </Button>
                          </div>
                        </>
                      ) : (
                        <div className="flex flex-col items-center justify-center py-10 stack-y-4">
                          <div className="h-20 w-20 rounded-full bg-amber-50 flex items-center justify-center">
                            <QrCode className="h-10 w-10 text-amber-200" />
                          </div>
                          <div className="stack-y-1">
                            <p className="text-sm font-bold text-slate-400">No QR Code generated</p>
                            <p className="text-[11px] text-slate-300">Generate a unique QR for instant payments</p>
                          </div>
                          <Button
                            onClick={() => handleQrAction("generate")}
                            disabled={isQrLoading}
                            className="rounded-2xl border border-white/20 bg-linear-to-r from-[#f8b513] to-[#754319] text-white shadow-xs shadow-amber-950/15 hover:opacity-95"
                          >
                            {isQrLoading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <QrCode className="mr-2 h-4 w-4" />}
                            Generate QR Code
                          </Button>
                        </div>
                      )}
                    </div>
                  </Card>

                  {/* Business Information Card */}
                  <Card className="rounded-2xl border-white/60 bg-white/80 shadow-xs">
                    <CardHeader className="p-4 pb-3 sm:p-6 sm:pb-4">
                      <CardTitle className="text-base text-[#5b371f] sm:text-lg">
                        Business Information
                      </CardTitle>
                    </CardHeader>
                    <CardContent className="stack-y-4 p-4 pt-0 sm:p-6 sm:pt-0">
                      <div className="grid gap-4">
                        <div className="stack-y-2">
                          <Label htmlFor="companyName">Company Name</Label>
                          <Input
                            id="companyName"
                            value={formData.companyName}
                            maxLength={50}
                            onChange={(e) => setFormData((p) => ({ ...p, companyName: e.target.value }))}
                            placeholder="Acme Payments Ltd."
                            className="h-11 rounded-2xl border-[#754319]/15 bg-white"
                          />
                          <p className="text-xs text-muted-foreground">Public business identity shown on payment records and receipts.</p>
                          {errors.companyName && <p className="text-xs text-rose-600">{errors.companyName}</p>}
                        </div>

                        <div className="stack-y-2">
                          <Label htmlFor="accountNumber">Account Number</Label>
                          <Input
                            id="accountNumber"
                            inputMode="numeric"
                            maxLength={13}
                            value={formData.accountNumber}
                            readOnly
                            disabled
                            placeholder="7000123456789"
                            className="h-11 rounded-2xl border-white/60 bg-white/50 text-[#5b371f]/80 cursor-not-allowed"
                          />
                          <AccountChangeRequest merchantId={id} currentAccountNumber={formData.accountNumber} canRequest={canEdit} />
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                </div>

              </div>
            )}

            {activeTab === "profile" && (
              <div className="stack-y-3 sm:stack-y-6">
                {/* Profile Information Card */}
                <Card className="rounded-2xl border-white/60 bg-white/80 shadow-xs">
                  <CardHeader className="p-4 pb-3 sm:p-6 sm:pb-4">
                    <CardTitle className="text-base text-[#5b371f] sm:text-lg">
                      Profile Information
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="stack-y-4 p-4 pt-0 sm:p-6 sm:pt-0">
                    <div className="grid gap-4 md:grid-cols-2 md:gap-6">
                      <div className="stack-y-4">
                      <div className="stack-y-2">
                        <Label htmlFor="username">Email or Phone</Label>
                        <Input
                          id="username"
                          value={profileData.username}
                          maxLength={50}
                          onChange={(e) => setProfileData((p) => ({ ...p, username: e.target.value }))}
                          placeholder="email@example.com or 0912345678"
                          className="h-11 rounded-2xl border-[#754319]/15 bg-white"
                        />
                        <p className="text-xs text-muted-foreground">This is your login username and can be either email or phone.</p>
                        {errors.username && <p className="text-xs text-rose-600">{errors.username}</p>}
                      </div>
                      </div>

                      <div className="min-w-0 rounded-2xl border border-[#754319]/10 bg-white/70 p-3 sm:p-4">
                        <p className="text-xs font-bold uppercase tracking-[0.2em] text-[#754319]/70">Merchant logo</p>
                        <p className="mt-1 text-xs text-muted-foreground">Displayed on hosted payment pages and receipts.</p>

                        <div className="mt-3 flex min-w-0 items-center gap-3 sm:mt-4 sm:gap-4">
                          <div className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-2xl bg-white ring-1 ring-[#754319]/10">
                            {merchant?.logoUrl ? (
                              <Image
                                src={merchant.logoUrl}
                                alt={merchant.name ?? "Merchant logo"}
                                width={56}
                                height={56}
                                className="h-14 w-14 object-cover"
                              />
                            ) : (
                              <ImageIcon className="h-6 w-6 text-[#754319]/30" />
                            )}
                          </div>

                          <div className="min-w-0 flex-1 stack-y-1.5">
                            {/* A real button instead of the browser's file input, which
                                shows a clipped "Choose file No file chosen" on phones. */}
                            <input
                              key={logoInputKey}
                              id="merchantLogo"
                              type="file"
                              accept="image/png,image/jpeg,image/jpg,image/webp"
                              disabled={!canEdit || isLogoUploading}
                              className="sr-only"
                              onChange={(e) => {
                                const f = e.target.files?.[0]
                                if (f) void handleLogoUpload(f)
                              }}
                            />
                            <label
                              htmlFor="merchantLogo"
                              aria-disabled={!canEdit || isLogoUploading}
                              className={`inline-flex h-10 max-w-full items-center gap-2 rounded-xl border border-[#754319]/15 bg-white px-3.5 text-sm font-semibold text-[#5b371f] shadow-xs transition-colors ${
                                !canEdit || isLogoUploading ? "cursor-not-allowed opacity-60" : "cursor-pointer hover:bg-amber-50"
                              }`}
                            >
                              {isLogoUploading ? <Loader2 className="h-4 w-4 shrink-0 animate-spin" /> : <Upload className="h-4 w-4 shrink-0" />}
                              <span className="truncate">{isLogoUploading ? "Uploading..." : merchant?.logoUrl ? "Change logo" : "Upload logo"}</span>
                            </label>
                            <p className="text-[11px] text-muted-foreground">
                              {canEdit ? "PNG / JPG / WEBP, up to 2MB." : "Only account admins can update the logo."}
                            </p>
                          </div>
                        </div>
                      </div>
                    </div>
                  </CardContent>
                </Card>

                {/* Security Settings Card */}
                <Card className="rounded-2xl border-white/60 bg-white/80 shadow-xs">
                  <CardHeader className="p-4 pb-3 sm:p-6 sm:pb-4">
                    <CardTitle className="text-base text-[#5b371f] sm:text-lg">
                      Security Settings
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="stack-y-4 p-4 pt-0 sm:p-6 sm:pt-0">
                    <div className="grid gap-4">
                      <div className="stack-y-2">
                        <Label htmlFor="currentPassword">Current Password</Label>
                        <div className="relative">
                          <Input
                            id="currentPassword"
                            type={showPasswords.current ? "text" : "password"}
                            value={profileData.currentPassword}
                            onChange={(e) => setProfileData((p) => ({ ...p, currentPassword: e.target.value }))}
                            placeholder="Enter current password"
                            className="h-11 rounded-2xl border-[#754319]/15 bg-white pr-10"
                          />
                          <button
                            type="button"
                            onClick={() => setShowPasswords(prev => ({ ...prev, current: !prev.current }))}
                            className="absolute right-3 top-1/2 -translate-y-1/2 text-[#754319]/60 hover:text-[#5b371f]"
                          >
                            {showPasswords.current ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                          </button>
                        </div>
                        {errors.currentPassword && <p className="text-xs text-rose-600">{errors.currentPassword}</p>}
                      </div>

                      <div className="stack-y-2">
                        <Label htmlFor="newPassword">New Password</Label>
                        <div className="relative">
                          <Input
                            id="newPassword"
                            type={showPasswords.new ? "text" : "password"}
                            value={profileData.newPassword}
                            onChange={(e) => setProfileData((p) => ({ ...p, newPassword: e.target.value }))}
                            placeholder="Enter new password"
                            className="h-11 rounded-2xl border-[#754319]/15 bg-white pr-10"
                          />
                          <button
                            type="button"
                            onClick={() => setShowPasswords(prev => ({ ...prev, new: !prev.new }))}
                            className="absolute right-3 top-1/2 -translate-y-1/2 text-[#754319]/60 hover:text-[#5b371f]"
                          >
                            {showPasswords.new ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                          </button>
                        </div>
                        {profileData.newPassword && <PasswordStrength password={profileData.newPassword} />}
                        {errors.newPassword && <p className="text-xs text-rose-600">{errors.newPassword}</p>}
                      </div>

                      <div className="stack-y-2">
                        <Label htmlFor="confirmPassword">Confirm New Password</Label>
                        <div className="relative">
                          <Input
                            id="confirmPassword"
                            type={showPasswords.confirm ? "text" : "password"}
                            value={profileData.confirmPassword}
                            onChange={(e) => setProfileData((p) => ({ ...p, confirmPassword: e.target.value }))}
                            placeholder="Confirm new password"
                            className="h-11 rounded-2xl border-[#754319]/15 bg-white pr-10"
                          />
                          <button
                            type="button"
                            onClick={() => setShowPasswords(prev => ({ ...prev, confirm: !prev.confirm }))}
                            className="absolute right-3 top-1/2 -translate-y-1/2 text-[#754319]/60 hover:text-[#5b371f]"
                          >
                            {showPasswords.confirm ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                          </button>
                        </div>
                        {errors.confirmPassword && <p className="text-xs text-rose-600">{errors.confirmPassword}</p>}
                      </div>
                    </div>
                  </CardContent>
                </Card>
              </div>
            )}

            {activeTab === "cashback" && (
              <CashbackTab merchantId={id} />
            )}

            {activeTab === "eligibility" && (
              <EligibleCustomersTab merchantId={id} />
            )}

            {activeTab === "items" && (
              <ItemsTab merchantId={id} />
            )}

            {activeTab === "orders" && (
              <OrdersTab merchantId={id} merchantName={merchant?.name ?? formData.companyName} canManage={canEdit} />
            )}

            {activeTab === "loyalty" && (
              <LoyaltyTab merchantId={id} canManage={canEdit} />
            )}

            {activeTab === "sound" && (
              <SoundDevicesTab merchantId={id} canManage={canEdit} />
            )}

            {/* Action Buttons */}
            {activeTab !== "cashback" && activeTab !== "eligibility" && activeTab !== "items" && activeTab !== "orders" && activeTab !== "loyalty" && activeTab !== "sound" && (
            <div className="mt-4 flex flex-col gap-3 border-t border-white/60 pt-4 sm:mt-6 sm:flex-row sm:items-center sm:justify-between sm:pt-6">
              <Button
                type="button"
                onClick={activeTab === "system" ? handleSaveSystem : handleSaveProfile}
                disabled={(activeTab === "system" ? !hasSystemChanges : !hasProfileChanges) || isSaving}
                className="rounded-2xl border border-white/20 bg-linear-to-r from-[#f8b513] to-[#754319] text-white shadow-xs shadow-amber-950/15 hover:opacity-95 disabled:opacity-60"
              >
                {isSaving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
                {isSaving ? "Saving..." : "Save Changes"}
              </Button>

              {saveConfirmed && (
                <div className="inline-flex items-center gap-2 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1.5 animate-in fade-in">
                  <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                  <span className="text-xs font-medium text-emerald-700">
                    {activeTab === "system" ? "System configuration saved" : "Profile updated"} successfully
                  </span>
                </div>
              )}

              <Link href={`/merchant/${id}`} className="inline-flex items-center text-xs font-medium text-[#754319]">
                <ChevronLeft className="mr-1 h-3.5 w-3.5" />
                Back to dashboard
              </Link>
            </div>
            )}
          </div>
        </CardContent>
      </Card>
      <AlertDialog open={showRegenConfirm} onOpenChange={setShowRegenConfirm}>
        <AlertDialogContent className="rounded-2xl border-none bg-white shadow-2xl">
          <AlertDialogHeader className="items-center text-center gap-3">
            <div className="w-14 h-14 rounded-full bg-rose-100 flex items-center justify-center">
              <RotateCw className="w-7 h-7 text-rose-600" />
            </div>
            <AlertDialogTitle className="text-xl font-bold text-slate-900">Regenerate QR Code?</AlertDialogTitle>
            <AlertDialogDescription className="text-slate-500">
              This will permanently invalidate the existing QR code. All printed copies will stop working immediately and cannot be reversed.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="sm:flex-row gap-3 pt-2">
            <AlertDialogCancel className="flex-1 rounded-xl border-slate-200 text-slate-700 hover:bg-slate-50">
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={() => handleQrAction("regenerate")}
              className="flex-1 rounded-xl bg-rose-600 hover:bg-rose-700 text-white"
            >
              Yes, Regenerate
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

/** One limit on the Transaction Limits card, with today's usage when it applies. */
function LimitRow({
  label,
  used,
  limit,
  format,
}: {
  label: string
  used?: number
  limit: number
  format: (n: number) => string
}) {
  // Limits are enforced as-is: 0 blocks every payment rather than meaning "unlimited".
  const blocked = limit <= 0
  const percent = used !== undefined && limit > 0 ? Math.min(100, (used / limit) * 100) : 0
  return (
    <div className="stack-y-1.5">
      <div className="flex items-center justify-between gap-4">
        <Label className="text-sm font-medium text-[#5b371f]">{label}</Label>
        <span className={`shrink-0 text-right text-sm font-bold ${blocked ? "text-rose-600" : "text-[#5b371f]"}`}>
          {blocked ? "Not set — payments blocked" : used !== undefined ? `${format(used)} of ${format(limit)}` : format(limit)}
        </span>
      </div>
      {used !== undefined && !blocked && (
        <div className="flex items-center gap-3">
          <Progress value={percent} className="h-1.5 flex-1 bg-white/60" />
          <span className="shrink-0 text-[11px] text-[#754319]/70">
            {used >= limit ? "Limit reached" : `${format(limit - used)} left`}
          </span>
        </div>
      )}
    </div>
  )
}
