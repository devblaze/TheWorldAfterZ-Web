import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import { prisma } from "@/lib/db";
import { canAccessBugReports, canAccessPanel, loadStanding } from "@/lib/moderation";
import { unacknowledgedAlertCount } from "@/lib/server-alerts";
import { currentUser } from "@/lib/session";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "TheWorldAfterZ", template: "%s · TheWorldAfterZ" },
  description: "Survive what comes after. Player portal for TheWorldAfterZ.",
};

// Reading the session makes every page dynamic, which the per-request CSP nonce requires.
export default async function RootLayout({ children }: { children: ReactNode }) {
  const user = await currentUser();
  const standing = user ? await loadStanding(prisma, user) : null;
  const moderator = !!standing && canAccessPanel(standing);
  const bugReports = !!standing && canAccessBugReports(standing);
  const openAlerts = user?.role === "ADMIN" ? await unacknowledgedAlertCount(prisma) : 0;
  const link = "hover:text-amber-500";
  return (
    <html lang="en">
      <body className="flex min-h-screen flex-col">
        <a href="#main" className="skip-link">Skip to content</a>
        <header className="border-b border-stone-800 bg-stone-950/80">
          <nav aria-label="Main" className="mx-auto flex max-w-5xl flex-wrap items-center gap-4 px-4 py-3 text-sm uppercase tracking-wide">
            <Link href="/" className="mr-auto text-lg font-black tracking-widest text-amber-600">
              TheWorldAfter<span className="text-red-600">Z</span>
            </Link>
            {user ? (
              <>
                <Link className={link} href="/account">Account</Link>
                <Link className={link} href="/redeem">Redeem</Link>
                <Link className={link} href="/download">Download</Link>
                {user.role === "ADMIN" && (
                  <>
                    <Link className={link} href="/admin/keys">Keys</Link>
                    <Link className={link} href="/admin/users">Users</Link>
                    <Link className={link} href="/admin/servers">Servers</Link>
                    <Link className={link} href="/admin/items">Items</Link>
                    <Link className={link} href="/admin/alerts">
                      Alerts{openAlerts > 0 && <span className="ml-1 rounded bg-red-800 px-1.5 text-xs text-stone-100">{openAlerts}<span className="sr-only"> unacknowledged</span></span>}
                    </Link>
                  </>
                )}
                {bugReports && <Link className={link} href="/admin/bug-reports">Bug reports</Link>}
                {moderator && <Link className={link} href="/admin/moderation">Moderation</Link>}
                <Link className={link} href="/logout">Logout</Link>
              </>
            ) : (
              <>
                <Link className={link} href="/login">Login</Link>
                <Link className={link} href="/register">Register</Link>
              </>
            )}
          </nav>
        </header>
        <main id="main" tabIndex={-1} className="mx-auto w-full max-w-5xl flex-1 px-4 py-10">{children}</main>
        <footer className="border-t border-stone-800 py-4 text-center text-xs text-stone-400">
          TheWorldAfterZ. Stay quiet, stay alive.
        </footer>
      </body>
    </html>
  );
}
