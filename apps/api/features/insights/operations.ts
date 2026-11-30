import { type InsightsReview, InsightsReviewQuery, parseInsightsRequest } from "@domain/insights"
import type { Actor } from "@domain/identity"
import type { Operations } from "@spy4x/realtime/operations"

/** What the insights requests need from the app: the query bus. */
export interface InsightsOperationDependencies {
  review(query: InsightsReviewQuery): Promise<InsightsReview>
}

/**
 * The insights queries. The socket and `POST /api/call/<name>` both serve this list. The query
 * parses its payload and dispatches on the bus; who may ask is decided in the handler. No API
 * token may send it (`cqrs/token-scope.ts` lists it nowhere), so a script never spends a review.
 */
export function createInsightsOperations(
  dependencies: InsightsOperationDependencies,
): Operations<Actor> {
  return {
    "insights.review": {
      kind: "query",
      handle: async ({ actor, payload }) => {
        const input = parseInsightsRequest(payload)
        return await dependencies.review(new InsightsReviewQuery({ actor, ...input }))
      },
    },
  }
}
