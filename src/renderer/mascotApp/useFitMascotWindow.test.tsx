import { render, waitFor } from '@testing-library/react'
import { useRef } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useFitMascotWindow } from './useFitMascotWindow'

const fitMascotWindow = vi.fn().mockResolvedValue({ x: 500, y: 300 })

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }
}

function Harness({ onMoved, showBubble }: { onMoved: (p: { x: number; y: number }) => void; showBubble: boolean }): JSX.Element {
  const rootRef = useRef<HTMLDivElement>(null)
  useFitMascotWindow(rootRef, [showBubble], onMoved)
  return (
    <div ref={rootRef}>
      <div data-mascot-hitbox="" data-testid="character" />
      {showBubble && <div data-mascot-hitbox="" data-testid="bubble" />}
      <div data-testid="not-a-hitbox" />
    </div>
  )
}

beforeEach(() => {
  fitMascotWindow.mockClear()
  Object.defineProperty(window, 'mogulis', {
    configurable: true,
    value: { fitMascotWindow } as unknown as Window['mogulis']
  })
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 300 })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 600 })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const id = this.dataset.testid
    if (id === 'character') return rect(152, 452, 140, 140) // 右下から8pxの位置にあるもぐた本体
    if (id === 'bubble') return rect(110, 400, 144, 40) // もぐたより左・上にはみ出す吹き出し
    if (id === 'not-a-hitbox') return rect(0, 0, 300, 600)
    return rect(0, 0, 0, 0)
  })
})

describe('useFitMascotWindow', () => {
  it('shrinks the window to just the character plus animation padding', async () => {
    const onMoved = vi.fn()
    render(<Harness onMoved={onMoved} showBubble={false} />)

    // 幅 = 300 - 152 + 左余白12、高さ = 600 - 452 + 上余白16
    await waitFor(() => expect(fitMascotWindow).toHaveBeenCalledWith({ width: 160, height: 164 }))
    await waitFor(() => expect(onMoved).toHaveBeenCalledWith({ x: 500, y: 300 }))
  })

  it('grows to include the speech bubble while it is shown', async () => {
    const { rerender } = render(<Harness onMoved={vi.fn()} showBubble={false} />)
    await waitFor(() => expect(fitMascotWindow).toHaveBeenCalledTimes(1))

    rerender(<Harness onMoved={vi.fn()} showBubble />)
    await waitFor(() => expect(fitMascotWindow).toHaveBeenLastCalledWith({ width: 202, height: 216 }))
  })
})
