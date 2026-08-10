import type { UniSearchApi } from './index'

declare global {
  interface Window {
    api: UniSearchApi
  }
}
