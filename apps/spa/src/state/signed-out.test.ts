import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { type RecurringRuleItem, recurringStore } from "./recurring.ts"
import { resetSignedInStores } from "./signed-out.ts"

describe("the stores at sign-out", () => {
  it("forgets the open household's repeating rules, so the next person sees none", () => {
    recurringStore.groupId.value = "g-1"
    recurringStore.rules.value = [{ id: "r-1", groupId: "g-1" } as RecurringRuleItem]

    resetSignedInStores()

    expect(recurringStore.groupId.value).toBeNull()
    expect(recurringStore.rules.value).toEqual([])
  })
})
