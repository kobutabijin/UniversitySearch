import { contextBridge, ipcRenderer } from 'electron'

const api = {
  generateKeywordPrompt: (keyword: string): Promise<string> =>
    ipcRenderer.invoke('prompt:generateKeyword', keyword),

  savePromptText: (text: string): Promise<string> =>
    ipcRenderer.invoke('prompt:saveText', { kind: 'prompt', text }),

  copyToClipboard: (text: string): Promise<boolean> => ipcRenderer.invoke('clipboard:copy', text),

  listSavedPrompts: (): Promise<Array<{ fileName: string; savedAt: string }>> =>
    ipcRenderer.invoke('prompt:listSaved'),

  loadSavedPrompt: (fileName: string): Promise<string> =>
    ipcRenderer.invoke('prompt:loadSaved', fileName),

  openResultsFolder: (): Promise<string> => ipcRenderer.invoke('shell:openResultsFolder'),

  mergeResultExcels: (): Promise<{
    outputPath: string
    sourceFileCount: number
    inputRowCount: number
    outputRowCount: number
    duplicateCount: number
    skippedFileCount: number
  }> => ipcRenderer.invoke('results:mergeExcels'),

  getSettings: (): Promise<{ apiKey: string; model: string }> =>
    ipcRenderer.invoke('settings:get'),

  setSettings: (settings: {
    apiKey?: string
    model?: string
  }): Promise<{ apiKey: string; model: string }> => ipcRenderer.invoke('settings:set', settings),

  runDepartmentDetailCollection: (args: { urls: string[] }): Promise<string> =>
    ipcRenderer.invoke('collect:departmentDetail', args),

  runDepartmentDetailByConditionCollection: (args: {
    siteUrl: string
    frames: string[][]
  }): Promise<string> => ipcRenderer.invoke('collect:departmentDetailByCondition', args),

  onDepartmentDetailProgress: (callback: (message: string) => void): (() => void) => {
    const listener = (_e: Electron.IpcRendererEvent, message: string): void => callback(message)
    ipcRenderer.on('progress:departmentDetail', listener)
    return () => ipcRenderer.removeListener('progress:departmentDetail', listener)
  }
}

contextBridge.exposeInMainWorld('api', api)

export type UniSearchApi = typeof api
