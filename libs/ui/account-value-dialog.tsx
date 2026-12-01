import type { JSX } from "preact"
import { useEffect, useRef, useState } from "preact/hooks"
import { Button } from "@spy4x/preact-ui/button"
import { DialogActions } from "@spy4x/preact-ui/dialog-actions"
import { ErrorState } from "@spy4x/preact-ui/error-state"
import { Field } from "@spy4x/preact-ui/field"
import { useFormat } from "@spy4x/preact-ui/format"
import { Stack } from "@spy4x/preact-ui/layout"
import { Modal } from "@spy4x/preact-ui/modal"
import { MoneyInput } from "@spy4x/preact-ui/money-input"
import { isolate } from "@spy4x/preact-ui/bdi"
import { formatMoney } from "@spy4x/platform/universal/money-core"
import { ACCOUNT_AMOUNT_MAX, AccountKind } from "@domain/accounts"
import { amountDecimals } from "@domain/money"
import type { AccountRow } from "./account-parts.tsx"
import { useAppText } from "./i18n.ts"
import { type Message, messageText } from "./message.ts"
import { ScreenForm } from "./progressive.tsx"

/** The id of the dialog's amount field: it takes the focus, with its text selected, on open. */
export const ACCOUNT_VALUE_INPUT_ID = `account-value-input`

export interface AccountValueDialogProps {
  /** The asset or liability whose value is set; `null` keeps the dialog closed. */
  account: AccountRow | null
  /** The update is in flight: Submit says "Updating…" and a second submit is refused. */
  pending: boolean
  /** The device has no network: Submit is disabled and the dialog says why. */
  offline: boolean
  /** The refusal of the last try, shown under the form and never in a toast. */
  error: Message | null
  onSubmit: (value: number) => void
  onClose: () => void
}

/**
 * "Update value" for an asset, "Update balance" for a liability: one amount, prefilled with the
 * balance in the account's currency and decimals. A muted "Change" line under the field, tied to
 * it by `aria-describedby`, shows the difference from the balance as the person types, so typing
 * 12000 for a loan of −12,000 reads "+24,000.00" before it is saved. Escape and Cancel close it
 * with nothing written.
 */
export function AccountValueDialog(props: AccountValueDialogProps): JSX.Element {
  const { account } = props
  const t = useAppText()
  const { locale } = useFormat()
  const [value, setValue] = useState<number | null>(account?.balance ?? null)
  const field = useRef<HTMLDivElement>(null)
  const open = account !== null
  // Each opening starts from the balance as it is now, not from what was typed the last time.
  useEffect(() => {
    if (!account) return
    setValue(account.balance)
    const timer = setTimeout(() => {
      const input = field.current?.querySelector("input")
      input?.focus()
      input?.select()
    }, 0)
    return () => clearTimeout(timer)
  }, [account?.id, open])
  const liability = account?.kind === AccountKind.LIABILITY
  const currency = account?.currency ?? ``
  const decimals = account ? amountDecimals(currency) : undefined
  const money = (amount: number, signDisplay?: `exceptZero`) =>
    isolate(formatMoney(amount, currency, locale, { decimals, signDisplay }))
  const change = account && value !== null
    ? t.t(`AccountValue.change`, {
      change: money(value - account.balance, `exceptZero`),
      from: money(account.balance),
    })
    : null
  return (
    <Modal
      open={open}
      onClose={props.onClose}
      title={liability ? t.t(`AccountValue.titleLiability`) : t.t(`AccountValue.titleAsset`)}
      cancelLabel={t.t(`AccountEditor.cancel`)}
      dataE2E="account-value-dialog"
    >
      {account && (
        <ScreenForm
          pending={props.pending}
          onSubmit={() => {
            if (value !== null && !props.offline) props.onSubmit(value)
          }}
        >
          <Stack>
            <p class="-mt-2 line-clamp-2 break-words text-sm text-muted">
              <bdi>{account.name}</bdi>
            </p>
            <Field
              id={ACCOUNT_VALUE_INPUT_ID}
              label={liability ? t.t(`AccountEditor.balanceNow`) : t.t(`AccountEditor.valueNow`)}
              hint={liability ? t.t(`AccountValue.liabilityHint`) : t.t(`AccountValue.assetHint`)}
            >
              {(wiring) => (
                <div class="flex flex-col gap-1" ref={field}>
                  <MoneyInput
                    id={wiring.id}
                    aria-describedby={`${wiring["aria-describedby"] ?? ``} account-value-change`
                      .trim()}
                    name="value"
                    value={value}
                    onChange={setValue}
                    currency={currency}
                    decimals={decimals}
                    min={-ACCOUNT_AMOUNT_MAX}
                    max={ACCOUNT_AMOUNT_MAX}
                    placeholder="0"
                    invalidMessage={t.t(`AccountEditor.amountInvalid`)}
                    rangeMessage={() => t.t(`AccountEditor.amountTooLarge`)}
                  />
                  <p
                    id="account-value-change"
                    class="text-sm text-muted tabular-nums"
                    data-e2e="account-value-change"
                  >
                    {change}
                  </p>
                </div>
              )}
            </Field>
            {props.offline && (
              <p class="text-sm text-muted" data-e2e="account-value-offline">
                {t.t(`AccountEditor.offline`)}
              </p>
            )}
            <ErrorState message={messageText(t, props.error)} />
            <DialogActions>
              <Button
                type="button"
                variant="ghost"
                class="min-h-11 w-full sm:min-h-9 sm:w-auto"
                onClick={props.onClose}
                data-e2e="account-value-cancel"
              >
                {t.t(`AccountEditor.cancel`)}
              </Button>
              <Button
                type="submit"
                class="min-h-11 w-full sm:min-h-9 sm:w-auto"
                disabled={props.offline || value === null}
                busy={props.pending}
                busyLabel={t.t(`AccountValue.saving`)}
                data-e2e="account-value-submit"
              >
                {liability ? t.t(`AccountValue.titleLiability`) : t.t(`AccountValue.titleAsset`)}
              </Button>
            </DialogActions>
          </Stack>
        </ScreenForm>
      )}
    </Modal>
  )
}
