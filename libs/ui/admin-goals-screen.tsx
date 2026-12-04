import type { JSX } from "preact"
import { Kpi, KpiGrid } from "@spy4x/preact-charts/kpi"
import { Button } from "@spy4x/preact-ui/button"
import { Card, CardBody, CardHeader } from "@spy4x/preact-ui/card"
import { EmptyState } from "@spy4x/preact-ui/empty-state"
import { ErrorState } from "@spy4x/preact-ui/error-state"
import { useFormat } from "@spy4x/preact-ui/format"
import { Stack } from "@spy4x/preact-ui/layout"
import { Link } from "@spy4x/preact-ui/link"
import { LoadingSkeleton } from "@spy4x/preact-ui/loading-skeleton"
import { PageHeader } from "@spy4x/preact-ui/page-header"
import type { AdminGoalsOverview } from "@domain/goals"
import { ADMIN_GROUP_PATHS } from "./admin-groups-list.tsx"
import type { Navigate } from "./progressive.tsx"
import { useAdminText } from "./i18n.ts"

/** The savings goals module's page in the admin app. */
export const ADMIN_GOALS_PATH = `/goals`

export interface AdminGoalsScreenProps {
  /** The counts, or `null` while they load or when they could not be read. */
  overview: AdminGoalsOverview | null
  /** Why the counts could not be read, or `null`. */
  error: string | null
  onRetry: () => void
  navigate?: Navigate
}

/**
 * How households use savings goals: how many households and goals, how many reached their target
 * and how many have a date, and per household those counts and its latest change day. Never a
 * goal's name, an amount, a currency or a target date, since they say what a household saves for.
 */
export function AdminGoalsScreen(props: AdminGoalsScreenProps): JSX.Element {
  const t = useAdminText()
  const { overview, error } = props
  return (
    <Stack>
      {/* The intro wraps in its own paragraph: the library's subtitle truncates on a phone. */}
      <div class="flex min-w-0 flex-col gap-1">
        <PageHeader title={t.t(`AdminGoals.title`)} titleDataE2E="admin-goals-title" />
        <p dir="auto" class="text-sm text-muted break-words" data-e2e="admin-goals-intro">
          {t.t(`AdminGoals.subtitle`)}
        </p>
      </div>
      {overview === null
        ? error
          ? (
            <div class="flex flex-col items-start gap-3">
              <ErrorState message={error} dataE2E="admin-goals-error" />
              <Button variant="secondary" class="max-sm:min-h-11" onClick={props.onRetry}>
                {t.t(`AdminGoals.retry`)}
              </Button>
            </div>
          )
          : (
            <div
              role="status"
              aria-label={t.t(`AdminGoals.loading`)}
              data-e2e="admin-goals-loading"
            >
              <LoadingSkeleton rows={6} />
            </div>
          )
        : overview.topHouseholds.length === 0
        ? (
          <div data-e2e="admin-goals-empty">
            <EmptyState
              title={t.t(`AdminGoals.none`)}
              description={t.t(`AdminGoals.noneHint`)}
              headingLevel={2}
            />
          </div>
        )
        : <Body overview={overview} navigate={props.navigate} />}
    </Stack>
  )
}

function Body(
  { overview, navigate }: { overview: AdminGoalsOverview; navigate?: Navigate },
): JSX.Element {
  const t = useAdminText()
  const format = useFormat()
  const utc = format.utc()
  return (
    <>
      <section aria-label={t.t(`AdminGoals.keyNumbers`)} data-e2e="admin-goals-stats">
        <KpiGrid minWidth="11rem">
          <Kpi
            label={t.t(`AdminGoals.households`)}
            value={format.number(overview.households)}
            sub={t.t(`AdminGoals.householdsHint`)}
            tone="accent"
          />
          <Kpi
            label={t.t(`AdminGoals.goals`)}
            value={format.number(overview.goals)}
            sub={t.t(`AdminGoals.goalsHint`)}
            tone="neutral"
          />
          <Kpi
            label={t.t(`AdminGoals.reached`)}
            value={format.number(overview.reached)}
            sub={t.t(`AdminGoals.reachedHint`)}
            tone="neutral"
          />
          <Kpi
            label={t.t(`AdminGoals.dated`)}
            value={format.number(overview.dated)}
            sub={t.t(`AdminGoals.datedHint`)}
            tone="neutral"
          />
        </KpiGrid>
      </section>
      <Card data-e2e="admin-goals-households">
        <CardHeader title={t.t(`AdminGoals.topHouseholds`)} headingLevel={2} />
        <CardBody>
          <ul class="grid grid-cols-1 divide-y divide-subtle">
            {overview.topHouseholds.map((household) => (
              <li key={household.groupId} class="flex flex-col gap-1 py-3">
                <Link
                  href={ADMIN_GROUP_PATHS.group(household.groupId)}
                  navigate={navigate}
                  class="inline-flex min-h-11 min-w-0 items-center self-start font-medium sm:min-h-9"
                >
                  <bdi class="min-w-0 line-clamp-2 break-words">{household.groupName}</bdi>
                </Link>
                <p class="flex flex-wrap justify-between gap-x-3 text-sm">
                  <span class="font-medium tabular-nums">
                    {t.t(`AdminGoals.goalCount`, { count: household.goals })}
                    {` · `}
                    {t.t(`AdminGoals.reachedCount`, { count: household.reached })}
                    {` · `}
                    {t.t(`AdminGoals.datedCount`, { count: household.dated })}
                  </span>
                  <span class="text-xs text-muted">
                    {t.t(`AdminGoals.householdLastChange`, {
                      date: utc.date(household.lastChangeDate),
                    })}
                  </span>
                </p>
              </li>
            ))}
          </ul>
        </CardBody>
      </Card>
    </>
  )
}
