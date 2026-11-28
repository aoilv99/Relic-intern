import { render, screen } from '@testing-library/react'
import { MemoryRouter, Navigate, Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it } from 'vitest'
import { useOnboardingStore } from '@renderer/stores/onboardingStore'
import { HomeRedirect, OnboardingRedirect } from './OnboardingRedirect'

function renderAt(path: string, home: JSX.Element): void {
  render(
    <MemoryRouter initialEntries={[path]}>
      <OnboardingRedirect />
      <Routes>
        <Route path="/" element={home} />
        <Route path="/onboarding" element={<p>チュートリアル</p>} />
        <Route path="/tasks" element={<p>タスク一覧</p>} />
      </Routes>
    </MemoryRouter>
  )
}

describe('first launch routing', () => {
  beforeEach(() => {
    window.localStorage.clear()
    useOnboardingStore.setState({ hasSeenOnboarding: false })
  })

  it('reproduces the old bug: the home redirect overrode the onboarding redirect', () => {
    renderAt('/', <Navigate to="/tasks" replace />)
    expect(screen.getByText('タスク一覧')).toBeInTheDocument()
  })

  it('opens the tutorial on the very first launch', () => {
    renderAt('/', <HomeRedirect />)
    expect(screen.getByText('チュートリアル')).toBeInTheDocument()
  })

  it('opens the task list once the tutorial has been seen', () => {
    useOnboardingStore.setState({ hasSeenOnboarding: true })
    renderAt('/', <HomeRedirect />)
    expect(screen.getByText('タスク一覧')).toBeInTheDocument()
  })
})
