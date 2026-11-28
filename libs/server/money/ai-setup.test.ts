import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { AI_REVIEW_DEFAULT_CAPS, readAiSetup } from "./ai-setup.ts"

const SECRET = "sk-test-0123456789"

function env(values: Record<string, string>) {
  return { get: (name: string) => values[name] }
}

/** The message `readAiSetup` throws for `values`, or `null` when it does not throw. */
function refusal(values: Record<string, string>): string | null {
  try {
    readAiSetup(env(values))
    return null
  } catch (error) {
    return (error as Error).message
  }
}

describe("the AI provider from the environment", () => {
  it("is off while AI_PROVIDER is empty, whatever else is set", () => {
    expect(readAiSetup(env({}))).toBeNull()
    expect(readAiSetup(env({ AI_PROVIDER: " ", AI_API_KEY: SECRET, AI_MODEL: "m" }))).toBeNull()
  })

  it("reads a preset with its model and key, and the default caps", () => {
    const setup = readAiSetup(
      env({ AI_PROVIDER: "deepseek", AI_API_KEY: SECRET, AI_MODEL: "deepseek-chat" }),
    )
    expect(setup?.provider).toBe("deepseek")
    expect(setup?.review).toEqual(AI_REVIEW_DEFAULT_CAPS)
    expect(AI_REVIEW_DEFAULT_CAPS).toEqual({ perHousehold: 10, server: 500 })
  })

  it("takes Ollama without a key, on the host AI_BASE_URL names", () => {
    const setup = readAiSetup(
      env({ AI_PROVIDER: "ollama", AI_MODEL: "llama3", AI_BASE_URL: "http://ollama:11434/v1" }),
    )
    expect(setup?.provider).toBe("ollama")
  })

  it("reads both caps, zero included", () => {
    const setup = readAiSetup(env({
      AI_PROVIDER: "openai",
      AI_API_KEY: SECRET,
      AI_MODEL: "gpt-4o-mini",
      AI_REVIEWS_PER_HOUSEHOLD_MONTH: "3",
      AI_REVIEWS_SERVER_MONTH: "0",
    }))
    expect(setup?.review).toEqual({ perHousehold: 3, server: 0 })
  })

  it("refuses an unknown provider, a missing model or key, and a malformed cap, naming only the variable", () => {
    const base = { AI_PROVIDER: "gemini", AI_API_KEY: SECRET, AI_MODEL: "gemini-2.0-flash" }
    const cases: [Record<string, string>, string][] = [
      [{ ...base, AI_PROVIDER: "anthropic" }, "AI_PROVIDER"],
      [{ ...base, AI_MODEL: "" }, "AI_MODEL"],
      [{ ...base, AI_API_KEY: "" }, "AI_API_KEY"],
      [{ ...base, AI_REVIEWS_PER_HOUSEHOLD_MONTH: "-1" }, "AI_REVIEWS_PER_HOUSEHOLD_MONTH"],
      [{ ...base, AI_REVIEWS_SERVER_MONTH: "lots" }, "AI_REVIEWS_SERVER_MONTH"],
      [{ ...base, AI_REVIEWS_SERVER_MONTH: "1000001" }, "AI_REVIEWS_SERVER_MONTH"],
    ]
    for (const [values, variable] of cases) {
      const message = refusal(values)
      expect(message).toContain(variable)
      expect(message).not.toContain(SECRET)
    }
  })

  it("refuses to send a key over plain http to another host, without printing the key", () => {
    const message = refusal({
      AI_PROVIDER: "openai",
      AI_API_KEY: SECRET,
      AI_MODEL: "gpt-4o-mini",
      AI_BASE_URL: "http://llm.example.com/v1",
    })
    expect(message).toContain("AI_BASE_URL")
    expect(message).not.toContain(SECRET)
  })
})
