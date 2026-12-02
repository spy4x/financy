import { AccountSetValueCommand } from "@domain/accounts"
import type { CommandHandler } from "@spy4x/platform/cqrs"
import { createAccountSetValueHandler } from "../../features/accounts/handlers.ts"
import { accountDependencies } from "../account-dependencies.ts"

export const accountSetValueHandler: CommandHandler<AccountSetValueCommand> =
  createAccountSetValueHandler(
    accountDependencies,
  )
