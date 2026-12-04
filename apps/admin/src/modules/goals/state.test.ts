import { expect } from "@std/expect"
import { it } from "@std/testing/bdd"
import type { AdminGoalsOverview } from "@domain/goals"
import type { AdminApiResult, AdminFetch } from "../../state.ts"
import { createGoalsState } from "./state.ts"

const overview: AdminGoalsOverview = {
  households: 1,
  goals: 3,
  reached: 1,
  dated: 2,
  topHouseholds: [{
    groupId: `019a0000-0000-7000-8000-000000000001`,
    groupName: `Home`,
    goals: 3,
    reached: 1,
    dated: 2,
    lastChangeDate: `2026-12-05`,
  }],
}

it("reads the overview from the admin API", async () => {
  const paths: string[] = []
  const request = ((path: string) => {
    paths.push(path)
    return Promise.resolve({ ok: true, status: 200, data: overview })
  }) as AdminFetch
  const state = createGoalsState(request)

  await state.load()

  expect(paths).toEqual([`/api/admin/goals`])
  expect(state.goals.value).toEqual({ overview, error: null })
})

it("keeps the last counts and shows the error when a later read fails", async () => {
  const answers: AdminApiResult<unknown>[] = [
    { ok: true, status: 200, data: overview },
    { ok: false, status: 500, error: { message: `Server error` } } as AdminApiResult<unknown>,
  ]
  const state = createGoalsState((() => Promise.resolve(answers.shift()!)) as AdminFetch)

  await state.load()
  await state.load()

  expect(state.goals.value).toEqual({ overview, error: `Server error` })
})
