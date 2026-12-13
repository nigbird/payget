import { NextRequest, NextResponse } from "next/server"
import { jwtVerify } from "jose"
import { decryptAccessTokenFromCookie, accessTokenCookieName } from "@/lib/access-token-cookie"
import { canOpenDashboard } from "@/lib/dashboard-permissions"
import { refreshTokenCookieName } from "@/lib/refresh-token-cookie"

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function getAccessSecret() {
  const s = process.env.ACCESS_TOKEN_SECRET
  if (!s) throw new Error("Missing ACCESS_TOKEN_SECRET")
  return new TextEncoder().encode(s)
}

async function resolveUserFromRequest(req: NextRequest): Promise<{
  isLoggedIn: boolean
  role: string | null
  permissions: string[]
  sid: string | null
} | null> {
  try {
    const raw = req.cookies.get(accessTokenCookieName())?.value
    if (!raw) return null
    const jwt = await decryptAccessTokenFromCookie(raw)
    if (!jwt) return null
    const { payload } = await jwtVerify(jwt, getAccessSecret(), { algorithms: ["HS256"] })
    const role = typeof payload.role === "string" ? payload.role : null
    const permissions = Array.isArray(payload.permissions) ? (payload.permissions as string[]) : []
    const sid = typeof (payload as any).sid === "string" ? (payload as any).sid as string : null
    return { isLoggedIn: true, role, permissions, sid }
  } catch {
    return null
  }
}

// Behind this deployment's reverse proxy, req.url's host resolves to the public
// hostname, so a loopback fetch built from it forces the server to call back out
// to itself through the proxy/WAF instead of hitting itself directly — a call
// that can fail even though the app is perfectly healthy. request-security.ts's
// requireCsrf hits the same problem and already prefers a configured app URL
// over anything request-derived; reuse that here instead of req.url.
// On a deployed server those vars hold the PUBLIC origin (requireCsrf needs it),
// which routes this loopback back through the proxy/WAF and fails — every page
// load then bounces to /login. INTERNAL_APP_URL (e.g. http://127.0.0.1:4002)
// points the loopback at the app process directly and takes precedence.
function internalBaseUrl(req: NextRequest): string {
  const configured =
    process.env.INTERNAL_APP_URL ||
    process.env.AUTH_URL || process.env.NEXTAUTH_URL || process.env.NEXT_PUBLIC_BASE_URL || process.env.APP_URL
  if (configured) {
    try {
      return new URL(configured).toString()
    } catch {
      // fall through to req.url below
    }
  }
  return req.url
}

async function validateSessionFromMiddleware(req: NextRequest): Promise<boolean> {
  const validateUrl = new URL("/api/auth/validate-session", internalBaseUrl(req))
  const cookie = req.headers.get("cookie") ?? ""

  // One retry absorbs a single transient blip in this same-deployment call; any
  // failure beyond that fails closed so a revoked/expired session can't ride out
  // a validation-service outage (CWE-636 — see VA-009).
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(validateUrl.toString(), {
        headers: { cookie },
        signal: AbortSignal.timeout(3000),
      })
      return res.ok
    } catch (e) {
      // fall through to retry, or fail closed below
      if (attempt === 1) {
        console.error("[middleware] session validation call to %s failed:", validateUrl.origin, e)
      }
    }
  }
  return false
}

// ---------------------------------------------------------------------------
// Proxy (Next 16 name for middleware)
// ---------------------------------------------------------------------------

export async function proxy(req: NextRequest) {
  const nonce = btoa(crypto.randomUUID())
  const cspHeader = `
    default-src 'self';
    script-src 'self' 'nonce-${nonce}' 'strict-dynamic';
    style-src 'self' 'nonce-${nonce}';
    style-src-attr 'unsafe-inline';
    img-src 'self' blob: data:;
    font-src 'self' data:;
    connect-src 'self';
    worker-src 'self';
    object-src 'none';
    base-uri 'self';
    form-action 'self' https://*.yagoutpay.com;
    frame-ancestors 'none';
    block-all-mixed-content;
    upgrade-insecure-requests;
  `.replace(/\s{2,}/g, " ").trim()

  const requestHeaders = new Headers(req.headers)
  requestHeaders.set("x-nonce", nonce)
  requestHeaders.set("Content-Security-Policy", cspHeader)

  const { nextUrl } = req
  const pathname = nextUrl.pathname

  const isMerchantRoute = pathname.startsWith("/merchant")
  const isAdminRoute =
    pathname.startsWith("/admin") ||
    pathname.startsWith("/maker") ||
    pathname.startsWith("/checker") ||
    pathname.startsWith("/head-office")

  // Routes reachable without a session, listed by path only.
  // blanket `searchParams.has("token")` clause: magic links are opaque /l/<token>
  // paths now (see generate*Link in lib/notifications.ts), and the two pages that
  // still take ?token= are named explicitly below. A query-param exemption would
  // let any URL skip the session-revocation check and page-level RBAC further down.
  const isAuthExemptRoute =
    pathname === "/merchant/review-update" ||
    pathname === "/merchant/setup-password" ||
    pathname.startsWith("/pay/") ||
    pathname.startsWith("/l/") ||
    pathname === "/session-resume" ||
    // Sound devices authenticate with their own device token (see lib/sound-devices),
    // not a session — a counter speaker must outlive the 5-minute idle logout.
    pathname === "/speaker"

  const isAuthRoute =
    pathname.startsWith("/login") ||
    pathname.startsWith("/register") ||
    pathname.startsWith("/forgot-password") ||
    pathname.startsWith("/reset-password") ||
    pathname.startsWith("/pay/") ||
    pathname.startsWith("/l/") ||
    pathname === "/speaker"

  const auth = await resolveUserFromRequest(req)
  let isLoggedIn = auth?.isLoggedIn ?? false
  const userRole = auth?.role ?? null
  const userPermissions = auth?.permissions ?? []
  const userSid = auth?.sid ?? null

  // Validate the ActiveSession in the DB for every protected page navigation.
  // This ensures that when a session is revoked (e.g. concurrent login limit reached),
  // the old device is blocked from navigating even before its JWT expires.
  // Applies to SALES sessions too; only legacy tokens without a sid skip this check.
  if (isLoggedIn && userSid && !isAuthExemptRoute) {
    const sessionValid = await validateSessionFromMiddleware(req)
    if (!sessionValid) {
      isLoggedIn = false
    }
  }

  // Helpers for building redirect responses with security headers.
  function redirect(url: string) {
    const res = NextResponse.redirect(new URL(url, req.url))
    res.headers.set("Content-Security-Policy", cspHeader)
    res.headers.set("X-Frame-Options", "DENY")
    return res
  }

  // No usable access token doesn't mean the session is over: the 5-minute
  // access cookie may have lapsed a moment before this click, the session check
  // above may have hit a transient failure, or the browser came from another
  // site (YagoutPay's return, an emailed link), where SameSite=Strict cookies
  // are withheld from the first request. /session-resume refreshes from a
  // same-site fetch and comes back, or goes to login if the refresh is
  // rejected — the requested page is still never served without a session.
  const mayResumeSession =
    !!req.cookies.get(refreshTokenCookieName())?.value ||
    req.headers.get("sec-fetch-site") === "cross-site"
  function resumeSession() {
    const next = new URL(nextUrl.toString())
    next.searchParams.delete("_rsc")
    const resumeUrl = new URL("/session-resume", req.url)
    resumeUrl.searchParams.set("next", next.pathname + next.search)
    return redirect(resumeUrl.toString())
  }

  if (isAdminRoute && !isLoggedIn && !isAuthExemptRoute) {
    if (pathname === "/login") return
    if (pathname.startsWith("/api/")) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }
    if (mayResumeSession) return resumeSession()
    return redirect("/login")
  }

  if (isMerchantRoute && !isLoggedIn && !isAuthExemptRoute) {
    if (pathname === "/login/merchant") return
    if (pathname.startsWith("/api/")) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }
    if (mayResumeSession) return resumeSession()
    const loginUrl = new URL("/login/merchant", req.url)
    loginUrl.searchParams.set("callbackUrl", pathname)
    const res = NextResponse.redirect(loginUrl)
    res.headers.set("Content-Security-Policy", cspHeader)
    res.headers.set("X-Frame-Options", "DENY")
    return res
  }

  if (!isLoggedIn && !isAuthRoute && !isAuthExemptRoute) {
    if (pathname.startsWith("/api/")) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }
    if (mayResumeSession && pathname !== "/") return resumeSession()
    return redirect("/login")
  }

  if (isLoggedIn) {
    if (isAuthExemptRoute) {
      const res = NextResponse.next({ request: { headers: requestHeaders } })
      res.headers.set("Content-Security-Policy", cspHeader)
      res.headers.set("X-Frame-Options", "DENY")
      return res
    }

    const REWARD_PERMISSIONS = ["reward.campaign.view", "reward.campaign.manage", "reward.campaign.approve"]

    const getAdminLandingPath = () => {
      if (canOpenDashboard(userPermissions)) return "/admin"
      if (userPermissions.includes("MERCHANT_REGISTER")) return "/admin/onboarding"
      if (userPermissions.includes("MERCHANT_APPROVE")) return "/admin/review"
      if (userPermissions.includes("USER_CREATE")) return "/admin/users"
      if (userPermissions.includes("ROLE_CREATE")) return "/admin/roles"
      if (userPermissions.includes("CONFIGURATION_MANAGE")) return "/admin/configuration"
      if (userPermissions.includes("AUDIT_LOG_VIEW")) return "/admin/audit-logs"
      if (
        userPermissions.includes("payment.reconciliation.view") ||
        userPermissions.includes("payment.reconciliation.manage") ||
        userPermissions.includes("cashback.reconciliation.view") ||
        userPermissions.includes("cashback.reconciliation.manage")
      ) return "/admin/reconciliation"
      if (REWARD_PERMISSIONS.some((p) => userPermissions.includes(p))) return "/admin/reward-campaigns"
      return null
    }

    if (pathname === "/login" || pathname === "/login/merchant" || pathname === "/") {
      if (userRole === "MERCHANT" || userRole === "SALES") {
        return redirect("/merchant")
      }
      const landing = getAdminLandingPath()
      if (landing) return redirect(landing)
      return
    }

    if (isAdminRoute) {
      const hasAdminAccess =
        canOpenDashboard(userPermissions) ||
        userPermissions.includes("MERCHANT_REGISTER") ||
        userPermissions.includes("MERCHANT_APPROVE") ||
        userPermissions.includes("USER_CREATE") ||
        userPermissions.includes("ROLE_CREATE") ||
        userPermissions.includes("CONFIGURATION_MANAGE") ||
        userPermissions.includes("AUDIT_LOG_VIEW") ||
        userRole === "ADMIN" ||
        userRole === "MAKER" ||
        userRole === "CHECKER" ||
        userRole === "HEAD_OFFICE"

      if (!hasAdminAccess) {
        return redirect(userRole === "MERCHANT" || userRole === "SALES" ? "/merchant" : "/login")
      }

      if (pathname === "/admin" && !canOpenDashboard(userPermissions)) {
        const landing = getAdminLandingPath()
        if (landing && landing !== "/admin") return redirect(landing)
        return redirect("/login")
      }

      const permissionChecks: [string, string][] = [
        ["/admin/onboarding", "MERCHANT_REGISTER"],
        ["/admin/review", "MERCHANT_APPROVE"],
        ["/admin/users", "USER_CREATE"],
        ["/admin/roles", "ROLE_CREATE"],
        ["/admin/configuration", "CONFIGURATION_MANAGE"],
        ["/admin/audit-logs", "AUDIT_LOG_VIEW"],
        ["/admin/merchants", "qr.generation.manage"],
      ]

      if (
        pathname.startsWith("/admin/reward-campaigns") &&
        !REWARD_PERMISSIONS.some((p) => userPermissions.includes(p))
      ) {
        const landing = getAdminLandingPath()
        return redirect(landing ?? "/admin")
      }

      for (const [prefix, perm] of permissionChecks) {
        if (pathname.startsWith(prefix) && !userPermissions.includes(perm)) {
          const landing = getAdminLandingPath()
          return redirect(landing ?? "/admin")
        }
      }
    }

    if (isMerchantRoute && userRole !== "MERCHANT" && userRole !== "SALES") {
      const landing = getAdminLandingPath()
      return redirect(landing ?? "/login")
    }
  }

  const response = NextResponse.next({ request: { headers: requestHeaders } })

  const isStaticAsset =
    /\.(?:png|jpg|jpeg|gif|svg|webp|ico|css|js|json|map|mp3|wav|ogg|m4a)$/.test(pathname) ||
    pathname.startsWith("/_next/")
  if (!isStaticAsset) {
    response.headers.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate")
    response.headers.set("Pragma", "no-cache")
    response.headers.set("Expires", "0")
  }

  response.headers.set("Content-Security-Policy", cspHeader)
  response.headers.set("X-Frame-Options", "DENY")
  return response
}

export const config = {
  matcher: [
    "/((?!api|_next/static|_next/image|favicon.ico|manifest\\.webmanifest|sw\\.js|.*\\.(?:png|jpg|jpeg|gif|svg|webp|ico|css|js|json|map|mp3|wav|ogg|m4a)).*)",
  ],
}
