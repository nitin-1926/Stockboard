import Link from "next/link";
import { AuthCard } from "./sign-in/auth-card";

export default function NotFound() {
  return (
    <AuthCard title="Page not found">
      <p className="text-[13px] text-muted-foreground">The link is wrong or the page moved</p>
      <Link href="/" className="w-fit text-[13px] font-medium underline-offset-4 hover:underline">
        Go to the overview
      </Link>
    </AuthCard>
  );
}
