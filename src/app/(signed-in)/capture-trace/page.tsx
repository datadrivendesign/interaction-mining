import { redirect } from "next/navigation";
import { auth } from "@/lib/auth/auth";
import { isLabMember } from "@/lib/auth/roles";
import { NotAuthorized } from "@/components/authorized";
import CaptureTraceClient from "./capture-trace-client";

export default async function Page() {
  const session = await auth();

  if (!session?.user?.id) {
    redirect("/sign-in?callbackUrl=/capture-trace");
  }

  if (!isLabMember(session)) {
    return (
      <NotAuthorized
        title="Capture Trace is for lab members"
        message="Your account is not on the lab list. Ask a lab admin to add your Google account."
      />
    );
  }

  return <CaptureTraceClient />;
}
