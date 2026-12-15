"use client";
import { useSession, signIn, signOut } from "next-auth/react";
import { Button } from "@/components/ui/button";
import { ArrowUpRight } from "lucide-react";
import Link from "next/link";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { Avatar, AvatarImage, AvatarFallback } from "@/components/ui/avatar";
import LogoSm from "@/public/logo_sm.svg";
import { isAdmin, isReviewer } from "@/lib/auth/roles";
import { agentRunsEnabled } from "@/lib/auth/lab-access";
import { useAgentRunsAccess } from "@/lib/hooks/agent-runs";

/**
 * Shown only where the deployment turned agent runs on, and only to allowed
 * members. The page stays cacheable: membership is asked of the server after
 * it loads (a yes/no; the allowlist never reaches the browser). Hidden while
 * asking and on any failure. The pages and actions check again on their own.
 */
function AgentRunsLink() {
  const { data: session } = useSession();
  const enabled = agentRunsEnabled(process.env.NEXT_PUBLIC_AGENT_RUNS);
  const email = session?.user?.email ?? null;
  const allowed = useAgentRunsAccess(email, enabled);

  if (!allowed) {
    return null;
  }
  return (
    <Link href="/agent-runs">
      <span className="inline-flex items-center text-sm font-medium text-muted-foreground transition-colors duration-150 ease-in-out hover:text-muted-foreground/90">
        Agent Runs
      </span>
    </Link>
  );
}

export default function NavigationBar() {
  return (
    <nav className="sticky top-0 z-40 flex w-full justify-center border-b border-muted-background bg-background">
      <div className="flex w-full max-w-screen-2xl justify-between p-4 lg:px-6 lg:py-4">
        <div className="flex h-full basis-1/2 items-center gap-4 lg:gap-6">
          <Link
            href={"/"}
            className="text-2xl leading-none font-semibold tracking-tighter"
          >
            <LogoSm className="block h-8 w-auto fill-foreground" />
          </Link>
          <Link href="/explore">
            <span className="inline-flex items-center text-sm font-medium text-muted-foreground transition-colors duration-150 ease-in-out hover:text-muted-foreground/90">
              Explore
            </span>
          </Link>
          <Link href="/contribute">
            <span className="inline-flex items-center text-sm font-medium text-muted-foreground transition-colors duration-150 ease-in-out hover:text-muted-foreground/90">
              Get Involved
            </span>
          </Link>
          <AgentRunsLink />
        </div>
        <div className="flex h-full basis-1/2 items-center justify-end gap-4 lg:gap-6">
          <Link href="/archive/rico" target="_blank">
            <span className="inline-flex items-center text-sm font-medium text-muted-foreground transition-colors duration-150 ease-in-out hover:text-muted-foreground/90">
              Rico Dataset <ArrowUpRight className="ml-0.5 size-4" />
            </span>
          </Link>
          <SessionContent />
        </div>
      </div>
    </nav>
  );
}

function SessionContent() {
  const { data: session, status } = useSession();

  if (status === "loading") {
    return (
      <>
        <Avatar>
          <AvatarFallback className="animate-pulse" />
        </Avatar>
      </>
    );
  }
  return session ? (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Avatar className="cursor-pointer">
            <AvatarImage src={session.user?.image ?? ""} alt="User avatar" />
            <AvatarFallback>
              {session.user?.email?.charAt(0).toUpperCase() ?? "U"}
            </AvatarFallback>
          </Avatar>
        </DropdownMenuTrigger>

        <DropdownMenuContent align="end" className="w-48">
          <DropdownMenuItem asChild>
            <Link href={`/dashboard`}>Dashboard</Link>
          </DropdownMenuItem>

          {isAdmin(session) ? (
            <DropdownMenuItem asChild>
              <Link href={`/admin/tasks`}>Admin Dashboard</Link>
            </DropdownMenuItem>
          ) : (
            isReviewer(session) && (
              <DropdownMenuItem asChild>
                <Link href={`/review/tasks`}>Review Queue</Link>
              </DropdownMenuItem>
            )
          )}

          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => signOut({ callbackUrl: "/" })}>
            Sign Out
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  ) : (
    <Button
      variant="default"
      size="sm"
      onClick={() => signIn(undefined, { callbackUrl: `/` })}
    >
      Sign In
    </Button>
  );
}
