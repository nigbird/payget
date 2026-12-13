import type {Metadata, Viewport} from 'next';
import './globals.css';
import { Toaster } from "@/components/ui/toaster";
import { AuthSessionProvider } from "@/components/auth-session-provider";
import { SessionWatcher } from "@/components/session-watcher";
import { headers } from "next/headers";
import { NonceProvider } from "@/components/nonce-provider";
import { PWARegister } from "@/components/pwa-register";
import { RadixOverlayFix } from "@/components/radix-overlay-fix";
import localFont from 'next/font/local';

// Inter (variable weight, latin, OFL-1.1, from @fontsource-variable/inter 5.3.2),
// bundled so builds don't fetch from Google Fonts — the build network blocks it.
const inter = localFont({
  src: './fonts/inter-latin-wght-normal.woff2',
  weight: '100 900',
  display: 'swap',
  variable: '--font-inter',
});

export const metadata: Metadata = {
  title: 'NibTeraMerchant APP',
  description: 'Secure Payment Gateway',
  icons: {
    icon: '/niblogo.png',
    apple: '/icon-192.png',
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const nonce = (await headers()).get("x-nonce") ?? undefined;

  return (
    <html lang="en" className={inter.variable}>
      <head>
      </head>
      <body className="font-body antialiased bg-background">
        <NonceProvider nonce={nonce}>
          <AuthSessionProvider>
            <PWARegister />
            <RadixOverlayFix />
            {children}
            <SessionWatcher />
            <Toaster />
          </AuthSessionProvider>
        </NonceProvider>
      </body>
    </html>
  );
}
