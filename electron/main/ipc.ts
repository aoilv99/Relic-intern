/**
 * このファイルは何をするファイルか:
 * レンダラー(画面側のReactコード)から呼び出される「IPC(プロセス間通信)」の
 * 受け口(ハンドラ)をまとめて登録するファイルです。
 * 「ウィンドウを開く」「画像をメインウィンドウへ渡す」「スクリーンショットを撮る」など、
 * レンダラーだけではできない(Node.js/OSの機能が必要な)処理をここで実行します。
 *
 * このファイルの中でやっていること:
 * - `registerIpcHandlers()` で、preload経由(window.mogulis.xxx)から呼べる各種処理を登録する
 * - マスコットウィンドウやメインウィンドウの表示・移動・位置取得
 * - デスクトップ通知の表示
 * - ドラッグ&ドロップやスクリーンショットで得た画像ファイルを、一時ファイルとして保存し
 *   メインウィンドウへ「これを解析してね」と知らせる(pending-image)
 * - `captureScreenRegion()` で、画面全体をキャプチャしてから、
 *   オーバーレイウィンドウでユーザーに範囲選択させ、選んだ範囲だけを切り出して保存する
 * - レンダラーがfile://のURLを直接fetchできない制約があるため、
 *   ファイルの中身をIPC経由で読み出す `mogulis:read-file` を提供する
 * - メインウィンドウ側の実際の進行状況(解析完了/失敗、タスク登録完了)を
 *   もぐたへ中継する(`mogulis:notify-mascot-event`)。これにより、もぐたの表情が
 *   「画像を渡した瞬間」ではなく「本当に解析・登録が完了したタイミング」で切り替わる
 * - 撮影したスクリーンショットをすぐには解析せず、プレビューウィンドウに表示して
 *   ユーザー自身の手でもぐたへドラッグ&ドロップしてもらう。ElectronのOSネイティブ
 *   ファイルドラッグ(`webContents.startDrag`)は別ウィンドウ間だとメインプロセスを
 *   ドラッグ終了までブロックしてしまい、描画が乱れたりドロップが検知できなかったり
 *   する問題があったため、代わりにプレビューウィンドウ自体をマウスに追従させて実際に
 *   動かし(もぐた自身のドラッグ移動と同じ仕組み)、マウスを離した位置がもぐたの
 *   ウィンドウと重なっていれば「ドロップされた」とみなす方式にしている
 */

import {
  app,
  desktopCapturer,
  dialog,
  ipcMain,
  Notification,
  screen,
  shell,
  systemPreferences
} from 'electron'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { MascotTaskTier, RuntimeApiConfig } from '@shared/constants'
import type { PendingImagePayload, ScreenCaptureResult } from '@shared/types/electron'
import { backendStatusEvents, taskEvents, type BackendStatus } from './backend/taskEvents'
import { getDroppedFileExtension } from './droppedFileExtension'
import {
  createMainWindow,
  createMascotWindow,
  createOverlayWindow,
  createScreenshotPreviewWindow,
  getMainWindow,
  getMascotWindow,
  getScreenshotPreviewWindow,
  fitMascotWindow,
  getMascotCharacterBounds,
  resizeMascotWindowForTier
} from './windows'

/**
 * Sends an IPC message to the main window, waiting for it to finish loading if needed.
 * (日本語訳: メインウィンドウへIPCメッセージを送る。まだ読み込み中なら、
 *  読み込みが終わってから送るように待機する)
 * メインウィンドウはまだ開かれていない場合もあるため、
 * `createMainWindow()`で(必要なら新規作成しつつ)ウィンドウを取得してから送信する。
 */
function sendToMainWindowWhenReady(channel: string, payload: unknown): void {
  const win = createMainWindow()
  const send = (): void => win.webContents.send(channel, payload)
  if (win.webContents.isLoading()) {
    // ページ読み込み中に送っても届かないため、読み込み完了イベントを待ってから送る
    win.webContents.once('did-finish-load', send)
  } else {
    send()
  }
}

/** Windowsのパス(バックスラッシュ区切り)を file:// URL 形式に変換する */
function toFileUrl(filePath: string): string {
  return `file://${filePath.replace(/\\/g, '/')}`
}

/** メインウィンドウ・もぐたウィンドウの両方(存在していれば)へ同じIPCメッセージを送る */
function broadcastToAllWindows(channel: string, payload?: unknown): void {
  for (const win of [getMainWindow(), getMascotWindow()]) {
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
  }
}

/** アプリ起動時に一度だけ呼び出し、preloadから使えるすべてのIPCハンドラを登録する */
export function registerIpcHandlers(runtimeApiConfig: RuntimeApiConfig): void {
  ipcMain.handle('mogulis:get-runtime-api-config', async () => structuredClone(runtimeApiConfig))

  // メインウィンドウを開く(既存のルートのまま表示するだけ)
  ipcMain.handle('mogulis:open-main-window', async () => {
    createMainWindow()
  })

  // メインウィンドウを開いて、指定したルート(例: "/tasks")へ移動させる
  ipcMain.handle('mogulis:open-main-window-at-route', async (_event, route: string) => {
    sendToMainWindowWhenReady('mogulis:navigate', route)
  })

  // 既にファイルとして保存済みのスクリーンショット画像を、メインウィンドウへ引き渡す
  ipcMain.handle(
    'mogulis:open-main-window-with-captured-image',
    async (_event, input: { filePath: string; fileUrl: string }) => {
      const payload: PendingImagePayload = {
        fileUrl: input.fileUrl,
        filePath: input.filePath,
        fileName: path.basename(input.filePath),
        mimeType: 'image/png'
      }
      sendToMainWindowWhenReady('mogulis:pending-image', payload)
    }
  )

  // ドラッグ&ドロップされた画像データ(バイト列)を一時ファイルとして保存し、
  // そのファイルをメインウィンドウへ引き渡す
  ipcMain.handle(
    'mogulis:open-main-window-with-image-data',
    async (_event, input: { name: string; type: string; data: ArrayBuffer }) => {
      // MIMEタイプから一時ファイルの拡張子を決める。
      const extension = getDroppedFileExtension(input.type)
      const filePath = path.join(app.getPath('temp'), `mogulis-drop-${Date.now()}.${extension}`)
      await fs.writeFile(filePath, Buffer.from(input.data))
      const payload: PendingImagePayload = {
        fileUrl: toFileUrl(filePath),
        filePath,
        fileName: input.name,
        mimeType: input.type
      }
      sendToMainWindowWhenReady('mogulis:pending-image', payload)
    }
  )

  // マスコットウィンドウを隠す
  ipcMain.handle('mogulis:hide-mascot-window', async () => {
    getMascotWindow()?.hide()
  })

  // マスコットウィンドウを表示する(無ければ新しく作る)
  ipcMain.handle('mogulis:show-mascot-window', async () => {
    const win = getMascotWindow() ?? createMascotWindow()
    win.show()
  })

  // マスコットウィンドウをドラッグで移動させた時、新しい座標を設定する
  ipcMain.handle(
    'mogulis:move-mascot-window',
    async (_event, position: { x: number; y: number }) => {
      getMascotWindow()?.setPosition(Math.round(position.x), Math.round(position.y))
    }
  )

  // マスコットウィンドウの現在位置を返す(ドラッグ開始時の基準座標として使う)
  ipcMain.handle('mogulis:get-mascot-position', async () => {
    const [x, y] = getMascotWindow()?.getPosition() ?? [0, 0]
    return { x, y }
  })

  // 既定のブラウザで外部URLを開く(チュートリアルの案内リンク等)。
  // http(s)以外(file:/javascript:等)は安全のため拒否する
  ipcMain.handle('mogulis:open-external', async (_event, url: string) => {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return
    await shell.openExternal(url)
  })

  // OSのデスクトップ通知を表示する
  ipcMain.handle('mogulis:show-notification', async (_event, input: { title: string; body: string }) => {
    new Notification({ title: input.title, body: input.body }).show()
  })

  // package.jsonのバージョン番号を返す
  ipcMain.handle('mogulis:get-app-version', async () => app.getVersion())

  // 画面の範囲選択スクリーンショットを実行する(詳細は下のcaptureScreenRegion関数)
  ipcMain.handle('mogulis:capture-screen-region', async () => captureScreenRegion())

  // Renderer `fetch()` can't load file:// URLs from the http://localhost
  // origin the dev server runs under, so pending-image handoffs are read
  // back through IPC instead.
  // (日本語訳: 開発サーバー(http://localhost)で動くレンダラーからは
  //  fetch()でfile://のURLを読み込めないため、代わりにIPC経由でファイルの
  //  中身(バイナリ)を直接読み出せるようにする)
  ipcMain.handle('mogulis:read-file', async (_event, filePath: string) => {
    // レンダラーから任意のファイル(~/.ssh等)を読めないよう、
    // このアプリが一時フォルダに書き出した画像だけに限定する
    if (!isAppTempFile(filePath)) throw new Error('Reading this file is not allowed')
    const buffer = await fs.readFile(filePath)
    // Node.jsのBufferをブラウザ側で扱えるArrayBufferへ変換して返す
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength)
  })

  // メインウィンドウ(解析中/解析結果確認画面)から、実際の進行状況をもぐたへ中継する
  ipcMain.handle('mogulis:notify-mascot-event', async (_event, mascotEvent: string) => {
    getMascotWindow()?.webContents.send('mogulis:mascot-event', mascotEvent)
  })

  // 撮影したスクリーンショットを、もぐたの近くに小さなプレビューウィンドウとして表示する
  ipcMain.handle('mogulis:show-screenshot-preview', async (_event, filePath: string) => {
    createScreenshotPreviewWindow(filePath)
  })

  // プレビューウィンドウの「×」で閉じる
  ipcMain.handle('mogulis:close-screenshot-preview', async () => {
    getScreenshotPreviewWindow()?.close()
  })

  // プレビューウィンドウの現在位置を返す(ドラッグ開始時の基準座標として使う)
  ipcMain.handle('mogulis:get-screenshot-preview-position', async () => {
    const [x, y] = getScreenshotPreviewWindow()?.getPosition() ?? [0, 0]
    return { x, y }
  })

  // プレビューウィンドウをマウスに追従させて、実際に動かす
  ipcMain.handle(
    'mogulis:move-screenshot-preview',
    async (_event, position: { x: number; y: number }) => {
      getScreenshotPreviewWindow()?.setPosition(Math.round(position.x), Math.round(position.y))
    }
  )

  // プレビューウィンドウのドラッグが終わった(マウスを離した)時の処理。
  // 現在位置がもぐたウィンドウと重なっていれば「食べさせた」とみなし、
  // その画像をメインウィンドウへ引き渡して解析を開始する。重なっていなければ
  // 何もしない(プレビューはそのままの位置に残り、もう一度ドラッグし直せる)。
  ipcMain.handle('mogulis:end-screenshot-preview-drag', async (_event, filePath: string) => {
    const previewWindow = getScreenshotPreviewWindow()
    const mascotWindow = getMascotWindow()
    if (!previewWindow || previewWindow.isDestroyed() || !mascotWindow) {
      return { dropped: false }
    }

    // 吹き出しやメニューではなく、もぐた本体に重ねた時だけ「食べさせた」とみなす
    const dropped = rectsOverlap(
      previewWindow.getBounds(),
      getMascotCharacterBounds() ?? mascotWindow.getBounds()
    )
    if (!dropped) return { dropped: false }

    previewWindow.close()
    const payload: PendingImagePayload = {
      fileUrl: toFileUrl(filePath),
      filePath,
      fileName: path.basename(filePath),
      mimeType: 'image/png'
    }
    sendToMainWindowWhenReady('mogulis:pending-image', payload)
    // もぐたウィンドウへ「食べ終わった」ことを伝え、食べる演出を再生させる
    mascotWindow.webContents.send('mogulis:screenshot-eaten')
    return { dropped: true }
  })

  // タスクtierに応じてもぐたウィンドウの大きさを変える
  ipcMain.handle('mogulis:resize-mascot-window', async (_event, tier: MascotTaskTier) => {
    resizeMascotWindowForTier(tier)
  })

  // もぐたウィンドウを、表示中の中身(キャラクター・吹き出し・メニュー等)ぴったりの大きさにする
  ipcMain.handle(
    'mogulis:fit-mascot-window',
    async (_event, size: { width: number; height: number }) => fitMascotWindow(size)
  )

  // 課題データが変更された(作成/更新/状態切替/削除)ことを、全ウィンドウへ即座にpushする。
  // ポーリングの代わりに、TaskServiceがミューテーション成功直後に発行するイベントを購読する。
  taskEvents.on('changed', () => {
    broadcastToAllWindows('mogulis:data-changed')
  })

  // 内蔵バックエンドの起動/停止を、全ウィンドウへ即座にpushする(/healthポーリングの代わり)
  backendStatusEvents.on('status', (status: BackendStatus) => {
    broadcastToAllWindows('mogulis:backend-status', status)
  })

  // プレビューウィンドウが実際にドラッグされている間、もぐた側へ伝える。
  // もぐたはこれを受けて「ホバー時」の表情に切り替える(=近づいてきたことに気づく)
  ipcMain.handle('mogulis:set-screenshot-dragging', async (_event, dragging: boolean) => {
    getMascotWindow()?.webContents.send('mogulis:screenshot-dragging', dragging)
  })
}

/** ドロップ/スクショ時にこのアプリが一時フォルダへ保存したファイルかどうかを判定する */
function isAppTempFile(filePath: unknown): boolean {
  if (typeof filePath !== 'string') return false
  const resolved = path.resolve(filePath)
  return (
    path.dirname(resolved) === path.resolve(app.getPath('temp')) &&
    /^mogulis-(?:drop|capture)-\d+\.[a-z]+$/.test(path.basename(resolved))
  )
}

/**
 * macOSで「画面収録」が許可されていない時に、許可の手順を案内するダイアログを出す。
 * 「システム設定を開く」を押すと、画面収録の設定画面を直接開く。
 * 許可した後はアプリの再起動が必要(macOSの仕様)。
 */
async function showScreenRecordingPermissionGuide(): Promise<void> {
  const target = app.isPackaged
    ? 'MoguLis'
    : '開発中は npm run dev を実行したアプリ(ターミナルなど)'
  const { response } = await dialog.showMessageBox({
    type: 'info',
    buttons: ['システム設定を開く', 'あとで'],
    defaultId: 0,
    cancelId: 1,
    message: 'スクショには「画面収録」の許可が必要です',
    detail:
      `システム設定 > プライバシーとセキュリティ > 画面収録とシステムオーディオ録音 で、` +
      `${target} をオンにしてください。\n許可した後は、アプリを一度終了してから起動し直してください。`
  })
  if (response === 0) {
    await shell.openExternal(
      'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'
    )
  }
}

/** 2つの矩形(ウィンドウの位置とサイズ)が少しでも重なっているかを判定する */
function rectsOverlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number }
): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y
}

/**
 * 画面の範囲選択スクリーンショットを行うメイン処理。
 * 大まかな流れ:
 *   1. 画面全体をキャプチャする(desktopCapturer)
 *   2. 範囲選択用の透明なオーバーレイウィンドウを開く
 *   3. ユーザーがドラッグで範囲を選ぶ(または選ばずキャンセルする)のを待つ
 *   4. 選ばれた範囲だけを切り出してPNGとして一時ファイルに保存する
 * キャンセルされた場合、または範囲が小さすぎる場合は null を返す。
 */
async function captureScreenRegion(): Promise<ScreenCaptureResult | null> {
  const primaryDisplay = screen.getPrimaryDisplay()
  // 高解像度ディスプレイ(Retina等)でもぼやけないよう、拡大率(scaleFactor)を考慮した
  // 実ピクセルサイズでキャプチャする
  const scaleFactor = primaryDisplay.scaleFactor
  const thumbnailSize = {
    width: Math.round(primaryDisplay.size.width * scaleFactor),
    height: Math.round(primaryDisplay.size.height * scaleFactor)
  }

  // macOSは「画面収録」の許可が無いと画面を取り込めない。拒否されている時は
  // 失敗の顔を見せるだけでなく、許可の手順を案内してシステム設定を開けるようにする
  if (process.platform === 'darwin') {
    const status = systemPreferences.getMediaAccessStatus('screen')
    if (status === 'denied' || status === 'restricted') {
      await showScreenRecordingPermissionGuide()
      return null
    }
  }

  // OSから画面全体の静止画(ソース一覧)を取得する。
  // macOSで許可がまだ決まっていない(not-determined)場合は、ここでOSの許可ダイアログが出る
  let sources: Electron.DesktopCapturerSource[]
  try {
    sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize })
  } catch (error) {
    if (process.platform !== 'darwin') throw error
    await showScreenRecordingPermissionGuide()
    return null
  }
  // メインディスプレイに対応するソースを探す(見つからなければ先頭を使う)
  const source = sources.find((s) => s.display_id === String(primaryDisplay.id)) ?? sources[0]
  if (!source) return null

  const fullImage = source.thumbnail
  // 範囲選択用の透明なオーバーレイウィンドウを表示する
  const overlayWindow = createOverlayWindow()
  // 範囲選択が終わるとウィンドウは閉じられるため、座標の基準になる位置を先に覚えておく
  let overlayContentBounds = overlayWindow.getContentBounds()
  overlayWindow.webContents.once('did-finish-load', () => {
    if (!overlayWindow.isDestroyed()) overlayContentBounds = overlayWindow.getContentBounds()
  })

  // オーバーレイ側から「範囲を確定した(overlay:region-confirmed)」または
  // 「キャンセルした(overlay:region-cancelled)」の通知が来るのを待つ。
  // ウィンドウが閉じられた場合もキャンセル扱いにする。
  const region = await new Promise<{ x: number; y: number; width: number; height: number } | null>(
    (resolve) => {
      // 複数の完了経路(確定/キャンセル/ウィンドウクローズ)があるため、
      // 二重に処理されないよう「settled」フラグで一度だけ実行されるようにする
      let settled = false

      const finish = (value: { x: number; y: number; width: number; height: number } | null): void => {
        if (settled) return
        settled = true
        ipcMain.removeListener('overlay:region-confirmed', handleConfirm)
        ipcMain.removeListener('overlay:region-cancelled', handleCancel)
        resolve(value)
        if (!overlayWindow.isDestroyed()) overlayWindow.close()
      }

      const handleConfirm = (
        _event: Electron.IpcMainEvent,
        rect: { x: number; y: number; width: number; height: number }
      ): void => finish(rect)
      const handleCancel = (): void => finish(null)

      ipcMain.once('overlay:region-confirmed', handleConfirm)
      ipcMain.once('overlay:region-cancelled', handleCancel)
      overlayWindow.once('closed', () => finish(null))
    }
  )

  // キャンセルされた場合、または選択範囲が小さすぎる(誤クリックとみなせる)場合は失敗として扱う
  if (!region || region.width < 4 || region.height < 4) {
    return null
  }

  // 選択範囲はオーバーレイウィンドウ内の座標なので、画面全体の座標へ直す。
  // (macOSでオーバーレイがメニューバー/Dockを避けて配置された場合でも、ずれずに切り抜ける)
  const offsetX = overlayContentBounds.x - primaryDisplay.bounds.x
  const offsetY = overlayContentBounds.y - primaryDisplay.bounds.y
  const imageSize = fullImage.getSize()
  const cropX = Math.max(0, Math.round((region.x + offsetX) * scaleFactor))
  const cropY = Math.max(0, Math.round((region.y + offsetY) * scaleFactor))

  // 選択された範囲(CSSピクセル)を、実ピクセル(scaleFactor倍)に変換して画像を切り抜く
  const cropped = fullImage.crop({
    x: cropX,
    y: cropY,
    width: Math.min(Math.round(region.width * scaleFactor), imageSize.width - cropX),
    height: Math.min(Math.round(region.height * scaleFactor), imageSize.height - cropY)
  })

  // 切り抜いた画像をPNG形式のバイト列に変換し、一時フォルダにファイルとして保存する
  const buffer = cropped.toPNG()
  const filePath = path.join(app.getPath('temp'), `mogulis-capture-${Date.now()}.png`)
  await fs.writeFile(filePath, buffer)

  return { filePath, fileUrl: toFileUrl(filePath) }
}
