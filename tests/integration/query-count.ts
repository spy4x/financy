import type postgres from "postgres"

/**
 * `sql` as it is, plus a count of the tagged queries whose text names `table`. Give the counted
 * `sql` to a repository to count the queries it sends; helper calls such as `sql(list)` pass
 * through uncounted, since they send nothing.
 */
export function countQueries(sql: postgres.Sql, table: string) {
  let count = 0
  const counted = new Proxy(sql, {
    apply(target, thisArg, args) {
      const [strings] = args
      if (Array.isArray(strings) && "raw" in strings && strings.join(``).includes(table)) count++
      return Reflect.apply(target, thisArg, args)
    },
  })
  return {
    sql: counted,
    /** How many queries named the table since the last {@link reset}. */
    count: () => count,
    reset: () => {
      count = 0
    },
  }
}
