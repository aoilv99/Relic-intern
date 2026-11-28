// @vitest-environment node

import { describe, expect, it, vi } from 'vitest'
import {
  buildGeminiInputParts,
  GEMINI_FALLBACK_MODEL,
  GEMINI_MODEL,
  GeminiClientError,
  GoogleGeminiAnalysisClient,
  type GenerateAssignmentRequest
} from './geminiAnalysisClient'
import type { AnalysisInput } from './analysisInput'

const request: GenerateAssignmentRequest = {
  apiKey: 'test-key',
  input: { kind: 'text', text: '課題' },
  prompt: 'prompt',
  responseJsonSchema: {}
}

describe('Gemini retry and fallback', () => {
  const sleep = vi.fn().mockResolvedValue(undefined)

  it('retries the same model once when it is overloaded, then succeeds', async () => {
    const sendRequest = vi
      .fn()
      .mockRejectedValueOnce(new GeminiClientError('service_unavailable'))
      .mockResolvedValueOnce('{"ok":true}')
    const client = new GoogleGeminiAnalysisClient({ sendRequest, sleep })

    await expect(client.generateAssignment(request)).resolves.toBe('{"ok":true}')
    expect(sendRequest.mock.calls.map(([model]) => model)).toEqual([GEMINI_MODEL, GEMINI_MODEL])
    expect(sleep).toHaveBeenCalledWith(1500)
  })

  it('falls back to the other model when the primary stays overloaded or rate limited', async () => {
    const sendRequest = vi
      .fn()
      .mockRejectedValueOnce(new GeminiClientError('service_unavailable'))
      .mockRejectedValueOnce(new GeminiClientError('rate_limited'))
      .mockResolvedValueOnce('{"ok":true}')
    const client = new GoogleGeminiAnalysisClient({ sendRequest, sleep })

    await expect(client.generateAssignment(request)).resolves.toBe('{"ok":true}')
    expect(sendRequest.mock.calls.map(([model]) => model)).toEqual([
      GEMINI_MODEL,
      GEMINI_MODEL,
      GEMINI_FALLBACK_MODEL
    ])
  })

  it('reports the last error when every attempt is overloaded', async () => {
    const sendRequest = vi.fn().mockRejectedValue(new GeminiClientError('service_unavailable'))
    const client = new GoogleGeminiAnalysisClient({ sendRequest, sleep })

    await expect(client.generateAssignment(request)).rejects.toMatchObject({ kind: 'service_unavailable' })
    expect(sendRequest).toHaveBeenCalledTimes(3)
  })

  it.each(['invalid_key', 'invalid_response', 'timeout', 'request_failed'] as const)(
    'does not retry a %s error',
    async (kind) => {
      const sendRequest = vi.fn().mockRejectedValue(new GeminiClientError(kind))
      const client = new GoogleGeminiAnalysisClient({ sendRequest, sleep })

      await expect(client.generateAssignment(request)).rejects.toMatchObject({ kind })
      expect(sendRequest).toHaveBeenCalledTimes(1)
    }
  )
})

describe('Gemini analysis input parts', () => {
  it.each([
    { input: { kind: 'image', mimeType: 'image/png', data: Buffer.from([1, 2, 3]) } as AnalysisInput },
    { input: { kind: 'pdf', mimeType: 'application/pdf', data: Buffer.from('%PDF-1.7') } as AnalysisInput }
  ])('sends $input.kind bytes as one inlineData part', ({ input }) => {
    expect(buildGeminiInputParts(input)).toEqual([
      { inlineData: { data: input.kind === 'text' ? '' : input.data.toString('base64'), mimeType: input.kind === 'text' ? '' : input.mimeType } }
    ])
  })

  it('sends text as one unmodified text part without Base64', () => {
    const text = '日本語\n全角：２０２６／０８／０８'
    expect(buildGeminiInputParts({ kind: 'text', text })).toEqual([{ text }])
  })
})
