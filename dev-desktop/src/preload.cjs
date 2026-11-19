// The only bridge between the page and the main process. No token or Node API crosses it.
const { contextBridge, ipcRenderer } = require('electron')

const subscribe = channel => callback => {
  const listener = (_event, payload) => callback(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

contextBridge.exposeInMainWorld('circle', {
  platform: process.platform,
  state: () => ipcRenderer.invoke('state'),
  send: text => ipcRenderer.invoke('send', text),
  answer: (key, result) => ipcRenderer.invoke('answer', key, result),
  saveSettings: settings => ipcRenderer.invoke('settings', settings),
  reconnect: () => ipcRenderer.invoke('reconnect'),
  clear: () => ipcRenderer.invoke('clear'),
  onItems: subscribe('items'),
  onStatus: subscribe('status'),
  onReset: subscribe('reset'),
})
