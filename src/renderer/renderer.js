// src/renderer/renderer.js
const { AD_TEMPLATES } = window.api.ads();
const recommendation = AD_TEMPLATES[0];
for (const [id, value] of Object.entries({ 'ad-brand': recommendation.brand,
  'ad-category': recommendation.category, 'ad-title': recommendation.title,
  'ad-subtitle': recommendation.subtitle })) document.getElementById(id).textContent = value;
document.querySelectorAll('.recommendation-cover').forEach(cover => {
  const eyebrow = document.createElement('div');eyebrow.className='promotion-eyebrow';eyebrow.textContent=recommendation.category;
  const headline = document.createElement('div');headline.className='promotion-headline';headline.textContent=recommendation.headline;
  const products = document.createElement('div');products.className='promotion-products';
  for (const product of recommendation.products) {
    const item=document.createElement('div');item.className='promotion-product';
    const icon=document.createElement('img');icon.src=product.icon;icon.alt='';
    const name=document.createElement('span');name.textContent=product.name;item.append(icon,name);products.append(item);
  }
  cover.append(eyebrow,headline,products);
});
document.getElementById('open-catalog').addEventListener('click',()=>window.api.openCatalog());

const videoEl = document.getElementById('video');
const emptyEl = document.getElementById('video-empty');

const localControls = document.getElementById('local-controls');
const playToggle = document.getElementById('play-toggle');
const videoProgress = document.getElementById('video-progress');
const videoTime = document.getElementById('video-time');
let manuallyPaused = false;

function formatTime(seconds) {
  const whole = Math.floor(seconds);
  const minutes = Math.floor(whole / 60);
  return minutes + ':' + String(whole % 60).padStart(2, '0');
}
function updateLocalControls() {
  const duration = Number.isFinite(videoEl.duration) ? videoEl.duration : 0;
  localControls.hidden = bossOn || liveOn || !videoEl.hasAttribute('src') || !emptyEl.hidden;
  playToggle.textContent = videoEl.paused ? '播放' : '暂停';
  videoProgress.disabled = duration <= 0;
  videoProgress.max = duration || 1;
  videoProgress.value = videoEl.currentTime;
  videoTime.textContent = formatTime(videoEl.currentTime) + ' / ' + formatTime(duration);
}
playToggle.addEventListener('click', () => {
  manuallyPaused = !videoEl.paused;
  if (manuallyPaused) videoEl.pause();
  else videoEl.play().catch(e => window.api.mediaError(e.name));
});
videoProgress.addEventListener('input', () => { videoEl.currentTime = videoProgress.valueAsNumber; });
for (const event of ['loadedmetadata', 'durationchange', 'timeupdate', 'play', 'pause', 'emptied']) {
  videoEl.addEventListener(event, updateLocalControls);
}

let videos = [];
let currentIndex = 0;
let folderRevision=0;

async function loadFolder() {
  const dir = await window.api.pickFolder();
  if (!dir) return;
  await window.api.setFolder(dir);
  await openFolder(dir);
}

async function openFolder(dir) {
  const revision=++folderRevision;let scanned;
  try { scanned=await window.api.scanVideos(dir); }
  catch { if(revision===folderRevision && !videoEl.src) emptyEl.hidden=false; return; }
  if(revision!==folderRevision)return;videos=scanned;
  emptyEl.hidden = videos.length > 0;
  if (!videos.length) { videoEl.pause(); videoEl.removeAttribute('src'); videoEl.load(); videoEl.classList.remove('playing'); }
  if (videos.length) play(videos[0], 0);
  else updateLocalControls();
}

function play(video, index) {
  currentIndex = index;
  manuallyPaused = false;
  videoEl.src = video.url;
  videoEl.classList.add('playing');
  updateLocalControls();
  if(!bossOn&&!liveOn)videoEl.play().catch(e=>window.api.mediaError(e.name));
}

// 播完当前视频 → 切到下一个(循环);多个视频靠这个顺序播放,不展示文件名列表
function playNext() {
  if (!videos.length) return;
  play(videos[(currentIndex + 1) % videos.length], (currentIndex + 1) % videos.length);
}

// Also keep the discreet double-click shortcut; normal controls are in the tray.
document.getElementById('stage').addEventListener('dblclick', event => {
  if (!event.target.closest('#local-controls, #web-preview')) loadFolder();
});

// 暴露给托盘任务复用
window.__loadFolder = loadFolder;

const overlay = document.getElementById('boss-overlay');
let bossOn = false;
let liveOn = false;

function showAd() {
  bossOn = true;
  overlay.hidden = false;
  videoEl.pause();
}

function applyState(payload) {
  const state=payload.player,wasBoss=bossOn,wasLive=liveOn;
  bossOn=state.bossOn;liveOn=state.liveOn;videoEl.muted=state.effectiveLocalMuted;
  emptyEl.hidden = payload.phase !== 'error' && (liveOn || !!videos.length);
  updateLocalControls();
  updateWebChrome();
  webLoadStatus.textContent = liveOn && ['loading', 'error'].includes(payload.phase) ? payload.message : '';
  if (!bossOn) {
    overlay.hidden = true;
    if (liveOn) {videoEl.pause();videoEl.classList.remove('playing');return;}
    if (videoEl.ended) {
      if(wasBoss)playNext();
    } else if(videoEl.src && (wasBoss || wasLive)) {
      videoEl.classList.add('playing');if(!manuallyPaused)videoEl.play().catch(e=>window.api.mediaError(e.name));
    }
  } else {
    showAd();
  }
}
window.api.onPlayerState(applyState);

// 视频自然播完 → 自动切到全屏假广告(和按老板键效果一样)
videoEl.addEventListener('ended', () => {
  if (!bossOn && !liveOn) window.api.videoEnded();
});

document.getElementById('close-card').addEventListener('click', () => {
  window.api.closeCard();
});

window.api.onPickFolderFromTray(() => window.__loadFolder());

const webPreview = document.getElementById('web-preview');
const stickerShelf = document.getElementById('sticker-shelf');
function updateWebChrome() {
  webPreview.hidden = bossOn || !preview.setupMode;
  stickerShelf.hidden = bossOn || (!liveOn && !preview.setupMode);
  stickerShelf.closest('.card-footer').classList.toggle('with-stickers', !stickerShelf.hidden);
}
const tabsEl = document.getElementById('web-tabs');
const addrInput = document.getElementById('addr-input');
const favoriteName = document.getElementById('favorite-name');
const favorites = document.getElementById('favorites');
const openFavorite = document.getElementById('open-favorite');
const removeFavorite = document.getElementById('remove-favorite');
const webLoadStatus = document.getElementById('web-load-status');
const webMessage = document.getElementById('web-message');
let preview = { tabs: [], favoriteSites: [] };

async function webAction(action, value) {
  webMessage.textContent = '';
  try {
    const success = await window.api.webPreview(action, value);
    if (success === false) webMessage.textContent = '网页未打开，请检查网址后重试';
    return success;
  } catch (error) {
    webMessage.textContent = error.message.replace(/^.*?Error: /, '');
    return false;
  }
}
function showPreview(state) {
  const tab = state.tabs.find(item => item.id === state.activeId);
  const previous = preview.tabs.find(item => item.id === preview.activeId);
  if (state.activeId !== preview.activeId || tab?.url !== previous?.url) {
    addrInput.value = tab?.url || '';
    favoriteName.value = '';
    webMessage.textContent = '';
  }
  if (!favoriteName.value && tab?.title && document.activeElement !== favoriteName) {
    favoriteName.value = tab.title.slice(0, 120);
  }
  if (state.activeId !== preview.activeId || JSON.stringify(state.tabs) !== JSON.stringify(preview.tabs)) {
    tabsEl.replaceChildren();
    for (const item of state.tabs) {
      const group = document.createElement('div');
      group.className = 'web-tab';
      const select = document.createElement('button');
      const sticker = document.createElement('img');
      sticker.src = 'assets/tab-stickers/' + ((item.id - 1) % 6 + 1) + '.webp';
      sticker.alt = '';
      sticker.draggable = false;
      select.className = 'sticker-face';
      select.append(sticker);
      select.setAttribute('aria-label', '切换网页 ' + item.id);
      select.setAttribute('aria-pressed', item.id === state.activeId);
      select.onclick = () => webAction('select', item.id);
      const close = document.createElement('button');
      close.className = 'sticker-close';
      close.textContent = '×';
      close.setAttribute('aria-label', '关闭网页 ' + item.id);
      close.onclick = () => webAction('close', item.id);
      group.append(select, close);
      tabsEl.append(group);
      if (item.id === state.activeId && !stickerShelf.hidden) group.scrollIntoView({block:'nearest',inline:'nearest'});
    }
  }
  if (!favorites.options.length || JSON.stringify(state.favoriteSites) !== JSON.stringify(preview.favoriteSites)) {
    favorites.replaceChildren(new Option('收藏网站', ''));
    for (const site of state.favoriteSites) favorites.add(new Option(site.name, site.url));
    openFavorite.disabled = removeFavorite.disabled = true;
  }
  preview = state;
  updateWebChrome();
}

document.getElementById('new-tab').onclick = async () => {
  if (await webAction('new')) addrInput.focus();
};
document.getElementById('address-form').onsubmit = event => {
  event.preventDefault();
  webAction('navigate', addrInput.value);
};
document.getElementById('favorite-form').onsubmit = async event => {
  event.preventDefault();
  if (await webAction('save-favorite', {url: addrInput.value, name: favoriteName.value})) {
    webMessage.textContent = '已收藏';
  }
};
favorites.onchange = () => {
  openFavorite.disabled = removeFavorite.disabled = !favorites.value;
};
openFavorite.onclick = () => webAction('navigate', favorites.value);
removeFavorite.onclick = () => webAction('remove-favorite', {url: favorites.value});
window.api.onWebPreview(showPreview);

// 启动时:有记住的文件夹就直接加载
(async () => {
  const cfg = await window.api.getConfig();
  showPreview(await window.api.webPreview('get'));
  applyState(await window.api.getPlayerState());
  if (cfg.videoFolder) await openFolder(cfg.videoFolder);
  document.documentElement.dataset.playerReady = "true";
})();
