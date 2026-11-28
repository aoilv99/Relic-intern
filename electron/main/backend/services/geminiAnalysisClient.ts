import { ApiError as GoogleApiError, GoogleGenAI } from '@google/genai'
import type { Part } from '@google/genai'
import type { AnalysisInput } from './analysisInput'

// 課題の解析に使うGeminiのモデル。軽くて速い Gemini 3.1 Flash-Lite を使う
// (2.5 Flash-Liteは2026年10月に提供終了し、呼ぶと失敗するようになったため)
export const GEMINI_MODEL = 'gemini-3.1-flash-lite'
// GEMINI_MODELが混雑(503)や利用上限(429)で使えない時に代わりに使うモデル
export const GEMINI_FALLBACK_MODEL = 'gemini-3.6-flash'
// 混雑・利用上限で断られた時の試し方: 同じモデルで少し待って1回やり直し、
// それでもだめなら代わりのモデルで1回試す
export const GEMINI_ATTEMPTS: readonly { model: string; delayMs: number }[] = [
  { model: GEMINI_MODEL, delayMs: 0 },
  { model: GEMINI_MODEL, delayMs: 1500 },
  { model: GEMINI_FALLBACK_MODEL, delayMs: 0 }
]
// やり直す価値のある失敗(一時的な混雑・利用上限)。キー不正や応答不正はやり直さない
const RETRYABLE_ERROR_KINDS: ReadonlySet<GeminiClientErrorKind> = new Set([
  'service_unavailable',
  'rate_limited'
])
export const GEMINI_TIMEOUT_MS = 90_000

export type GeminiClientErrorKind =
  | 'invalid_key'
  | 'rate_limited'
  | 'timeout'
  | 'service_unavailable'
  | 'request_failed'
  | 'invalid_response'

export class GeminiClientError extends Error {
  constructor(readonly kind: GeminiClientErrorKind, options?: ErrorOptions) {
    super('Gemini request failed', options)
    this.name = 'GeminiClientError'
  }
}

export interface GenerateAssignmentRequest {
  apiKey: string
  input: AnalysisInput
  prompt: string
  responseJsonSchema: unknown
}

export interface GeminiAnalysisClient {
  generateAssignment(request: GenerateAssignmentRequest): Promise<string>
}

/** 1つのモデルへ1回だけリクエストする関数(テストでは差し替える) */
export type GeminiRequestSender = (model: string, request: GenerateAssignmentRequest) => Promise<string>

export class GoogleGeminiAnalysisClient implements GeminiAnalysisClient {
  private readonly sendRequest: GeminiRequestSender
  private readonly sleep: (ms: number) => Promise<void>

  constructor(options?: {
    sendRequest?: GeminiRequestSender
    sleep?: (ms: number) => Promise<void>
  }) {
    this.sendRequest = options?.sendRequest ?? sendGeminiRequest
    this.sleep = options?.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
  }

  async generateAssignment(request: GenerateAssignmentRequest): Promise<string> {
    let lastError: GeminiClientError | undefined
    for (const attempt of GEMINI_ATTEMPTS) {
      if (attempt.delayMs > 0) await this.sleep(attempt.delayMs)
      try {
        return await this.sendRequest(attempt.model, request)
      } catch (error) {
        if (!(error instanceof GeminiClientError) || !RETRYABLE_ERROR_KINDS.has(error.kind)) throw error
        lastError = error
      }
    }
    throw lastError ?? new GeminiClientError('request_failed')
  }
}

/** 指定したモデルへ1回だけ解析をリクエストする */
async function sendGeminiRequest(model: string, request: GenerateAssignmentRequest): Promise<string> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), GEMINI_TIMEOUT_MS)
  try {
    const client = new GoogleGenAI({ apiKey: request.apiKey })
    const response = await client.models.generateContent({
      model,
      contents: [
        {
          role: 'user',
          parts: buildGeminiInputParts(request.input)
        }
      ],
      config: {
        systemInstruction: request.prompt,
        responseMimeType: 'application/json',
        responseJsonSchema: request.responseJsonSchema,
        abortSignal: controller.signal,
        httpOptions: {
          timeout: GEMINI_TIMEOUT_MS,
          retryOptions: { attempts: 1 }
        }
      }
    })
    const text = response.text
    if (!text) throw new GeminiClientError('invalid_response')
    return text
  } catch (error) {
    if (error instanceof GeminiClientError) throw error
    const classified = classifyGeminiError(error, controller.signal.aborted)
    // 画面には大まかな種類しか出さないため、原因を調べられるよう詳細をログに残す。
    // (Googleから返るエラー内容とモデル名だけで、APIキーは含めない)
    console.error('[gemini] request failed', {
      model,
      kind: classified.kind,
      status: error instanceof GoogleApiError ? error.status : readStatus(error),
      message: error instanceof Error ? error.message : String(error)
    })
    throw classified
  } finally {
    clearTimeout(timeout)
  }
}

export function buildGeminiInputParts(input: AnalysisInput): Part[] {
  if (input.kind === 'text') return [{ text: input.text }]
  return [
    {
      inlineData: {
        data: input.data.toString('base64'),
        mimeType: input.mimeType
      }
    }
  ]
}

function classifyGeminiError(error: unknown, aborted: boolean): GeminiClientError {
  if (aborted || (error instanceof Error && /timeout|abort/i.test(error.name))) {
    return new GeminiClientError('timeout', { cause: error })
  }
  const status = error instanceof GoogleApiError ? error.status : readStatus(error)
  const message = error instanceof Error ? error.message : ''
  if (status === 401 || status === 403 || (status === 400 && /api key/i.test(message))) {
    return new GeminiClientError('invalid_key', { cause: error })
  }
  if (status === 408) return new GeminiClientError('timeout', { cause: error })
  if (status === 429) return new GeminiClientError('rate_limited', { cause: error })
  if (status !== undefined && [500, 502, 503, 504].includes(status)) {
    return new GeminiClientError('service_unavailable', { cause: error })
  }
  return new GeminiClientError('request_failed', { cause: error })
}

function readStatus(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('status' in error)) return undefined
  return typeof error.status === 'number' ? error.status : undefined
}
