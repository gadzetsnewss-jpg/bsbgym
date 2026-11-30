import { getSupabaseBrowserClient } from "@/lib/supabase/client";

export interface WorkoutExerciseItem {
  id: string;
  planId: string;
  exerciseId: string | null;
  exerciseName: string;
  muscleGroup: string | null;
  category: string | null;
  dayLabel: string;
  sets: number;
  reps: string | null;
  weight: string | null;
  restSeconds: number | null;
  sortOrder: number;
  notes: string | null;
}

export interface WorkoutPlanRecord {
  id: string;
  organizationId: string;
  memberId: string;
  trainerId: string | null;
  trainerName: string | null;
  name: string;
  goal: string | null;
  startDate: string | null;
  endDate: string | null;
  notes: string | null;
  isActive: boolean;
  createdAt: string;
  items: WorkoutExerciseItem[];
}

export interface WorkoutDayGroup {
  dayLabel: string;
  exercises: WorkoutExerciseItem[];
}

export function groupItemsByDay(items: WorkoutExerciseItem[]): WorkoutDayGroup[] {
  const map = new Map<string, WorkoutExerciseItem[]>();
  items.forEach((item) => {
    const key = item.dayLabel || "General Workout";
    if (!map.has(key)) {
      map.set(key, []);
    }
    map.get(key)!.push(item);
  });

  return Array.from(map.entries()).map(([dayLabel, exercises]) => ({
    dayLabel,
    exercises: exercises.sort((a, b) => a.sortOrder - b.sortOrder),
  }));
}

export async function fetchMemberCurrentWorkoutPlan(
  organizationId: string,
  memberId: string,
): Promise<{ data: WorkoutPlanRecord | null; error: Error | null }> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) {
    return { data: null, error: new Error("Supabase client is not available") };
  }

  // Fetch the active workout plan for this member
  const { data: planData, error: planError } = await supabase
    .from("workout_plans" as any)
    .select(
      "id, organization_id, member_id, trainer_id, name, goal, start_date, end_date, notes, is_active, created_at, trainers(id, full_name, first_name, last_name)"
    )
    .eq("organization_id", organizationId)
    .eq("member_id", memberId)
    .eq("is_active", true)
    .order("start_date", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (planError) {
    return { data: null, error: new Error(planError.message) };
  }

  if (!planData) {
    return { data: null, error: null };
  }

  const raw = planData as any;
  const trainer = raw.trainers;
  const trainerName = trainer
    ? trainer.full_name || `${trainer.first_name || ""} ${trainer.last_name || ""}`.trim()
    : null;

  // Fetch plan items
  const { data: itemsData, error: itemsError } = await supabase
    .from("workout_plan_items" as any)
    .select(
      "id, plan_id, exercise_id, day_label, sets, reps, weight, rest_seconds, sort_order, notes, exercises(id, name, muscle_group, category)"
    )
    .eq("organization_id", organizationId)
    .eq("plan_id", raw.id)
    .order("sort_order", { ascending: true });

  if (itemsError) {
    return { data: null, error: new Error(itemsError.message) };
  }

  const items: WorkoutExerciseItem[] = ((itemsData || []) as any[]).map((row) => {
    const ex = row.exercises;
    return {
      id: row.id,
      planId: row.plan_id,
      exerciseId: row.exercise_id,
      exerciseName: ex?.name || "Exercise",
      muscleGroup: ex?.muscle_group || null,
      category: ex?.category || null,
      dayLabel: row.day_label || "Workout",
      sets: Number(row.sets || 3),
      reps: row.reps || "10-12",
      weight: row.weight || null,
      restSeconds: row.rest_seconds ? Number(row.rest_seconds) : null,
      sortOrder: Number(row.sort_order || 0),
      notes: row.notes || null,
    };
  });

  return {
    data: {
      id: raw.id,
      organizationId: raw.organization_id,
      memberId: raw.member_id,
      trainerId: raw.trainer_id,
      trainerName,
      name: raw.name || "Workout Routine",
      goal: raw.goal,
      startDate: raw.start_date,
      endDate: raw.end_date,
      notes: raw.notes,
      isActive: Boolean(raw.is_active),
      createdAt: raw.created_at,
      items,
    },
    error: null,
  };
}

export async function fetchMemberWorkoutPlanHistory(
  organizationId: string,
  memberId: string,
): Promise<{ data: WorkoutPlanRecord[]; error: Error | null }> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) {
    return { data: [], error: new Error("Supabase client is not available") };
  }

  const { data, error } = await supabase
    .from("workout_plans" as any)
    .select(
      "id, organization_id, member_id, trainer_id, name, goal, start_date, end_date, notes, is_active, created_at, trainers(id, full_name, first_name, last_name)"
    )
    .eq("organization_id", organizationId)
    .eq("member_id", memberId)
    .order("start_date", { ascending: false })
    .limit(10);

  if (error) {
    return { data: [], error: new Error(error.message) };
  }

  return {
    data: ((data || []) as any[]).map((raw) => {
      const trainer = raw.trainers;
      const trainerName = trainer
        ? trainer.full_name || `${trainer.first_name || ""} ${trainer.last_name || ""}`.trim()
        : null;
      return {
        id: raw.id,
        organizationId: raw.organization_id,
        memberId: raw.member_id,
        trainerId: raw.trainer_id,
        trainerName,
        name: raw.name || "Workout Routine",
        goal: raw.goal,
        startDate: raw.start_date,
        endDate: raw.end_date,
        notes: raw.notes,
        isActive: Boolean(raw.is_active),
        createdAt: raw.created_at,
        items: [],
      };
    }),
    error: null,
  };
}
