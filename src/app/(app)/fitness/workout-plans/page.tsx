import type { Metadata } from "next";
import { WorkoutPlansHome } from "@/components/fitness/workout-plans-home";

export const metadata: Metadata = { title: "Workout plans" };

export default function WorkoutPlansPage() {
  return <WorkoutPlansHome />;
}
