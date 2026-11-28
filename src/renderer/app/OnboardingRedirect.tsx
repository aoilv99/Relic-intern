/**
 * このファイルは何をするファイルか:
 * 初回起動時、まだチュートリアル(`/onboarding`)を見ていなければ、
 * アプリ起動直後に一度だけ自動でそこへ移動させる、画面には何も表示しない
 * コンポーネントです。
 *
 * このファイルの中でやっていること:
 * - マウント時に1回だけ、`hasSeenOnboarding`が`false`かつ現在`/onboarding`に
 *   いなければ`navigate('/onboarding')`する(以降、セッション中は再チェックしない。
 *   ユーザーがチュートリアル中に他の画面へ移動しても強制的に連れ戻さないため)
 */

import { useEffect, useRef } from 'react'
import { Navigate, useNavigate } from 'react-router-dom'
import { useOnboardingStore } from '@renderer/stores/onboardingStore'

export function OnboardingRedirect(): null {
  const navigate = useNavigate()
  const hasCheckedRef = useRef(false)

  useEffect(() => {
    if (hasCheckedRef.current) return
    hasCheckedRef.current = true
    const hasSeenOnboarding = useOnboardingStore.getState().hasSeenOnboarding
    if (!hasSeenOnboarding && window.location.hash !== '#/onboarding') {
      navigate('/onboarding')
    }
  }, [navigate])

  return null
}

/**
 * 最初の画面(`/`)の行き先。初回(チュートリアル未読)ならチュートリアルへ、それ以外は課題一覧へ移動する。
 * 以前は`/`が常に課題一覧へNavigateしており、上のOnboardingRedirectが`/onboarding`へ
 * 移動した直後にそれを上書きしてしまうため、初回起動でもチュートリアルが出なかった。
 */
export function HomeRedirect(): JSX.Element {
  const hasSeenOnboarding = useOnboardingStore((state) => state.hasSeenOnboarding)
  return <Navigate to={hasSeenOnboarding ? '/tasks?filter=upcoming' : '/onboarding'} replace />
}
