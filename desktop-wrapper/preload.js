const { contextBridge } = require('electron')

// Runs sandboxed with context isolation; the page only learns it is in Electron.
contextBridge.exposeInMainWorld('isElectron', true)
