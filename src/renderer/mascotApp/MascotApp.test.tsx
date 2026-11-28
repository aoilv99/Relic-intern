import { act, render, screen, fireEvent, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useMascotStore } from '@renderer/stores/mascotStore'
import type { Task } from '@shared/types/api'
import type { MascotNotificationEvent } from '@shared/types/electron'

vi.mock('./useMascotTaskTier', () => ({ useMascotTaskTier: () => 'task0' }))

const chatterHook = vi.hoisted(() => ({ useMascotChatter: vi.fn() }))
vi.mock('./useMascotChatter', () => chatterHook)

const taskApi = vi.hoisted(() => ({ getTasks: vi.fn(), updateTaskStatus: vi.fn() }))
vi.mock('@renderer/services/api/taskApi', () => taskApi)

import { MascotApp } from './MascotApp'

const desktop = {
  getMascotPosition: vi.fn().mockResolvedValue({ x: 0, y: 0 }),
  onScreenshotEaten: vi.fn((_callback: () => void) => vi.fn()),
  onDataChanged: vi.fn((_callback: () => void) => vi.fn()),
  fitMascotWindow: vi.fn().mockResolvedValue({ x: 0, y: 0 }),
  onScreenshotDragging: vi.fn(() => vi.fn()),
  onMascotEvent: vi.fn((_callback: (mascotEvent: MascotNotificationEvent) => void) => vi.fn()),
  openMainWindowAtRoute: vi.fn().mockResolvedValue(undefined),
  captureScreenRegion: vi.fn().mockResolvedValue(null),
  showScreenshotPreview: vi.fn().mockResolvedValue(undefined),
  hideMascotWindow: vi.fn().mockResolvedValue(undefined),
  moveMascotWindow: vi.fn().mockResolvedValue(undefined),
  openMainWindowWithImageData: vi.fn().mockResolvedValue(undefined)
}

beforeEach(() => {
  vi.clearAllMocks()
  window.localStorage.clear()
  Object.defineProperty(File.prototype, 'arrayBuffer', {
    configurable: true,
    value: vi.fn().mockResolvedValue(new ArrayBuffer(8))
  })
  useMascotStore.setState({ state: 'idle', menuOpen: true, chatterEnabled: true })
  Object.defineProperty(window, 'mogulis', {
    configurable: true,
    value: desktop as unknown as Window['mogulis']
  })
})

describe('MascotApp menu actions', () => {
  beforeEach(() => {
    // 自動おしゃべりOFFでも、既存のメニュー操作経路はすべて維持される
    useMascotStore.setState({ chatterEnabled: false })
  })

  it.each([
    ['テキスト', '/analyze/text'],
    ['PDF', '/analyze/pdf']
  ])('opens %s in the existing main window route', async (label, route) => {
    render(<MascotApp />)
    fireEvent.click(screen.getByRole('button', { name: label }))
    await waitFor(() => expect(desktop.openMainWindowAtRoute).toHaveBeenCalledWith(route))
    expect(useMascotStore.getState().menuOpen).toBe(false)
  })

  it('keeps the existing screenshot capture event', async () => {
    render(<MascotApp />)
    fireEvent.click(screen.getByRole('button', { name: 'スクショ' }))
    await waitFor(() => expect(desktop.captureScreenRegion).toHaveBeenCalledTimes(1))
  })

  it('keeps the existing minimize event', async () => {
    render(<MascotApp />)
    fireEvent.click(screen.getByRole('button', { name: 'しまう' }))
    await waitFor(() => expect(desktop.hideMascotWindow).toHaveBeenCalledTimes(1))
  })
})

describe('MascotApp chatter toggle', () => {
  it('switches from the stop action to the resume action without closing the menu', () => {
    render(<MascotApp />)

    fireEvent.click(screen.getByRole('button', { name: 'おしゃべり停止' }))

    expect(useMascotStore.getState().chatterEnabled).toBe(false)
    expect(useMascotStore.getState().menuOpen).toBe(true)
    expect(screen.getByRole('button', { name: 'おしゃべり再開' })).toBeInTheDocument()
  })

  it('passes the persisted OFF setting into chatter scheduling without disabling the mascot', () => {
    useMascotStore.setState({ menuOpen: false, chatterEnabled: false })
    render(<MascotApp />)

    expect(chatterHook.useMascotChatter).toHaveBeenLastCalledWith(expect.any(Function), false)
    expect(screen.getByRole('button', { name: 'もぐた' })).toBeInTheDocument()
  })
})

describe('MascotApp file drop', () => {
  beforeEach(() => {
    // drop解析とそのfeedbackも、自動おしゃべり設定から独立している
    useMascotStore.setState({ chatterEnabled: false })
  })

  it.each([
    ['PNG', 'image/png', 'task.png'],
    ['JPEG', 'image/jpeg', 'task.jpg'],
    ['WebP', 'image/webp', 'task.webp'],
    ['PDF', 'application/pdf', 'task.pdf']
  ])('hands %s bytes to the existing IPC path', async (_label, type, name) => {
    const file = new File(['source'], name, { type })
    const data = new ArrayBuffer(6)
    Object.defineProperty(file, 'arrayBuffer', { value: vi.fn().mockResolvedValue(data) })
    render(<MascotApp />)

    fireEvent.drop(screen.getByRole('button', { name: 'もぐた' }), {
      dataTransfer: { files: [file] }
    })

    await waitFor(() =>
      expect(desktop.openMainWindowWithImageData).toHaveBeenCalledWith({ name, type, data })
    )
  })

  it('normalizes an empty PDF MIME before handing it to IPC', async () => {
    const file = new File(['%PDF-1.7'], 'task.pdf', { type: '' })
    render(<MascotApp />)
    fireEvent.drop(screen.getByRole('button', { name: 'もぐた' }), {
      dataTransfer: { files: [file] }
    })

    await waitFor(() =>
      expect(desktop.openMainWindowWithImageData).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'task.pdf', type: 'application/pdf' })
      )
    )
  })

  it('rejects unsupported files without invoking IPC', async () => {
    const file = new File(['plain text'], 'notes.txt', { type: 'text/plain' })
    render(<MascotApp />)
    fireEvent.drop(screen.getByRole('button', { name: 'もぐた' }), {
      dataTransfer: { files: [file] }
    })

    expect(await screen.findByText(/対応していないファイル形式/)).toBeInTheDocument()
    expect(desktop.openMainWindowWithImageData).not.toHaveBeenCalled()
    expect(useMascotStore.getState().state).toBe('error')
  })

  it('keeps analysis failure feedback visible while chatter is OFF', () => {
    render(<MascotApp />)
    const onMascotEvent = desktop.onMascotEvent.mock.calls[0]?.[0] as (
      mascotEvent: 'analyzing-failed'
    ) => void

    act(() => onMascotEvent('analyzing-failed'))

    expect(screen.getByText('解析に失敗しちゃった…')).toBeInTheDocument()
    expect(useMascotStore.getState().state).toBe('error')
  })
})

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    title: '線形代数 レポート',
    subject: '線形代数',
    deadline: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString(),
    submissionMethod: null,
    description: null,
    status: 'incomplete',
    sourceImageUrl: null,
    sourceImageName: null,
    analysisId: null,
    confidence: null,
    calendarSync: null,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...overrides
  }
}

function mascotImageSrc(): string {
  return (screen.getByAltText('もぐた') as HTMLImageElement).getAttribute('src') ?? ''
}

describe('MascotApp task panel', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    useMascotStore.setState({ chatterEnabled: false })
    taskApi.getTasks.mockResolvedValue({ tasks: [makeTask()], total: 1, page: 1, pageSize: 50 })
    taskApi.updateTaskStatus.mockResolvedValue(makeTask({ status: 'completed' }))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('opens the incomplete task list inside the mascot window instead of the main window', async () => {
    render(<MascotApp />)
    fireEvent.click(screen.getByRole('button', { name: 'タスク確認' }))

    expect(await screen.findByText('線形代数 レポート')).toBeTruthy()
    expect(taskApi.getTasks).toHaveBeenCalledWith({ filter: 'incomplete', sort: 'deadlineAsc', pageSize: 50 })
    expect(desktop.openMainWindowAtRoute).not.toHaveBeenCalled()
    expect(useMascotStore.getState().menuOpen).toBe(false)
  })

  it('completes a task and plays the acorn-eating animation', async () => {
    render(<MascotApp />)
    fireEvent.click(screen.getByRole('button', { name: 'タスク確認' }))
    fireEvent.click(await screen.findByRole('button', { name: '「線形代数 レポート」を完了にする' }))

    expect(screen.getByTestId('acorn-snack')).toBeTruthy()
    await waitFor(() =>
      expect(taskApi.updateTaskStatus).toHaveBeenCalledWith('11111111-1111-4111-8111-111111111111', 'completed')
    )

    // 飛んできた後はもぐもぐ顔で噛む
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600)
    })
    expect(mascotImageSrc()).toContain('moguta_mog')

    // 食べ終わったら一覧から消え、取り消しボタン付きの完了メッセージが出る
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000)
    })
    expect(screen.queryByTestId('acorn-snack')).toBeNull()
    expect(screen.queryByText('線形代数 レポート')).toBeNull()
    expect(screen.getByRole('status').textContent).toContain('完了！')

    fireEvent.click(screen.getByRole('button', { name: '取り消す' }))
    await waitFor(() =>
      expect(taskApi.updateTaskStatus).toHaveBeenCalledWith('11111111-1111-4111-8111-111111111111', 'incomplete')
    )
  })

  it('stops the animation and keeps the task when completing fails', async () => {
    taskApi.updateTaskStatus.mockRejectedValueOnce(new Error('offline'))
    render(<MascotApp />)
    fireEvent.click(screen.getByRole('button', { name: 'タスク確認' }))
    fireEvent.click(await screen.findByRole('button', { name: '「線形代数 レポート」を完了にする' }))

    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('うまく完了にできなかった'))
    expect(screen.queryByTestId('acorn-snack')).toBeNull()
    expect(screen.getByText('線形代数 レポート')).toBeTruthy()
    expect(useMascotStore.getState().state).toBe('error')
  })

  it('still opens the main window task list from the panel', async () => {
    render(<MascotApp />)
    fireEvent.click(screen.getByRole('button', { name: 'タスク確認' }))
    fireEvent.click(await screen.findByRole('button', { name: '管理画面で見る' }))

    await waitFor(() => expect(desktop.openMainWindowAtRoute).toHaveBeenCalledWith('/tasks'))
    expect(screen.queryByRole('dialog', { name: '未完了タスク' })).toBeNull()
  })
})

describe('MascotApp screenshot eating', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    useMascotStore.setState({ menuOpen: false, chatterEnabled: false })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('eats the screenshot as an acorn, then starts thinking', async () => {
    render(<MascotApp />)
    const onEaten = desktop.onScreenshotEaten.mock.calls[0][0]
    act(() => onEaten())

    expect(screen.getByTestId('acorn-snack')).toBeTruthy()
    expect(useMascotStore.getState().state).toBe('eating')

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500)
    })
    expect(screen.queryByTestId('acorn-snack')).toBeNull()
    expect(useMascotStore.getState().state).toBe('thinking')
  })
})
