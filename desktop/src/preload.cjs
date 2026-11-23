// The only bridge between the page and the main process. No credential or Node API crosses it.
const { contextBridge, ipcRenderer } = require('electron')

const subscribe = channel => callback => {
  const listener = (_event, payload) => callback(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

contextBridge.exposeInMainWorld('circle', {
  platform: process.platform,
  state: () => ipcRenderer.invoke('state'),
  probe: address => ipcRenderer.invoke('probe', address),
  pair: (address, code, name) => ipcRenderer.invoke('pair', address, code, name),
  send: (text, attachments) => ipcRenderer.invoke('send', text, attachments),
  upload: (data, name, type) => ipcRenderer.invoke('upload', data, name, type),
  attachment: id => ipcRenderer.invoke('attachment', id),
  saveAttachment: (id, name) => ipcRenderer.invoke('save-attachment', id, name),
  answer: (cardId, response) => ipcRenderer.invoke('answer', cardId, response),
  abort: () => ipcRenderer.invoke('abort'),
  devices: () => ipcRenderer.invoke('devices'),
  revoke: id => ipcRenderer.invoke('revoke', id),
  connectors: () => ipcRenderer.invoke('connectors'),
  connect: id => ipcRenderer.invoke('connect-connector', id),
  disconnect: id => ipcRenderer.invoke('disconnect-connector', id),
  setToolPolicy: (id, tool, policy) => ipcRenderer.invoke('set-tool-policy', id, tool, policy),
  signOut: () => ipcRenderer.invoke('sign-out'),
  reconnect: () => ipcRenderer.invoke('reconnect'),
  onStatus: subscribe('status'),
  onItems: subscribe('items'),
  onReset: subscribe('reset'),
  onToast: subscribe('toast'),
  onBinding: subscribe('binding'),
})
