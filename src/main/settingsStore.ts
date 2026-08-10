import Store from 'electron-store'

interface SettingsSchema {
  apiKey: string
  model: string
}

const store = new Store<SettingsSchema>({
  name: 'unisearch-navi-settings',
  // electron-storeの簡易難読化（完全な暗号化ではないが、平文保存は避ける）
  encryptionKey: 'unisearch-navi-local-settings',
  defaults: {
    apiKey: '',
    model: 'claude-3-5-sonnet-latest'
  }
})

export function getSettings(): SettingsSchema {
  return {
    apiKey: store.get('apiKey'),
    model: store.get('model')
  }
}

export function setSettings(settings: Partial<SettingsSchema>): SettingsSchema {
  if (typeof settings.apiKey === 'string') store.set('apiKey', settings.apiKey)
  if (typeof settings.model === 'string' && settings.model.trim()) {
    store.set('model', settings.model.trim())
  }
  return getSettings()
}

export function hasApiKey(): boolean {
  return store.get('apiKey').trim().length > 0
}
