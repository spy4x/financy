import {
  PictureCancelCommand,
  PictureConfirmCommand,
  PictureRemoveCommand,
  PictureSignCommand,
} from "@domain/identity"
import {
  createPictureCancelHandler,
  createPictureConfirmHandler,
  createPictureRemoveHandler,
  createPictureSignHandler,
} from "../features/profile/picture.ts"
import { pictureDependencies } from "./picture-dependencies.ts"
import { commandBus } from "@api/services/commandBus.ts"
import {
  AttachmentCancelCommand,
  AttachmentConfirmCommand,
  AttachmentDownloadQuery,
  AttachmentListQuery,
  AttachmentRemoveCommand,
  AttachmentSignCommand,
} from "@domain/attachments"
import {
  createAttachmentCancelHandler,
  createAttachmentConfirmHandler,
  createAttachmentDownloadHandler,
  createAttachmentListHandler,
  createAttachmentRemoveHandler,
  createAttachmentSignHandler,
} from "../features/attachments/attachments.ts"
import { attachmentDependencies } from "./attachment-dependencies.ts"
import { queryBus } from "@api/services/queryBus.ts"
import { subscribe } from "@api/services/eventBus.ts"
import { sql } from "@api/services/db.ts"
import { log } from "@api/services/log.ts"
import { config } from "@api/services/config.ts"
import { createIdempotencyMiddleware, PostgresIdempotencyStore } from "@spy4x/server/idempotency"
import { entitlementGate } from "@api/cqrs/entitlements.ts"
import { useCommandMiddleware } from "@api/cqrs/command-middleware.ts"
import {
  OnboardingMarkCommand,
  PreferencesDeviceCommand,
  PreferencesSaveCommand,
  PushRegisterCommand,
  PushRemoveCommand,
  UserProfileUpdateCommand,
  WeeklyDigestSaveCommand,
} from "@api/cqrs/commands.ts"
import {
  OnboardingGetQuery,
  PreferencesGetQuery,
  PushListQuery,
  UserProfileGetQuery,
  WeeklyDigestGetQuery,
} from "@api/cqrs/queries.ts"
import {
  GroupActivityQuery,
  GroupChangesQuery,
  GroupCreateCommand,
  GroupDeleteCommand,
  GroupDeletedListQuery,
  GroupExportCommand,
  GroupGetQuery,
  GroupImportCheckQuery,
  GroupImportCommand,
  GroupInvitationAcceptCommand,
  GroupInvitationCreateCommand,
  GroupInvitationDeclineCommand,
  GroupInvitationRevokeCommand,
  GroupInvitationsQuery,
  GroupLeaveCommand,
  GroupListQuery,
  GroupMemberRemoveCommand,
  GroupMemberRoleCommand,
  GroupMembersQuery,
  GroupMoveAllCommand,
  GroupRenameCommand,
  GroupRestoreCommand,
  GroupSelectCommand,
  GroupSelectedQuery,
  GroupTransferCommand,
  GroupUpdateDetailsCommand,
  InvitationPreviewQuery,
  MyInvitationsQuery,
} from "@domain/groups"
import {
  createInvitationAcceptHandler,
  createInvitationCreateHandler,
  createInvitationDeclineHandler,
  createInvitationListHandler,
  createInvitationPreviewHandler,
  createInvitationRevokeHandler,
  createMyInvitationsHandler,
} from "../features/groups/invitations.ts"
import { invitationDependencies } from "./invitation-dependencies.ts"
import { userProfileUpdateHandler } from "@api/cqrs/command-handlers/user-profile-update.ts"
import { userProfileGetHandler } from "@api/cqrs/query-handlers/user-profile-get.ts"
import { pushRegisterHandler } from "@api/cqrs/command-handlers/push-register.ts"
import { pushRemoveHandler } from "@api/cqrs/command-handlers/push-remove.ts"
import { pushListHandler } from "@api/cqrs/query-handlers/push-list.ts"
import { onboardingGetHandler } from "@api/cqrs/query-handlers/onboarding-get.ts"
import { onboardingMarkHandler } from "@api/cqrs/command-handlers/onboarding-mark.ts"
import { preferencesGetHandler } from "@api/cqrs/query-handlers/preferences-get.ts"
import { preferencesSaveHandler } from "@api/cqrs/command-handlers/preferences-save.ts"
import { preferencesDeviceHandler } from "@api/cqrs/command-handlers/preferences-device.ts"
import { weeklyDigestGetHandler } from "@api/cqrs/query-handlers/weekly-digest-get.ts"
import { weeklyDigestSaveHandler } from "@api/cqrs/command-handlers/weekly-digest-save.ts"
import { groupCreateHandler } from "@api/cqrs/command-handlers/group-create.ts"
import { groupExportHandler, groupImportHandler } from "@api/cqrs/command-handlers/group-files.ts"
import { groupImportCheckHandler } from "@api/cqrs/query-handlers/group-import-check.ts"
import { groupGetHandler } from "@api/cqrs/query-handlers/group-get.ts"
import { groupListHandler } from "@api/cqrs/query-handlers/group-list.ts"
import { groupSelectHandler } from "@api/cqrs/command-handlers/group-select.ts"
import { groupRenameHandler } from "@api/cqrs/command-handlers/group-rename.ts"
import { groupUpdateDetailsHandler } from "@api/cqrs/command-handlers/group-update-details.ts"
import { groupDeleteHandler } from "@api/cqrs/command-handlers/group-delete.ts"
import { groupRestoreHandler } from "@api/cqrs/command-handlers/group-restore.ts"
import { groupDeletedListHandler } from "@api/cqrs/query-handlers/group-deleted-list.ts"
import { groupSelectedHandler } from "@api/cqrs/query-handlers/group-selected.ts"
import { groupChangesHandler } from "@api/cqrs/query-handlers/group-changes.ts"
import { groupMembersHandler } from "@api/cqrs/query-handlers/group-members.ts"
import {
  NotificationListQuery,
  NotificationMarkAllReadCommand,
  NotificationMarkReadCommand,
  NotificationUnreadCountQuery,
} from "@domain/notifications"
import {
  notificationListHandler,
  notificationUnreadCountHandler,
} from "@api/cqrs/query-handlers/notifications.ts"
import {
  notificationMarkAllReadHandler,
  notificationMarkReadHandler,
} from "@api/cqrs/command-handlers/notifications.ts"
import { groupActivityHandler } from "@api/cqrs/query-handlers/group-activity.ts"
import { groupMemberRoleHandler } from "@api/cqrs/command-handlers/group-member-role.ts"
import { groupMemberRemoveHandler } from "@api/cqrs/command-handlers/group-member-remove.ts"
import { groupLeaveHandler } from "@api/cqrs/command-handlers/group-leave.ts"
import { groupMoveAllHandler } from "@api/cqrs/command-handlers/group-move-all.ts"
import { groupTransferHandler } from "@api/cqrs/command-handlers/group-transfer.ts"
import {
  NoteAddedWidgetQuery,
  NoteCreateCommand,
  NoteDeleteCommand,
  NoteGetQuery,
  NoteListQuery,
  NoteLocateQuery,
  NoteMoveCommand,
  NoteRestoreCommand,
  NoteSearchQuery,
  NoteSeriesWidgetQuery,
  NoteTotalWidgetQuery,
  NoteUpdateCommand,
} from "@domain/notes"
import {
  TagCreateCommand,
  TagDeleteCommand,
  TagGetQuery,
  TagListQuery,
  TagUpdateCommand,
} from "@domain/tags"
import {
  AccountArchiveCommand,
  AccountCreateCommand,
  AccountDeleteCommand,
  AccountGetQuery,
  AccountListQuery,
  AccountRestoreCommand,
  AccountSetDefaultCommand,
  AccountSetValueCommand,
  AccountTotalQuery,
  AccountUpdateCommand,
  AccountWidgetQuery,
} from "@domain/accounts"
import { accountCreateHandler } from "@api/cqrs/command-handlers/account-create.ts"
import { accountUpdateHandler } from "@api/cqrs/command-handlers/account-update.ts"
import { accountArchiveHandler } from "@api/cqrs/command-handlers/account-archive.ts"
import { accountSetDefaultHandler } from "@api/cqrs/command-handlers/account-set-default.ts"
import { accountSetValueHandler } from "@api/cqrs/command-handlers/account-set-value.ts"
import { accountDeleteHandler } from "@api/cqrs/command-handlers/account-delete.ts"
import { accountRestoreHandler } from "@api/cqrs/command-handlers/account-restore.ts"
import { accountListHandler } from "@api/cqrs/query-handlers/account-list.ts"
import { accountGetHandler } from "@api/cqrs/query-handlers/account-get.ts"
import {
  accountTotalHandler,
  accountWidgetHandler,
} from "@api/cqrs/query-handlers/account-total.ts"
import {
  CategoryArchiveCommand,
  CategoryCreateCommand,
  CategoryGetQuery,
  CategoryListQuery,
  CategoryUpdateCommand,
} from "@domain/categories"
import { categoryCreateHandler } from "@api/cqrs/command-handlers/category-create.ts"
import { categoryUpdateHandler } from "@api/cqrs/command-handlers/category-update.ts"
import { categoryArchiveHandler } from "@api/cqrs/command-handlers/category-archive.ts"
import { categoryListHandler } from "@api/cqrs/query-handlers/category-list.ts"
import { categoryGetHandler } from "@api/cqrs/query-handlers/category-get.ts"
import {
  TransactionCategoryWidgetQuery,
  TransactionCreateCommand,
  TransactionDeleteCommand,
  TransactionGetQuery,
  TransactionLatestQuery,
  TransactionLedgerQuery,
  TransactionListDeletedQuery,
  TransactionRestoreCommand,
  TransactionUpdateCommand,
  TransactionWidgetQuery,
} from "@domain/transactions"
import { transactionCreateHandler } from "@api/cqrs/command-handlers/transaction-create.ts"
import { transactionUpdateHandler } from "@api/cqrs/command-handlers/transaction-update.ts"
import { transactionDeleteHandler } from "@api/cqrs/command-handlers/transaction-delete.ts"
import { transactionRestoreHandler } from "@api/cqrs/command-handlers/transaction-restore.ts"
import { transactionGetHandler } from "@api/cqrs/query-handlers/transaction-get.ts"
import {
  transactionCategoryWidgetHandler,
  transactionLedgerHandler,
  transactionWidgetHandler,
} from "@api/cqrs/query-handlers/transaction-ledger.ts"
import { transactionLatestHandler } from "@api/cqrs/query-handlers/transaction-latest.ts"
import { transactionListDeletedHandler } from "@api/cqrs/query-handlers/transaction-list-deleted.ts"
import {
  TransferCreateCommand,
  TransferDeleteCommand,
  TransferGetQuery,
  TransferListDeletedQuery,
  TransferRestoreCommand,
  TransferUpdateCommand,
} from "@domain/transfers"
import { transferCreateHandler } from "@api/cqrs/command-handlers/transfer-create.ts"
import { transferUpdateHandler } from "@api/cqrs/command-handlers/transfer-update.ts"
import { transferDeleteHandler } from "@api/cqrs/command-handlers/transfer-delete.ts"
import { transferRestoreHandler } from "@api/cqrs/command-handlers/transfer-restore.ts"
import { transferGetHandler } from "@api/cqrs/query-handlers/transfer-get.ts"
import { transferListDeletedHandler } from "@api/cqrs/query-handlers/transfer-list-deleted.ts"
import {
  BudgetMethodSetCommand,
  BudgetMonthQuery,
  BudgetMoveCommand,
  BudgetSetCommand,
  BudgetWidgetQuery,
} from "@domain/budgets"
import { budgetSetHandler } from "@api/cqrs/command-handlers/budget-set.ts"
import { budgetMethodSetHandler } from "@api/cqrs/command-handlers/budget-method-set.ts"
import { budgetMoveHandler } from "@api/cqrs/command-handlers/budget-move.ts"
import { budgetMonthHandler, budgetWidgetHandler } from "@api/cqrs/query-handlers/budget-month.ts"
import {
  GoalCreateCommand,
  GoalDeleteCommand,
  GoalListQuery,
  GoalUpdateCommand,
} from "@domain/goals"
import { goalCreateHandler } from "@api/cqrs/command-handlers/goal-create.ts"
import { goalUpdateHandler } from "@api/cqrs/command-handlers/goal-update.ts"
import { goalDeleteHandler } from "@api/cqrs/command-handlers/goal-delete.ts"
import { goalListHandler } from "@api/cqrs/query-handlers/goal-list.ts"
import {
  ImportCheckQuery,
  ImportCommitCommand,
  ImportCreateCommand,
  ImportGetQuery,
  ImportListQuery,
  ImportOptionsCommand,
  ImportUndoCommand,
} from "@domain/imports"
import {
  importCommitHandler,
  importCreateHandler,
  importOptionsHandler,
  importUndoHandler,
} from "@api/cqrs/command-handlers/imports.ts"
import {
  importCheckHandler,
  importGetHandler,
  importListHandler,
} from "@api/cqrs/query-handlers/imports.ts"
import { tagCreateHandler } from "@api/cqrs/command-handlers/tag-create.ts"
import { HouseholdSettingsQuery, HouseholdUpdateSettingsCommand } from "@domain/money"
import {
  createHouseholdSettingsHandler,
  createHouseholdUpdateSettingsHandler,
} from "../features/household/handlers.ts"
import { householdDependencies } from "./household-dependencies.ts"
import { InsightsReviewQuery } from "@domain/insights"
import { createInsightsReviewHandler } from "../features/insights/handlers.ts"
import { insightsDependencies } from "./insights-dependencies.ts"
import { tagUpdateHandler } from "@api/cqrs/command-handlers/tag-update.ts"
import { tagDeleteHandler } from "@api/cqrs/command-handlers/tag-delete.ts"
import { tagListHandler } from "@api/cqrs/query-handlers/tag-list.ts"
import { tagGetHandler } from "@api/cqrs/query-handlers/tag-get.ts"
import { noteCreateHandler } from "@api/cqrs/command-handlers/note-create.ts"
import { noteUpdateHandler } from "@api/cqrs/command-handlers/note-update.ts"
import { noteDeleteHandler } from "@api/cqrs/command-handlers/note-delete.ts"
import { noteRestoreHandler } from "@api/cqrs/command-handlers/note-restore.ts"
import { noteMoveHandler } from "@api/cqrs/command-handlers/note-move.ts"
import { noteListHandler } from "@api/cqrs/query-handlers/note-list.ts"
import {
  noteAddedWidgetHandler,
  noteSeriesWidgetHandler,
  noteTotalWidgetHandler,
} from "@api/cqrs/query-handlers/note-widgets.ts"
import { noteGetHandler } from "@api/cqrs/query-handlers/note-get.ts"
import { noteLocateHandler } from "@api/cqrs/query-handlers/note-locate.ts"
import { noteSearchHandler } from "@api/cqrs/query-handlers/note-search.ts"
import {
  BillingCheckoutCommand,
  BillingGetQuery,
  BillingPortalCommand,
  BillingTrialQuery,
} from "@domain/billing"
import { billingCheckoutHandler } from "@api/cqrs/command-handlers/billing-checkout.ts"
import { billingPortalHandler } from "@api/cqrs/command-handlers/billing-portal.ts"
import { billingGetHandler } from "@api/cqrs/query-handlers/billing-get.ts"
import { billingTrialHandler } from "@api/cqrs/query-handlers/billing-trial.ts"
import {
  GroupOwnershipTransferredEvent,
  GroupSelectedEvent,
  OnboardingMarkedEvent,
  PreferencesUpdatedEvent,
  PushDevicesUpdatedEvent,
  UserProfileUpdatedEvent,
  UserSignedOutEvent,
} from "@api/cqrs/events.ts"
import { realtimeOnUserProfileUpdatedHandler } from "@api/cqrs/event-handlers/realtime-on-user-profile-updated.ts"
import { realtimeOnGroupSelectedHandler } from "@api/cqrs/event-handlers/realtime-on-group-selected.ts"
import { realtimeOnPushDevicesUpdatedHandler } from "@api/cqrs/event-handlers/realtime-on-push-devices-updated.ts"
import { realtimeOnOnboardingMarkedHandler } from "@api/cqrs/event-handlers/realtime-on-onboarding-marked.ts"
import { realtimeOnPreferencesUpdatedHandler } from "@api/cqrs/event-handlers/realtime-on-preferences-updated.ts"
import { realtimeOnUserSignedOutHandler } from "@api/cqrs/event-handlers/realtime-on-user-signed-out.ts"
import { pushOnOwnershipTransferredHandler } from "@api/cqrs/event-handlers/push-on-ownership-transferred.ts"
import {
  RecurringRuleCreateCommand,
  RecurringRuleDeleteCommand,
  RecurringRuleGetQuery,
  RecurringRuleListQuery,
  RecurringRuleRestoreCommand,
  RecurringRuleSkipCommand,
  RecurringRuleUpdateCommand,
} from "@domain/recurring"
import {
  createRecurringRuleCreateHandler,
  createRecurringRuleDeleteHandler,
  createRecurringRuleGetHandler,
  createRecurringRuleListHandler,
  createRecurringRuleRestoreHandler,
  createRecurringRuleSkipHandler,
  createRecurringRuleUpdateHandler,
} from "../features/recurring/handlers.ts"
import { recurringRuleDependencies } from "@api/cqrs/recurring-dependencies.ts"

// Audit rows have no listener: sign-up, sign-in, sign-out and the profile change write their
// `auth_audits` row in the transaction of the change itself, so the change and its row are kept
// or undone together.
//
// Every listener is best-effort: a failure is logged and counted (`services/eventBus.ts`) and
// nothing retries it, because the in-process bus holds no copy of the event.
//
// - The socket-closing listener is best-effort by nature: sockets live in this process and the
//   worker, which runs outbox jobs, cannot close them. Its durable backstop is already in place:
//   every socket is revalidated on a timer (`realtime.startRevalidation`) and before each
//   request, so a failure here delays the close by one interval at most.
// - The hint listeners are best-effort for the same reason. A hint a tab misses is caught up
//   by the read the page makes whenever its socket opens again.
// - The push to a group's new owner is a courtesy: the transfer is already committed, and the new
//   owner sees it in their groups whether the push arrives or not.
subscribe(UserSignedOutEvent, realtimeOnUserSignedOutHandler)
subscribe(UserProfileUpdatedEvent, realtimeOnUserProfileUpdatedHandler)
subscribe(PushDevicesUpdatedEvent, realtimeOnPushDevicesUpdatedHandler)
subscribe(OnboardingMarkedEvent, realtimeOnOnboardingMarkedHandler)
subscribe(PreferencesUpdatedEvent, realtimeOnPreferencesUpdatedHandler)
subscribe(GroupSelectedEvent, realtimeOnGroupSelectedHandler)
subscribe(GroupOwnershipTransferredEvent, pushOnOwnershipTransferredHandler)

// After the session gate (added where the bus is built), in the order `command-middleware.ts`
// explains. The idempotency store needs the database, so it is attached here and not there.
useCommandMiddleware(commandBus, {
  idempotency: createIdempotencyMiddleware({
    store: new PostgresIdempotencyStore(sql),
    onStoreFailure: log,
  }),
  entitlements: entitlementGate,
})

commandBus.register(UserProfileUpdateCommand, userProfileUpdateHandler)
commandBus.register(PushRegisterCommand, pushRegisterHandler)
commandBus.register(PushRemoveCommand, pushRemoveHandler)
commandBus.register(OnboardingMarkCommand, onboardingMarkHandler)
commandBus.register(PreferencesSaveCommand, preferencesSaveHandler)
commandBus.register(PreferencesDeviceCommand, preferencesDeviceHandler)
commandBus.register(WeeklyDigestSaveCommand, weeklyDigestSaveHandler)
commandBus.register(GroupCreateCommand, groupCreateHandler)
commandBus.register(GroupSelectCommand, groupSelectHandler)
commandBus.register(GroupRenameCommand, groupRenameHandler)
commandBus.register(GroupUpdateDetailsCommand, groupUpdateDetailsHandler)
commandBus.register(GroupDeleteCommand, groupDeleteHandler)
commandBus.register(GroupRestoreCommand, groupRestoreHandler)
commandBus.register(GroupMemberRoleCommand, groupMemberRoleHandler)
commandBus.register(GroupMemberRemoveCommand, groupMemberRemoveHandler)
commandBus.register(GroupLeaveCommand, groupLeaveHandler)
commandBus.register(GroupTransferCommand, groupTransferHandler)
commandBus.register(GroupMoveAllCommand, groupMoveAllHandler)
commandBus.register(GroupExportCommand, groupExportHandler)
commandBus.register(GroupImportCommand, groupImportHandler)
commandBus.register(
  GroupInvitationCreateCommand,
  createInvitationCreateHandler(invitationDependencies),
)
commandBus.register(
  GroupInvitationRevokeCommand,
  createInvitationRevokeHandler(invitationDependencies),
)
commandBus.register(
  GroupInvitationAcceptCommand,
  createInvitationAcceptHandler(invitationDependencies),
)
commandBus.register(
  GroupInvitationDeclineCommand,
  createInvitationDeclineHandler(invitationDependencies),
)
commandBus.register(PictureSignCommand, createPictureSignHandler(pictureDependencies))
commandBus.register(PictureConfirmCommand, createPictureConfirmHandler(pictureDependencies))
commandBus.register(PictureCancelCommand, createPictureCancelHandler(pictureDependencies))
commandBus.register(PictureRemoveCommand, createPictureRemoveHandler(pictureDependencies))
commandBus.register(AccountCreateCommand, accountCreateHandler)
commandBus.register(AccountUpdateCommand, accountUpdateHandler)
commandBus.register(AccountArchiveCommand, accountArchiveHandler)
commandBus.register(AccountSetDefaultCommand, accountSetDefaultHandler)
commandBus.register(AccountSetValueCommand, accountSetValueHandler)
commandBus.register(AccountDeleteCommand, accountDeleteHandler)
commandBus.register(AccountRestoreCommand, accountRestoreHandler)
commandBus.register(CategoryCreateCommand, categoryCreateHandler)
commandBus.register(CategoryUpdateCommand, categoryUpdateHandler)
commandBus.register(CategoryArchiveCommand, categoryArchiveHandler)
commandBus.register(TransactionCreateCommand, transactionCreateHandler)
commandBus.register(TransactionUpdateCommand, transactionUpdateHandler)
commandBus.register(TransactionDeleteCommand, transactionDeleteHandler)
commandBus.register(TransactionRestoreCommand, transactionRestoreHandler)
commandBus.register(TransferCreateCommand, transferCreateHandler)
commandBus.register(TransferUpdateCommand, transferUpdateHandler)
commandBus.register(TransferDeleteCommand, transferDeleteHandler)
commandBus.register(TransferRestoreCommand, transferRestoreHandler)
commandBus.register(BudgetSetCommand, budgetSetHandler)
commandBus.register(BudgetMethodSetCommand, budgetMethodSetHandler)
commandBus.register(BudgetMoveCommand, budgetMoveHandler)
commandBus.register(GoalCreateCommand, goalCreateHandler)
commandBus.register(GoalUpdateCommand, goalUpdateHandler)
commandBus.register(GoalDeleteCommand, goalDeleteHandler)
commandBus.register(
  HouseholdUpdateSettingsCommand,
  createHouseholdUpdateSettingsHandler(householdDependencies),
)
commandBus.register(ImportCreateCommand, importCreateHandler)
commandBus.register(ImportCommitCommand, importCommitHandler)
commandBus.register(ImportOptionsCommand, importOptionsHandler)
commandBus.register(ImportUndoCommand, importUndoHandler)
queryBus.register(ImportGetQuery, importGetHandler)
queryBus.register(ImportListQuery, importListHandler)
queryBus.register(ImportCheckQuery, importCheckHandler)
commandBus.register(BillingCheckoutCommand, billingCheckoutHandler)
commandBus.register(BillingPortalCommand, billingPortalHandler)
queryBus.register(UserProfileGetQuery, userProfileGetHandler)
queryBus.register(PushListQuery, pushListHandler)
queryBus.register(OnboardingGetQuery, onboardingGetHandler)
queryBus.register(PreferencesGetQuery, preferencesGetHandler)
queryBus.register(WeeklyDigestGetQuery, weeklyDigestGetHandler)
queryBus.register(GroupListQuery, groupListHandler)
queryBus.register(GroupGetQuery, groupGetHandler)
queryBus.register(GroupImportCheckQuery, groupImportCheckHandler)
queryBus.register(GroupSelectedQuery, groupSelectedHandler)
queryBus.register(GroupDeletedListQuery, groupDeletedListHandler)
queryBus.register(GroupMembersQuery, groupMembersHandler)
queryBus.register(GroupChangesQuery, groupChangesHandler)
queryBus.register(GroupActivityQuery, groupActivityHandler)
queryBus.register(GroupInvitationsQuery, createInvitationListHandler(invitationDependencies))
queryBus.register(InvitationPreviewQuery, createInvitationPreviewHandler(invitationDependencies))
queryBus.register(MyInvitationsQuery, createMyInvitationsHandler(invitationDependencies))
queryBus.register(AccountListQuery, accountListHandler)
queryBus.register(AccountGetQuery, accountGetHandler)
queryBus.register(AccountTotalQuery, accountTotalHandler)
queryBus.register(AccountWidgetQuery, accountWidgetHandler)
queryBus.register(CategoryListQuery, categoryListHandler)
queryBus.register(CategoryGetQuery, categoryGetHandler)
queryBus.register(TransactionGetQuery, transactionGetHandler)
queryBus.register(TransactionLedgerQuery, transactionLedgerHandler)
queryBus.register(TransactionWidgetQuery, transactionWidgetHandler)
queryBus.register(TransactionCategoryWidgetQuery, transactionCategoryWidgetHandler)
queryBus.register(TransactionListDeletedQuery, transactionListDeletedHandler)
queryBus.register(TransactionLatestQuery, transactionLatestHandler)
queryBus.register(TransferGetQuery, transferGetHandler)
queryBus.register(TransferListDeletedQuery, transferListDeletedHandler)
queryBus.register(BudgetMonthQuery, budgetMonthHandler)
queryBus.register(BudgetWidgetQuery, budgetWidgetHandler)
queryBus.register(GoalListQuery, goalListHandler)
queryBus.register(HouseholdSettingsQuery, createHouseholdSettingsHandler(householdDependencies))
queryBus.register(InsightsReviewQuery, createInsightsReviewHandler(insightsDependencies))
queryBus.register(BillingGetQuery, billingGetHandler)
queryBus.register(BillingTrialQuery, billingTrialHandler)
queryBus.register(NotificationListQuery, notificationListHandler)
queryBus.register(NotificationUnreadCountQuery, notificationUnreadCountHandler)
commandBus.register(NotificationMarkReadCommand, notificationMarkReadHandler)
commandBus.register(NotificationMarkAllReadCommand, notificationMarkAllReadHandler)
commandBus.register(
  RecurringRuleCreateCommand,
  createRecurringRuleCreateHandler(recurringRuleDependencies),
)
commandBus.register(
  RecurringRuleUpdateCommand,
  createRecurringRuleUpdateHandler(recurringRuleDependencies),
)
commandBus.register(
  RecurringRuleDeleteCommand,
  createRecurringRuleDeleteHandler(recurringRuleDependencies),
)
commandBus.register(
  RecurringRuleRestoreCommand,
  createRecurringRuleRestoreHandler(recurringRuleDependencies),
)
commandBus.register(
  RecurringRuleSkipCommand,
  createRecurringRuleSkipHandler(recurringRuleDependencies),
)
queryBus.register(RecurringRuleGetQuery, createRecurringRuleGetHandler(recurringRuleDependencies))
queryBus.register(RecurringRuleListQuery, createRecurringRuleListHandler(recurringRuleDependencies))

// Tags stay on with NOTES=false: a product tags its own records without the notes.
commandBus.register(TagCreateCommand, tagCreateHandler)
commandBus.register(TagUpdateCommand, tagUpdateHandler)
commandBus.register(TagDeleteCommand, tagDeleteHandler)
queryBus.register(TagListQuery, tagListHandler)
queryBus.register(TagGetQuery, tagGetHandler)

// The notes example: off with NOTES=false, and then the buses refuse every note and note-widget
// command and query as one with no handler.
if (config.notes.on) {
  commandBus.register(NoteCreateCommand, noteCreateHandler)
  commandBus.register(NoteUpdateCommand, noteUpdateHandler)
  commandBus.register(NoteDeleteCommand, noteDeleteHandler)
  commandBus.register(NoteRestoreCommand, noteRestoreHandler)
  commandBus.register(NoteMoveCommand, noteMoveHandler)
  queryBus.register(NoteListQuery, noteListHandler)
  queryBus.register(NoteGetQuery, noteGetHandler)
  queryBus.register(NoteLocateQuery, noteLocateHandler)
  queryBus.register(NoteSearchQuery, noteSearchHandler)
  queryBus.register(NoteTotalWidgetQuery, noteTotalWidgetHandler)
  queryBus.register(NoteAddedWidgetQuery, noteAddedWidgetHandler)
  queryBus.register(NoteSeriesWidgetQuery, noteSeriesWidgetHandler)
}

// Attachments, on every kind the product serves (`attachmentKinds`): the notes' kind only while
// the notes are on. With no kind, the buses refuse every attachment command and query.
if (attachmentDependencies.kinds.length > 0) {
  commandBus.register(AttachmentSignCommand, createAttachmentSignHandler(attachmentDependencies))
  commandBus.register(
    AttachmentConfirmCommand,
    createAttachmentConfirmHandler(attachmentDependencies),
  )
  commandBus.register(
    AttachmentRemoveCommand,
    createAttachmentRemoveHandler(attachmentDependencies),
  )
  commandBus.register(
    AttachmentCancelCommand,
    createAttachmentCancelHandler(attachmentDependencies),
  )
  queryBus.register(AttachmentListQuery, createAttachmentListHandler(attachmentDependencies))
  queryBus.register(
    AttachmentDownloadQuery,
    createAttachmentDownloadHandler(attachmentDependencies),
  )
}

console.log("✅ CQRS handlers initialized")
