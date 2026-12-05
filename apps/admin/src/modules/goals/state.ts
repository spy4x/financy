import { signal } from "@preact/signals"
import type { AdminGoalsOverview } from "@domain/goals"
import type { AdminFetch } from "../../state.ts"

/** What the Savings goals page shows: the last answer, or why it failed. */
export interface GoalsState {
  overview: AdminGoalsOverview | null
  error: string | null
}

/** The Savings goals module's state. A failed read keeps the last counts on screen. */
export function createGoalsState(request: AdminFetch) {
  const goals = signal<GoalsState>({ overview: null, error: null })
  return {
    goals,
    async load(): Promise<void> {
      goals.value = { ...goals.value, error: null }
      const result = await request<AdminGoalsOverview>(`/api/admin/goals`)
      goals.value = result.ok
        ? { overview: result.data, error: null }
        : { ...goals.value, error: result.error.message }
    },
  }
}

export type GoalsModuleState = ReturnType<typeof createGoalsState>
