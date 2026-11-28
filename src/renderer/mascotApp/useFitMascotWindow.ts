/**
 * このファイルは何をするファイルか:
 * もぐたウィンドウの大きさを、いま表示している中身(キャラクター本体・吹き出し・
 * メニュー・タスク一覧)がぴったり収まる大きさに保つフックです。
 *
 * なぜ必要か:
 * 透明なウィンドウでも、ウィンドウの範囲内のクリックはすべてもぐたが受け取ってしまう。
 * 以前はメニュー用の余白を常に確保した縦長のウィンドウだったため、もぐたの上の
 * 何もない所をクリックしても裏のアプリに届かなかった。ウィンドウ自体を中身ぴったりに
 * することで、当たり判定をもぐたと吹き出しの範囲だけにする(macOS/Windows共通の方法)。
 *
 * このファイルの中でやっていること:
 * - `data-mascot-hitbox`属性が付いた要素の位置を測り、それらが収まる大きさを計算する
 * - 中身はウィンドウの右下を基準に配置されているため、左と上にだけ広げ/縮めればよい
 * - 吹き出しの表示/非表示やタスク一覧の読み込み完了で大きさが変わった時も測り直す
 * - 変わった後のウィンドウ位置をonMovedで親へ伝える(ドラッグ用の位置キャッシュの更新)
 */

import { useLayoutEffect, type DependencyList, type RefObject } from 'react'

/** 当たり判定を付けたい要素に付ける属性名 */
export const MASCOT_HITBOX_ATTRIBUTE = 'data-mascot-hitbox'

// 中身の外側に残す余白(px)。ふわふわ上下する動きや、嬉しい時に少し大きくなる動きが
// ウィンドウの端で切れないための分。右と下はキャラクター枠の外側に既に8pxある
const FIT_PADDING = { top: 16, left: 12 } as const

export function useFitMascotWindow(
  rootRef: RefObject<HTMLElement>,
  deps: DependencyList,
  onMoved: (position: { x: number; y: number }) => void
): void {
  useLayoutEffect(() => {
    const root = rootRef.current
    if (!root) return

    let frame = 0
    let lastSize = ''
    const selector = `[${MASCOT_HITBOX_ATTRIBUTE}]`

    const measure = (): void => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        let minLeft = Infinity
        let minTop = Infinity
        root.querySelectorAll<HTMLElement>(selector).forEach((element) => {
          const rect = element.getBoundingClientRect()
          if (rect.width === 0 && rect.height === 0) return
          minLeft = Math.min(minLeft, rect.left)
          minTop = Math.min(minTop, rect.top)
        })
        if (!Number.isFinite(minLeft) || !Number.isFinite(minTop)) return

        const width = Math.ceil(window.innerWidth - minLeft + FIT_PADDING.left)
        const height = Math.ceil(window.innerHeight - minTop + FIT_PADDING.top)
        const size = `${width}x${height}`
        if (size === lastSize) return
        lastSize = size
        void window.mogulis.fitMascotWindow({ width, height }).then(onMoved)
      })
    }

    measure()
    // 吹き出しの文字数やタスク一覧の件数で大きさが変わった時も測り直す
    const resizeObserver =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    root.querySelectorAll(selector).forEach((element) => resizeObserver?.observe(element))
    window.addEventListener('resize', measure)

    return () => {
      cancelAnimationFrame(frame)
      resizeObserver?.disconnect()
      window.removeEventListener('resize', measure)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
}
