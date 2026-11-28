/**
 * このファイルは何をするファイルか:
 * もぐたが「どんぐりを食べる」演出のうち、どんぐり本体・食べかす・ハートを描くコンポーネントです。
 * スクショを食べた時と、タスクを完了にした時に再生されます。
 *
 * このファイルの中でやっていること:
 * - どんぐりをSVGで描く(タスク完了の時は、実がチェックマーク付きのどんぐりになる)
 * - どんぐりが弧を描いてもぐたの口元へ飛んでくる → 3口でかじられて小さくなる、
 *   という動きをCSSアニメーション(styles/index.cssのacorn-snack-*)で再生する
 * - かじるたびに食べかすが飛び散り、食べ終わるとハートがふわっと浮かぶ
 * - もぐた本体の表情切り替え・もぐもぐ動作は親(MascotApp)が担当する
 */

import type { CSSProperties } from 'react'
import type { AcornSnackKind } from '@renderer/mascotApp/useAcornSnack'

/** もぐたの画像の中で口がある位置(キャラクター枠に対する割合) */
export const MASCOT_MOUTH_POSITION = { x: 0.62, y: 0.4 } as const

// 食べかすが飛ぶ方向(px)と、どの「ひと口」で飛ぶか(0〜2)
const CRUMBS = [
  { x: -18, y: -10, bite: 0 },
  { x: 16, y: -14, bite: 0 },
  { x: -14, y: 8, bite: 1 },
  { x: 20, y: 4, bite: 1 },
  { x: -6, y: -18, bite: 2 },
  { x: 12, y: 14, bite: 2 }
] as const

interface AcornSnackProps {
  kind: AcornSnackKind
  /** どんぐりが飛び始める位置(口元からの相対px)。省略時はもぐたの頭の右上から */
  from?: { x: number; y: number } | null
  /** 食べ終わった後にハートを出すかどうか */
  showHeart: boolean
}

export function AcornSnack({ kind, from, showHeart }: AcornSnackProps): JSX.Element {
  // 既定の飛び始め位置は、もぐたの頭の右上(ウィンドウはもぐたぴったりの大きさなので、枠内に収まる位置)
  const start = from ?? { x: 36, y: -44 }
  const style = {
    left: `${MASCOT_MOUTH_POSITION.x * 100}%`,
    top: `${MASCOT_MOUTH_POSITION.y * 100}%`,
    '--acorn-from-x': `${start.x}px`,
    '--acorn-from-y': `${start.y}px`
  } as CSSProperties

  return (
    <div
      className="pointer-events-none absolute z-20"
      style={style}
      data-testid="acorn-snack"
      aria-hidden="true"
    >
      <div className="acorn-snack-fly">
        <div className="acorn-snack-bite">
          <AcornIcon withCheck={kind === 'task'} />
        </div>
      </div>
      {CRUMBS.map((crumb, index) => (
        <span
          key={index}
          className="acorn-snack-crumb"
          style={
            {
              '--crumb-x': `${crumb.x}px`,
              '--crumb-y': `${crumb.y}px`,
              '--crumb-delay': `${520 + crumb.bite * 260}ms`,
              backgroundColor: index % 2 === 0 ? '#D98A3D' : '#7A4A22'
            } as CSSProperties
          }
        />
      ))}
      {showHeart && <span className="acorn-snack-heart">♥</span>}
    </div>
  )
}

/** どんぐりのアイコン。withCheckなら実の部分に白いチェックマークを入れる */
function AcornIcon({ withCheck }: { withCheck: boolean }): JSX.Element {
  return (
    <svg viewBox="0 0 40 48" width="30" height="36" className="drop-shadow">
      {/* 実 */}
      <path d="M6 20 C6 34 14 44 20 47 C26 44 34 34 34 20 Z" fill="#D98A3D" />
      <path
        d="M11 25 C11 31 13.5 36 16.5 39.5"
        stroke="#F2B36B"
        strokeWidth="2.5"
        fill="none"
        strokeLinecap="round"
      />
      {withCheck && (
        <path
          d="M13.5 30 L18.5 35 L27 25.5"
          stroke="#FFFFFF"
          strokeWidth="3.5"
          fill="none"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
      {/* 帽子(殻斗) */}
      <path d="M3 20 C3 11 11 6 20 6 C29 6 37 11 37 20 C37 22.5 35 23.5 33 23.5 L7 23.5 C5 23.5 3 22.5 3 20 Z" fill="#7A4A22" />
      <path d="M9 15 L13 19 M16 12 L20 16 M23 12 L27 16 M30 15 L33 18" stroke="#5E3717" strokeWidth="1.6" strokeLinecap="round" />
      {/* 軸 */}
      <path d="M20 6 C20 3 22 1.5 25 1.5" stroke="#5E3717" strokeWidth="3" fill="none" strokeLinecap="round" />
    </svg>
  )
}
