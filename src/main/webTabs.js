const { BrowserWindow } = require('electron');
const { webAddress } = require('../core/webAddress');

function createWebTabs(window, partition, onChange, canOpenPopup) {
  const tabs = new Map();
  let nextId = 1;
  let active;
  let closing = false;

  function select(id) {
    const tab = tabs.get(id);
    if (!tab || tab === active) return;
    if (active && !active.view.isDestroyed()) {
      active.view.webContents.setAudioMuted(true);
      if (active.view.isVisible()) active.view.hide();
    }
    active = tab;
    onChange(tab);
  }

  function add(url = '') {
    // Give Chromium a native viewport before the first page script runs.
    const view = new BrowserWindow({
      ...window.getContentBounds(),
      parent: window,
      show: false,
      frame: false,
      thickFrame: false,
      hasShadow: false,
      focusable: false,
      skipTaskbar: true,
      fullscreenable: false,
      minimizable: false,
      maximizable: false,
      webPreferences: {
        partition, backgroundThrottling: partition !== 'smoke-live', nodeIntegration: false, contextIsolation: true, sandbox: true,
      },
    });
    view.on('page-title-updated', event => event.preventDefault());
    const contents = view.webContents;
    const tab = { id: nextId++, view, url, title: '', phase: url ? 'loading' : 'idle' };
    contents.setAudioMuted(true);
    tabs.set(tab.id, tab);

    let navigationTimer;
    const changed = () => { if (!window.isDestroyed()) onChange(active); };
    contents.on('did-start-navigation', navigation => {
      if (!navigation.isMainFrame || navigation.isSameDocument) return;
      tab.url = webAddress(navigation.url) || tab.url;
      tab.title = '';
      tab.phase = 'loading';
      clearTimeout(navigationTimer);
      navigationTimer = setTimeout(() => {
        tab.phase = 'error';
        changed();
        contents.stop();
      }, 20000);
      changed();
    });
    contents.on('dom-ready', () => {
      clearTimeout(navigationTimer);
      tab.url = webAddress(contents.getURL()) || tab.url;
      if (tab.phase !== 'error') tab.phase = tab.url ? 'ready' : 'idle';
      changed();
    });
    contents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (!isMainFrame) return;
      tab.url = webAddress(url) || tab.url;
      changed();
    });
    contents.on('page-title-updated', (_event, title) => {
      tab.title = title.slice(0, 160);
      changed();
    });
    contents.on('did-fail-load', (_event, code, _description, url, isMainFrame) => {
      if (!isMainFrame || code === -3 || webAddress(url) !== tab.url) return;
      clearTimeout(navigationTimer);
      tab.phase = 'error';
      changed();
    });
    const restrictNavigation = event => {
      if (event.isMainFrame && !webAddress(event.url)) {
        event.preventDefault();
        clearTimeout(navigationTimer);
        tab.phase = 'error';
        changed();
      }
    };
    contents.on('will-navigate', restrictNavigation);
    contents.on('will-redirect', event => {
      restrictNavigation(event);
      if (event.isMainFrame && webAddress(event.url)) tab.url = webAddress(event.url);
    });
    contents.on('enter-html-full-screen', changed);
    contents.on('leave-html-full-screen', changed);
    contents.setWindowOpenHandler(({ url, referrer, postBody }) => {
      const address = webAddress(url);
      if (address && active === tab && canOpenPopup()) {
        setImmediate(() => {
          if (closing || window.isDestroyed() || active !== tab || !canOpenPopup()) return;
          const child = add(address);
          const options = { httpReferrer: referrer };
          if (postBody) {
            options.postData = postBody.data;
            options.extraHeaders = 'Content-Type: ' + postBody.contentType +
              (postBody.boundary ? '; boundary=' + postBody.boundary : '');
          }
          child.view.webContents.loadURL(address, options).catch(() => {});
        });
      }
      return { action: 'deny' };
    });
    view.on('closed', () => {
      clearTimeout(navigationTimer);
      remove(tab.id);
    });
    select(tab.id);
    return tab;
  }

  function remove(id) {
    const tab = tabs.get(id);
    if (!tab) return;
    const order = [...tabs.keys()];
    tabs.delete(id);
    if (!closing && !window.isDestroyed() && active === tab) {
      const adjacent = order[order.indexOf(id) + 1] || order[order.indexOf(id) - 1];
      if (adjacent) select(adjacent);
      else {
        active = undefined;
        onChange(undefined);
      }
    }
    if (!tab.view.isDestroyed()) tab.view.destroy();
  }

  function dispose() {
    if (closing) return;
    closing = true;
    active = undefined;
    for (const id of tabs.keys()) remove(id);
  }

  window.on('close', dispose);
  window.on('closed', dispose);

  return {
    add, select, remove, dispose,
    current: () => active,
    snapshot: () => ({
      activeId: active?.id,
      tabs: [...tabs.values()].map(({ id, url, title }) => ({ id, url, title })),
    }),
  };
}

module.exports = { createWebTabs };
