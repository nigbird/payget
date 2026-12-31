import { redirect } from "next/navigation"
import { resolveEncryptedToken } from "@/app/api/payments/_shared"
import { YagoutApiError } from "@/lib/yagout-api"
import { openYagoutCheckout, type YagoutCheckout } from "@/lib/yagout-checkout"

/**
 * The payment link for YagoutPay: opens a checkout session and sends the
 * customer to it. Only problems are ever shown here.
 */

export const dynamic = "force-dynamic"

type PageProps = { params: Promise<{ token: string }> }

function Shell({ title, message }: { title: string; message: string }) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-[#FFFDF7] px-4">
      <div className="w-full max-w-md rounded-2xl border border-black/5 bg-white p-8 text-center shadow-xs">
        <h1 className="text-lg font-bold text-slate-900">{title}</h1>
        <p className="pt-2 text-sm text-slate-500">{message}</p>
      </div>
    </main>
  )
}

export default async function YagoutHandoffPage({ params }: PageProps) {
  const { token } = await params

  const resolved = await resolveEncryptedToken(token)
  if (!resolved.ok) {
    return <Shell title="This payment link cannot be used" message={resolved.error} />
  }

  const { tx } = resolved
  if (tx.paymentMethod !== "YAGOUT") {
    return (
      <Shell title="Wrong payment type" message="This link was not raised as a YagoutPay payment." />
    )
  }

  let checkout: YagoutCheckout
  try {
    const baseUrl = (process.env.NEXT_PUBLIC_BASE_URL ?? "").replace(/\/$/, "")
    if (!baseUrl.startsWith("https://")) throw new Error("NEXT_PUBLIC_BASE_URL must be an https URL")
    checkout = await openYagoutCheckout(tx, baseUrl)
  } catch (error) {
    console.error("[YAGOUT] Could not open checkout", { transactionReference: tx.transactionReference, error })
    const badPhone =
      error instanceof YagoutApiError &&
      (error.code === "customer_phone_required" || error.code === "invalid_mobile")
    return badPhone ? (
      <Shell
        title="A valid phone number is needed"
        message="YagoutPay did not accept the phone number on this payment. Please ask the merchant for a new payment link."
      />
    ) : (
      <Shell
        title="YagoutPay could not be opened"
        message="Nothing has been charged. Please refresh this page to try again."
      />
    )
  }

  // redirect() works by throwing, so it must stay outside the try above.
  if (checkout.kind === "redirect") redirect(checkout.url)
  redirect(`/pay/yagout/result?ref=${encodeURIComponent(tx.transactionReference)}`)
}
