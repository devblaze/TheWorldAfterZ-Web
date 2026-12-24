import type { Metadata } from "next";
import type { ReactNode } from "react";

// Every admin page inherits noindex; child pages still set their own title.
export const metadata: Metadata = { robots: { index: false, follow: false } };

export default function AdminLayout({ children }: { children: ReactNode }) {
  return children;
}
