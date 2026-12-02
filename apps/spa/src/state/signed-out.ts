import { accountsStore } from "./accounts.ts"
import { billingStore } from "./billing.ts"
import { budgetsStore } from "./budgets.ts"
import { categoriesStore } from "./categories.ts"
import { emailStore } from "./email.ts"
import { groupsStore } from "./groups.ts"
import { householdSettingsStore } from "./household-settings.ts"
import { householdTotalStore } from "./household-total.ts"
import { importsStore } from "./imports.ts"
import { invitationsStore } from "./invitations.ts"
import { membersStore } from "./members.ts"
import { newNoteStore } from "./new-note.ts"
import { notesStore } from "./notes.ts"
import { notificationsStore } from "./notifications.ts"
import { onboardingStore } from "./onboarding.ts"
import { overviewStore } from "./overview.ts"
import { preferencesState } from "./preferences.ts"
import { profileStore } from "./profile.ts"
import { recurringStore } from "./recurring.ts"
import { selectionStore } from "./selection.ts"
import { tagsStore } from "./tags.ts"
import { transactionsStore } from "./transactions.ts"
import { transfersStore } from "./transfers.ts"

/**
 * Empties every store that holds a signed-in person's data, so the next person on this device
 * sees none of it. The app runs it on sign-out, and while a second factor is still owed.
 */
export function resetSignedInStores(): void {
  groupsStore.reset()
  membersStore.reset()
  notesStore.reset()
  tagsStore.reset()
  accountsStore.reset()
  categoriesStore.reset()
  transactionsStore.reset()
  transfersStore.reset()
  recurringStore.reset()
  budgetsStore.reset()
  overviewStore.reset()
  householdTotalStore.reset()
  householdSettingsStore.reset()
  profileStore.reset()
  selectionStore.reset()
  emailStore.reset()
  billingStore.reset()
  invitationsStore.reset()
  notificationsStore.reset()
  onboardingStore.reset()
  preferencesState.reset()
  newNoteStore.reset()
  importsStore.reset()
}
