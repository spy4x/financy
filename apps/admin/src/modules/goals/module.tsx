import type { JSX } from "preact"
import { useEffect } from "preact/hooks"
import { IconFlag } from "@spy4x/preact-icons"
import { ADMIN_GOALS_PATH, AdminGoalsScreen } from "@ui/admin-goals-screen.tsx"
import type { AdminContext, AdminModule } from "../types.ts"
import { createGoalsState, type GoalsModuleState } from "./state.ts"

/** One Savings goals state per signed-in session, so a return to the page shows the last counts. */
const states = new WeakMap<AdminContext, GoalsModuleState>()

function goalsState(context: AdminContext): GoalsModuleState {
  let state = states.get(context)
  if (!state) {
    state = createGoalsState(context.request)
    states.set(context, state)
  }
  return state
}

function GoalsView({ context }: { context: AdminContext }): JSX.Element {
  const state = goalsState(context)
  useEffect(() => {
    state.load()
  }, [state])
  const { overview, error } = state.goals.value
  return (
    <AdminGoalsScreen
      overview={overview}
      error={error}
      onRetry={() => state.load()}
      navigate={context.navigate}
    />
  )
}

/** How households use savings goals: counts only, never a name, an amount or a date. */
export const goalsModule: AdminModule = {
  id: `goals`,
  nav: { name: `AdminNav.goals`, href: ADMIN_GOALS_PATH, Icon: IconFlag },
  routes: [{ path: ADMIN_GOALS_PATH, View: GoalsView }],
}
