/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { readAdminCoinPrices, readAdminFallbackCap } from "./admin-rates.ts"

const env = (cap?: string) => ({
  get: (name: string) => name === `RATES_FALLBACK_MONTHLY_CAP` ? cap : undefined,
})

Deno.test("the admin page reads the fallback as off while its cap is empty", () => {
  expect(readAdminFallbackCap(env())).toBeNull()
  expect(readAdminFallbackCap(env(`  `))).toBeNull()
})

Deno.test("the admin page reads the fallback's cap as a whole number, and refuses anything else", () => {
  expect(readAdminFallbackCap(env(`500`))).toBe(500)
  expect(readAdminFallbackCap(env(`0`))).toBe(0)
  expect(() => readAdminFallbackCap(env(`ten`))).toThrow(`RATES_FALLBACK_MONTHLY_CAP`)
  expect(() => readAdminFallbackCap(env(`-1`))).toThrow(`RATES_FALLBACK_MONTHLY_CAP`)
})

Deno.test("the admin page reads coin prices as on only while compose says a key is set", () => {
  const coins = (on?: string) =>
    readAdminCoinPrices({
      get: (name) => name === `RATES_COINGECKO_ON` ? on : undefined,
    })
  expect(coins(`on`)).toBe(true)
  expect(coins()).toBe(false)
  expect(coins(`  `)).toBe(false)
})
