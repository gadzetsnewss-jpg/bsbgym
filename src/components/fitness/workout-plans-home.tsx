"use client";

import * as React from "react";
import { useOrganization } from "@/components/auth/org-provider";
import { OperationsList } from "@/components/operations/operations-screens";
import { MemberWorkoutPlansView } from "@/components/fitness/member-workout-plans-view";

export function WorkoutPlansHome() {
  const { hasRole } = useOrganization();
  const [cookiePortal, setCookiePortal] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (typeof document !== "undefined") {
      const match = document.cookie.split("; ").find((row) => row.startsWith("bsb_portal="));
      if (match) setCookiePortal(decodeURIComponent(match.split("=")[1]));
    }
  }, []);

  const isMember = hasRole(["member"]) || cookiePortal === "member";

  if (isMember) {
    return <MemberWorkoutPlansView />;
  }

  return <OperationsList resource="workout_plans" />;
}
