/**
 * このファイルは何をするファイルか:
 * もぐたの「どんぐりを食べる」演出の進行(どの段階にいるか)を管理するフックです。
 *
 * このファイルの中でやっていること:
 * - `play(kind, options)`で演出を開始し、食べ終わった時に解決されるPromiseを返す
 * - 段階は incoming(どんぐりが飛んでくる)→ chewing(もぐもぐ)→ happy(ごちそうさま)。
 *   happyはタスク完了の時だけ(スクショは食べた後に解析が続くため、すぐ「考え中」へ移る)
 * - `cancel()`で途中でも演出を止められる(タスク完了APIが失敗した時など)
 * - 各段階の長さはstyles/index.cssのacorn-snack-*アニメーションと合わせてある
 */

import { useCallback, useEffect, useRef, useState } from 'react'

export type AcornSnackKind = 'screenshot' | 'task'
export type AcornSnackPhase = 'incoming' | 'chewing' | 'happy'

export interface AcornSnackState {
  id: number
  kind: AcornSnackKind
  phase: AcornSnackPhase
  from: { x: number; y: number } | null
  withHappyEnding: boolean
}

// 各段階の長さ(ms)。CSS側: 飛来520ms → かじる3回(260ms間隔) → ハート
export const ACORN_INCOMING_MS = 520
export const ACORN_CHEWING_MS = 820
export const ACORN_HAPPY_MS = 700

interface PlayOptions {
  from?: { x: number; y: number } | null
  /** 食べ終わった後に嬉しい顔+ハートを見せるか(既定: タスク完了の時だけtrue) */
  withHappyEnding?: boolean
}

export function useAcornSnack(): {
  snack: AcornSnackState | null
  play: (kind: AcornSnackKind, options?: PlayOptions) => Promise<void>
  cancel: () => void
} {
  const [snack, setSnack] = useState<AcornSnackState | null>(null)
  const timers = useRef<ReturnType<typeof setTimeout>[]>([])
  const pendingResolve = useRef<(() => void) | null>(null)
  const nextId = useRef(1)

  const clearTimers = useCallback(() => {
    timers.current.forEach(clearTimeout)
    timers.current = []
  }, [])

  const finish = useCallback(() => {
    clearTimers()
    setSnack(null)
    const resolve = pendingResolve.current
    pendingResolve.current = null
    resolve?.()
  }, [clearTimers])

  const play = useCallback(
    (kind: AcornSnackKind, options?: PlayOptions): Promise<void> => {
      // 前の演出が残っていたら、そこで終わったことにしてから新しく始める
      finish()
      const id = nextId.current++
      const withHappyEnding = options?.withHappyEnding ?? kind === 'task'
      setSnack({ id, kind, phase: 'incoming', from: options?.from ?? null, withHappyEnding })

      return new Promise<void>((resolve) => {
        pendingResolve.current = resolve
        const setPhase = (phase: AcornSnackPhase): void =>
          setSnack((current) => (current?.id === id ? { ...current, phase } : current))

        timers.current.push(setTimeout(() => setPhase('chewing'), ACORN_INCOMING_MS))
        const chewEnd = ACORN_INCOMING_MS + ACORN_CHEWING_MS
        if (withHappyEnding) {
          timers.current.push(setTimeout(() => setPhase('happy'), chewEnd))
          timers.current.push(setTimeout(finish, chewEnd + ACORN_HAPPY_MS))
        } else {
          timers.current.push(setTimeout(finish, chewEnd))
        }
      })
    },
    [finish]
  )

  useEffect(() => clearTimers, [clearTimers])

  return { snack, play, cancel: finish }
}
