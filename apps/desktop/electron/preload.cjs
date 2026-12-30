/* eslint-disable @typescript-eslint/no-require-imports */
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('miphamDesktop', {
  bootstrap: () => ipcRenderer.invoke('mipham:bootstrap'),
  pickFolder: () => ipcRenderer.invoke('mipham:pick-folder'),
  trustWorkspace: (dir) => ipcRenderer.invoke('mipham:trust-workspace', dir),
  api: (method, path, body) => ipcRenderer.invoke('mipham:api', { method, path, body }),
  subscribe: (sessionId) => ipcRenderer.invoke('mipham:subscribe', sessionId),
  unsubscribe: (sessionId) => ipcRenderer.invoke('mipham:unsubscribe', sessionId),
  send: (sessionId, message) => ipcRenderer.invoke('mipham:send', { sessionId, message }),
  onEvent: (callback) => {
    const listener = (_event, payload) => callback(payload)
    ipcRenderer.on('mipham:event', listener)
    return () => ipcRenderer.removeListener('mipham:event', listener)
  },
  openExternal: (url) => ipcRenderer.invoke('mipham:open-external', url),
  info: () => ipcRenderer.invoke('mipham:info'),
})
