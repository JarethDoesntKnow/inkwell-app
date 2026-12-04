const { readFileSync, renameSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const semver = require('semver');

const apiURL = 'https://api.github.com/repos/JarethDoesntKnow/inkwell-app/releases/latest';
const releasesURL = 'https://github.com/JarethDoesntKnow/inkwell-app/releases';
const checkInterval = 24 * 60 * 60 * 1000;

function downloadURL(raw) {
  const prefix = releasesURL + '/';
  if (typeof raw === 'string' && raw.startsWith(prefix) && URL.canParse(raw)) {
    const url = new URL(raw);
    if (url.href.startsWith(prefix)) return url.href;
  }
  return releasesURL;
}

function parseRelease(data) {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('Invalid GitHub release response');
  }
  if (data.draft || data.prerelease || typeof data.tag_name !== 'string') return null;
  const tag = data.tag_name.replace(/^v/, '');
  if (!/^\d/.test(tag) || tag !== tag.trim()) return null;
  const version = semver.parse(tag);
  if (!version || version.prerelease.length) return null;
  return { version: version.version, url: downloadURL(data.html_url) };
}

function isNewerVersion(candidate, current) {
  return Boolean(semver.valid(candidate) && semver.valid(current) && semver.gt(candidate, current));
}

function shouldCheck(settings, now, manual = false) {
  return manual || (settings.automatic !== false &&
    (!Number.isFinite(settings.lastCheck) || now - settings.lastCheck >= checkInterval));
}

function shouldNotify(release, current, skippedVersions = []) {
  return Boolean(release && !skippedVersions.includes(release.version) && isNewerVersion(release.version, current));
}

function installUpdateMenu({ app, Menu, MenuItem, dialog, shell, window }) {
  const statePath = path.join(app.getPath('userData'), 'updates.json');
  let settings = {};
  try {
    const saved = JSON.parse(readFileSync(statePath, 'utf8'));
    if (saved && typeof saved === 'object') settings = saved;
  } catch {
    // A missing or unreadable settings file uses the defaults.
  }
  const skipped = Array.isArray(settings.skippedVersions) ? settings.skippedVersions : [];
  const endpoint = (!app.isPackaged && process.env.INKWELL_UPDATE_URL) || apiURL;

  function save(changes) {
    settings = { ...settings, ...changes };
    writeFileSync(statePath + '.pending', JSON.stringify(settings), { mode: 0o600 });
    renameSync(statePath + '.pending', statePath);
  }

  async function check(manual = false) {
    const now = Date.now();
    if (!checkNow.enabled || !shouldCheck(settings, now, manual) || window.isDestroyed()) return;
    checkNow.enabled = false;
    try {
      save({ lastCheck: now });
      const response = await fetch(endpoint, {
        headers: { 'User-Agent': 'Inkwell-Desktop' },
        credentials: 'omit',
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) throw new Error('GitHub request failed');
      const release = parseRelease(await response.json());
      if (window.isDestroyed() || (!manual && settings.automatic === false)) return;
      const current = app.getVersion();
      if (shouldNotify(release, current, skipped)) {
        const { response: choice } = await dialog.showMessageBox(window, {
          type: 'info',
          message: `Inkwell ${release.version} is available. You have ${current}.`,
          buttons: ['Download', 'Later', 'Skip this version'],
          defaultId: 0,
          cancelId: 1,
        });
        if (choice === 0) await shell.openExternal(release.url).catch(() => {});
        if (choice === 2) {
          skipped.push(release.version);
          save({ skippedVersions: skipped });
        }
      } else if (manual) {
        const message = release && skipped.includes(release.version) && isNewerVersion(release.version, current)
          ? `You skipped Inkwell ${release.version}.`
          : "You're on the latest version.";
        await dialog.showMessageBox(window, { type: 'info', message });
      }
    } catch {
      if (manual && !window.isDestroyed()) {
        await dialog.showMessageBox(window, {
          type: 'info',
          message: "The update check couldn't reach GitHub.",
        }).catch(() => {});
      }
    } finally {
      checkNow.enabled = true;
    }
  }

  const checkNow = new MenuItem({ label: 'Check for updates now', click: () => void check(true) });
  const automatic = new MenuItem({
    label: 'Check for updates automatically',
    type: 'checkbox',
    checked: settings.automatic !== false,
    click: (item) => {
      try { save({ automatic: item.checked }); } catch {}
    },
  });
  const submenu = new Menu();
  submenu.append(automatic);
  submenu.append(checkNow);
  const menu = Menu.getApplicationMenu() || new Menu();
  menu.append(new MenuItem({ label: 'Updates', submenu }));
  Menu.setApplicationMenu(menu);

  return check;
}

module.exports = { downloadURL, installUpdateMenu, isNewerVersion, parseRelease, shouldCheck, shouldNotify };
