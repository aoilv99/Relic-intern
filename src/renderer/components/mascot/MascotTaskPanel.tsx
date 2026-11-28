/**
 * このファイルは何をするファイルか:
 * もぐたのメニューの「タスク確認」から開く、小さな未完了タスク一覧です。
 * 管理画面(ダッシュボード)を開かずに、タスクの確認と「完了にする」ができます。
 *
 * このファイルの中でやっていること:
 * - 未完了タスクを締切が近い順に取得して表示する(期限切れは赤、24時間以内は黄色)
 * - 課題データが変わった通知(window.mogulis.onDataChanged)を受けたら再取得する
 * - 丸いチェックボタンで完了にする。完了処理そのもの(API呼び出しと、もぐたが
 *   どんぐりを食べる演出)は親(MascotApp)のonCompleteが行う
 * - 完了直後は「取り消す」を少しの間だけ表示し、押されたら未完了へ戻す
 * - 「管理画面で見る」で従来どおりメインウィンドウの課題一覧を開ける
 */

import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react'
import { Check, X } from 'lucide-react'
import { getTasks } from '@renderer/services/api/taskApi'
import { formatRemainingLabel, getTaskDisplayStatus, isDueSoon } from '@renderer/lib/taskStatus'
import type { Task } from '@shared/types/api'

// 完了直後に「取り消す」を出しておく時間(ms)
const UNDO_VISIBLE_MS = 4000

interface MascotTaskPanelProps {
  /**
   * タスクを完了にする。`from`はチェックボタンの画面上の中心座標(どんぐりの飛び始め位置)。
   * 成功したらtrue、失敗したらfalseを返す
   */
  onComplete: (task: Task, from: { x: number; y: number }) => Promise<boolean>
  /** 完了にしたタスクを未完了へ戻す。成功したらtrue */
  onUndo: (task: Task) => Promise<boolean>
  onOpenDashboard: () => void
  onClose: () => void
}

type LoadState = 'loading' | 'ready' | 'error'

export function MascotTaskPanel({
  onComplete,
  onUndo,
  onOpenDashboard,
  onClose
}: MascotTaskPanelProps): JSX.Element {
  const [tasks, setTasks] = useState<Task[]>([])
  const [total, setTotal] = useState(0)
  const [loadState, setLoadState] = useState<LoadState>('loading')
  // 完了処理中(どんぐりを食べている最中)のタスクID。行を薄くしてボタンを押せなくする
  const [completingIds, setCompletingIds] = useState<Set<string>>(new Set())
  const [notice, setNotice] = useState<{ message: string; undoTask: Task | null } | null>(null)
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const load = useCallback(async () => {
    try {
      const response = await getTasks({ filter: 'incomplete', sort: 'deadlineAsc', pageSize: 50 })
      setTasks(response.tasks)
      setTotal(response.total)
      setLoadState('ready')
    } catch {
      setLoadState('error')
    }
  }, [])

  useEffect(() => {
    void load()
    return window.mogulis.onDataChanged(() => void load())
  }, [load])

  useEffect(() => () => clearTimeout(noticeTimer.current), [])

  const showNotice = useCallback((message: string, undoTask: Task | null = null) => {
    clearTimeout(noticeTimer.current)
    setNotice({ message, undoTask })
    noticeTimer.current = setTimeout(() => setNotice(null), UNDO_VISIBLE_MS)
  }, [])

  const setCompleting = (taskId: string, completing: boolean): void =>
    setCompletingIds((current) => {
      const next = new Set(current)
      if (completing) next.add(taskId)
      else next.delete(taskId)
      return next
    })

  const handleComplete = async (task: Task, event: MouseEvent<HTMLButtonElement>): Promise<void> => {
    const rect = event.currentTarget.getBoundingClientRect()
    setCompleting(task.id, true)
    const ok = await onComplete(task, { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 })
    setCompleting(task.id, false)
    if (ok) {
      setTasks((current) => current.filter((item) => item.id !== task.id))
      setTotal((current) => Math.max(0, current - 1))
      showNotice(`「${task.title}」完了！`, task)
    } else {
      showNotice('うまく完了にできなかった…')
    }
  }

  const handleUndo = async (task: Task): Promise<void> => {
    clearTimeout(noticeTimer.current)
    setNotice(null)
    const ok = await onUndo(task)
    if (ok) await load()
    else showNotice('元に戻せなかった…')
  }

  return (
    <div
      data-mascot-hitbox=""
      className="absolute bottom-full right-0 z-10 mb-2 flex max-h-[300px] w-[184px] flex-col overflow-hidden rounded-2xl border border-secondary/60 bg-surface shadow-xl"
      role="dialog"
      aria-label="未完了タスク"
    >
      <div className="flex items-center justify-between border-b border-secondary/40 px-3 py-2">
        <span className="text-xs font-bold text-text-base">
          未完了タスク{loadState === 'ready' && <span className="ml-1 text-primary">{total}</span>}
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label="閉じる"
          className="rounded-full p-0.5 text-muted transition hover:bg-background hover:text-text-base"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {notice && (
        <div
          role="status"
          className="flex items-center justify-between gap-1 bg-success/10 px-3 py-1.5 text-[11px] text-success"
        >
          <span className="line-clamp-2">{notice.message}</span>
          {notice.undoTask && (
            <button
              type="button"
              onClick={() => void handleUndo(notice.undoTask as Task)}
              className="shrink-0 font-bold underline"
            >
              取り消す
            </button>
          )}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto">
        {loadState === 'loading' && <p className="px-3 py-4 text-center text-xs text-muted">読み込み中…</p>}
        {loadState === 'error' && (
          <div className="px-3 py-4 text-center text-xs text-muted">
            <p>タスクを読み込めなかった…</p>
            <button type="button" onClick={() => void load()} className="mt-1 font-bold text-primary underline">
              もう一度
            </button>
          </div>
        )}
        {loadState === 'ready' && tasks.length === 0 && (
          <p className="px-3 py-4 text-center text-xs text-muted">未完了のタスクはないよ！</p>
        )}
        {loadState === 'ready' && tasks.length > 0 && (
          <ul>
            {tasks.map((task) => {
              const completing = completingIds.has(task.id)
              const overdue = getTaskDisplayStatus(task) === 'overdue'
              const dueSoon = isDueSoon(task)
              const remainingClass = overdue ? 'text-danger' : dueSoon ? 'text-warning' : 'text-muted'
              return (
                <li
                  key={task.id}
                  className={`flex items-start gap-2 border-b border-secondary/20 px-3 py-2 transition-opacity last:border-b-0 ${
                    completing ? 'opacity-40' : ''
                  }`}
                >
                  <button
                    type="button"
                    disabled={completing}
                    onClick={(event) => void handleComplete(task, event)}
                    aria-label={`「${task.title}」を完了にする`}
                    className="group mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 border-primary transition hover:bg-primary disabled:cursor-default"
                  >
                    <Check
                      className={`h-3 w-3 text-white transition ${
                        completing ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                      }`}
                      strokeWidth={3}
                    />
                  </button>
                  <div className="min-w-0 flex-1">
                    <p className={`line-clamp-2 text-xs font-medium text-text-base ${completing ? 'line-through' : ''}`}>
                      {task.title}
                    </p>
                    <p className="mt-0.5 truncate text-[10px]">
                      <span className={`font-bold ${remainingClass}`}>{formatRemainingLabel(task)}</span>
                      {task.subject && <span className="text-muted"> ・ {task.subject}</span>}
                    </p>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </div>

      <button
        type="button"
        onClick={onOpenDashboard}
        className="border-t border-secondary/40 px-3 py-2 text-center text-[11px] font-bold text-primary transition hover:bg-background"
      >
        管理画面で見る
      </button>
    </div>
  )
}
