const { app, BrowserWindow, Menu, MenuItem, dialog, session, shell } = require('electron');
const { fork } = require('node:child_process');
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const { installUpdateMenu } = require('./updates.cjs');

const packaged = app.isPackaged;
const runtime = packaged ? path.join(process.resourcesPath, 'runtime') : path.resolve(__dirname, '..');
const userData = path.join(app.getPath('appData'), 'inkwell-desktop');
const windowPreferences = { contextIsolation: true, nodeIntegration: false, sandbox: true };
let server;
let mainWindow;
let quitting = false;

function startServer(port) {
  const dataDir = path.join(userData, 'data');
  const executable = process.platform === 'win32' ? 'node.exe' : 'node';
  const child = fork(path.join(packaged ? runtime : __dirname, 'server.mjs'), [runtime], {
    execPath: packaged ? path.join(runtime, 'node', 'bin', executable) : process.env.npm_node_execpath || 'node',
    execArgv: [],
    windowsHide: true,
    env: {
      ...process.env,
      NODE_OPTIONS: '',
      NODE_PATH: '',
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      PORT: String(port),
      DATA_DIR: dataDir,
      DB_FILE: path.join(dataDir, 'inkwell.db'),
      WEB_DIST: path.join(runtime, 'apps', 'web', 'dist'),
      PUBLIC_URL: '',
      REGISTRATION: 'closed',
      SECURE_COOKIES: '0',
    },
  });
  server = child;
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      child.kill();
      reject(new Error('The local Inkwell server timed out.'));
    }, 15000);
    child.once('message', (message) => {
      clearTimeout(timeout);
      if (message.error) {
        const error = new Error(message.error);
        error.code = message.code;
        reject(error);
      } else resolve(message);
    });
    child.once('error', (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.once('exit', () => {
      clearTimeout(timeout);
      reject(new Error('The local Inkwell server stopped during startup.'));
    });
  });
}

async function localURL() {
  const portFile = path.join(userData, 'port');
  let port = 0;
  try {
    const saved = Number(readFileSync(portFile, 'utf8'));
    if (Number.isInteger(saved) && saved >= 1024 && saved <= 65535) port = saved;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const ready = await startServer(port).catch((error) => {
    if (port && error.code === 'EADDRINUSE') return startServer(0);
    throw error;
  });
  server.once('exit', () => {
    if (!quitting) fail(new Error('The local Inkwell server stopped unexpectedly.'));
  });
  const url = `http://127.0.0.1:${ready.port}`;
  writeFileSync(portFile, String(ready.port));
  if (ready.cookie) {
    await session.defaultSession.cookies.set({ ...ready.cookie, url, httpOnly: true, sameSite: 'lax', path: '/' });
  }
  return url;
}

function openWebLink(raw) {
  let url;
  try { url = new URL(raw); } catch { return; }
  if (url.protocol === 'https:' || url.protocol === 'http:') {
    void shell.openExternal(url.href).catch(() => {});
  }
}

function protectNavigation(contents, origin) {
  const isLocal = (url) => /^https?:\/\//.test(url) && new URL(url).origin === origin;
  contents.on('will-navigate', (event, url) => {
    if (isLocal(url) || url === 'about:blank') return;
    event.preventDefault();
    openWebLink(url);
  });
  contents.on('will-redirect', (event, url) => {
    if (!isLocal(url)) event.preventDefault();
  });
  contents.setWindowOpenHandler(({ url }) => {
    if (isLocal(url) || url === 'about:blank') return { action: 'allow', overrideBrowserWindowOptions: { webPreferences: windowPreferences } };
    openWebLink(url);
    return { action: 'deny' };
  });
  contents.on('did-create-window', (window) => protectNavigation(window.webContents, origin));
}

async function start() {
  const url = new URL(process.env.INKWELL_URL || await localURL());
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Set INKWELL_URL to an HTTP or HTTPS address.');
  const permissions = new Set(['notifications', 'clipboard-sanitized-write']);
  session.defaultSession.setPermissionCheckHandler((_contents, permission, origin) => permissions.has(permission) && origin === url.origin);
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    const requestingURL = details.requestingUrl || contents?.getURL();
    callback(!!requestingURL && permissions.has(permission) && new URL(requestingURL).origin === url.origin);
  });
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    backgroundColor: '#1e1e1e',
    icon: path.join(runtime, 'apps', 'web', 'dist', 'icon-512.png'),
    title: 'Inkwell',
    autoHideMenuBar: true,
    webPreferences: windowPreferences,
  });
  protectNavigation(mainWindow.webContents, url.origin);
  await mainWindow.loadURL(url.href);
  const checkForUpdates = installUpdateMenu({ app, Menu, MenuItem, dialog, shell, window: mainWindow });
  void checkForUpdates();
}

function fail(error) {
  if (quitting) return;
  dialog.showErrorBox('Inkwell could not open', error.message);
  app.quit();
}

app.setName('Inkwell');
mkdirSync(userData, { recursive: true });
app.setPath('userData', userData);
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    if (mainWindow?.isMinimized()) mainWindow.restore();
    mainWindow?.focus();
  });
  app.whenReady().then(start).catch(fail);
}
app.on('window-all-closed', () => app.quit());
app.on('before-quit', (event) => {
  quitting = true;
  if (!server?.connected) return;
  event.preventDefault();
  const child = server;
  const timeout = setTimeout(() => child.kill(), 3000);
  child.once('exit', () => {
    clearTimeout(timeout);
    server = undefined;
    app.quit();
  });
  child.disconnect();
});
