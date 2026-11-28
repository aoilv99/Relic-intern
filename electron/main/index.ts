/**
 * このファイルは何をするファイルか:
 * Electronアプリの「メインプロセス」のエントリーポイント(起動時に最初に実行されるファイル)です。
 * アプリ全体のライフサイクル(起動・ウィンドウの出し入れ・終了)を管理します。
 *
 * このファイルの中でやっていること:
 * - アプリ起動時にIPC(レンダラーとメインプロセスの通信)ハンドラを登録する
 * - 常駐リス(マスコット)ウィンドウを作成する
 * - タスクトレイのアイコンを作成する
 * - macOSのDockアイコンクリックなどで「activate」イベントが来たときの挙動を定義する
 * - ウィンドウを全部閉じても即座にアプリを終了させず、トレイに常駐させ続ける
 */

import { app, BrowserWindow, dialog, shell } from 'electron'
import path from 'node:path'
import { startBackend, stopBackend } from './backend/lifecycle'
import { BACKEND_HOST } from '@shared/constants'
import { resolveSettingsFilePath } from './backend/settingsPath'
import {
  backendStartupDialogMessage,
  backendStartupLogFields,
  toBackendStartupError
} from './backend/startupError'
import { createSafeStorageEncryptionProvider } from './backend/encryption/safeStorageEncryption'
import { registerIpcHandlers } from './ipc'
import { createTray } from './tray'
import {
  createMainWindow,
  createMascotWindow,
  getMainWindow,
  getMascotWindow,
  setQuitting
} from './windows'

// データの保存先(userData)は、アプリ名に関係なく以前からの「mogulis」フォルダに固定する。
// アプリ名をMoguLisからMogListに変えると保存先フォルダ名も変わり、登録済みの課題や
// 設定が見えなくなってしまうため。(Windows/macOSではフォルダ名の大文字小文字は区別されない)
app.setPath('userData', path.join(app.getPath('appData'), 'mogulis'))

// Windowsの通知(トースト)にアプリ名を正しく表示させるためのID設定(Windows専用API)
if (process.platform === 'win32') {
  app.setAppUserModelId('com.mogulis.app')
}

// アプリのウィンドウが外部サイトを読み込まないようにする。preload(window.mogulis)が
// 外部ページへ公開されるのを防ぐため、新規ウィンドウとアプリ外への遷移は拒否し、
// http(s)リンクはOSの既定ブラウザで開く
app.on('web-contents-created', (_event, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  contents.on('will-navigate', (event, url) => {
    const devServerUrl = process.env['ELECTRON_RENDERER_URL']
    const isAppUrl =
      url.startsWith('file://') ||
      (devServerUrl !== undefined && new URL(url).origin === new URL(devServerUrl).origin)
    if (!isAppUrl) event.preventDefault()
  })
})

const hasSingleInstanceLock = app.requestSingleInstanceLock()

if (!hasSingleInstanceLock) {
  // 既に起動中のMogListがある場合、2つ目のプロセスはバックエンドを起動せず終了する
  app.quit()
} else {
  let backendShutdownStarted = false
  let backendShutdownComplete = false

  // 起動中にもう一度アイコンから起動された時は、新しいプロセスを作らず管理画面を開く。
  // (以前は管理画面を一度も開いていないと、表示中のもぐたを「表示」するだけで
  //  見た目には何も起きず、「インストールしたのに開けない」状態になっていた)
  app.on('second-instance', () => {
    getMascotWindow()?.show()
    createMainWindow()
  })

  // Electronの初期化後、バックエンドのlisten完了を待ってからRendererを初期化する
  void app
    .whenReady()
    .then(async () => {
      const startedBackend = await startBackend({
        version: app.getVersion(),
        userDataPath: app.getPath('userData'),
        encryptionProvider: createSafeStorageEncryptionProvider(),
        developmentRendererUrl: process.env['ELECTRON_RENDERER_URL']
      })

      // レンダラー(画面側)から呼び出せるIPC関数(openMainWindow等)を登録する
      registerIpcHandlers(startedBackend.runtimeApiConfig)
      // デスクトップ右下に表示する常駐リスのウィンドウを作成する
      createMascotWindow()
      // タスクトレイにアイコンとメニュー(管理画面を開く/終了)を作成する
      createTray()
      // アイコンから起動した時に何が起きたか分かるよう、管理画面も開く。
      // 初回起動なら管理画面側(OnboardingRedirect)がそのままチュートリアルを始める
      createMainWindow()

      // macOSでDockアイコンをクリックした時などに発火するイベント
      app.on('activate', () => {
        // ウィンドウが1つも無い場合は、常駐リスのウィンドウを作り直す
        if (BrowserWindow.getAllWindows().length === 0) {
          createMascotWindow()
          return
        }
        // メインウィンドウが存在すればそれを表示し、無ければマスコットウィンドウを表示する
        const mainWindow = getMainWindow()
        if (mainWindow) {
          mainWindow.show()
        } else {
          getMascotWindow()?.show()
        }
      })
    })
    .catch((error: unknown) => {
      const startupError = toBackendStartupError(
        error,
        null,
        resolveSettingsFilePath(app.getPath('userData')),
        BACKEND_HOST
      )
      console.error('Failed to start the local backend:', backendStartupLogFields(startupError))
      dialog.showErrorBox(
        'バックエンドの起動に失敗しました',
        backendStartupDialogMessage(startupError)
      )
      app.quit()
    })

  // 正式なアプリ終了時だけバックエンドを閉じる。完了後のapp.quit()再発火は
  // backendShutdownCompleteで通過させ、終了ループを防止する。
  app.on('before-quit', (event) => {
    setQuitting(true)
    if (backendShutdownComplete) return

    event.preventDefault()
    if (backendShutdownStarted) return
    backendShutdownStarted = true

    void stopBackend()
      .catch((error: unknown) => {
        console.error('Failed to stop the local backend cleanly:', error)
      })
      .finally(() => {
        backendShutdownComplete = true
        app.quit()
      })
  })
}

// MogList lives on in the tray after its windows are hidden — only the tray's
// "終了" menu item (which flips setQuitting(true)) should actually quit the app.
// (日本語訳: ウィンドウを閉じてもアプリは終了せずトレイに常駐し続ける。
//  実際に終了するのは、トレイメニューの「終了」がsetQuitting(true)を呼んだ時だけ)
app.on('window-all-closed', () => {
  // no-op: intentionally do not quit here
  // (ここでは何もしない。全ウィンドウが閉じても自動終了させないための空処理)
})
