const { app, BrowserWindow, session, shell } = require('electron')
const path = require('path')

// Reddit and GitHub reject browser-originated requests that carry an Origin
// header; the desktop build talks to them directly, so the header is dropped.
const STRIP_ORIGIN = { urls: ['*://*.reddit.com/*', '*://*.github.com/*'] }

const createWindow = () => {
  const win = new BrowserWindow({
    width: 1024,
    height: 768,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  })
  const appUrl = new URL('file://' + path.join(__dirname, 'dist', 'index.html').replace(/\\/g, '/'))
  // Links leave the app for the system browser; the window only shows the bundled app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(appUrl.href.replace(/index\.html$/, ''))) {
      e.preventDefault()
      if (/^https?:\/\//.test(url)) shell.openExternal(url)
    }
  })
  win.loadFile(path.join(__dirname, 'dist', 'index.html'))
}

app.whenReady().then(() => {
  session.defaultSession.webRequest.onBeforeSendHeaders(STRIP_ORIGIN, (details, callback) => {
    delete details.requestHeaders.Origin
    callback({ requestHeaders: details.requestHeaders })
  })
  // No permission (camera, notifications, …) is needed by the app.
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false))
  createWindow()
})

app.on('window-all-closed', () => {
  app.quit()
})
