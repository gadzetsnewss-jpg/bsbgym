"use client";

import * as React from "react";
import {
  Calendar,
  CheckCircle2,
  Clock,
  Dumbbell,
  Flame,
  HeartPulse,
  History,
  Layers,
  RefreshCw,
  Target,
  Timer,
  User,
} from "lucide-react";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { LoadingState } from "@/components/ui/loading-state";
import { useOrganization } from "@/components/auth/org-provider";
import { formatDate } from "@/lib/format";
import { fetchLinkedGymMemberId } from "@/lib/org/gym-members";
import {
  fetchMemberCurrentWorkoutPlan,
  fetchMemberWorkoutPlanHistory,
  groupItemsByDay,
  type WorkoutDayGroup,
  type WorkoutPlanRecord,
} from "@/lib/fitness/workout-plans";

export function MemberWorkoutPlansView() {
  const { organization, profile } = useOrganization();
  const orgId = organization?.id;
  const userId = profile?.id;

  const [activePlan, setActivePlan] = React.useState<WorkoutPlanRecord | null>(null);
  const [historyPlans, setHistoryPlans] = React.useState<WorkoutPlanRecord[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [selectedDay, setSelectedDay] = React.useState<string | null>(null);
  const [showHistory, setShowHistory] = React.useState(false);

  const load = React.useCallback(async () => {
    if (!orgId || !userId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);

    const memberRes = await fetchLinkedGymMemberId(orgId, userId);
    if (memberRes.error) {
      setLoading(false);
      setError(memberRes.error.message);
      return;
    }
    if (!memberRes.data) {
      setActivePlan(null);
      setHistoryPlans([]);
      setLoading(false);
      return;
    }

    const memberId = memberRes.data;
    const [planRes, historyRes] = await Promise.all([
      fetchMemberCurrentWorkoutPlan(orgId, memberId),
      fetchMemberWorkoutPlanHistory(orgId, memberId),
    ]);

    setLoading(false);
    if (planRes.error) {
      setError(planRes.error.message);
      return;
    }

    setActivePlan(planRes.data);
    setHistoryPlans(historyRes.data);

    if (planRes.data && planRes.data.items.length > 0) {
      const groups = groupItemsByDay(planRes.data.items);
      if (groups.length > 0) {
        setSelectedDay(groups[0].dayLabel);
      }
    }
  }, [orgId, userId]);

  React.useEffect(() => {
    void load();
  }, [load]);

  if (error) return <ErrorState description={error} onRetry={() => void load()} />;
  if (loading) return <LoadingState label="Loading your personalized workout program…" />;

  const dayGroups: WorkoutDayGroup[] = activePlan ? groupItemsByDay(activePlan.items) : [];
  const currentGroup = dayGroups.find((g) => g.dayLabel === selectedDay) || dayGroups[0];

  return (
    <div className="space-y-5 max-w-4xl mx-auto">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight text-ink">My Workout Routine</h1>
            {activePlan && (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-800">
                <span className="size-1.5 rounded-full bg-emerald-500 animate-pulse" />
                Active Routine
              </span>
            )}
          </div>
          <p className="text-xs text-neutral-500 mt-1">
            Personalized training split, exercises, prescribed sets, repetitions and rest intervals.
          </p>
        </div>

        <div className="flex items-center gap-2 self-start">
          {historyPlans.length > 1 && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => setShowHistory(!showHistory)}
              className="text-xs gap-1.5"
            >
              <History className="size-3.5" />
              {showHistory ? "Hide History" : "Past Plans"}
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            onClick={() => void load()}
            disabled={loading}
            className="text-xs gap-1.5"
          >
            <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
        </div>
      </div>

      {!activePlan ? (
        <EmptyState
          icon={Dumbbell}
          title="No Active Workout Plan"
          description="Your trainer has not prescribed an active workout plan yet. Once assigned, your routine and exercises will appear here."
        />
      ) : (
        <>
          {/* Active Plan Overview Card */}
          <div className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-[#063C3B] via-[#0E8F8B] to-[#17C6C4] p-6 text-white shadow-xl">
            <div
              aria-hidden="true"
              className="pointer-events-none absolute -right-16 -top-16 size-64 rounded-full bg-white/10 blur-2xl"
            />
            <div className="relative z-10 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/20 pb-3">
                <div className="flex items-center gap-2">
                  <Target className="size-4 text-teal-200" />
                  <span className="text-xs font-bold uppercase tracking-wider text-teal-100">
                    Goal: {activePlan.goal || "Strength & Fitness"}
                  </span>
                </div>
                {activePlan.trainerName && (
                  <span className="text-xs text-teal-100 flex items-center gap-1.5">
                    <User className="size-3.5" />
                    Coach: <strong className="text-white">{activePlan.trainerName}</strong>
                  </span>
                )}
              </div>

              <div>
                <h2 className="text-2xl sm:text-3xl font-black tracking-tight text-white">
                  {activePlan.name}
                </h2>
                {activePlan.notes && (
                  <p className="mt-1.5 text-xs text-teal-100/90 leading-relaxed max-w-2xl">
                    &quot;{activePlan.notes}&quot;
                  </p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-4 pt-1 text-xs text-teal-100/80">
                <span className="flex items-center gap-1.5">
                  <Calendar className="size-3.5" />
                  Active since: {activePlan.startDate ? formatDate(activePlan.startDate) : "Recently"}
                </span>
                <span className="flex items-center gap-1.5">
                  <Layers className="size-3.5" />
                  {dayGroups.length} Routine Split{dayGroups.length === 1 ? "" : "s"} &middot;{" "}
                  {activePlan.items.length} Total Exercises
                </span>
              </div>
            </div>
          </div>

          {/* Routine Day Split Tabs */}
          {dayGroups.length > 0 && (
            <div className="space-y-4">
              {/* Day Selector Pill Buttons */}
              <div className="flex gap-2 overflow-x-auto pb-1 scrollbar-none">
                {dayGroups.map((group) => {
                  const isSelected = (selectedDay || dayGroups[0]?.dayLabel) === group.dayLabel;
                  return (
                    <button
                      key={group.dayLabel}
                      type="button"
                      onClick={() => setSelectedDay(group.dayLabel)}
                      className={`shrink-0 rounded-2xl px-4 py-2.5 text-xs font-bold transition-all ${
                        isSelected
                          ? "bg-teal-700 text-white shadow-md shadow-teal-900/20"
                          : "bg-white text-neutral-600 border border-neutral-200 hover:bg-neutral-50"
                      }`}
                    >
                      {group.dayLabel}
                      <span
                        className={`ml-2 inline-flex size-5 items-center justify-center rounded-full text-[10px] ${
                          isSelected ? "bg-white/20 text-white" : "bg-neutral-100 text-neutral-500"
                        }`}
                      >
                        {group.exercises.length}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* Exercises in Selected Day Routine */}
              <div className="space-y-3">
                {currentGroup?.exercises.map((exercise, index) => (
                  <Card
                    key={exercise.id}
                    className="overflow-hidden border-neutral-200 bg-white transition hover:border-teal-300 hover:shadow-sm"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between p-4 gap-3">
                      <div className="flex items-start gap-3">
                        <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-teal-50 text-teal-800 font-extrabold text-xs">
                          {index + 1}
                        </div>
                        <div>
                          <div className="flex items-center gap-2">
                            <h3 className="font-bold text-sm text-ink">{exercise.exerciseName}</h3>
                            {exercise.muscleGroup && (
                              <span className="rounded-md bg-neutral-100 px-2 py-0.5 text-[10px] font-semibold text-neutral-600 uppercase">
                                {exercise.muscleGroup}
                              </span>
                            )}
                          </div>
                          {exercise.notes && (
                            <p className="mt-1 text-xs text-neutral-500 italic">
                              Form tip: {exercise.notes}
                            </p>
                          )}
                        </div>
                      </div>

                      {/* Reps, Sets, Rest Chips */}
                      <div className="flex flex-wrap items-center gap-2 self-start sm:self-center">
                        <div className="flex items-center gap-1 rounded-lg bg-teal-50 px-2.5 py-1 text-xs font-bold text-teal-800">
                          <Layers className="size-3.5 text-teal-600" />
                          <span>{exercise.sets} Sets</span>
                        </div>
                        <div className="flex items-center gap-1 rounded-lg bg-emerald-50 px-2.5 py-1 text-xs font-bold text-emerald-800">
                          <CheckCircle2 className="size-3.5 text-emerald-600" />
                          <span>{exercise.reps} Reps</span>
                        </div>
                        {exercise.weight && (
                          <div className="flex items-center gap-1 rounded-lg bg-indigo-50 px-2.5 py-1 text-xs font-bold text-indigo-800">
                            <Dumbbell className="size-3.5 text-indigo-600" />
                            <span>{exercise.weight}</span>
                          </div>
                        )}
                        {exercise.restSeconds && (
                          <div className="flex items-center gap-1 rounded-lg bg-neutral-100 px-2.5 py-1 text-xs font-medium text-neutral-600">
                            <Timer className="size-3.5 text-neutral-500" />
                            <span>{exercise.restSeconds}s rest</span>
                          </div>
                        )}
                      </div>
                    </div>
                  </Card>
                ))}
              </div>
            </div>
          )}

          {/* Past Workout Plans Accordion */}
          {showHistory && (
            <Card className="border-neutral-200 bg-white p-5 space-y-3">
              <h3 className="text-sm font-bold text-ink flex items-center gap-2">
                <History className="size-4 text-teal-600" />
                Previous Workout Programs
              </h3>
              <div className="space-y-2">
                {historyPlans.map((hp) => (
                  <div
                    key={hp.id}
                    className="flex items-center justify-between rounded-xl border border-neutral-100 bg-neutral-50/70 p-3 text-xs"
                  >
                    <div>
                      <p className="font-bold text-ink">{hp.name}</p>
                      <p className="text-[11px] text-neutral-500 mt-0.5">
                        {hp.goal ? `Goal: ${hp.goal} · ` : ""}
                        {hp.startDate ? formatDate(hp.startDate) : "Archived"}
                      </p>
                    </div>
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold ${
                        hp.isActive
                          ? "bg-emerald-100 text-emerald-800"
                          : "bg-neutral-200 text-neutral-600"
                      }`}
                    >
                      {hp.isActive ? "Current" : "Past"}
                    </span>
                  </div>
                ))}
              </div>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
