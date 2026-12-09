const {app,ipcMain,dialog,globalShortcut,shell,clipboard}=require('electron');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {pathToFileURL}=require('node:url');
const {createMainWindow,currentBounds,presentWindow}=require('./window');
const {createTray,refreshTray}=require('./tray');
const {openHotkeyWindow}=require('./hotkeyWindow');
const {loadConfig,saveConfig,configWarning}=require('./store');
const {scanFolderAsync}=require('../core/videoScanner');
const {initialState,transition,viewState}=require('../core/playerState');
const {displayAccelerator}=require('../core/hotkey');
const {createLogger}=require('../core/logger');
const {createDiagnosticArchive}=require('../core/diagnosticArchive');
const {createFeedback}=require('./feedback');
const {recordUse,shouldInvite}=require('../core/engagement');
const {day}=require('../core/updateRelease');
const {createUpdater,RELEASE_PAGE,confirmRestart}=require('./updater');
const {openControls,sendControls}=require('./controls');
const {createPrivacy}=require('./privacy');
const {createWebTabs}=require('./webTabs');
const {webAddress}=require('../core/webAddress');
const smoke=process.argv.includes('--paid-to-watch-smoke');
if(smoke){app.disableHardwareAcceleration();const dir=fs.mkdtempSync(path.join(os.tmpdir(),'paid-to-watch-smoke-'));app.setPath('userData',dir);}
else app.setPath('userData',path.join(app.getPath('appData'),'paid-to-watch'));
const ownsInstance=smoke||app.requestSingleInstanceLock();
if(!ownsInstance)app.quit();
let mainWindow,tray,webTabs,config,state,logger,updater,callbacks,privacy,feedback;
let setupMode=false,savedBounds=null,phase='idle',statusMessage='默认静音，可点击声音开关开启';
const {stageBounds: cardStageBounds,DEFAULT_CARD}=require('../core/cardLayout');
const safeWindow=()=>mainWindow&&!mainWindow.isDestroyed();
const record=(level,event,fields)=>logger?.log(level,event,fields);
function controlState(){const tab=webTabs?.current();const currentPhase=state.liveOn?(tab?.phase||'idle'):phase;const currentMessage=state.liveOn?({loading:'正在加载网页…',error:'网页加载失败，可重试或更换网址'})[currentPhase]:statusMessage;const message=['loading','error'].includes(currentPhase)?currentMessage:(state.liveOn?'网页播放：'+(state.liveMuted?'静音':'声音已开启'):'本地视频：'+(state.localMuted?'静音':'声音已开启'));return {version:app.getVersion(),platform:process.platform,architecture:process.arch,player:viewState(state),hotkey:displayAccelerator(config.hotkey),phase:currentPhase,message,updater:updater?.snapshot(),privacy:privacy?.snapshot(),engagement:{invite:shouldInvite(config.engagement)}};}
function updateView(){
  record('debug','diagnostic.state',{phase,ok:safeWindow()===true});
  const tab=webTabs?.current();
  if(safeWindow()){
    const player=viewState(state);
    if(tab)presentWebTab(tab,player);
    mainWindow.webContents.send('player-state',controlState());
    mainWindow.webContents.send('web-preview-state',previewState());
  }
  if(tray)refreshTray(tray,callbacks,{...viewState(state),setupMode,favoriteSites:config.favoriteSites,version:app.getVersion(),updateAvailable:updater?.snapshot().available});
  sendControls(controlState());
}
function dispatch(action){state=transition(state,action);updateView();}
function presentWebTab(tab,player){
  const {view}=tab;
  if(view.isDestroyed())return;
  const parent=mainWindow.getContentBounds();
  const stage=cardStageBounds(parent.width,parent.height,setupMode);
  const ready=player.liveVisible&&tab.phase==='ready'&&stage.width>0&&stage.height>0;
  const shown=ready&&!smoke&&mainWindow.isVisible()&&!mainWindow.isMinimized();
  view.webContents.setAudioMuted(player.effectiveLiveMuted||!(shown||(smoke&&ready)));
  if(!shown&&view.isVisible())view.hide();
  if(stage.width===0||stage.height===0)return;
  const bounds={...stage,x:parent.x+stage.x,y:parent.y+stage.y};
  const previous=view.getContentBounds();
  if(Object.keys(bounds).some(key=>bounds[key]!==previous[key]))view.setContentBounds(bounds);
  const focusable=setupMode||config.privacyEnabled===false;
  if(view.isFocusable()!==focusable)view.setFocusable(focusable);
  if(ready)view.webContents.setZoomFactor(setupMode?1:0.6);
  if(shown&&!view.isVisible())view.showInactive();
}
function setPreference(action,key,value){
  const next={...config,[key]:value};
  if(!saveConfig(next)){statusMessage='设置保存失败，请重试';record('error','config.save-failed');updateView();return false;}
  config=next;dispatch(action);record('info','audio.preference',{source:key==='muted'?'local':'live',ok:!value});return true;
}
function toggleSound(){return state.liveOn?setPreference({type:'live-sound',value:state.liveMuted},'liveMuted',!state.liveMuted):setPreference({type:'local-sound',value:state.localMuted},'muted',!state.localMuted);}
function toggleBoss(){if(config.privacyEnabled!==false&&privacy?.snapshot().level==='fail'&&state.bossOn){statusMessage='无感自检未通过，请先在设置中重试或关闭保护';phase='error';updateView();return;}dispatch({type:'toggle-boss'});record('info','player.boss',{ok:state.bossOn});}
function registerHotkey(accel){return smoke?true:globalShortcut.register(accel,()=>{if(safeWindow())toggleBoss();});}
function openPanel(feedback=false){return openControls(controlState,{show:!smoke,feedback});}
ipcMain.handle('get-config',()=>config);
ipcMain.handle('get-player-state',()=>controlState());
ipcMain.handle('get-control-state',()=>controlState());
ipcMain.handle('get-detailed-logs',()=>config?.detailedLogs===true);
ipcMain.handle('set-detailed-logs',(_event,value)=>{if(typeof value!=='boolean')throw TypeError('排障开关参数无效');const next={...config,detailedLogs:value};if(!saveConfig(next))throw Error('排障设置保存失败');config=next;logger.setDetailed(value);return value;});
ipcMain.handle('set-privacy',(_event,key,value)=>{if(!['privacyEnabled','autoPrivacyCheck'].includes(key)||typeof value!=='boolean')throw Error('无感设置参数无效');const next={...config,[key]:value};if(!saveConfig(next))throw Error('设置保存失败');config=next;privacy.refresh();return controlState();});
ipcMain.handle('privacy-check',async()=>{await privacy.run();return controlState();});
ipcMain.handle('toggle-sound',()=>{toggleSound();return controlState();});
ipcMain.handle('open-controls',()=>{openPanel();return true;});
ipcMain.handle('open-feedback',()=>{openPanel(true);return true;});
ipcMain.handle('set-sound',(_e,source,on)=>{
  if(typeof on!=='boolean'||!['local','live'].includes(source))throw Error('声音参数无效');
  setPreference({type:source==='live'?'live-sound':'local-sound',value:on},source==='live'?'liveMuted':'muted',!on);return controlState();
});
ipcMain.handle('pick-folder',async()=>{const r=await dialog.showOpenDialog(mainWindow,{properties:['openDirectory']});return r.canceled?null:r.filePaths[0];});
let scanRevision=0;
ipcMain.handle('scan-videos',async(_e,dir)=>{if(typeof dir!=='string')return [];const revision=++scanRevision;phase='loading';statusMessage='正在读取视频目录…';updateView();try{const videos=await scanFolderAsync(dir);if(revision===scanRevision){phase='ready';statusMessage='视频目录已读取';record('info','player.scan-complete',{count:videos.length});updateView();}return videos.map(v=>({...v,url:pathToFileURL(v.path).href}));}catch{if(revision===scanRevision){phase='error';statusMessage='视频目录读取失败，请重新选择文件夹或检查访问权限';record('warn','player.scan-failed');updateView();}throw Error('视频目录读取失败，请重新选择文件夹或检查访问权限');}});
ipcMain.handle('set-folder',(_e,dir)=>{
  if(typeof dir!=='string'||!fs.statSync(dir).isDirectory())throw Error('请选择有效的视频文件夹');
  const next={...config,videoFolder:dir};if(!saveConfig(next))throw Error('视频目录保存失败');config=next;dispatch({type:'live',value:false});record('info','player.folder-selected');return true;
});
ipcMain.on('close-card',()=>app.quit());
ipcMain.on('video-ended',()=>dispatch({type:'ended'}));
ipcMain.on('media-error',(_e,name)=>{phase='error';statusMessage='视频播放失败，可到“遇到问题反馈”查看诊断';record('warn','player.media-error',{code:/^[A-Za-z_]{1,50}$/.test(name||'')?name:'Unknown'});updateView();});
ipcMain.handle('set-hotkey',(_e,accel)=>{
  if(typeof accel!=='string'||accel.length>80)return {success:false,message:'组合键无效'};
  if(!smoke)globalShortcut.unregister(config.hotkey);
  if(!registerHotkey(accel)){registerHotkey(config.hotkey);record('warn','hotkey.rejected');return {success:false,message:'该组合键已被占用或无效，请换一个'};}
  const next={...config,hotkey:accel};
  if(!saveConfig(next)){if(!smoke)globalShortcut.unregister(accel);registerHotkey(config.hotkey);return {success:false,message:'保存失败，请重试'};}
  config=next;record('info','hotkey.saved');updateView();return {success:true};
});
ipcMain.handle('check-update',()=>updater.check(true));
ipcMain.handle('install-update',()=>updater.install());
ipcMain.handle('open-release',()=>shell.openExternal(RELEASE_PAGE));
ipcMain.handle('export-logs',async()=>{
  if(smoke)return false;
  const result=await dialog.showSaveDialog({title:'导出诊断 ZIP',defaultPath:'Laoyu-Desk-TV-diagnostics.zip',filters:[{name:'诊断ZIP',extensions:['zip']}]});
  if(result.canceled)return false;fs.writeFileSync(result.filePath,createDiagnosticArchive({version:app.getVersion(),platform:process.platform,architecture:process.arch,logs:logger.summary()}));return true;
});
ipcMain.handle('prepare-feedback',(event,payload)=>feedback.prepare(payload,event.sender.id));
ipcMain.handle('cancel-feedback',(event,token)=>feedback.cancel(token,event.sender.id));
ipcMain.handle('feedback',(event,token)=>feedback.submit(token,event.sender.id));
ipcMain.handle('dismiss-feedback-invite',()=>{const dismissedAt=new Date(),next={...config,engagement:{...config.engagement,lastDismissDay:day(dismissedAt),lastDismissAt:dismissedAt.toISOString()}};if(!saveConfig(next))throw Error('提醒偏好保存失败，请重试');config=next;updateView();return controlState();});
ipcMain.handle('open-project',()=>smoke?true:shell.openExternal('https://github.com/lyzbcy/laoyu-desk-tv'));
ipcMain.handle('open-author-home',()=>smoke?true:shell.openExternal('https://lyzbcy.github.io/'));
ipcMain.handle('open-catalog',()=>smoke?true:shell.openExternal('https://help.wshoto.com/resource/5ea68b60e5b24df78ddce46cf1614671/27da304c.html'));
function previewState(){
  return {...webTabs?.snapshot(), setupMode, favoriteSites:config.favoriteSites};
}
async function goToUrl(value){
  const url=webAddress(value,true);
  if(!url)return false;
  const tab=webTabs.current()||webTabs.add();
  tab.url=url;
  tab.phase='loading';
  const next={...config,liveUrl:url};
  if(saveConfig(next))config=next;
  dispatch({type:'live',value:true});
  try {
    await tab.view.webContents.loadURL(url);
    return tab.phase !== 'error';
  } catch {
    return false;
  }
}
ipcMain.handle('web-preview',(event,action,value)=>{
  if(!safeWindow()||event.senderFrame!==mainWindow.webContents.mainFrame)throw Error('网页预览请求无效');
  if(action==='get')return previewState();
  if(state.bossOn||(!setupMode&&(!state.liveOn||!['new','select','close'].includes(action))))throw Error('请先进入网页预览');
  switch(action){
    case 'navigate': return goToUrl(value);
    case 'new':
      webTabs.add();
      dispatch({type:'live',value:true});
      if(!setupMode)callbacks.onToggleSetupMode();
      return true;
    case 'select': webTabs.select(value);dispatch({type:'live',value:true});return true;
    case 'close': webTabs.remove(value);return true;
    case 'save-favorite':
    case 'remove-favorite': {
      const url=webAddress(value?.url,true);
      const name=typeof value?.name==='string'?value.name.trim().slice(0,120):'';
      if(!url||(action==='save-favorite'&&!name))throw Error('请填写名称和有效的网页地址');
      const favoriteSites=config.favoriteSites.filter(site=>webAddress(site.url,true)!==url);
      if(action==='save-favorite')favoriteSites.push({name,url});
      const next={...config,favoriteSites};
      if(!saveConfig(next))throw Error('收藏保存失败，请重试');
      config=next;
      updateView();
      return true;
    }
    default: throw Error('网页预览请求无效');
  }
});
app.on('second-instance',()=>{if(safeWindow()){mainWindow.show();mainWindow.focus();}});
app.on('activate',()=>{if(safeWindow())mainWindow.show();});
if(ownsInstance)app.whenReady().then(async()=>{
  config=loadConfig();state=initialState(config);
  if(configWarning()){phase='error';statusMessage=configWarning();}
  logger=createLogger(path.join(app.getPath('userData'),'logs'),{version:app.getVersion(),platform:process.platform},{detailed:config.detailedLogs});record('info','app.start');
  const usage={...config,engagement:recordUse(config.engagement)};if(saveConfig(usage))config=usage;else record('warn','config.usage-save-failed');
  feedback=createFeedback({version:app.getVersion(),platform:process.platform,architecture:process.arch,summary:()=>logger.summary(),saveArchive:async(name,bytes)=>{const folder=smoke?path.join(app.getPath('userData'),'test-downloads'):app.getPath('downloads');fs.mkdirSync(folder,{recursive:true});fs.writeFileSync(path.join(folder,name),bytes,{flag:'wx'});},openExternal:smoke?async()=>{}:url=>shell.openExternal(url),copyText:smoke?()=>{}:text=>clipboard.writeText(text)});
  privacy=createPrivacy({app,config:()=>config,mainWindow:()=>mainWindow,hotkeyReady:()=>!smoke&&globalShortcut.isRegistered(config.hotkey),logger,smoke,notify:()=>{if(privacy?.snapshot().level==='fail'&&config.privacyEnabled!==false){state=transition(state,{type:'privacy-failure'});phase='error';statusMessage='无感自检未通过，已遮挡并静音。请到设置查看。';}else if(phase==='error'&&statusMessage.startsWith('无感自检')){phase='idle';}updateView();}});
  if(process.platform==='win32')app.setAppUserModelId('com.laoyu.paidtowatch');
  mainWindow=createMainWindow(config,{show:!smoke});privacy.apply(mainWindow);
  updater=createUpdater({app,config:()=>config,save:value=>{if(!saveConfig(value))return false;config=value;return true;},logger,notify:()=>updateView(),smoke});
  mainWindow.webContents.on('did-finish-load',updateView);mainWindow.webContents.on('render-process-gone',()=>record('error','renderer.gone'));
  let persistTimer;const persist=()=>{if(setupMode)return;clearTimeout(persistTimer);persistTimer=setTimeout(()=>{if(safeWindow()){config={...config,window:mainWindow.getBounds()};if(!saveConfig(config))record('warn','window.save-failed');}},200);};
  mainWindow.on('moved',persist);mainWindow.on('resized',persist);
  for(const event of ['move','resize','show','hide','minimize','restore'])mainWindow.on(event,updateView);
  webTabs=createWebTabs(mainWindow,smoke?'smoke-live':'persist:live',updateView,()=>state.liveOn&&!state.bossOn);
  if(!registerHotkey(config.hotkey)){statusMessage='老板键注册失败，请到设置换一个组合';record('warn','hotkey.start-failed');}
  callbacks={
    onResetCardSize:()=>{if(setupMode)return;const bounds=mainWindow.getBounds();mainWindow.setBounds(currentBounds({...bounds,...DEFAULT_CARD,y:bounds.y+bounds.height-DEFAULT_CARD.height}));},
    onPickFolder:()=>mainWindow.webContents.send('pick-folder-from-tray'),onToggleShow:()=>mainWindow.isVisible()?mainWindow.hide():mainWindow.show(),onSetHotkey:()=>openHotkeyWindow(),onOpenControls:openPanel,onOpenFeedback:()=>openPanel(true),
    onToggleLocalSound:()=>setPreference({type:'local-sound',value:state.localMuted},'muted',!state.localMuted),onToggleLiveSound:()=>setPreference({type:'live-sound',value:state.liveMuted},'liveMuted',!state.liveMuted),
    onToggleLive:()=>{if(!state.liveOn&&!webTabs.current()?.url)goToUrl(config.liveUrl);else dispatch({type:'live',value:!state.liveOn});},
    onToggleSetupMode:()=>{setupMode=!setupMode;if(setupMode){savedBounds=mainWindow.getBounds();presentWindow(mainWindow,true,config.privacyEnabled!==false);mainWindow.setBounds(currentBounds(savedBounds,true));}else{presentWindow(mainWindow,false,config.privacyEnabled!==false);if(savedBounds)mainWindow.setBounds(currentBounds(savedBounds));}privacy.apply(mainWindow);if(setupMode&&!state.liveOn&&!state.bossOn){if(webTabs.current())dispatch({type:'live',value:true});else goToUrl(config.liveUrl);}updateView();},onSelectFavorite:goToUrl,
  };
  if(!smoke)tray=createTray(callbacks,{...viewState(state),setupMode,favoriteSites:config.favoriteSites,version:app.getVersion()});updateView();
  if(!smoke){let visible=false;for(let i=0;i<300;i++){if(safeWindow()&&mainWindow.isVisible()&&!mainWindow.webContents.isLoading()){visible=true;break;}await new Promise(r=>setTimeout(r,100));}if(!visible)throw Error('window-not-visible');}
  await confirmRestart(app,logger).catch(()=>record('warn','updater.receipt-failed'));if(!smoke)updater.check(false).catch(()=>{});
  privacy.schedule();
  if(smoke)require('../../scripts/ui-smoke').run({app,mainWindow,webTabs,callbacks,dispatch,getState:controlState}).catch(e=>{console.error(e.stack);app.exit(2);});
}).catch(error=>{record('error','app.start-failed',{code:error.code||'Startup'});if(smoke){console.error(error);app.exit(2);}else dialog.showErrorBox('捞鱼桌脚看电视启动失败','请重新打开或到发布页下载完整软件包。');});
app.on('before-quit',()=>webTabs?.dispose());
app.on('window-all-closed',()=>app.quit());app.on('will-quit',()=>{privacy?.dispose();globalShortcut.unregisterAll();logger?.close();});
process.on?.('exit',()=>logger?.flush());
