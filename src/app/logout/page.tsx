import type { Metadata } from "next";
import { logoutAction } from "@/app/actions";
import { button, Card } from "@/components/ui";

export const metadata: Metadata = { title: "Sign out", robots: { index: false, follow: false } };

export default function Logout() {
  return (
    <Card title="Sign out">
      <form action={logoutAction}>
        <button className={button}>Sign out</button>
      </form>
    </Card>
  );
}
