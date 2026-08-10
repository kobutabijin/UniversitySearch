import { app, shell, BrowserWindow, ipcMain, clipboard } from 'electron'
import { join } from 'path'

import { buildKeywordPrompt } from './promptGenerator'
import { buildOutputPath, getResultsDir, listSavedPrompts, readSavedPrompt } from './results'
import { collectDepartmentDetail, collectDepartmentDetailByCondition } from './collectors'
import { getSettings, setSettings } from './settingsStore'
import { mergeResultExcels } from './mergeResults'
import fs from 'fs'

function createWindow(): void {
  const mainWindow = new BrowserWindow({
    width: 980,
    height: 800,
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow.show()
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })

  if (!app.isPackaged && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }

  registerIpcHandlers(mainWindow)
}

function registerIpcHandlers(mainWindow: BrowserWindow): void {
  ipcMain.handle('prompt:generateKeyword', (_e, keyword: string) => {
    return buildKeywordPrompt(keyword ?? '')
  })

  ipcMain.handle('prompt:saveText', (_e, args: { kind: 'prompt'; text: string }) => {
    const outputPath = buildOutputPath('prompt', 'txt')
    fs.writeFileSync(outputPath, args.text, { encoding: 'utf-8' })
    return outputPath
  })

  ipcMain.handle('clipboard:copy', (_e, text: string) => {
    clipboard.writeText(text ?? '')
    return true
  })

  ipcMain.handle('prompt:listSaved', () => {
    return listSavedPrompts()
  })

  ipcMain.handle('prompt:loadSaved', (_e, fileName: string) => {
    return readSavedPrompt(fileName)
  })

  ipcMain.handle('shell:openResultsFolder', () => {
    const dir = getResultsDir()
    return shell.openPath(dir)
  })

  ipcMain.handle('results:mergeExcels', () => {
    return mergeResultExcels()
  })

  ipcMain.handle('settings:get', () => {
    return getSettings()
  })

  ipcMain.handle(
    'settings:set',
    (_e, settings: { apiKey?: string; model?: string }) => {
      return setSettings(settings ?? {})
    }
  )

  ipcMain.handle('collect:departmentDetail', async (_e, args: { urls: string[] }) => {
    return collectDepartmentDetail(args.urls ?? [], (message) => {
      mainWindow.webContents.send('progress:departmentDetail', message)
    })
  })

  ipcMain.handle(
    'collect:departmentDetailByCondition',
    async (_e, args: { siteUrl: string; frames: string[][] }) => {
      return collectDepartmentDetailByCondition(args.siteUrl ?? '', args.frames ?? [], (message) => {
        mainWindow.webContents.send('progress:departmentDetail', message)
      })
    }
  )
}

app.whenReady().then(() => {
  app.setAppUserModelId('com.unisearchnavi.app')

  createWindow()

  app.on('activate', function () {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})
