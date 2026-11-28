import {
  type ChatClient,
  createChatClient,
  LLM_DEFAULT_TIMEOUT_MS,
  LLM_PRESETS,
} from "@spy4x/integrations/llm"

/** A provider the server may send AI requests to: a preset of the ts-libs chat client. */
export type AiProviderName = keyof typeof LLM_PRESETS

/** The monthly caps of the household review (#111): per household, and for the whole server. */
export interface AiReviewCaps {
  perHousehold: number
  server: number
}

/**
 * The server's AI provider, set by the operator in the environment, or `null` when none is set:
 * then no AI feature runs and the server makes no call. The statement AI (#101) shares it.
 */
export interface AiSetup {
  provider: AiProviderName
  client: ChatClient
  review: AiReviewCaps
}

/** The environment variables of the AI provider, by name; docs/settings.md lists them. */
export const AI_ENV = {
  provider: `AI_PROVIDER`,
  baseUrl: `AI_BASE_URL`,
  apiKey: `AI_API_KEY`,
  model: `AI_MODEL`,
  reviewsPerHousehold: `AI_REVIEWS_PER_HOUSEHOLD_MONTH`,
  reviewsServer: `AI_REVIEWS_SERVER_MONTH`,
} as const

/** The caps while their variables are empty. */
export const AI_REVIEW_DEFAULT_CAPS: AiReviewCaps = { perHousehold: 10, server: 500 }

/** The largest cap either variable takes. */
const MAX_CAP = 1_000_000

function readCap(
  env: { get(name: string): string | undefined },
  name: string,
  fallback: number,
): number {
  const text = env.get(name)?.trim() ?? ``
  if (text === ``) return fallback
  const cap = /^\d+$/.test(text) ? Number(text) : NaN
  if (!Number.isSafeInteger(cap) || cap > MAX_CAP) {
    throw new Error(`${name} must be a whole number from 0 to ${MAX_CAP}`)
  }
  return cap
}

function isProvider(name: string): name is AiProviderName {
  return Object.hasOwn(LLM_PRESETS, name)
}

/**
 * The AI provider from the environment, or `null` while `AI_PROVIDER` is empty. `AI_PROVIDER` is
 * a preset (`openai`, `deepseek`, `gemini`, `ollama`); `AI_BASE_URL` moves it to another host,
 * such as Ollama in another container; `AI_MODEL` is required, and `AI_API_KEY` too unless the
 * preset needs none. `fetch` is for tests.
 *
 * @throws Error when a value is missing or malformed. The message names the variable, never its
 * value.
 */
export function readAiSetup(
  env: { get(name: string): string | undefined },
  fetch?: typeof globalThis.fetch,
): AiSetup | null {
  const provider = env.get(AI_ENV.provider)?.trim() ?? ``
  if (provider === ``) return null
  if (!isProvider(provider)) {
    throw new Error(`${AI_ENV.provider} must be one of ${Object.keys(LLM_PRESETS).join(`, `)}`)
  }
  const preset = LLM_PRESETS[provider]
  const model = env.get(AI_ENV.model)?.trim() ?? ``
  if (model === ``) throw new Error(`${AI_ENV.model} is required when ${AI_ENV.provider} is set`)
  const apiKey = env.get(AI_ENV.apiKey)?.trim() || undefined
  if (apiKey === undefined && preset.keyRequired) {
    throw new Error(`${AI_ENV.apiKey} is required for ${AI_ENV.provider}=${provider}`)
  }
  const baseUrl = env.get(AI_ENV.baseUrl)?.trim() || preset.baseUrl
  let client: ChatClient
  try {
    client = createChatClient({
      baseUrl: { ...preset, baseUrl },
      apiKey,
      model,
      fetch,
      timeoutMs: LLM_DEFAULT_TIMEOUT_MS,
    })
  } catch {
    throw new Error(
      `${AI_ENV.baseUrl} must be an http or https address without credentials, and ` +
        `${AI_ENV.apiKey} printable ASCII without spaces, sent only over https or to localhost`,
    )
  }
  return {
    provider,
    client,
    review: {
      perHousehold: readCap(
        env,
        AI_ENV.reviewsPerHousehold,
        AI_REVIEW_DEFAULT_CAPS.perHousehold,
      ),
      server: readCap(env, AI_ENV.reviewsServer, AI_REVIEW_DEFAULT_CAPS.server),
    },
  }
}
