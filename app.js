"use strict";
(() => {
  const $ = id => document.getElementById(id), F = OMFeatures, C = OMCalendar;
  const sdkOnly=document.documentElement.dataset?.firmwareFamily==="sdk";
  let tab = "calendar", frame = null, bitmap = null, loading = false, previewToken = 0, imageToken = 0, uiBusy = false;
  let multiPhoto=false,replaceTarget=null,photoDevice=null;
  let returnToPhoto=false, chosenPhoto=null, slotGroup="all", gallery = null, scheduler = null, schedulerRunning = false, wakeLock = null, transientWorkspace = false;
  let otaPackage = null,firmwareRequest=null;
  let sdkPackage=null, pendingIdentityReceipt=null;
  const presetButtons=[];
  let stockImporting=false;
  let libraryKind="full",libraryCategory="all",selectedWallpaper=null,libraryObserver=null;
  let wallpaperRequest=null;
  const bundledFirmwareRevision=33;
  const sectionViews={calendar:"calendar",photo:"photo-calendar",reminder:"todo",course:"course",stock:"stock",gallery:"image",settings:"settings"};
  let reminderTimer = 0, store;
  const lines = [], drawable = new Set(["image", "todo", "course", "stock"]);
  const supported = window.isSecureContext && !!navigator.bluetooth;
  function result(text, error = false) {
    if(tab==="photo-calendar"){
      $("photo-feedback").hidden=!text;$("photo-feedback").textContent=OMI18n.t(text);
      $("photo-feedback").classList.toggle("error",error);
    }
    $("result").textContent = OMI18n.t(text) + (transientWorkspace ? OMI18n.t("（临时工作区，请导出保存）") : ""); $("result").classList.toggle("error", error); }
  function log(text) { lines.push(new Date().toLocaleTimeString(OMI18n.locale) + "  " + text); $("log").textContent = lines.slice(-150).join("\n"); }
  try { store = new F.Store(localStorage); }
  catch (error) {
    log(OMI18n.t("读取本地工作区失败：") + error.message + OMI18n.t("；原数据未改写，本次使用临时工作区"));
    transientWorkspace = true;
    store = new F.Store({getItem: () => null, setItem() {}});
    result(OMI18n.t("工作区读取失败；原数据保留，本次修改无法持久保存，请查看日志。"), true);
  }
  const client = new OMClient(update, log, () => tab === "ota" || uiBusy || scheduler !== null, message => {
    gallery = null; result(message); window.alert(message);
  });
  for (const event of ["pointerdown", "keydown", "input", "wheel"])
    window.addEventListener(event, () => client.armIdleDisconnect(), {passive: true});
  const external = () => $("gallery-source").value === "1";
  const model = () => Number($("preview-model").value);
  const editingPhoto = () => tab === "image" && document.documentElement.dataset.section === "photo";
  const imageTarget = () => editingPhoto() ? "calendar" : $("image-target").value;
  const uid = () => crypto.randomUUID();
  function connectedName() {
    if (!client.ready) return "";
    const mac = client.deviceInfo?.mac;
    if (mac && OMProtocol.sdkBoard(client.board)) {
      const hex = mac.replaceAll(":", "").toUpperCase();
      const panel = client.config?.model;
      if (client.sdkRevision >= 11 && (panel === 2 || panel === 5))
        return OMProtocol.sdkDeviceName(client.sdkRevision, panel, mac);
      return client.device.name || "ELINK42-" + hex.slice(-6);
    }
    return client.device.name || "";
  }
  const imageSettings = {dither: "dither", "dither-strength": "strength", brightness: "brightness",
    contrast: "contrast", gamma: "gamma", "red-threshold": "redThreshold"};
  const settingsMap = {theme: "theme", "font-size": "fontSize", "urgent-hours": "urgentHours", ...imageSettings,
    "packet-bytes": "packetBytes", "packet-delay": "packetDelay"};
  function change(callback) { store.change(callback); refreshLists(); preview(); }
  function options(id, rows, empty = OMI18n.t("请选择")) {
    const control = $(id), before = control.value; control.replaceChildren();
    if (!rows.length) rows = [["", empty]];
    for (const [value, text] of rows) { const option = document.createElement("option"); option.value = String(value); option.textContent = text; control.append(option); }
    if (rows.some(row => String(row[0]) === before)) control.value = before;
  }
  function button(text, callback, complete) {
    const b = document.createElement("button"); b.textContent = text;
    b.addEventListener("click", () => action(callback,complete)); return b;
  }
  function row(container, text, buttons = []) {
    const div = document.createElement("div"), label = document.createElement("span"); div.className = "list-row";
    label.textContent = text; div.append(label, ...buttons); $(container).append(div);
  }
  function activeRegion(){return OMRegional.get(store.data);}
  function usesRegionRecord(){return OMRegional.nativeId(activeRegion())===null;}
  function regionOptions(){
    const keys=["CN","SG","TW","DE",...Object.keys(store.data.regionProfiles||{}).map(code=>"custom:"+code)];
    options("region-profile",keys.map(key=>{
      const p=OMRegional.get(store.data,key);
      const name=key.startsWith("custom:")?OMI18n.t("自定义")+" · "+p.name:OMI18n.t(({CN:"中国",SG:"新加坡",TW:"台湾",DE:"德国"})[key]);
      return [key,name];
    }));
    $("region-profile").value=OMRegional.selection(store.data);
  }
  function selectRegion(key,year){
    const p=OMRegional.get(store.data,key),id=OMRegional.nativeId(p)??0;
    store.change(data=>{data.activeRegion=key;data.settings.calendarCountry=id;data.settings.calendarLanguage="zh";
      if(data.screenProfile){data.screenProfile.country=id;data.screenProfile.language="zh";data.screenProfile.confirmed=null;}});
    $("calendar-layout").value=String(id);$("calendar-language").value="zh";$("photo-country").value=String(id);$("photo-language").value="zh";
    regionOptions();showRegionYear(year??OMRegional.localDate(p).getFullYear());
    selectTab($("tab-calendar"));calendarInfo();OMScreen.persist();preview();
  }
  function bundledRevision() {
    const revision=client.firmwareRevision;
    return OMOTA.pairedRevision(revision) ?? (revision!==null && (revision<30 || revision===31) ? 32 : bundledFirmwareRevision);
  }
  function update() {
    document.documentElement.dataset.connected=String(client.ready);
    $("preview-model").disabled=client.ready || client.busy || uiBusy;
    const sdkView=sdkOnly || OMProtocol.sdkBoard(client.board);
    const hw = client.ready ? OMProtocol.hardware(client.board, client.config) : null;
    const xl3n = hw?.kind === "xl3n";
    const unknownSdk = client.ready && sdkView && hw.kind === "unknown";
    const blockOmUpdate = xl3n || unknownSdk;
    for(const id of ["calendar-language","photo-language"]){
      const english=$(id).querySelector?.('option[value="en"]');
      if(english)english.disabled=client.ready && !(client.sdkRevision>=6);
    }
    if($("sdk-ota-panel")){
      const secure=typeof SecureUpdate!=="undefined" && SecureUpdate.supported(client);
      const sdkSupported=typeof OMSdkOTA!=="undefined" && OMSdkOTA.supported(client);
      const ready=client.ready && !blockOmUpdate && (secure || sdkSupported) && !client.busy && !uiBusy && !schedulerRunning;
      const revision=Number($("sdk-ota-panel").dataset.revision);
      const model=client.ready && client.config?.model;
      const panel=model===2?"SSD1619":model===5?"JD79668":"";
      $("sdk-ota-panel").hidden=!sdkView || blockOmUpdate;
      $("legacy-ota-content").hidden=sdkView;
      $("board-update-note").hidden=!blockOmUpdate;
      $("board-update-note").textContent=!blockOmUpdate ? "" : OMI18n.t(xl3n ?
        "XL3N 当前固件仅支持 BDT 有线刷写，不能使用 OM6626 升级包。" :
        "尚未确认主控型号，已停用 OM6626 升级。");
      $("sdk-ota-bundled").disabled=!ready || !panel || !Number.isInteger(client.sdkRevision) || client.sdkRevision>revision;
      const label=client.ready && client.sdkRevision>revision?"设备版本高于内置包":!secure && client.ready && client.sdkRevision===revision?"重新刷入内置":"刷入内置";
      const firmwareLabel=secure?"安全 OTA "+$("sdk-ota-panel").dataset.secureRevision:"SDK "+revision;
      $("sdk-ota-bundled").textContent=OMI18n.t(label)+" "+firmwareLabel+(panel?" · "+panel:"");
      $("sdk-ota-power-hint").textContent=client.ready && sdkSupported?`当前 SDK ${client.sdkRevision} 的 OTA 门限为 ${(OMSdkOTA.minimumMillivolts(client.sdkRevision)/1000).toFixed(2)} V。SDK19起支持2.80 V；SDK2–18的本次升级仍需达到旧固件的2.90 V。`:"SDK19起 OTA 门限为2.80 V；SDK2–18仍为2.90 V。门限由当前设备固件决定，升级后会核对版本和运行镜像。";
      if(client.ready && secure)$("sdk-ota-power-hint").textContent=
        `可使用内置签名升级包或选择同屏型文件。最低电压为 ${model===5?"2.90":"2.80"} V，重启后会核对镜像和激活状态。`;
      $("sdk-ota-start").disabled=!ready || !sdkPackage || sdkPackage.model!==model ||
        !!sdkPackage.secure!==secure || !$("sdk-ota-consent").checked;
      $("sdk-ota-abort").disabled=!ready || secure;
      $("sdk-ota-inspect").disabled=!ready;
      $("sdk-ota-file").disabled=$("sdk-ota-consent").disabled=blockOmUpdate || uiBusy || client.busy || schedulerRunning;
    }
    const busy = client.busy || uiBusy || schedulerRunning, ready = client.ready && !busy;
    for(const name of Object.keys(sectionViews))$("nav-"+name).disabled=busy;
    for(const button of $("feature-tabs").children)button.disabled=busy;
    $("stock-import").disabled=busy||stockImporting;
    $("school-view").disabled=$("school-page").disabled=busy;
    $("transfer-status").classList.toggle("busy",busy);
    if(!client.ready)client.offlineRotation=null;
    $("connect").disabled = !supported || busy || client.ready;
    $("reconnect").disabled = !supported || busy || client.ready || !navigator.bluetooth?.getDevices || !$("saved-device").value;
    $("disconnect").disabled = !client.device?.gatt.connected || client.otaActive;
    const otaReady = ready && client.board?.name === OMProtocol.OTA_MARKER;
    const revision=client.firmwareRevision,migration=!!otaPackage?.sdkMigration;
    if(!client.ready)$("ota-service").textContent=OMI18n.t("尚未检测；开始升级时会自动检查。");
    $("ota-inspect").disabled = !otaReady;
    $("ota-file").disabled = busy;
    $("ota-migration").disabled=!otaReady || ![33,35].includes(revision);
    $("ota-bundled").disabled = !otaReady || revision === null || revision >= bundledFirmwareRevision;
    const paired=OMOTA.pairedRevision(revision);
    const bundledLabel=paired?"载入原配无线升级包":bundledRevision()===32?"载入内置 v32 兼容升级包":"载入内置 v33 升级包";
    $("ota-bundled").setAttribute("data-i18n",bundledLabel);$("ota-bundled").textContent=OMI18n.t(bundledLabel);
    $("ota-consent").disabled = busy;
    const needsTransition=!!otaPackage && (migration ? ![33,35].includes(revision) : otaPackage.bundleVersion===7 ? !OMOTA.bundleRoute(revision) :
      !otaPackage.bundle && ((paired && otaPackage.revision!==paired) || (otaPackage.boot && revision!==29 && revision!==31 && revision<30) || (revision>=30 && !otaPackage.boot) || (!otaPackage.boot && otaPackage.hardened && revision!==27 && revision<28) ||
      (revision>=28 && !otaPackage.hardened) || (otaPackage.lifecycle && revision<18) || (otaPackage.repaired && revision<15)));
    const otaModel=otaPackage?.bundle?client.config?.model:otaPackage?.model;
    $("ota-start").disabled = !otaReady || !otaPackage || needsTransition || (!migration && otaPackage.bundle && revision>=otaPackage.revision) || otaModel !== client.config?.model || !!scheduler || !$("ota-consent").checked;
    $("ota-capability").textContent = !client.ready ? OMI18n.t("v1-fixed HEX 已集成全部当前功能；有线刷入即可使用，ZIP 用于后续升级。") :
      client.board.name === OMProtocol.OTA_MARKER ? OMI18n.t("已连接 ELINK 独立固件，可以升级。") : OMI18n.t("当前是旧独立固件：请先有线刷入对应屏型的独立 OTA v1-fixed HEX。");
    if(migration)$("ota-capability").textContent=OMI18n.t(revision===33?"高风险：将依次刷入专用 v35 和 SDK21；每段重启读回，仍待实机验收。":"当前已是专用 v35，将只执行 SDK21 第二段；高风险，等待实机验收。");
    else if(otaReady && otaPackage?.bundle)
      $("ota-capability").textContent=OMI18n.t(revision===32?"已升级到 v32；再次载入内置 v33 升级包即可完成更新。":"旧版按原路线经配套 v31 或 v30 升至 v32，每次操作最多两次刷写；完成后再次载入内置 v33。锁定旧镜像或启动记录不兼容的版本仍使用对应屏型 HEX。");
    if(otaReady && needsTransition && !migration && !otaPackage.bundle)
      $("ota-capability").textContent=OMI18n.t(otaPackage.hardened?"本修复包需要配套过渡接收器；请使用内置整合包，没有发送升级命令":revision>=28?"当前版本不接受旧底层固件回退；没有发送升级命令":otaPackage.lifecycle?"本修复包需要过渡接收器；请使用新版两阶段整合包，没有发送升级命令":"请先升级 v15 过渡包并读回版本，再升级 v16 修复包；没有发送升级命令");
    if(otaReady && paired)
      $("ota-capability").textContent=OMI18n.t("请先载入原配无线升级包：")+"v"+revision+" → v"+paired+"。"+OMI18n.t("重启核对屏型和版本后，再载入内置包继续升级。");
    if(otaReady && [33,35].includes(revision) && !otaPackage)
      $("ota-capability").textContent=OMI18n.t("高风险：V33→V35→SDK21 迁移仍待实机验收；普通 V 升级止于 V33。");
    if(otaReady && revision===34)$("ota-capability").textContent=OMI18n.t(OMOTA.MIGRATION_STOP);
    if(otaReady && otaPackage?.bundle && !migration && [1,2].includes(revision))
      $("ota-capability").textContent=OMI18n.t("v1/v2 的启动记录检查不兼容；请使用对应屏型 HEX，未发送升级命令");
    const regional=tab==="calendar" && usesRegionRecord();
    $("region-profile").disabled=busy;
    $("region-year-save").disabled=$("region-export").disabled=$("region-year-export").disabled=busy;
    $("calendar-presets").hidden=regional;
    $("sdk-month-style-field").hidden=true;
    for(const button of presetButtons){
      const style=Number(button.dataset.style);
      button.disabled=busy || (client.ready && style>0 && !(client.sdkRevision>=OMProtocol.calendarStyleRevision(style)));
      button.setAttribute("aria-pressed",String(style===Number($("sdk-month-style").value)));
    }
    $("calendar-preset-note").textContent=client.ready && !(client.sdkRevision>=7)?OMI18n.t("当前固件可使用经典月历，其他布局可断开连接后预览。"):OMI18n.t("选择版式后可预览并应用到屏幕。");
    if(regional)$("calendar-preset-note").textContent=OMI18n.t("地区月历");
    $("sdk-single-day").disabled=$("sdk-single-day").hidden=client.ready && !(client.sdkRevision>=8);
    $("scheduler-start").disabled = busy;
    for (const id of ["native-calendar", "calendar-style", "set-time", "background-clear", "holiday-read", "holiday-write",
      "gallery-read", "photo-gallery-read", "job-add"]) $(id).disabled = !ready;
    $("photo-read-preview").disabled=!ready || !canReadPhotos() || $("photo-slot").value==="";
    $("photo-next-saved").hidden=!client.ready || !canReadPhotos();
    $("photo-next-saved").disabled=!ready;
    for(const id of ["holiday-read","holiday-write"])$(id).disabled=!ready || Number($("calendar-layout").value)!==0 || regional;
    $("photo-calendar-start").disabled = !ready || $("photo-slot").value==="" || !gallery || gallery.external!==($("photo-source").value==="1");
    $("native-clock").disabled = !ready || ((client.config?.model === 5 || OMProtocol.sdkBoard(client.board)) && !$("clock-full").checked);
    $("led-off").disabled = $("led-on").disabled = !ready || client.config?.model !== 5;
    $("preview-model").disabled = client.ready || busy;
    $("rotate").disabled=busy || ["calendar","photo-calendar","course"].includes(tab) || (tab==="image" && imageTarget()==="calendar");
    $("packet-bytes").disabled = $("packet-delay").disabled = $("render-reset").disabled = busy;
    for (const id of Object.keys(imageSettings)) $(id).disabled = busy;
    $("red-threshold-field").hidden = model() !== 2 || store.data.settings.dither !== "none";
    $("dither-strength").disabled = busy || store.data.settings.dither === "none";
    $("dither-strength-value").textContent = `${Math.round(store.data.settings.strength * 100)}%`;
    $("led-settings").hidden = !client.ready || client.config?.model !== 5;
    const canSend = ready && client.canPublish && !!frame && !loading && drawable.has(tab);
    const screenScene=["calendar","photo-calendar","course","todo","stock"].includes(tab);document.documentElement.dataset.screenScene=String(screenScene);
    $("publish").disabled = $("store-frame").disabled = !canSend || screenScene;
    $("download").disabled = !frame || loading || (!drawable.has(tab) && !["calendar","photo-calendar"].includes(tab));
    $("image-file").disabled=busy || loading;
    for(const id of ["image-target","image-fit","photo-source","photo-slot","photo-fit","gallery-source","save-auto","auto-frequency"])$(id).disabled=busy || loading;
    for(const node of $("library-grid").children)node.disabled=busy || loading;
    $("save-slot").disabled=$("save-auto").checked || busy;
    const imageTab=tab==="image",prepared=imageTab && imageTarget()==="calendar";
    $("publish").textContent=OMI18n.t(imageTab?(prepared?"保存并启用图片日历":"保存并显示图片"):"发送到屏幕");
    $("store-frame").textContent=OMI18n.t(prepared?"保存并继续设置日历":"仅保存到设备");
    $("quick-change").disabled=!ready || !client.canPublish || !OMRotation.presentation(client);
    const rotation=client.offlineRotation;
    $("auto-apply").disabled=!ready || !OMRotation.supported(client) || (!rotation?.active && !OMRotation.presentation(client));
    $("auto-state").textContent=OMI18n.t(!client.ready?"连接设备后可读取自动换图状态。":!OMRotation.supported(client)?"离线日、周、月换图需要 v24 固件，请先升级。":!rotation?"自动换图状态尚未核实，请重新读取或连接。":rotation.active?(client.sdkCapabilities&512?"已在设备启用，关闭网页后仍会执行。仅照片区参与轮播，应用区不参与。":"已在设备启用，关闭网页后仍会执行。当前存储源的全部有效图片依次参与轮播。"):"默认关闭。需要轮播时，请另存多张图片，再选择频率并保存。");
    syncSlots(ready,busy);
    $("connection-state").textContent = busy ? OMI18n.t("操作中") : client.ready ? OMI18n.t("已连接") : OMI18n.t("未连接");
    $("connection-state").classList.toggle("online", client.ready);
    $("device-name").textContent = client.ready ? connectedName() || hw.controller : OMI18n.t("连接一台屏幕开始");
    $("device-id").textContent = client.ready ? client.device.id : "—";
    const info = client.ready ? client.deviceInfo : null;
    try {
      if (client.ready) window.sessionStorage?.setItem("elink42-course-device-v1", JSON.stringify({deviceName: connectedName(), millivolts: info?.millivolts ?? null}));
      else window.sessionStorage?.removeItem("elink42-course-device-v1");
    } catch (_) { /* Optional editor handoff must not interrupt device queries when session storage is unavailable. */ }
    $("device-mac").textContent = info?.mac || "—";
    $("device-voltage").textContent = info?.millivolts == null ? "—" : (Math.floor(info.millivolts / 10) / 100).toFixed(2) + " V";
    $("device-voltage").classList.toggle("low-voltage", info?.millivolts != null && info.millivolts < 2800);
    $("device-info-hint").textContent = OMI18n.t(!client.ready ? "连接后读取设备电压和 MAC。" :
      !client.deviceInfoSupported ? "设备信息与初始页需要 v32 或更新固件" :
      !info || info.millivolts == null ? "电压尚未读出，可点击刷新设备信息。" :
      info.millivolts < 2700 ? "电量不足：停止新刷新，蓝牙与查询仍可使用。" :
      info.millivolts < 2800 ? "电池电量低，仍可刷屏；请准备更换电池。" : "电压为最近一次采样，点击刷新可重新读取。");
    for (const id of ["device-info-refresh", "device-home"]) $(id).disabled = !ready || !client.deviceInfoSupported || client.otaActive;
    $("firmware-state").textContent = client.ready && OMProtocol.sdkBoard(client.board) ? `SDK ${client.sdkRevision}` : client.ready && client.firmwareRevision ? `v${client.firmwareRevision}` +
      OMI18n.t(" · 网页内置 v") + bundledFirmwareRevision + (client.firmwareRevision < bundledFirmwareRevision ? OMI18n.t(" · 发现内置更新") : "") : OMI18n.t("待核对");
    $("controller-model").textContent = hw?.controller || OMI18n.t("连接后识别");
    $("screen-model").textContent = hw ? OMProtocol.panelLabel(hw, client.config.model) : OMI18n.t("三色 / 四色 · 连接后识别");
    for (const option of $("preview-model").options || []) {
      const current = hw && Number(option.value) === client.config.model;
      option.textContent = current ? $("screen-model").textContent : OMI18n.t(option.dataset.i18n);
    }
    $("device-summary").hidden = !client.ready;
    $("device-summary").textContent = hw ? [hw.controller, hw.panel || $("screen-model").textContent,
      $("firmware-state").textContent.split(" · ")[0],
      info?.millivolts == null ? OMI18n.t("电压尚未读出") : $("device-voltage").textContent].join(" · ") : "";
    $("device-summary").classList.toggle("low-voltage", info?.millivolts != null && info.millivolts < 2800);
    $("mtu-state").textContent = OMI18n.msg`${client.reportedPayload || 20} B ATT / ${client.payload} B 当前发送`;
    $("clock-capability").textContent = client.ready && OMProtocol.sdkBoard(client.board) ? OMI18n.t("独立固件的三色和四色时钟均使用全刷，请先确认接受频繁刷新。") : client.ready ? client.config.model === 5 ?
      OMI18n.t("JD79668：原驱动局刷回调为空，只能启用原版全刷时钟；不建议长期开启。") :
      OMI18n.t("SSD1619：原驱动提供局刷。设备每分钟更新，首次、跨日及定期清屏会全刷。") :
      OMI18n.t("SSD1619 原驱动有局刷；JD79668 原驱动没有局刷接口。");
    const clockConsent=$("clock-full").nextElementSibling;
    if(clockConsent){const text=OMProtocol.sdkBoard(client.board)?"我接受时钟频繁全刷":"我接受 JD79668 原版频繁全刷时钟";clockConsent.setAttribute("data-i18n",text);clockConsent.textContent=OMI18n.t(text);}
    const clockHint=$("native-clock").nextElementSibling;
    if(clockHint && clockHint.classList.contains("hint"))clockHint.textContent=OMI18n.t(OMProtocol.sdkBoard(client.board)?"独立固件每分钟全刷一次；两种屏型均不宣称局刷。":"三色时钟使用原局刷路径，首次及定期清屏仍会全刷。四色不会标为局刷。");
    if([18,20,23,27,29,31].includes(revision)) for(const id of ["native-calendar","calendar-style","set-time","background-clear","holiday-write",
      "photo-calendar-start","native-clock","publish","store-frame","slot-display","slot-delete",
      "slot-background","slot-remark-save","rotation-save","scheduler-start","quick-change","auto-apply"] ) $(id).disabled=true;
    const regionRevision=regional && OMGermanMonth.uses(activeRegion())?34:32;
    OMScreen.device({regional,regionRevision,regionSupported:OMRegional.supported(client)&&client.sdkRevision>=regionRevision,ready:client.ready,revision:client.sdkRevision,busy,frame:!!frame&&!loading&&(tab!=="stock"||!!store.data.stocks?.quotes.length),school:OMSchool.supported(client),reminder:OMReminder.supported(client),runtime:client.runtime});
    const note=$("screen-storage-note");
    const nativeRecord=tab==="todo" && OMReminder.supported(client) || tab==="course" && OMSchool.supported(client) ||
      tab==="calendar" && regional && OMRegional.supported(client) && client.sdkRevision>=regionRevision;
    note.hidden=!client.ready || !nativeRecord || $("screen-update").value!=="auto";
    if(!note.hidden){
      const shared=!(client.sdkCapabilities&512);
      note.textContent=OMI18n.t(tab==="todo"?
        (shared?"所有提醒合用 1 个槽，与照片共享空间。":"所有提醒合用 1 个应用槽，不占照片槽。"):
        (shared?"此功能使用 1 个槽，与照片共享空间。":"此功能使用 1 个应用槽，不占照片槽。"));
    }
  }
  function frameFrom(canvas, settings, chosenModel, rotate = false) {
    const pixels = OMFeatures.process(canvas.getContext("2d").getImageData(0, 0, 400, 300).data, chosenModel, settings);
    return OMProtocol.planes(pixels, rotate, chosenModel);
  }
  function newCanvas() { const canvas = document.createElement("canvas"); canvas.width = 400; canvas.height = 300; return canvas; }
  function alignGermanPreview(){
    const panel=$("preview"),box=$("preview-scroll"),dpr=window.devicePixelRatio||1;
    if(!panel || !box || !box.classList.contains("pixel-scroll"))return;
    const zoom=Number($("pixel-zoom").value)||1;
    panel.style.width=(400*zoom/dpr)+"px";panel.style.height=(300*zoom/dpr)+"px";
    box.style.marginLeft="0";box.style.marginTop="0";
    const origin=box.getBoundingClientRect();
    function snap(value){
      for(let p=Math.ceil(value);p<value+8;p++)if(Math.abs(p*dpr-Math.round(p*dpr))<0.00001)return p-value;
      return Math.ceil(value*dpr)/dpr-value;
    }
    box.style.marginLeft=snap(origin.left)+"px";box.style.marginTop=snap(origin.top)+"px";
  }
  window.addEventListener("resize",alignGermanPreview);
  $("pixel-zoom").addEventListener("change",alignGermanPreview);
  function watchScale(){
    window.matchMedia?.("(resolution: "+window.devicePixelRatio+"dppx)")?.addEventListener?.("change",()=>{alignGermanPreview();watchScale();},{once:true});
  }
  watchScale();
  async function preview() {
    clearTimeout(reminderTimer);
    const token = ++previewToken; frame = null; update();
    const calendarTab=tab==="calendar" || tab==="photo-calendar";
    if(tab==="calendar")renderPresets();
    $("preview-panel").hidden = (!drawable.has(tab) && !calendarTab);
    const german=tab==="calendar" && usesRegionRecord() && OMGermanMonth.uses(activeRegion());
    $("pixel-zoom-label").hidden=!german;$("preview-scroll").classList.toggle("pixel-scroll",german);
    $("preview-wrap").classList.toggle("native-wrap",german);
    if(german)alignGermanPreview();
    else{$("preview").style.width=$("preview").style.height="";$("preview-scroll").style.marginLeft=$("preview-scroll").style.marginTop="";}
    if (!drawable.has(tab) && !calendarTab) return;
    try {
      const canvas = newCanvas(), settings = F.clone(store.data.settings), chosenModel = model();let pageLabel="";
      if(calendarTab){
        if(tab==="calendar" && usesRegionRecord()){
          const p=activeRegion(),date=$("calendar-date").value?CourseTable.dateValue($("calendar-date").value):OMRegional.localDate(p);
          OMRegionRecord.render(canvas,p,date,undefined,{model:chosenModel,deviceName:connectedName(),millivolts:client.deviceInfo?.millivolts});
          frame=OMProtocol.planes(canvas.getContext("2d").getImageData(0,0,400,300).data,false,chosenModel);
          $("preview").getContext("2d").drawImage(canvas,0,0);
          $("preview-label").textContent=p.name+" · "+p.timeZone+" · 400 × 300";
          return;
        }
        const region=C.byId(Number($("calendar-layout").value))||C.regions[0];
        const date=$("calendar-date").value ? new Date($("calendar-date").value+"T12:00:00") : C.localDate(region.code);
        const style=tab==="calendar"?Number($("sdk-month-style").value)||0:0;
        let shown=false;
        const sdkLayout=client.ready ? OMProtocol.sdkBoard(client.board) && client.sdkRevision>=6 : sdkOnly || style>0 || [0,2,3].includes(region.id);
        if(sdkLayout){
          const photo=tab==="photo-calendar", info=client.ready?client.deviceInfo:null;
          const name=connectedName();
          await OMSdkPreview.calendar(canvas,{date,country:Number($("calendar-layout").value),model:chosenModel,
            revision:client.ready?client.sdkRevision:undefined,flags:(style<<3)|(photo?1:0)|($("calendar-language").value==="zh"?2:0),millivolts:info?.millivolts,deviceName:name});
          if(token!==previewToken)return;
          if(photo){
            const row=currentGallery()?.slots.find(s=>String(s.slot)===$("photo-slot").value);
            const bg=OMScreen.current().background;
            if(bg && (!client.ready || (isPicture(row) && bg.model===chosenModel && row.crc===bg.crc)))
              shown=OMScreen.paintBackground(canvas,chosenModel);
          }
        }else OMRender.calendar(canvas,{code:region.code,date,language:$("calendar-language").value,photo:tab==="photo-calendar",bitmap:null,slot:$("photo-slot").value,model:chosenModel});
        frame=OMProtocol.planes(canvas.getContext("2d").getImageData(0,0,400,300).data,false,chosenModel);
        $("preview").getContext("2d").drawImage(canvas,0,0);
        $("preview-label").textContent=OMI18n.t(tab==="calendar"?"标准日历":"图片日历")+" · "+OMI18n.t(region.zh)+" · 400 × 300"+(sdkLayout && tab==="photo-calendar" && !shown?" · "+OMI18n.t("设备照片未读回，左侧留白"):"");
        return;
      }
      if (tab === "image") {
        if (!bitmap || loading) { OMRender.image(canvas, null); $("preview").getContext("2d").drawImage(canvas, 0, 0);$("preview-label").textContent=OMI18n.t("尚未选择图片"); return; }
        OMRender.image(canvas, bitmap, {target:imageTarget(),fit: $("image-fit").value, angle: Number($("image-angle").value), zoom: Number($("image-zoom").value), x: Number($("image-x").value), y: Number($("image-y").value)});
      } else if (tab === "todo") {
        const p=OMScreen.capture(), date=p.date?new Date(p.date+"T12:00:00"):new Date();
        const zone=C.zone(C.byId(p.country)?.code||"CN",date);
        OMScreen.setDeadlineMax(new Date(+date+(zone*3600+OMReminder.maxDays*86400)*1000).toISOString().slice(0,10)+"T23:59:59");
        const proof=await OMRender.reminderCalendar(canvas,{reminders:OMScreen.reminders(p),date,country:p.country,model:chosenModel,deviceName:connectedName(),millivolts:client.deviceInfo?.millivolts});
        if(token!==previewToken)return;
        if(!p.date){
          const midnight=(proof.today+1)*86400-proof.zone*3600;
          const next=Math.min(midnight,proof.next||midnight);
          reminderTimer=setTimeout(preview,Math.max(20,next*1000-Date.now()));
        }
      } else if (tab === "course") {
        const p=OMScreen.capture(),date=p.update==="snapshot"&&p.date?CourseTable.dateValue(p.date):C.localDate((C.byId(Number($("calendar-layout").value)) || C.regions[0]).code);
        const proof=await OMSchool.render(canvas, {date, courses: store.data.courses, exams: store.data.exams || [],
          examDays: store.data.examDays || {}, view: $("school-view").value, page:Number($("school-page").value)-1, panel: chosenModel === 5 ? "four" : "three",
          deviceName: connectedName(), millivolts: client.ready ? client.deviceInfo?.millivolts : null});
        pageLabel=` · 第${proof.page+1}/${proof.pages}页`;
      }
      else if (tab === "stock") await OMRender.stockCalendar(canvas,store.data.stocks,{date:new Date(),model:chosenModel,deviceName:connectedName(),millivolts:client.deviceInfo?.millivolts});
      if (token !== previewToken) return;
      frame = tab === "image" ? frameFrom(canvas, settings, chosenModel, $("rotate").checked && imageTarget()!=="calendar") :
        OMProtocol.planes(canvas.getContext("2d").getImageData(0,0,400,300).data,false,chosenModel);
      $("preview").getContext("2d").putImageData(new ImageData(OMProtocol.rgba(frame), 400, 300), 0, 0);
      $("preview-label").textContent = {image: OMI18n.t("图片"), todo: "提醒日历",stock:"股票日历", course: OMI18n.t("周日程 / 课表")}[tab] +
        ` · 400 × 300 · ${chosenModel === 5 ? OMI18n.t("四色（黑白黄红）") : OMI18n.t("三色（黑白红）")}`+pageLabel;
      $("preview").setAttribute("aria-label", $("preview-label").textContent + OMI18n.t("预览"));
    } catch (error) { if (token === previewToken) { frame = null; if(tab==="todo"){$("preview").getContext("2d").clearRect(0,0,400,300);$("preview-label").textContent=error.message;} result(error.message, true); } }
    finally { if (token === previewToken) update(); }
  }
  function snapshot() { if (!frame || loading || (!drawable.has(tab) && !["calendar","photo-calendar"].includes(tab))) throw Error(OMI18n.t("当前没有可发送的画面")); return frame.packed ? {packed: frame.packed.slice()} : {black: frame.black.slice(), red: frame.red.slice()}; }
  function progress(value, label) { $("progress").value = value; result(label); }
  async function action(callback, complete = OMI18n.t("操作完成；设备显示和灯光请核对实物。")) {
    try { const value = await callback(); if (complete) result(complete); return value; }
    catch (error) { result(error.message, true); log(error.message); return undefined; }
    finally { client.armIdleDisconnect(); update(); }
  }
  function bind(id, callback, complete) { $(id).addEventListener("click", () => action(callback, complete)); }
  function download(name, blob) {
    const url = URL.createObjectURL(blob), a = document.createElement("a"); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  function jsonDownload(name, data) { download(name, new Blob([JSON.stringify(data, null, 2)], {type: "application/json"})); }
  async function jsonFile(file) { if (!file || file.size > 4500000) throw Error(OMI18n.t("JSON 文件最大 4.5 MB")); return JSON.parse(await file.text()); }
  const tabs = [...document.querySelectorAll("[data-tab]")];
  const sectionOf=name=>name==="photo-calendar"?"photo":name==="todo"?"reminder":["image","gallery"].includes(name)?"gallery":["calendar","course","stock"].includes(name)?name:"settings";
  function selectTab(button, section = sectionOf(button.dataset.tab)) {
    if(button.dataset.tab!=="image" || (tab==="image" && editingPhoto()!==(section==="photo"))){replaceTarget=null;$("keep-extra").checked=false;}
    if(button.dataset.tab==="gallery" && tab!=="gallery")returnToPhoto=tab==="photo-calendar" || editingPhoto();
    if(button.dataset.tab!=="photo-calendar"){chosenPhoto=null;$("photo-feedback").hidden=true;}
    tab = button.dataset.tab;
    document.documentElement.dataset.slotView=String(tab==="gallery");
    document.documentElement.dataset.section=section;
    const photoEditor=editingPhoto();
    const nativeScene=["calendar","photo-calendar","course","todo","stock"].includes(tab);
    if(nativeScene)$("rotate").checked=false;
    if($("rotate").parentElement)$("rotate").parentElement.hidden=nativeScene || photoEditor;
    if(tab==="calendar" && store.data.activeRegion){
      $("calendar-layout").value=String(OMRegional.nativeId(activeRegion())??0);$("calendar-language").value="zh";
    }
    if(!photoEditor)sectionViews[section]=tab;
    for (const b of tabs) { const on = b === button; b.setAttribute("aria-selected", String(on)); b.tabIndex = on ? 0 : -1; $(b.getAttribute("aria-controls")).hidden = !on; }
    for(const b of tabs)b.hidden=sectionOf(b.dataset.tab)!==section;
    $("feature-tabs").hidden=!["settings","gallery"].includes(section);
    if($("screen-workbench").parentElement){
      const more=$("screen-workbench").querySelector(".plan-backup>summary");
      more.dataset.i18n=tab==="photo-calendar"?"导入 / 导出方案":"更多设置";
      more.textContent=OMI18n.t(more.dataset.i18n);
      if(tab==="photo-calendar")$("photo-settings").append($("screen-workbench"));
      else if($("screen-workbench").parentElement===$("photo-settings"))$("content-editor").parentElement.insertBefore($("screen-workbench"),$("content-editor"));
    }
    $("screen-workbench").hidden=photoEditor || ["settings","gallery"].includes(section);
    $("photo-editor-back").hidden=!photoEditor;
    $("image-target-field").hidden=photoEditor;
    const imageTitle=photoEditor?"编辑日历壁纸":"选择图片";
    $("image-editor-title").dataset.i18n=imageTitle;$("image-editor-title").textContent=OMI18n.t(imageTitle);
    $("screen-date-settings").hidden=section==="stock";
    if($("transfer-status").parentElement)(section==="settings"||tab==="gallery"?$("content-editor").parentElement:$("preview-panel")).append($("transfer-status"));
    const title={calendar:"日历",photo:"图片日历",reminder:"提醒日历",course:"课程日历",stock:"股票日历",gallery:"图库",settings:"设置"}[section];
    $("scene-title").dataset.i18n=title;$("scene-title").textContent=OMI18n.t(title);
    for(const name of Object.keys(sectionViews))$("nav-"+name).setAttribute("aria-pressed",String(name===section));
    renderLibrary();
    if(tab==="calendar"){regionOptions();calendarInfo();renderPresets();}
    OMScreen.context(tab);
    client.armIdleDisconnect();
    preview();
    window.scrollTo?.({top:0,behavior:"instant"});
  }
  for(const name of Object.keys(sectionViews))bind("nav-"+name,name==="photo"?openPhoto:async()=>{
    selectTab($("tab-"+sectionViews[name]));
    if(name==="gallery" && client.ready && !currentGallery() && (tab==="gallery" || (client.sdkCapabilities&4096)))await readGallery();
  },"");
  let presetKey="";
  function renderPresets(){
    if(typeof OMSdkPreview==="undefined" || usesRegionRecord())return;
    const date=$("calendar-date").value?new Date($("calendar-date").value+"T12:00:00"):C.localDate(C.byId(Number($("calendar-layout").value)).code);
    const key=[$("preview-model").value,$("calendar-layout").value,date.toDateString(),client.ready?client.sdkRevision:"latest"].join(":");
    if(key===presetKey)return;presetKey=key;
    for(const button of presetButtons){
      const canvas=button.querySelector("canvas"),region=C.byId(Number($("calendar-layout").value));
      OMSdkPreview.calendar(canvas,{date,country:region.id,model:model(),revision:client.ready?client.sdkRevision:undefined,flags:(Number(button.dataset.style)<<3)|2}).catch(error=>{presetKey="";$("calendar-preset-note").textContent=error.message;});
    }
  }
  function setupShell(){
    const groups = [
      ["月视图", [[0, "经典月历"], [1, "网格月历"], [4, "极简月历"], [2, "今日焦点月历"]]],
      ["周视图", [[12, "七日周历"]]],
      ["日视图", [[5, "极简日签"], [10, "横幅日签"], [11, "翻页日签"], [14, "蜂巢日签"]]]
    ];
    for(const [title,styles] of groups){
      const section=document.createElement("section"),heading=document.createElement("h3"),grid=document.createElement("div");
      heading.dataset.i18n=title;heading.textContent=OMI18n.t(title);grid.className="preset-grid";
      section.append(heading,grid);$("calendar-presets").append(section);
      for(const [style,name] of styles){
        const b=document.createElement("button"),canvas=newCanvas(),label=document.createElement("span");
        b.dataset.style=String(style);b.setAttribute("aria-pressed",String(style===0));
        label.dataset.i18n=name;label.textContent=OMI18n.t(name);b.append(canvas,label);
        b.addEventListener("click",()=>{if(b.disabled)return;$("screen-update").value="auto";$("calendar-date").value="";$("sdk-month-style").value=String(style);$("calendar-language").value="zh";syncCalendar();OMScreen.persist();});
        grid.append(b);presetButtons.push(b);
      }
    }
    if(!$("content-editor").parentElement)return;
    const main=document.querySelector("main"),oldAside=main.querySelector("aside"),header=document.querySelector("header"),rail=document.createElement("aside");
    rail.className="navigation-rail";rail.append(document.querySelector(".primary-nav"));main.prepend(rail);
    const device=$("device-panel");
    $("connection-settings").append($("compatibility"),$("device-details"),oldAside.querySelector(".device-extras"));header.insertBefore(device,header.querySelector(".header-tools"));oldAside.remove();
    const backup=document.createElement("details"),summary=document.createElement("summary");backup.className="plan-backup";backup.append(summary,document.querySelector(".plan-actions"));backup.append($("screen-date-settings"),document.querySelector(".plan-status"));
    summary.dataset.i18n="更多设置";summary.textContent=OMI18n.t(summary.dataset.i18n);
    $("screen-workbench").append(backup);
    $("preview-panel").insertBefore($("screen-apply"),$("preview-panel").querySelector(".preview-caption"));
    $("preview-panel").append($("transfer-status"));
    $("settings-editor").append($("operation-log"));
  }
  tabs.forEach(b => {
    b.addEventListener("click", () => {
      selectTab(b);
      if(b.dataset.tab==="gallery" && client.ready && !currentGallery())return action(readGallery,"");
    });
    b.addEventListener("keydown", event => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      event.preventDefault();const shown=tabs.filter(item=>!item.hidden),i=shown.indexOf(b);
      const next = event.key === "Home" ? 0 : event.key === "End" ? shown.length - 1 : (i + (event.key === "ArrowRight" ? 1 : -1) + shown.length) % shown.length;
      shown[next].focus(); selectTab(shown[next]);
    });
  });
  function restoreDevicePresentation() {
    $("preview-model").value=String(client.config.model);
    if(OMScreen.hasProfile()){OMScreen.restore();return;}
    const style=OMProtocol.calendarStyle(client.config.alternate>>3);
    $("sdk-month-style").value=String(client.sdkRevision>=7 && client.config.alternate!==26 && (style<6 || style>=9 && style<=14 && client.sdkRevision>=OMProtocol.calendarStyleRevision(style))?style:0);
    if(client.sdkRevision>=15 && (client.sdkCapabilities&32) && [6,7].includes(style))$("school-view").value=style===7?"week":"day";
    $("preview-model").value = String(client.config.model);
    $("calendar-layout").value = String(C.byId(client.config.layout)?client.config.layout:0);
    $("calendar-language").value = client.sdkRevision>=6 && !(client.config.alternate&2) ? "en" : "zh"; syncCalendar();
    if(client.calendarProtocol===2){
      const school=client.sdkRevision>=15 && [6,7].includes(style),reminder=client.sdkRevision>=17 && style===8;
      $("photo-source").value=String(client.config.photoSource);
      options("photo-slot",school || reminder || client.config.photoSlot===255?[]:[[client.config.photoSlot,OMI18n.t("Device slot")+" "+client.config.photoSlot]]);
      if(school || reminder)$("gallery-source").value=String(client.config.photoSource);
      $("photo-fit").value=!(client.config.alternate&1)||client.config.alternate&4?"contain":"prepared";
      selectTab($(reminder?"tab-todo":school?"tab-course":client.config.alternate&1?"tab-photo-calendar":"tab-calendar"));
    }
  }
  function sdkBootComplete(state){
    const text=OMI18n.t("升级完成")+" · "+(state.model===5?"JD79668":"SSD1619")+" · SDK "+state.revision+
      " · CRC32 "+state.runningCrc.toString(16).toUpperCase().padStart(8,"0");
    $("sdk-ota-state").textContent=text; log(text); progress(100,text);
  }
  async function finishSdkUpdate(receipt){
    if(receipt.identityChange){
      pendingIdentityReceipt=receipt; client.disconnect();
      const text=OMI18n.t("固件已提交。等屏幕显示新名称后，点击「连接屏幕」选择该名称，网页会自动核对升级结果。");
      $("sdk-ota-state").textContent=text; log(text); progress(99,text);
      return;
    }
    const state=await OMSdkOTA.confirmBoot(client,receipt,progress);
    if(client.deviceInfoSupported)await client.operation(()=>client.readDeviceInfo());
    await client.operation(()=>client.readRuntime());
    restoreDevicePresentation(); sdkBootComplete(state);
  }
  async function connected(device) {
    const stayOnOTA = tab === "ota";
    if(!transientWorkspace)store=new F.Store(localStorage);
    const keepProfile=OMScreen.hasProfile();
    multiPhoto=false;$("auto-frequency").value="0";gallery = chosenPhoto = null; $("gallery-slot").replaceChildren(); await client.connect(device); $("device-details").open = true;
    if(pendingIdentityReceipt){
      try{
        const state=await OMSdkOTA.confirmRestoredAddress(client,pendingIdentityReceipt,progress);
        sdkBootComplete(state);
        pendingIdentityReceipt=null;
      }catch(error){client.disconnect();throw error;}
    }
    restoreDevicePresentation();
    if(sdkOnly && !OMProtocol.sdkBoard(client.board)){client.disconnect();throw Error(OMI18n.t("此控制台仅用于独立 SDK 固件，请为原设备使用原控制台。"));}
    if (stayOnOTA) selectTab($("tab-ota"));
    change(data => {
      const saved = data.devices.find(d => d.id === client.device.id);
      const name = connectedName() || OMProtocol.hardware(client.board, client.config).controller;
      if (saved) saved.name = name;
      else data.devices.push({id: client.device.id, name});
    });
    $("saved-device").value = client.device.id;
    if (OMProtocol.sdkBoard(client.board)) {
      if(client.deviceInfoSupported && !client.deviceInfo)await client.operation(()=>client.readDeviceInfo());
      await client.operation(()=>client.readRuntime());
      if(OMSchool.supported(client)){const state=await client.operation(()=>OMSchool.state(client));if(state.format===2&&!keepProfile){$("school-page").value=String(state.page+1);OMScreen.persist();}}
      await preview();
      if(OMRotation.supported(client)){await OMRotation.read(client);$("auto-frequency").value=String(client.offlineRotation.active?client.offlineRotation.frequency:0);}
    } else if (client.board.name === OMProtocol.OTA_MARKER) {
      await preview();
      try { await client.operation(() => OMOTA.readRevision(client)); }
      catch (error) { log(error.message); throw Error(OMI18n.t("无法核对固件版本，请重新连接后重试；没有发送升级命令。")); }
      if(client.firmwareRevision===34)await showMigrationProbe();
      if(client.deviceInfoSupported) await client.operation(() => client.readDeviceInfo());
      if(OMRotation.supported(client)){await OMRotation.read(client);$("auto-frequency").value=String(client.offlineRotation.active?client.offlineRotation.frequency:0);}
      if (client.firmwareRevision < bundledFirmwareRevision && window.confirm(
        OMI18n.msg`当前固件 v${client.firmwareRevision}，网页内置升级包 v${bundledFirmwareRevision}。网页已内置对应屏型的升级包。升级会清空图库，请先备份。现在前往 OTA 升级？`)) {
        selectTab($("tab-ota")); await loadBundledFirmware();
      }
    }
    const active=client.offlineRotation;
    multiPhoto=!!(active?.active && active.photo && client.config.mode===1);
    $("photo-period").value=String(multiPhoto?active.frequency:3);
    if(multiPhoto)$("gallery-source").value=$("photo-source").value=String(active.source);
    if(tab==="photo-calendar" && client.ready)await openPhoto();
    if(tab==="gallery" || (tab==="image" && (client.sdkCapabilities&4096)))await readGallery();
  }
  bind("connect", () => connected(), OMI18n.t("设备已连接。日历页可直接启用日历。"));
  bind("reconnect", async () => {
    if (!navigator.bluetooth.getDevices) throw Error(OMI18n.t("此浏览器未提供已授权设备列表"));
    const device = (await navigator.bluetooth.getDevices()).find(d => d.id === $("saved-device").value);
    if (!device) throw Error(OMI18n.t("此设备尚未授予网页蓝牙权限，请使用连接屏幕重新选择")); await connected(device);
  });
  bind("forget-device", () => change(data => { data.devices = data.devices.filter(d => d.id !== $("saved-device").value); }), OMI18n.t("已取消本地记录。系统蓝牙权限可在浏览器站点设置中移除。"));
  $("saved-device").addEventListener("change", update);
  bind("disconnect", () => { client.disconnect(); gallery = null; }, OMI18n.t("已断开，已提交的刷新可能仍在继续。"));
  bind("device-info-refresh", async () => {await client.operation(() => client.readDeviceInfo());await preview();}, "");
  bind("device-home", () => client.home(progress), OMI18n.t("已回到设备初始页；保存的图片仍保留。"));
  const startCalendar=(photo=false,date=new Date())=>{client.offlineRotation=null;if(!photo && usesRegionRecord())return OMRegionRecord.apply(client,activeRegion(),progress,date);return client.internationalCalendar(Number($("calendar-layout").value),$("calendar-language").value,photo,Number($("photo-slot").value),$("photo-source").value==="1",progress,date,$("photo-fit").value,photo?0:Number($("sdk-month-style").value)||0);};
  bind("native-calendar", () => startCalendar());
  bind("native-clock", () => client.mode(2, progress, new Date(), $("clock-full").checked));
  $("clock-full").addEventListener("change", update);
  if($("sdk-ota-panel")){
    $("sdk-ota-file").addEventListener("change",()=>action(async()=>{
      sdkPackage=null;const file=$("sdk-ota-file").files[0];
      $("sdk-ota-consent").checked=false;update();
      if(!file)return;
      const data=await file.arrayBuffer();
      const pkg=typeof SecureUpdate!=="undefined" && SecureUpdate.format(data)?
        await SecureUpdate.parse(data):await OMSdkOTA.parse(data);
      if($("sdk-ota-file").files[0]!==file)return;
      sdkPackage=pkg;
      const label=pkg.secure?"加密 OTA "+pkg.version:"SDK "+pkg.revision;
      $("sdk-ota-state").textContent=file.name+" · "+label+" · "+(pkg.model===2?"SSD1619":"JD79668")+" · "+(pkg.size??pkg.bytes.length)+" B";
      update();
    },""));
    $("sdk-ota-consent").addEventListener("change",update);
    async function flashSdk(bundled){
      if(OMProtocol.hardware(client.board,client.config).kind!=="om6626")return;
      const device=client.device, model=client.config?.model;
      const secure=typeof SecureUpdate!=="undefined" && SecureUpdate.supported(client);
      if(uiBusy || client.busy || schedulerRunning || !client.ready ||
          !(secure || OMSdkOTA.supported(client)))return;
      if(!bundled && (!sdkPackage || !$("sdk-ota-consent").checked))throw Error(OMI18n.t("请先选择 SDK 升级包并确认供电稳定。"));
      uiBusy=true;update();
      try{
        let pkg=sdkPackage;
        if(bundled){
          const button=$("sdk-ota-bundled"), revision=Number($("sdk-ota-panel").dataset.revision);
          const kind=secure?"secure-":"";
          const url=button.getAttribute("data-"+kind+"src-"+model);
          const integrity=button.getAttribute("data-"+kind+"integrity-"+model);
          if(!url || !integrity || !Number.isInteger(client.sdkRevision) || client.sdkRevision>revision)throw Error(OMI18n.t("升级包与当前 SDK 版本或屏型不匹配，没有开始写入。"));
          $("sdk-ota-state").textContent=OMI18n.t("正在载入内置升级包，请稍候…");
          let data;
          try{
            const response=await fetch(url,{mode:"same-origin",redirect:"error",integrity,signal:AbortSignal.timeout(30000)});
            if(!response.ok)throw Error(String(response.status));
            data=await response.arrayBuffer();
          }catch{throw Error(OMI18n.t("无法读取或校验内置 SDK 包，请刷新页面后重试。"));}
          pkg=secure?await SecureUpdate.parse(data):await OMSdkOTA.parse(data);
          const correctRevision=secure?pkg.version===Number($("sdk-ota-panel").dataset.secureRevision):pkg.revision===revision;
          if(pkg.model!==model || !correctRevision)throw Error(OMI18n.t("升级包与当前 SDK 版本或屏型不匹配，没有开始写入。"));
        }
        if(!client.ready || client.device!==device || client.config?.model!==model)throw Error(OMI18n.t("升级期间目标设备发生变化，已停止"));
        if(pkg.model!==model || !!pkg.secure!==secure)throw Error("升级包与当前设备的类型或屏型不匹配。");
        if(secure){
          OMScreen.saveBeforeOTA();
          const notify=(percent,message)=>{$("sdk-ota-state").textContent=message;progress(percent,message);};
          const result=await SecureUpdate.transfer(client,pkg,notify);
          $("sdk-ota-consent").checked=false;
          if(result!=="installed"){
            client.disconnect();
            try { await connected(device); }
            catch(error) { log(error.message); $("sdk-ota-state").textContent+=" 请重新连接屏幕。"; }
          }
          return;
        }
        $("sdk-ota-state").textContent="SDK "+pkg.revision+" · "+(model===2?"SSD1619":"JD79668");
        OMScreen.saveBeforeOTA();log('屏幕方案已保存到本机，开始升级。需要文件备份可使用“导出方案”。');
        const receipt=await OMSdkOTA.transfer(client,pkg,progress);
        await finishSdkUpdate(receipt);
        $("sdk-ota-consent").checked=false;
      }catch(error){
        $("sdk-ota-state").textContent=error.message+(error.otaState?' '+OMSdkOTA.describe(error.otaState):'');throw error;
      }finally{uiBusy=false;update();}
    }
    bind("sdk-ota-bundled",()=>flashSdk(true),"");
    bind("sdk-ota-start",()=>flashSdk(false),"");
    bind("sdk-ota-inspect",async()=>{
      const secure=typeof SecureUpdate!=="undefined" && SecureUpdate.supported(client);
      const state=secure?await SecureUpdate.inspect(client):await OMSdkOTA.inspect(client);
      const text=secure?`加密 OTA ${state.version} · 镜像 ${state.digest} · 已激活`:OMSdkOTA.describe(state);
      $("sdk-ota-state").textContent=text;log(text);
    },"");
    bind("sdk-ota-abort",async()=>{await OMSdkOTA.abort(client);$("sdk-ota-state").textContent=OMI18n.t("未提交的升级已取消，原应用和图库仍保留。");});
  }
  bind("set-time", () => { const date = new Date($("custom-time").value); if (!Number.isFinite(+date)) throw Error(OMI18n.t("请选择有效时间")); if(usesRegionRecord() && tab==="calendar")return OMRegionRecord.apply(client,activeRegion(),progress,date); return client.internationalCalendar(client.config.layout,$("calendar-language").value,!!(client.config.alternate&1),client.config.photoSlot,!!client.config.photoSource,progress,date,client.config.alternate&4?"contain":"prepared",client.config.alternate===26?0:client.config.alternate>>3); });
  bind("calendar-style", () => startCalendar());
  function photoStatus(ready,busy){
    const state=currentGallery(),photos=state?photoSpace(state).pictures:[],count=photos.length;
    const policy=client.offlineRotation,active=policy?.active && policy.photo && client.config?.mode===1;
    const small=OMClient.singlePhotoOnly(state);
    if(small){
      multiPhoto=false;$("auto-frequency").value="0";$("keep-extra").checked=false;
    }
    const multi=multiPhoto;
    const strings=OMI18n.t;
    const period=({3:"每天",4:"每周一",5:"每月首日"})[policy?.frequency];
    const live=$("photo-live");
    live.dataset.live=String(!!active);
    live.textContent=!client.ready?strings("未连接"):active?
      strings("轮播中")+" · "+strings(period)+(state && Number(state.external)===policy.source?" · "+count+strings(" 张"):""):
      policy?.active?strings("全屏轮播中"):small?strings(state.mode?"轮播中":"单图模式"):strings("轮播已关闭");
    $("photo-single").setAttribute("aria-pressed",String(!multi));
    $("photo-multi").setAttribute("aria-pressed",String(multi));
    $("photo-single").disabled=busy;
    const supported=!client.ready || OMRotation.supported(client);
    $("photo-modes").hidden=small || !supported;
    $("photo-multi").disabled=busy || !supported || small;
    $("photo-stop").hidden=!(small && (state.mode || (policy?.active && Number(state.external)===policy.source)));
    $("photo-stop").disabled=!ready;
    $("advanced-rotation").hidden=small || !state;
    $("keep-extra-field").hidden=small || !state;
    $("auto-rotation-panel").hidden=tab!=="gallery" || small || !state;
    if(small)$("rotation-save").disabled=true;
    $("manual-store-details").hidden=small && count>0;
    if(small && count)$("save-auto").checked=true;
    $("save-hint").textContent=strings(small?"全屏图片和图片日历共用一张照片。换图前会确认槽号。":"默认每种用途只留一张。替换前会显示槽号并请你确认。");
    $("photo-choose-new").disabled=busy || loading;
    $("photo-period").disabled=busy;
    $("photo-existing").hidden=!count;
    $("photo-read-preview").hidden=!canReadPhotos();
    $("photo-multi-options").hidden=!multi;
    $("photo-explain").textContent=strings(multi?
      (count<2?"至少需要两张照片。添加后，点击开始轮播。":"设备里的全部照片一起轮播，应用记录不参与。"):
      active?"应用单图后停止轮播，其他照片仍保留。":small?"全屏图片和图片日历共用一张照片。换图前会确认槽号。":"固定一张壁纸，日期每天更新。");
    if(state){
      const space=photoSpace(state);
      const records=space.area.filter(s=>s.valid && (s.color&128));
      const label=records.length===1 && records[0].format?recordType(records[0].format):strings("应用");
      const summary=state.applicationSlots?
        strings("照片")+" "+count+"/"+space.area.length+" · "+strings("空闲")+" "+space.empty.length+" · "+strings("应用独立存储"):
        strings("已用")+" "+space.used+"/"+space.area.length+" · "+strings("照片")+" "+count+
          (records.length?" · "+label+" "+records.length:"")+" · "+strings("空闲")+" "+space.empty.length;
      $("photo-slot-summary").textContent=summary;
      $("image-slot-summary").textContent=summary+(!$("save-auto").checked?" · "+slotID($("save-slot").value):"");
    }else $("photo-meter").replaceChildren();
    const full=state && !photoSpace(state).empty.length;
    $("photo-choose-new").hidden=!!(multi && full && count>=2);
    $("photo-choose-new").textContent=strings(full && (multi || !count || !canReadPhotos())?"整理照片腾出空间":
      multi?"＋ 添加照片":!count?"＋ 选择壁纸":full?"更换所选壁纸":"选择新壁纸");
    const names=photos.map(s=>slotID(s.slot)+(s.remark?" "+s.remark:""));
    $("photo-participants").textContent=count>=2?
      strings("参与轮播")+" · "+count+strings(" 张")+" · "+names.slice(0,5).join("、")+(count>5?" …":""):
      strings("还需添加")+" "+(2-count)+strings(" 张");
    $("photo-calendar-start").textContent=multi?
      strings(active?"更新轮播":"开始轮播")+" · "+count+strings(" 张"):strings(active?"停止轮播并使用这张":"应用单图日历");
    if(multi && count<2)$("photo-calendar-start").disabled=true;
    if(!multi && count && canReadPhotos()){
      const last=managedPhoto(state,"calendar")?.row;
      const selected=photos.find(s=>String(s.slot)===$("photo-slot").value);
      const current=client.config.mode===1 && (client.config.alternate&1) && client.config.photoSource===Number(state.external);
      const target=(full || small)?selected:last || (current && selected?.slot===client.config.photoSlot?selected:null);
      if(target)$("photo-choose-new").textContent=strings("更换壁纸")+" · "+slotID(target.slot);
    }
    document.documentElement.dataset.hasPhoto=String(tab==="photo-calendar" && (count>0 || multi));
    if(editingPhoto()){
      $("publish").textContent=strings(multi?"添加并返回":"应用这张壁纸");
      $("image-editor-title").textContent=strings(multi?"添加轮播照片":"选择日历壁纸");
    }
  }
  async function openPhoto(){
    selectTab($("tab-photo-calendar"));
    if(client.ready && !currentGallery()){
      $("gallery-source").value=$("photo-source").value;
      await readGallery();
    }
  }
  for(const multi of [false,true])bind(multi?"photo-multi":"photo-single",async()=>{
    multiPhoto=multi && !OMClient.singlePhotoOnly(currentGallery());
    $("photo-feedback").hidden=true;
    if(client.ready && !currentGallery())await readGallery();
    update();
  },"");
  $("photo-period").addEventListener("change",()=>{$("photo-feedback").hidden=true;});
  function planReplacement(s,state){
    replaceTarget={generation:state.generation,source:state.external,slot:s.slot,crc:s.crc,remark:s.remark||""};
    $("keep-extra").checked=false;$("save-auto").checked=true;
  }
  bind("photo-stop",()=>locked(async()=>{
    const state=currentGallery();
    if(!OMClient.singlePhotoOnly(state))return;
    checkSession(state);
    const policy=OMRotation.supported(client)?await OMRotation.read(client):null;
    if(policy?.frequency && policy.source===Number(state.external))
      await OMRotation.configure(client,{...policy,frequency:0});
    if(state.mode)await client.rotate(0,state.interval||60,Array(7).fill(255),state.external,progress);
    await readGallery();result(OMI18n.t("已关闭自动换图"));
  }),"");
  bind("photo-next-saved",()=>locked(async()=>{
    const source=$("photo-source").value==="1";
    $("gallery-source").value=String(Number(source));
    gallery=await loadSlots(source,"下一张已存图片");renderGallery();
    await cycleSaved(gallery,"calendar");
  }),"");
  bind("photo-calendar-start",()=>locked(async()=>{
    const state=currentGallery(),slot=Number($("photo-slot").value),source=$("photo-source").value==="1";
    if(!state || $("photo-slot").value==="" || state.external!==source)throw Error(OMI18n.t("先读取图库并选择有效图片。"));
    const rows=photoSpace(state).pictures;
    const target=rows.find(s=>s.slot===slot);if(!target)throw Error(OMI18n.t("槽位已变化，请重新读取。"));
    const frequency=multiPhoto?Number($("photo-period").value):0;
    if(multiPhoto && rows.length<2)throw Error(OMI18n.t("至少保存两张图片后才能启用自动换图。"));
    if(canReadPhotos())await useSavedPhoto(state,target,Number($("calendar-layout").value),$("calendar-language").value,$("photo-fit").value,frequency);
    else {
      $("auto-frequency").value=String(frequency);
      await startCalendar(true);await defaultRotation(slot,source,true);
    }
    if(frequency && (!client.offlineRotation?.active || client.offlineRotation.frequency!==frequency))throw Error(OMI18n.t("自动换图设置读回不符"));
    result(frequency?OMI18n.t("已开启轮播")+" · "+rows.length+OMI18n.t(" 张")+" · "+OMI18n.t(({3:"每天凌晨0点",4:"每周一凌晨0点",5:"每月1日凌晨0点"})[frequency]):OMI18n.t("已应用单图，日期每天更新。"));
  }),"");
  $("sdk-month-style").addEventListener("change",()=>{
    $("screen-update").value="auto";$("calendar-date").value="";
    if(Number($("sdk-month-style").value))$("calendar-language").value="zh";
    syncCalendar();
  });
  function syncCalendar(fromPhoto=false,persist=true){
    if(fromPhoto){$("calendar-layout").value=$("photo-country").value;$("calendar-language").value=$("photo-language").value;}
    else {$("photo-country").value=$("calendar-layout").value;$("photo-language").value=$("calendar-language").value;}
    if($("calendar-language").value!=="zh")$("sdk-month-style").value="0";
    if(persist)store.change(data=>{data.settings.calendarCountry=Number($("calendar-layout").value);data.settings.calendarLanguage=$("calendar-language").value;});
    calendarInfo();preview();
  }
  function calendarInfo(){
    if(tab==="calendar" && usesRegionRecord()){
      const p=activeRegion(),date=$("calendar-date").value?CourseTable.dateValue($("calendar-date").value):OMRegional.localDate(p),year=date.getFullYear();
      $("holiday-summary").textContent=p.name+" · "+p.timeZone+" · "+OMI18n.t("Offline holidays: ")+Object.keys(p.years).join(", ");
      if(!p.years[year])$("holiday-summary").textContent+=" · "+OMI18n.t("Holiday data is unavailable for this year. Update the holiday table; dates are still shown.");
      $("holiday-list").replaceChildren();
      for(const item of p.years[year]||[])if(item.month===date.getMonth()+1)
        row("holiday-list",item.month+"-"+item.day+" · "+(item.name||"")+" · "+(item.off?"休":"班"));
      return;
    }
    const region=C.byId(Number($("calendar-layout").value))||C.regions[0], date=$("calendar-date").value ? new Date($("calendar-date").value+"T12:00:00"):C.localDate(region.code);
    const known=region.years.includes(date.getFullYear());
    $("holiday-summary").textContent=OMI18n.t("Offline holidays: ")+region.years.join(", ")+". "+OMI18n.t(known?"National holidays; local/state holidays are excluded.":"Holiday data is unavailable for this year. Update the holiday table; dates are still shown.");
    const next=C.nextHoliday(region.code,date);
    if(next)$("holiday-summary").textContent+=" "+OMI18n.t("下一假期：")+OMI18n.label(next.names[OMI18n.language==="en"?0:1])+" · "+next.date+".";
    if(region.code==="MY")$("holiday-summary").textContent+=" "+OMI18n.t("Malaysia: nationwide dates only; state holidays and replacement days vary. Islamic dates may change.");
    if(region.code==="TW")$("holiday-summary").textContent+=" "+OMI18n.t("Taiwan: government-office calendar.");
    $("holiday-list").replaceChildren();
    for(const [dateKey,key,work] of region.days.filter(d=>d[0].startsWith(`${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,"0")}`)))
      row("holiday-list",dateKey.slice(5)+" · "+OMI18n.label(OMHolidays.names[key][OMI18n.language==="en"?0:1])+(work?" · "+OMI18n.t("班"):""));
    const link=document.createElement("a");link.href=OMHolidays.sources[region.code];link.target="_blank";link.rel="noopener noreferrer";link.textContent=OMI18n.t("Official holiday source");$("holiday-summary").append(" ",link);
  }
  for(const id of ["calendar-layout","calendar-language"])$(id).addEventListener("change",()=>action(()=>syncCalendar(),""));
  for(const id of ["photo-country","photo-language"])$(id).addEventListener("change",()=>action(()=>syncCalendar(true),""));
  $("calendar-date").addEventListener("input",()=>{calendarInfo();preview();});
  bind("background-clear", () => client.clearBackground(progress));
  bind("led-off", () => client.led(false)); bind("led-on", () => client.led(true));
  async function loadFirmware(file, expectedArchiveHash) {
    if (client.busy || uiBusy || schedulerRunning) throw Error(OMI18n.t("设备或页面正在操作，请等待后再选择 OTA 包"));
    otaPackage = null; $("ota-consent").checked = false;
    $("ota-package").textContent = OMI18n.t("尚未选择有效的签名 OTA ZIP");
    $("ota-kind").textContent = OMI18n.t("只接受本项目签名包，原版固件不能通过校验。");
    if (!file) { $("ota-package").textContent = OMI18n.t("尚未选择固件包"); update(); return; }
    if (!/\.zip$/i.test(file.name) || file.size > 2 * 1024 * 1024) throw Error(OMI18n.t("请选择 2 MB 内的签名 OTA ZIP"));
    uiBusy = true; update(); $("ota-package").textContent = OMI18n.t("正在校验 ZIP、签名、固件哈希及保护区…");
    try {
      const raw=await file.arrayBuffer();
      if(expectedArchiveHash) {
        const digest=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",raw)),b=>b.toString(16).padStart(2,"0")).join("");
        if(digest!==expectedArchiveHash)throw Error(OMI18n.t("内置固件版本或屏型不匹配，已停止"));
      }
      const parsed = await OMOTA.parse(raw);
      if(parsed.sdkMigration && parsed.revision!==21 || !parsed.sdkMigration && parsed.revision>33)throw Error(OMI18n.t(OMOTA.MIGRATION_STOP));
      otaPackage = parsed;
      if(otaPackage.bundle && !otaPackage.sdkMigration && otaPackage.bundleVersion!==7) throw Error(OMI18n.t("旧整合包已停用，请载入内置 v32 两阶段升级包"));
      $("ota-package").textContent = OMI18n.msg`${file.name} · ${otaPackage.bundle?OMI18n.t("SSD1619 三色 / JD79668 四色整合包"):otaPackage.model === 5 ? OMI18n.t("JD79668 四色") : OMI18n.t("SSD1619 三色")} · ${otaPackage.size.toLocaleString()} 字节 · 版本 ${otaPackage.version} · SHA-256 ${otaPackage.sha256}`;
      $("ota-kind").textContent = OMI18n.t(otaPackage.sdkMigration?"高风险：双段签名及固定哈希通过；v33 经 v35 直接到 SDK21，仍待实机验收。":otaPackage.bundle?"整合包签名、屏型和配对校验通过；确认一次，最多两次刷写到 v32。":"项目签名和保护区校验通过；升级继续保持独立模式，不恢复原版激活流程。");
      result(OMI18n.t("固件包校验通过，尚未向设备发送任何 OTA 命令。"));
    } catch (error) { otaPackage=null;$("ota-package").textContent = OMI18n.t("固件包校验未通过；没有发送升级命令"); throw error; }
    finally { uiBusy = false; client.armIdleDisconnect(); update(); }
  }
  async function loadBundledFirmware() {
    if(client.busy || uiBusy || schedulerRunning)throw Error(OMI18n.t("设备或页面正在操作，请等待后再选择 OTA 包"));
    if (!client.ready || client.board?.name !== OMProtocol.OTA_MARKER || !client.firmwareRevision)
      throw Error(OMI18n.t("请先连接屏幕并核对固件版本"));
    if (client.firmwareRevision >= bundledFirmwareRevision) throw Error(OMI18n.t("没有更高版本的内置升级包"));
    const device=client.device, model=client.config.model, revision=bundledRevision();
    if(typeof OMFirmware==="undefined"){
      otaPackage=null;$("ota-consent").checked=false;uiBusy=true;$("ota-package").textContent=OMI18n.t("正在载入内置升级包，请稍候…");update();
      let timer;
      try{
        if(!firmwareRequest)firmwareRequest=new Promise((resolve,reject)=>{
          const script=document.createElement("script");
          script.onload=resolve;
          script.onerror=()=>{script.remove();firmwareRequest=null;reject(Error(OMI18n.t("载入内置升级包失败，请检查网络后重试")));};
          script.src=$("ota-bundled").dataset.firmwareSrc;document.head.append(script);
        });
        await Promise.race([firmwareRequest,new Promise((resolve,reject)=>{timer=setTimeout(()=>reject(Error(OMI18n.t("载入内置升级包超时，请检查网络后重试"))),60000);})]);
      }catch(error){$("ota-package").textContent=error.message;throw error;}finally{clearTimeout(timer);uiBusy=false;update();}
    }
    if(typeof OMFirmware==="undefined" || OMFirmware.revision!==bundledFirmwareRevision)throw Error(OMI18n.t("内置固件版本或屏型不匹配，已停止"));
    if(client.device!==device || !client.ready || client.config?.model!==model || bundledRevision()!==revision)
      throw Error(OMI18n.t("校验期间目标设备发生变化，未发送 OTA 命令"));
    const catalog=revision===32?OMFirmware.legacy:revision===bundledFirmwareRevision?OMFirmware:OMFirmware.paired?.[revision];
    const pack=catalog?.packages[model];
    if(!pack)throw Error(OMI18n.t("内置固件版本或屏型不匹配，已停止"));
    const bytes = Uint8Array.from(atob(pack.data), c => c.charCodeAt(0));
    await loadFirmware({name: pack.name, size: bytes.length, arrayBuffer: async () => bytes.buffer},pack.sha256);
    if (!otaPackage || client.device!==device || !client.ready || client.config?.model!==model || bundledRevision()!==revision ||
        otaPackage.revision !== revision || (otaPackage.bundle ? !otaPackage.models[model] : otaPackage.model !== model)) {
      otaPackage = null; update(); throw Error(OMI18n.t("内置固件版本或屏型不匹配，已停止"));
    }
  }
  $("ota-file").addEventListener("change", event => action(() => loadFirmware(event.target.files[0]), ""));
  bind("ota-bundled", loadBundledFirmware, "");
  bind("ota-migration",async()=>{
    if(![33,35].includes(client.firmwareRevision))throw Error(OMI18n.t("请先连接 v33 或专用 v35 设备；旧 v34 迁移已停用"));
    const name="elink42-v33-sdk21-migration.zip",response=await fetch("firmware/"+name,{cache:"no-store"});
    if(!response.ok)throw Error(OMI18n.t("本地迁移包读取失败，没有发送升级命令"));
    const bytes=new Uint8Array(await response.arrayBuffer());
    await loadFirmware({name,size:bytes.length,arrayBuffer:async()=>bytes.buffer},"234772a1c130baf19faf18ce8935aff191212c1432decf743a97f364edcdb5fb");
  },"");
  $("ota-consent").addEventListener("change", update);
  async function showMigrationProbe(){
    const device=client.device, model=client.config.model;
    $("ota-service").textContent=OMI18n.t("正在核对 v34 的 FE59 接收器和静默状态…");
    const message=await client.operation(async()=>{
      await OMOTA.inspect(client);
      if(await OMOTA.readRevision(client)!==34 || !await client.readCalendar() || client.config.mode!==0)throw Error(OMI18n.t("v34 身份或静默状态不符"));
      return OMI18n.t("V 系列 FE59 接收器已确认；旧迁移包已停用，请保留图片和操作记录。");
    });
    if(client.device===device && client.ready && device.gatt.connected && client.config?.model===model && client.firmwareRevision===34){
      $("ota-service").textContent=(model===2?"SSD1619":"JD79668")+" · v34 · "+message;
      log($("ota-service").textContent);
    }
  }
  bind("ota-inspect", async () => {
    if(client.firmwareRevision===34)return showMigrationProbe();
    await client.otaInspect(); $("ota-service").textContent = OMI18n.t("已发现 OM6626 FE59 DFU 服务、控制与数据特征；未进入升级。");
  }, OMI18n.t("OTA 服务检测完成，没有发送升级控制命令。"));
  bind("ota-start", async () => {
    if (!otaPackage || !client.ready) throw Error(OMI18n.t("请先连接屏幕并选择通过校验的 OTA ZIP"));
    if (scheduler || schedulerRunning) throw Error(OMI18n.t("先停止本页定时器，再进行 OTA"));
    const migration=otaPackage.sdkMigration;
    if(migration)OMScreen.saveBeforeOTA();
    const consent = {deviceId: client.device.id, eraseImages: $("ota-consent").checked};
    if (!consent.eraseImages) throw Error(OMI18n.t("请完成图库清空确认"));
    const text = OMI18n.msg`目标：${client.device.name || client.device.id}\n固件 SHA-256：${otaPackage.sha256}\n升级会清空设备全部图片，期间不能断电或退出。` +
      OMI18n.t(migration?(client.firmwareRevision===35?"\n高风险：专用 v35 继续 SDK21 第二段；需要具备有线恢复条件。仍待实机验收，确认开始？":"\n高风险：v33 → 专用 v35 → SDK21，会清空图库；需要具备有线恢复条件。仍待实机验收，失败停止、不自动重发。确认开始？"):otaPackage.bundle?"\n最多两次刷写：匹配的 v31 → v32（v29：原配 v30 → v32）。会暂时清零设备时间；过渡期间请勿操作，最终重启显示设备名、MAC 和版本。每次重新核对启动版本，失败即停止。确认开始？":"\n此包为独立固件，保留独立模式。确认开始 OTA？");
    if (!window.confirm(text)) { result(OMI18n.t("已取消 OTA，没有发送升级命令。")); return; }
    const paired=OMOTA.pairedRevision(client.firmwareRevision);
    const receipt=await client.ota(otaPackage, consent, progress);
    if(migration){
      await finishSdkUpdate(receipt);
      gallery=null;otaPackage=null;$("ota-consent").checked=false;$("ota-file").value="";
      $("ota-package").textContent=OMI18n.t("SDK21 版本、CRC 与图库已核对；高风险试用，仍待实机验收");selectTab($("tab-ota"));update();return;
    }
    if(client.firmwareRevision===34)await showMigrationProbe();
    if(paired && client.firmwareRevision===paired){
      gallery=null;otaPackage=null;$("ota-consent").checked=false;
      $("ota-package").textContent=OMI18n.t("尚未选择固件包");$("ota-file").value="";
      $("ota-service").textContent=OMI18n.t("重启核对屏型和版本后，再载入内置包继续升级。");selectTab($("tab-ota"));update();return;
    }
    if(otaPackage.revision===15 || otaPackage.revision===18 || [20,23,27,29,31].includes(otaPackage.revision)) {
      const message=OMI18n.t(otaPackage.revision!==15?"过渡接收器已确认；请载入内置整合包继续升级。":"v15 过渡版已确认；请继续选择配套 v16。尚未启用日历或时间同步。");
      gallery=null;otaPackage=null;$("ota-consent").checked=false;
      $("ota-service").textContent=message;result(message);selectTab($("tab-ota"));update();return;
    }
    if(!otaPackage.bundle){otaPackage=null;$("ota-consent").checked=false;$("ota-file").value="";$("ota-package").textContent=OMI18n.t("尚未选择固件包");}
    gallery=null;restoreDevicePresentation();await preview();
    $("ota-service").textContent = OMI18n.t("升级完成，已重新连接并核对固件版本；日历需手动启用，请查看实屏。");
  }, "");
  window.addEventListener("beforeunload", event => {
    if (!client.otaActive) return; event.preventDefault(); event.returnValue = "";
  });
  async function locked(callback){
    if(uiBusy || client.busy || schedulerRunning)throw Error(OMI18n.t("设备正在操作，请稍后重试"));
    uiBusy=true;update();try{return await callback();}finally{uiBusy=false;update();}
  }
  function screenData(){if(!transientWorkspace)store.data=new F.Store(localStorage).data;return store.data;}
  async function applyScreen(p){
    if(model()!==client.config?.model)throw Error("预览屏型与已连接设备不一致，请重新连接后核对。");
    OMScreen.persist();p=OMScreen.capture();
    if(p.content==="photo" && p.update==="auto" && chosenPhoto && canReadPhotos()){
      const state=currentGallery();
      if(!state?.slots.includes(chosenPhoto) || chosenPhoto.slot!==p.slot || state.external!==!!p.source)
        throw Error(OMI18n.t("槽位已变化，请重新读取。"));
      return useSavedPhoto(state,chosenPhoto,p.country,p.language,p.fit,p.frequency);
    }
    if(p.content==="stock" && !store.data.stocks?.quotes.length)throw Error(OMI18n.t("请先导入行情。"));
    await preview();let applied=OMScreen.signature(screenData(),p);
    if(!frame || loading || OMScreen.dirty())throw Error("请先保存表格并等待预览完成");
    if(p.update==="snapshot")await client.publish(frame,progress);
    else if(p.content==="calendar" && usesRegionRecord())await OMRegionRecord.apply(client,activeRegion(),progress);
    else if(p.content==="reminder"){
      const saved=await OMReminder.apply(client,{reminders:OMScreen.reminders(p),date:new Date(),country:p.country,model:client.config.model,deviceName:connectedName(),millivolts:client.deviceInfo?.millivolts},!!p.source,progress);
      log("离线提醒已应用并核对完整内容：位置 "+saved.slot);client.offlineRotation=null;
    }else if(["day","week"].includes(p.content)){
      const saved=await OMSchool.apply(client,{...F.clone(screenData()),date:new Date(),country:p.country,view:p.content,page:p.page,panel:client.config.model===5?"four":"three",deviceName:connectedName(),millivolts:client.deviceInfo?.millivolts},!!p.source,progress);
      log("课表已应用并读回：位置 "+saved.slot+"，页 "+(saved.page+1));client.offlineRotation=null;
    }else if(p.content==="photo"){
      const pixels=OMScreen.background(client.config.model);if(!pixels)throw Error("请先读取或选择背景图片，让预览与屏幕一致");
      const state=await loadSlots(!!p.source,"图片日历"),crc=OMProtocol.crc16(OMProtocol.imageBytes(pixels,client.config.model));
      let slot=p.slot,row=state.slots.find(s=>s.slot===slot);
      if(slot>=state.photoCount || !isPicture(row) || row.crc!==crc){
        const written=await writePhoto(state,pixels,"calendar",false);
        slot=written.saved.slot;
        OMScreen.setBackground(pixels,client.config.model,slot,p.source,p.fit);p=OMScreen.capture();applied=OMScreen.signature(screenData(),p);
      }
      gallery=state;renderGallery(slot);
      await client.internationalCalendar(p.country,p.language,true,slot,!!p.source,progress,new Date(),p.fit);
      state.current=slot;renderSlotGrid(slot);
      await defaultRotation(slot,!!p.source,true);
    }else await client.internationalCalendar(p.country,p.language,false,255,false,progress,new Date(),"prepared",p.style);
    if(["reminder","day","week"].includes(p.content) || (p.content==="calendar" && usesRegionRecord()))gallery=null;
    const runtime=await client.operation(()=>client.readRuntime());if(runtime?.error)throw Error("设备返回错误 "+runtime.error+"，显示状态未确认");OMScreen.confirmed(runtime,connectedName(),applied);
    if(runtime)log("设备开机标识 "+runtime.bootId.toString(16)+"；课表缓存读取 "+runtime.schoolReads+" 次");
    result("已应用并确认。方案保存在本机，可导出后在升级后恢复。");await preview();
  }
  bind("photo-read-preview",()=>locked(async()=>{
    const slot=Number($("photo-slot").value),source=$("photo-source").value==="1";
    const pixels=await client.readImage(slot,source,progress);OMScreen.setBackground(pixels,client.config.model,slot,source,$("photo-fit").value);await preview();
  }),"图片已读入预览，并包含在方案备份中。");
  async function defaultRotation(slot,source,photo){
    client.offlineRotation=null;
    if(!OMRotation.supported(client))return;
    if(!Number($("auto-frequency").value) || OMClient.singlePhotoOnly(currentGallery())){
      const policy=await OMRotation.read(client);
      if(policy.frequency)await OMRotation.configure(client,{frequency:0,slot,source:Number(source),photo});
      multiPhoto=false;
      return;
    }
    const state=gallery?.external===source?gallery:await client.gallery(source);
    if(OMClient.singlePhotoOnly(state) || slot>=state.photoCount || state.slots.filter(s=>s.slot<state.photoCount && s.valid && !(s.color&128)).length<2){await OMRotation.read(client);return;}
    const frequency=Number($("auto-frequency").value);
    await OMRotation.configure(client,{frequency,slot,source:Number(source),photo});
    multiPhoto=photo;
    if(photo)$("photo-period").value=String(frequency);
  }
  async function rememberPicture(slot,source){
    await client.operation(async()=>{
      await client.storageCommand(Uint8Array.of(0x56,slot,Number(source)));await client.readCalendar();
      if(client.config.photoSlot!==slot || client.config.photoSource!==Number(source))throw Error(OMI18n.t("显示图片位置读回不符"));
    });
  }
  function photoSpace(state){
    const area=state.slots.filter(s=>s.slot<state.photoCount && s.available);
    const pictures=area.filter(s=>isPicture(s));
    const empty=area.filter(s=>!s.valid);
    return {area,pictures,empty,used:area.length-empty.length};
  }
  function reservedForApps(state){return OMClient.singlePhotoOnly(state) && photoSpace(state).pictures.length>0;}
  function isPicture(s){
    return s?.valid && s.available && s.width===400 && s.height===300 && s.size===30000 &&
      s.color===(client.config?.model===5?3:2);
  }
  function capacity(state){
    const {area,used,empty}=photoSpace(state);
    return OMI18n.t(state.applicationSlots?"照片区已用":"共享槽已用")+" "+used+" / "+area.length+" · "+OMI18n.t("空闲")+" "+empty.length;
  }
  function gallerySummary(state){
    const labels=[OMI18n.t(state.external?"外置":"内部"),capacity(state)];
    const apps=state.slots.filter(s=>s.available && s.slot>=state.photoCount);
    if(apps.length)labels.push(OMI18n.t("应用区已用")+" "+apps.filter(s=>s.valid).length+" / "+apps.length);
    const reserved=state.count-state.availableSlots.length;
    if(reserved)labels.push(OMI18n.t("受保护")+" "+reserved);
    return labels.join(" · ");
  }
  function canReadPhotos(){
    return client.sdkRevision>=16 && !!(client.sdkCapabilities&64);
  }
  function currentGallery(){
    return client.ready && gallery && client.connectionGeneration===gallery.generation && gallery.external===external()?gallery:null;
  }
  function checkedGallery(state,device,generation){
    if(!client.ready || client.device!==device || !device.gatt.connected || generation!==client.connectionGeneration)
      throw Error(OMI18n.t("目标设备已变化，未保存图片"));
    return {...state,generation};
  }
  async function loadSlots(source,operation){
    const device=client.device,generation=client.connectionGeneration;
    const state=checkedGallery(await client.gallery(source),device,generation);
    if(state.external!==source)throw Error(OMI18n.t("存储源已切换，请重新读取。"));
    log(OMI18n.t(operation)+" · "+gallerySummary(state));
    return state;
  }
  function fullMessage(state){
    return capacity(state)+"。"+OMI18n.t("槽位已满。请到“管理槽位”使用已存图片，或选定要替换的照片。未删除或覆盖任何内容。");
  }
  async function identicalPhoto(state,pixels){
    if(!canReadPhotos())return;
    const model=client.config.model,expected=OMProtocol.imageBytes(pixels,model),crc=OMProtocol.crc16(expected);
    for(const row of photoSpace(state).pictures){
      if(row.crc!==crc)continue;
      const readback=await client.readImage(row.slot,state.external,progress);
      const actual=OMProtocol.imageBytes(readback,model);
      if(actual.every((byte,i)=>byte===expected[i]))return row;
    }
  }
  async function useSavedPhoto(state,row,country,language,fit,frequency){
    const source=state.external;
    if(!isPicture(row) || row.slot>=state.photoCount || client.connectionGeneration!==state.generation)
      throw Error(OMI18n.t("槽位已变化，请重新读取。"));
    const pixels=row.pixels || await client.readImage(row.slot,source,progress);
    if(currentGallery()!==state || OMProtocol.crc16(OMProtocol.imageBytes(pixels,client.config.model))!==row.crc)
      throw Error(OMI18n.t("槽位已变化，请重新读取。"));
    row.pixels=pixels;
    await client.internationalCalendar(country,language,true,row.slot,source,progress,new Date(),fit);
    if(OMClient.singlePhotoOnly(state) || photoSpace(state).pictures.length<2)frequency=0;
    if(OMRotation.supported(client)){
      if(frequency)await OMRotation.configure(client,{frequency,slot:row.slot,source:Number(source),photo:true});
      else {
        const policy=await OMRotation.read(client);
        if(policy.frequency)await OMRotation.configure(client,{frequency:0,slot:row.slot,source:Number(source),photo:true});
      }
    }
    state.current=row.slot;gallery=state;renderGallery(row.slot);
    $("calendar-layout").value=$("photo-country").value=String(country);
    $("calendar-language").value=$("photo-language").value=language;
    $("screen-update").value="auto";$("calendar-date").value="";
    $("photo-fit").value=fit;$("auto-frequency").value=String(frequency||0);
    multiPhoto=!!frequency;
    if(frequency)$("photo-period").value=String(frequency);
    OMScreen.setBackground(pixels,client.config.model,row.slot,source,fit);
    result(OMI18n.t("已使用设备照片，槽位 ")+row.slot);
  }
  async function cycleSaved(state,purpose){
    const photos=photoSpace(state).pictures;
    if(!photos.length)throw Error(OMI18n.t("没有可显示的照片，应用记录和受保护槽位已跳过。"));
    await client.operation(()=>client.readCalendar());
    const policy=OMRotation.supported(client)?await OMRotation.read(client):null;
    const c=client.config,source=state.external;
    const active=policy?.active && policy.source===Number(source);
    const current=active?policy.slot:c.photoSource===Number(source)?c.photoSlot:255;
    const next=photos.find(s=>s.slot>current)||photos[0];
    if(next.slot===current && (active || c.mode===3 && purpose==="full" || c.mode===1 && (c.alternate&1) && purpose==="calendar"))
      throw Error(OMI18n.t("没有其他可切换的照片，当前画面已保留。"));
    const frequency=active && !OMClient.singlePhotoOnly(state) && !!policy.photo===(purpose==="calendar")?policy.frequency:0;
    if(purpose==="calendar"){
      const same=c.mode===1 && (c.alternate&1);
      const country=same?c.layout:Number($("calendar-layout").value);
      const language=same?(c.alternate&2?"zh":"en"):$("calendar-language").value;
      const fit=same?(c.alternate&4?"contain":"prepared"):$("photo-fit").value;
      await useSavedPhoto(state,next,country,language,fit,frequency);
    }else{
      await client.slotAction("display",next.slot,source,progress);
      await rememberPicture(next.slot,source);
      if(frequency)await OMRotation.configure(client,{frequency,slot:next.slot,source:Number(source),photo:false});
      state.current=next.slot;gallery=state;renderGallery(next.slot);
      result(OMI18n.t("已使用设备照片，槽位 ")+next.slot);
    }
    log(OMI18n.t("已使用设备照片，槽位 ")+next.slot);
  }
  // Only images written in this browser, on this device and for this purpose are managed.
  function photoKey(state,purpose){
    if(!client.device?.id)return null;
    return "elink42.photo.v1."+JSON.stringify([client.device.id,client.config.model,state.external,purpose]);
  }
  function managedPhotos(state,purpose){
    const key=photoKey(state,purpose);
    if(!key)return [];
    try{
      const stored=JSON.parse(localStorage.getItem(key));
      const marks=Array.isArray(stored)?stored:stored?[stored]:[];
      const found=[];
      for(const row of photoSpace(state).pictures){
        const mark=marks.find(m=>m.slot===row.slot && m.crc===row.crc && m.remark===(row.remark||""));
        if(mark)found.push({row,hash:mark.hash});
      }
      return found.sort((a,b)=>a.row.slot-b.row.slot);
    }catch{return [];}
  }
  function managedPhoto(state,purpose){return managedPhotos(state,purpose)[0];}
  function trackPhoto(state,purpose,row,pixels){
    const key=photoKey(state,purpose);if(!key)return;
    const marks=managedPhotos(state,purpose).filter(m=>m.row.slot!==row.slot)
      .map(({row,hash})=>({slot:row.slot,crc:row.crc,remark:row.remark||"",hash}));
    marks.push({slot:row.slot,crc:row.crc,remark:row.remark||"",hash:OMArchive.crc32(OMProtocol.imageBytes(pixels,client.config.model))});
    try{localStorage.setItem(key,JSON.stringify(marks));}
    catch{log(OMI18n.t("本机无法记住图片用途，下次请在槽位中手动选择替换。"));}
  }
  function checkSession(state){
    if(!client.ready || !client.device?.gatt.connected || state.generation!==client.connectionGeneration || state.external!==external())
      throw Error(OMI18n.t("槽位已变化，请重新读取。"));
  }
  async function photoPNG(pixels,slot,source){
    const canvas=newCanvas();drawSlot(canvas,pixels);
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,"image/png"));
    if(!blob)throw Error(OMI18n.t("无法导出画面"));
    download("ELINK42-"+(source?"external":"internal")+"-"+slot+".png",blob);
  }
  async function writePhoto(state,pixels,purpose,editor){
    const source=state.external,space=photoSpace(state),small=OMClient.singlePhotoOnly(state);
    const single=small && space.pictures.length>0;
    const manual=editor && !single && !$("save-auto").checked;
    const selected=editor?replaceTarget:null;
    const extra=editor && !small && (editingPhoto()?multiPhoto:$("keep-extra").checked);
    checkSession(state);
    if(selected && (selected.source!==source || selected.generation!==state.generation))
      throw Error(OMI18n.t("槽位已变化，请重新读取。"));
    if(!manual){
      const same=await identicalPhoto(state,pixels);
      if(same){if(editor)replaceTarget=null;return {saved:same,reuse:true};}
    }
    if(single && !canReadPhotos())throw Error(OMI18n.t("设备已有照片，旧固件无法备份替换。请先在图库管理。"));
    const latest=single || (!manual && !extra && canReadPhotos() && (editingPhoto()?!multiPhoto:!Number($("auto-frequency").value)) && !state.mode);
    const first=latest && managedPhoto(state,purpose);
    const managed=first && (!selected || first.row.slot===selected.slot)?first:null;
    // On compact layouts full-screen and photo calendars share a single image.
    // Never bulk-clean legacy photos. Replace at most one explicitly confirmed row.
    let old=managed?.row || (single?space.pictures[0]:null);
    if(selected){
      old=space.pictures.find(s=>s.slot===selected.slot && s.crc===selected.crc && (s.remark||"")===selected.remark);
      if(!old)throw Error(OMI18n.t("槽位已变化，请重新读取。"));
    }
    const used=space.area.filter(s=>s.valid).map(s=>s.slot);
    const start=used.length?Math.max(...used)+1:0;
    const free=space.empty.find(s=>s.slot>=start) || space.empty[0];
    let slot=manual?Number($("save-slot").value):free?.slot;
    if(manual && !space.empty.some(s=>s.slot===slot))throw Error(OMI18n.t("请选择照片区的空位置。"));
    let backup=null;
    const release=async()=>{
      checkSession(state);
      await client.slotAction("delete",old.slot,source,progress,"",old);
      state.slots[old.slot]={slot:old.slot,available:true,valid:false};
      if(state.current===old.slot)state.current=255;
    };
    if(old){
      backup=await client.readImage(old.slot,source,progress);
      const bytes=OMProtocol.imageBytes(backup,client.config.model);
      if(OMProtocol.crc16(bytes)!==old.crc || (managed && OMArchive.crc32(bytes)!==managed.hash))
        throw Error(OMI18n.t("槽位已变化，请重新读取。"));
      checkSession(state);
      const label=[connectedName(),OMI18n.t(source?"外置":"内部"),slotID(old.slot),old.remark,OMI18n.t(purpose==="calendar"?"图片日历":"全屏图片")].filter(Boolean).join(" · ");
      const prompt=free?"先写入空槽并校验，再删除上面这张旧图及备注。确认替换？":"没有空槽。确认后会下载旧图 PNG，再删除该图及备注并写入新图。中断可能导致原槽为空。确认替换？";
      if(!window.confirm(label+"\n"+OMI18n.t(prompt)))throw Error(OMI18n.t("已取消替换，设备内容未改动。"));
      if(!free){
        await photoPNG(backup,old.slot,source);
        slot=old.slot;await release();
      }
    }
    if(slot===undefined){gallery=state;renderGallery();throw Error(fullMessage(state));}
    checkSession(state);
    let saved;
    try{saved=await client.store(pixels,slot,source,progress);}
    catch(error){
      if(old && !free){
        gallery=null;
        error.message+=" · "+slotID(slot)+" "+OMI18n.t("写入未确认，请核对槽位和下载的备份。");
      }
      throw error;
    }
    state.slots[slot]={...saved,available:true};
    if(old && free){
      try{await release();}
      catch(error){gallery=null;throw Error(OMI18n.t("新图已保存，旧图清理未确认，请刷新槽位。")+" "+slotID(slot)+" · "+error.message);}
    }
    if(canReadPhotos())trackPhoto(state,purpose,saved,pixels);
    if(editor)replaceTarget=null;
    return {saved,reuse:false};
  }
  async function savePicture(show=false,knownState=null){
    const inCalendar=editingPhoto(),adding=inCalendar && multiPhoto;
    if(adding)show=false;
    const pixels=snapshot(),prepared=tab==="image" && imageTarget()==="calendar";
    const source=editingPhoto()?$("photo-source").value==="1":external(),device=client.device;
    const country=Number($("calendar-layout").value),fit=prepared?"prepared":$("photo-fit").value;
    const state=knownState || await loadSlots(source,"保存到设备");
    if(state.external!==source)throw Error(OMI18n.t("存储源已切换，请重新读取。"));
    if(client.device!==device || !device.gatt.connected)throw Error(OMI18n.t("目标设备已变化，未保存图片"));
    const application=!["image","photo-calendar"].includes(tab);
    let saved,reuse=false;
    if(!application){
      ({saved,reuse}=await writePhoto(state,pixels,prepared?"calendar":"full",true));
    }else{
      if(!state.applicationSlots)throw Error("独立保存应用快照需要 SDK20；当前可直接发送画面，不占用照片卡槽。");
      const free=state.slots.filter(s=>state.applicationSlots.includes(s.slot) && !s.valid);
      const target=$("save-auto").checked?free[0]:free.find(s=>s.slot===Number($("save-slot").value));
      if(!target)throw Error(OMI18n.t("应用区已满，照片仍保留。"));
      saved=await client.store(pixels,target.slot,source,progress);
    }
    const slot=saved.slot;
    if(prepared)OMScreen.setBackground(pixels,client.config.model,slot,source,"prepared");
    gallery={...state,slots:state.slots.map(s=>s.slot===slot?{...saved,available:true}:s)};renderGallery(slot);
    $("gallery-slot").value=String(slot);$("photo-slot").value=String(slot);$("save-slot").value=String(slot);
    $("save-auto").checked=true;
    if(prepared)$("photo-fit").value="prepared";
    if(!show){
      if(prepared)selectTab($("tab-photo-calendar"));
      result(adding?OMI18n.t(reuse?"这张照片已在设备上，未重复保存。":"已添加照片。")+" "+photoSpace(gallery).pictures.length+OMI18n.t(" 张"):OMI18n.t(reuse?"已复用相同图片，槽位 ":"图片已保存到位置 ")+slot);
      return;
    }
    if(inCalendar)$("auto-frequency").value="0";
    try{
      if(prepared)await client.internationalCalendar(country,$("calendar-language").value,true,slot,source,progress,new Date(),fit);
      else {await client.slotAction("display",slot,source,progress);await rememberPicture(slot,source);}
      if(!application)await defaultRotation(slot,source,prepared);
      gallery.current=slot;renderSlotGrid(slot);
      result(OMI18n.t(reuse?"已使用设备照片，槽位 ":"图片已保存并提交显示，位置 ")+slot);
    }catch(error){throw Error(OMI18n.t("图片已保存到位置 ")+slot+OMI18n.t("；显示或自动换图未确认，请勿重复保存。 ")+error.message);}
  }
  bind("publish",()=>locked(()=>{if(["calendar","photo-calendar","course"].includes(tab))throw Error('请使用屏幕方案的应用按钮');return tab==="image"?savePicture(true):client.publish(snapshot(),progress);}),"");
  bind("store-frame",()=>locked(()=>{if(["calendar","photo-calendar","course"].includes(tab))throw Error('请使用屏幕方案的应用按钮');return savePicture();}),"");
  $("save-auto").addEventListener("change",update);
  bind("download", () => { snapshot(); const output=newCanvas();if(tab==="image" && imageTarget()==="calendar")output.width=256;output.getContext("2d").drawImage($("preview"),0,0);return new Promise((resolve, reject) => output.toBlob(blob => { if (!blob) { reject(Error(OMI18n.t("无法导出画面"))); return; } download(`om6626-${tab}-${output.width}x300.png`, blob); resolve(); })); }, OMI18n.t("已导出 PNG。"));
  async function loadImage(file,target){
    const token = ++imageToken; if (!file) return;
    if (file.size > 15 * 1024 * 1024 || !["image/png", "image/jpeg", "image/webp", "image/bmp"].includes(file.type)) throw Error(OMI18n.t("请选择 15 MB 内的 PNG/JPEG/WebP/BMP"));
    loading = true; frame = null; update();
    try {
      const image = await createImageBitmap(file);
      if (token !== imageToken) { image.close(); return; }
      if (image.width * image.height > 40000000) { image.close(); throw Error(OMI18n.t("图片超过 4000 万像素")); }
      bitmap?.close(); bitmap = image; $("image-name").textContent = file.name;
      for(const [id,value] of [["image-angle","0"],["image-zoom","1"],["image-x","0"],["image-y","0"]])$(id).value=value;
      if(!editingPhoto()){
        const calendar=target?target==="calendar":Math.abs(image.width/image.height-256/300)<0.002;
        $("image-target").value=calendar?"calendar":"full";
        store.change(d=>{d.settings.imageTarget=$("image-target").value;});
      }
      $("image-fit").value="cover";$("rotate").checked=false;
    } finally { if (token === imageToken) { loading = false; await preview(); } }
  }
  $("image-file").addEventListener("change",event=>action(async()=>{selectedWallpaper=null;await loadImage(event.target.files[0]);renderLibrary();},OMI18n.t("图片已载入，可调整裁切、旋转和抖动。")));
  function wallpaperLabel(item){return OMI18n.language==="en"?item.title_en:OMI18n.label(item.title);}
  function loadWallpapers(){
    if(typeof OMWallpapers!=="undefined")return OMWallpapers;
    if(!wallpaperRequest)wallpaperRequest=new Promise((resolve,reject)=>{
      const script=document.createElement("script");
      script.src=$("wallpaper-library").dataset.catalogSrc;
      const failed=()=>{script.remove();wallpaperRequest=null;reject(Error(OMI18n.t("图片载入失败，请重试")));};
      script.onload=()=>typeof OMWallpapers==="undefined"?failed():resolve(OMWallpapers);
      script.onerror=failed;
      document.head.append(script);
    });
    return wallpaperRequest;
  }
  let libraryRender=0;
  async function renderLibrary(){
    const generation=++libraryRender;
    libraryObserver?.disconnect();
    $("library-grid").replaceChildren();
    if(tab!=="image" || !$("wallpaper-library").open)return;
    for(const kind of ["full","calendar"])$("library-"+kind).setAttribute("aria-pressed",String(kind===libraryKind));
    let wallpapers;
    try{
      if(typeof OMWallpapers==="undefined")$("library-state").textContent=OMI18n.t("正在加载图库…");
      wallpapers=await loadWallpapers();
    }catch(error){
      if(generation===libraryRender){
        $("library-state").textContent=error.message+" ";
        $("library-state").append(button(OMI18n.t("重试"),renderLibrary,""));
      }
      return;
    }
    if(generation!==libraryRender)return;
    if(!libraryObserver && typeof IntersectionObserver!=="undefined")libraryObserver=new IntersectionObserver(entries=>{
      for(const entry of entries)if(entry.isIntersecting){const img=entry.target;img.src=img.dataset.src;libraryObserver.unobserve(img);}
    },{root:$("library-grid"),rootMargin:"80px"});
    $("library-category-label").hidden=libraryKind!=="calendar";
    for(const item of wallpapers.filter(p=>p.kind===libraryKind && (libraryKind!=="calendar" || libraryCategory==="all" || p.category===libraryCategory))){
      const node=button("",()=>chooseWallpaper(item),OMI18n.t("点击缩略图载入预览，保存后才会发送到屏幕。"));node.className="wallpaper-card";node.dataset.wallpaper=item.id;
      if(item.quotation)node.title=item.quotation+"　"+item.attribution;
      node.setAttribute("aria-pressed",String(item.id===selectedWallpaper));
      const img=document.createElement("img");img.alt="";img.loading="lazy";img.decoding="async";img.fetchPriority="low";img.width=item.kind==="calendar"?128:160;img.height=item.kind==="calendar"?150:120;
      const label=document.createElement("span");label.textContent=wallpaperLabel(item);node.append(img,label);$("library-grid").append(node);
      const thumb=item.thumbnail+(item.quotation?"?h="+item.original_sha256.slice(0,12):"");
      if(libraryObserver){img.dataset.src=thumb;libraryObserver.observe(img);}else img.src=thumb;
    }
    $("library-state").textContent=OMI18n.t("点击缩略图载入预览，保存后才会发送到屏幕。");update();
  }
  async function chooseWallpaper(item){
    loading=true;update();
    try{
      const response=await fetch(item.image+(item.quotation?"?h="+item.original_sha256.slice(0,12):""));if(!response.ok)throw Error(OMI18n.t("图片载入失败，请重试"));
      const blob=await response.blob();Object.defineProperty(blob,"name",{value:wallpaperLabel(item)+".png"});
      await loadImage(blob,item.kind);selectedWallpaper=item.id;$("wallpaper-library").open=false;renderLibrary();
    }finally{loading=false;update();}
  }
  for(const kind of ["full","calendar"])bind("library-"+kind,()=>{libraryKind=kind;renderLibrary();},"");
  $("library-category").addEventListener("change",()=>{libraryCategory=$("library-category").value;renderLibrary();});
  $("wallpaper-library").addEventListener("toggle",renderLibrary);
  bind("photo-choose-new",()=>{
    const state=currentGallery(),space=state && photoSpace(state);
    if(space && !space.empty.length && (multiPhoto || !space.pictures.length || !canReadPhotos())){returnToPhoto=true;selectTab($("tab-gallery"));return;}
    $("save-auto").checked=true;
    if(!multiPhoto && state && space.pictures.length && canReadPhotos()){
      const picked=space.pictures.find(s=>s.slot===Number($("photo-slot").value));
      const current=client.config.mode===1 && (client.config.alternate&1) && client.config.photoSlot===picked?.slot && client.config.photoSource===Number(state.external);
      if(picked && (OMClient.singlePhotoOnly(state) || !space.empty.length || (!managedPhoto(state,"calendar") && current)))planReplacement(picked,state);
    }
    libraryKind="calendar";$("wallpaper-library").open=true;selectTab($("tab-image"),"photo");$("image-file").focus();
  },"");
  bind("photo-editor-back",()=>{selectTab($("tab-photo-calendar"));$("photo-choose-new").focus();},"");
  bind("quick-change",()=>locked(async()=>{
    let purpose=OMRotation.presentation(client);if(!purpose)throw Error(OMI18n.t("请先启用图片日历或全屏图片"));
    const homePhoto=client.config.mode===0 && (tab==="photo-calendar" || editingPhoto());
    if(homePhoto)purpose="calendar";
    const source=homePhoto?$("photo-source").value==="1":!!(client.offlineRotation?.active?client.offlineRotation.source:client.config.photoSource);
    const state=await loadSlots(source,"一键换图");
    if(!photoSpace(state).empty.length){
      gallery=state;renderGallery();
      if(canReadPhotos())return cycleSaved(state,purpose);
      throw Error(fullMessage(state));
    }
    const wallpapers=await loadWallpapers();
    const candidates=wallpapers.filter(p=>p.kind===purpose && !p.reference),index=candidates.findIndex(p=>p.id===selectedWallpaper);
    const item=candidates[(index+1)%candidates.length];
    $("gallery-source").value=String(Number(source));$("save-auto").checked=true;$("wallpaper-library").open=false;selectTab($("tab-image"));await chooseWallpaper(item);await savePicture(true,state);
  }),"");
  bind("auto-apply",()=>locked(async()=>{
    if(OMClient.singlePhotoOnly(currentGallery()))return;
    const current=await OMRotation.read(client);
    const photo=current.active?current.photo:client.config.mode===0?!!(client.config.alternate&1):OMRotation.presentation(client)==="calendar";
    const source=current.active?current.source:Number(client.config.photoSource);
    const slot=current.active?current.slot:client.config.photoSlot;
    const frequency=Number($("auto-frequency").value);
    if(frequency && (slot===255 || !Number.isInteger(slot)))throw Error(OMI18n.t("请先启用图片日历或全屏图片"));
    const verified=await OMRotation.configure(client,{frequency,slot,source,photo});
    multiPhoto=!!(verified.active && verified.photo);
    if(multiPhoto)$("photo-period").value=String(verified.frequency);
    const text=OMI18n.t(({0:"已关闭自动换图",3:"已确认每天凌晨换图",4:"已确认每周一凌晨换图",5:"已确认每月首日凌晨换图"})[verified.frequency]);
    const state=currentGallery(),count=verified.active && state && Number(state.external)===verified.source?photoSpace(state).pictures.length:0;
    result(text+(count?" · "+count+OMI18n.t(" 张"):""));log(text+" · "+slotID(verified.slot));
  }),"");
  for (const id of ["image-target", "image-fit", "image-angle", "image-zoom", "image-x", "image-y", "rotate", "preview-model"])
    $(id).addEventListener("input", preview);
  $("image-target").addEventListener("change",()=>action(()=>{store.change(d=>{d.settings.imageTarget=$("image-target").value;});preview();},""));
  function refreshLists() {
    if(store.data.stocks){$("stock-state").textContent=(store.data.stocks.stale?"上游缓存 · ":"已保存 · ")+new Date(store.data.stocks.updated).toLocaleString()+" · 行情时间见预览";}
    options("saved-device", store.data.devices.map(d => [d.id, d.name]));
    $("job-list").replaceChildren();
    for (const job of store.data.jobs) row("job-list", `${job.title} · ${new Date(job.at).toLocaleString(OMI18n.locale)} · ${job.status || (job.enabled ? OMI18n.t("等待") : OMI18n.t("已停用"))}`, [
      button(job.enabled ? OMI18n.t("停用") : OMI18n.t("启用"), () => change(data => { const j = data.jobs.find(j => j.id === job.id); j.enabled = !j.enabled; j.status = ""; })),
      button(OMI18n.t("立即发送"), () => runJob(job, true)), button(OMI18n.t("删除"), () => change(data => { data.jobs = data.jobs.filter(j => j.id !== job.id); }))]);
    update();
  }
  function daysInput(value) { const days = value.split(/[,，\s]+/).filter(Boolean).map(Number); if (days.length !== 7 || days.some(d => !Number.isInteger(d))) throw Error(OMI18n.t("请提供周一到周日的七个整数槽位")); return [days[6], ...days.slice(0, 6)]; }
  const recordType=format=>OMI18n.t(({2:"课程表",3:"日程提醒",4:"日程提醒",5:"地区月历"})[format]||"应用记录");
  client.confirmRecordChange=(format,slot,source,full)=>{
    const label=[connectedName(),OMI18n.t(source?"外置":"内部"),slotID(slot),recordType(format)].join(" · ");
    const prompt=full?"没有可用空位。必须先删除这条记录才能写入，断电或中断可能丢失旧记录。请确保已备份。确认替换？":"新记录写入并启用后，将清理上述同类旧记录。确认替换？";
    return window.confirm(label+"\n"+OMI18n.t(prompt));
  };
  function slotKind(s){
    if(!s.available)return "blocked";
    if(!s.valid)return "free";
    if(s.color&128)return "record";
    if(!isPicture(s))return "blocked";
    return s.slot<gallery.photoCount?"photo":"snapshot";
  }
  function slotLabel(s){
    if(s.format && slotKind(s)==="record")return recordType(s.format);
    return OMI18n.t(({blocked:"受保护",record:"应用记录",photo:"照片",snapshot:"应用快照",free:s.slot<gallery.photoCount?"空闲":"应用空位"})[slotKind(s)]);
  }
  function slotID(n){return "#"+String(n).padStart(2,"0");}
  function slotFilter(s){
    const kind=slotKind(s);
    if(slotGroup==="photos")return kind==="photo";
    if(slotGroup==="empty")return kind==="free";
    if(slotGroup==="apps")return kind==="record" || kind==="snapshot" || (kind==="free" && s.slot>=gallery.photoCount);
    return true;
  }
  function pickedSlot(){
    const v=$("gallery-slot").value;
    return v===""?null:currentGallery()?.slots.find(s=>s.slot===Number(v));
  }
  function syncSlots(ready,busy){
    if(gallery && (!client.ready || client.connectionGeneration!==gallery.generation))gallery=null;
    if(client.ready)photoDevice=client.device;
    if(!client.ready){if(photoDevice){multiPhoto=false;$("auto-frequency").value="0";photoDevice=null;$("photo-feedback").hidden=true;}$("save-auto").checked=true;chosenPhoto=replaceTarget=null;$("keep-extra").checked=false;}
    $("keep-extra").disabled=busy || loading || !!replaceTarget;
    $("cancel-replace").disabled=busy;
    $("replace-note").hidden=!replaceTarget;
    if(replaceTarget){
      $("replace-target").textContent=OMI18n.t("待替换的照片")+" "+slotID(replaceTarget.slot);
      $("save-auto").disabled=$("save-slot").disabled=true;
    }
    const internalOnly=client.ready && OMProtocol.sdkBoard(client.board) && !(client.sdkCapabilities&16);
    for(const id of ["photo-source","gallery-source"]){
      if($(id).options?.[1])$(id).options[1].disabled=internalOnly;
      if(internalOnly)$(id).value="0";
    }
    const state=currentGallery(),slot=pickedSlot();
    const manage=state && tab==="gallery";
    $("slot-capacity").hidden=$("slot-browser").hidden=!state;
    $("slot-inspector").hidden=!slot;
    const summary=state?OMI18n.t(state.external?"外置":"内部")+" · "+capacity(state):OMI18n.t(client.ready?"查看设备上的照片和空位":"连接后查看可用位置");
    for(const id of ["image","photo"]){
      const target=id==="image" && state && !$("save-auto").checked?" · "+OMI18n.t("新照片将保存到")+" "+slotID($("save-slot").value):"";
      $(id+"-slot-summary").textContent=summary+target;
      $(id+"-manage").disabled=busy || loading;
    }
    $("gallery-state").textContent=state?gallerySummary(state):OMI18n.t(client.ready?"读取槽位可查看容量，不会下载全部图片。":"请先连接屏幕，再读取设备槽位。");
    $("gallery-read").textContent=OMI18n.t(state?"刷新槽位":"读取槽位");
    $("photo-calendar-start").hidden=!state || $("photo-slot").value==="" || state.external!==($("photo-source").value==="1");
    if(!state){
      $("gallery-list").replaceChildren();$("slot-remark").value="";
      // Keep just the last numeric selection until reconnect if display confirmation failed after saving.
      if(client.ready)$("gallery-slot").replaceChildren();
      $("slot-title").textContent=$("slot-info").textContent="";
      if(!$("slot-preview").hidden){$("slot-preview").hidden=true;$("slot-preview").width=400;}
    }
    for(const card of $("gallery-list").children)card.disabled=!ready;
    for(const group of ["all","photos","empty","apps"])$("slots-"+group).disabled=busy;
    const kind=slot&&slotKind(slot),picture=isPicture(slot),record=kind==="record";
    const writable=ready && !!slot && kind!=="blocked";
    $("slot-back").disabled=busy;
    $("slot-display").disabled=!writable || !picture;
    $("slot-background").disabled=!writable || kind!=="photo";
    $("slot-preview-read").disabled=!writable || !picture || !canReadPhotos();
    $("slot-export").disabled=!writable || !slot?.pixels;
    $("slot-replace").disabled=!writable || kind!=="photo" || !canReadPhotos();
    $("slot-fill").disabled=!writable || kind!=="free" || slot.slot>=state.photoCount || reservedForApps(state);
    $("slot-remark").disabled=$("slot-remark-save").disabled=!writable || !picture || client.reportedPayload<66;
    $("slot-delete").disabled=!writable || !(picture||record) || (record && state.current===slot.slot);
    $("rotation-save").disabled=!ready || !state;
    $("gallery-slot").disabled=!ready;
    photoStatus(ready,busy);
    if(manage && slot)$("slot-delete").textContent=OMI18n.t(record?"删除应用记录":"删除这张图片")+" "+slotID(slot.slot);
  }
  function drawSlot(canvas,pixels){
    canvas.width=400;canvas.height=300;
    canvas.getContext("2d").putImageData(new ImageData(OMProtocol.rgba(pixels),400,300),0,0);
  }
  function slotSelected(){
    const s=pickedSlot();
    for(const card of $("gallery-list").children)card.setAttribute("aria-pressed",String(!!s && card.dataset.slot===String(s.slot)));
    if(!s){update();return;}
    const kind=slotKind(s),picture=isPicture(s);
    $("slot-title").textContent=slotID(s.slot)+" · "+slotLabel(s);
    $("slot-info").textContent=picture?
      "400 × 300 · "+(client.config.model===5?OMI18n.t("四色"):OMI18n.t("黑白红"))+" · CRC "+s.crc.toString(16).toUpperCase().padStart(4,"0")+
      (canReadPhotos()?"":" · "+OMI18n.t("该固件不支持原图回读")):
      OMI18n.t(kind==="free"?(s.slot<gallery.photoCount?"可用来保存新照片。":"留给课表、提醒和地区日历等应用。"):
        kind==="record"?(gallery.current===s.slot?"设备正在使用此应用记录，请先切换画面。":"课表、提醒或地区日历数据，不参加照片轮播。"):"此位置受保护或格式不兼容，已停用操作。");
    $("slot-photo").hidden=$("slot-edit").hidden=!picture;
    $("slot-preview").hidden=$("slot-export").hidden=!s.pixels;
    $("slot-preview-read").hidden=!!s.pixels || !canReadPhotos();
    if($("slot-preview-read").parentElement)$("slot-preview-read").parentElement.hidden=!canReadPhotos();
    if(s.pixels)drawSlot($("slot-preview"),s.pixels);
    $("slot-replace").hidden=kind!=="photo" || !canReadPhotos();
    $("slot-fill").hidden=kind!=="free" || s.slot>=gallery.photoCount || reservedForApps(gallery);
    $("slot-delete").hidden=!(picture||kind==="record");
    $("slot-remark").value=s.remark||"";
    $("slot-block-note").textContent=kind==="free" && reservedForApps(gallery)?OMI18n.t("此空位留给提醒、课表等应用。更换照片请选择已有图片。"):kind==="photo" && canReadPhotos() && !photoSpace(gallery).empty.length?OMI18n.t("槽位已满。可直接使用已存图片，或先备份再选择要替换的照片。"):"";
    $("slot-block-note").hidden=!$("slot-block-note").textContent;
    update();
  }
  function renderSlotGrid(preferred){
    const state=currentGallery();if(!state)return;
    const rows=state.slots.filter(slotFilter);
    for(const group of ["all","photos","empty","apps"])$("slots-"+group).setAttribute("aria-pressed",String(slotGroup===group));
    $("slot-empty").hidden=rows.length!==0;
    $("gallery-list").replaceChildren();
    options("gallery-slot",rows.map(s=>[s.slot,slotID(s.slot)]));
    const pick=rows.find(s=>s.slot===preferred) || rows.find(s=>s.slot===state.current) || rows.find(s=>isPicture(s)) || rows.find(s=>s.available) || rows[0];
    $("gallery-slot").value=pick?String(pick.slot):"";
    for(const s of rows){
      const card=document.createElement("button"),number=document.createElement("strong"),type=document.createElement("span");
      card.type="button";card.dataset.slot=String(s.slot);card.dataset.kind=slotKind(s);
      number.textContent=slotID(s.slot);
      if(s.valid && state.current===s.slot){
        const current=document.createElement("small");current.textContent=OMI18n.t("当前");number.append(current);
      }
      type.textContent=slotLabel(s);card.append(number);
      if(s.pixels){const preview=document.createElement("canvas");drawSlot(preview,s.pixels);card.append(preview);}
      card.append(type);
      if(s.remark){const label=document.createElement("em");label.textContent=s.remark;label.title=s.remark;card.append(label);}
      card.addEventListener("click",()=>{
        if(card.disabled || currentGallery()!==state)return;
        $("gallery-slot").value=String(s.slot);slotSelected();
        if(window.matchMedia?.("(max-width:900px)").matches)$("slot-inspector").scrollIntoView({block:"nearest"});
      });
      $("gallery-list").append(card);
    }
    slotSelected();
  }
  function renderCapacity(state){
    const meter=$("slot-meter"),legend=$("slot-space");
    meter.replaceChildren();legend.replaceChildren();$("photo-meter").replaceChildren();
    for(const s of photoSpace(state).area){
      const item=document.createElement("i");item.dataset.kind=slotKind(s);$("photo-meter").append(item);
    }
    const available=state.slots.filter(s=>s.available);
    for(const s of available){
      const segment=document.createElement("span");
      segment.dataset.kind=slotKind(s);segment.title=slotID(s.slot)+" · "+slotLabel(s);meter.append(segment);
    }
    for(const [kind,label] of [["photo","照片"],["snapshot","应用快照"],["record","应用记录"],["free","空闲"]]){
      const count=available.filter(s=>slotKind(s)===kind).length;
      if(!count && kind!=="free")continue;
      const part=document.createElement("span");part.dataset.kind=kind;
      part.textContent=OMI18n.t(label)+" "+count;legend.append(part);
    }
    const hint=document.createElement("small");
    hint.textContent=available.length+" × "+(state.slotBytes/1024)+" KiB = "+available.length*state.slotBytes/1024+" KiB";
    legend.append(hint);
  }
  function renderGallery(preferred){
    const state=currentGallery();if(!state){update();return;}
    chosenPhoto=null;
    renderCapacity(state);
    const valid=photoSpace(state).pictures;
    $("gallery-source").value=$("photo-source").value=String(Number(state.external));
    options("photo-slot",valid.map(s=>[s.slot,slotID(s.slot)+" · "+(s.remark||OMI18n.t("照片"))]));
    const full=!photoSpace(state).empty.length;
    const first=(OMClient.singlePhotoOnly(state) || (full && !multiPhoto)) && managedPhoto(state,"calendar")?.row;
    if(valid.some(s=>s.slot===preferred))$("photo-slot").value=String(preferred);
    else if(first)$("photo-slot").value=String(first.slot);
    else if(valid.length && (OMClient.singlePhotoOnly(state) || (full && !multiPhoto && tab==="photo-calendar" && client.config.mode===0)))
      $("photo-slot").value=String(valid[0].slot);
    else if(valid.some(s=>s.slot===state.current))$("photo-slot").value=String(state.current);
    $("photo-state").textContent=OMI18n.t(valid.length?"直接使用已存图片不会占用新槽位。":"当前没有可用照片。");
    $("rotation-mode").value = String(state.mode<=2?state.mode:0); $("rotation-interval").value = String(state.interval || 60);
    $("rotation-days").value = [...state.days.slice(1), state.days[0]].join(",");
    $("save-slot").max=String(Math.max(0,state.photoCount-1));
    slotGroup="all";renderSlotGrid(preferred);
  }
  async function readGallery(){
    const source=external();
    gallery=chosenPhoto=null;
    const state=await loadSlots(source,"读取槽位");
    if(client.sdkRevision>=17 && (client.sdkCapabilities&(32|128))){
      for(const row of state.slots.filter(s=>s.available && s.valid && (s.color&128))){
        const item=await client.operation(()=>OMSchool.state(client,{source:Number(source),slot:row.slot}));
        if(item.valid && item.crc===row.crc)row.format=item.format;
      }
    }
    checkSession(state);
    if(source!==external())throw Error(OMI18n.t("存储源已切换，请重新读取。"));
    gallery=state;renderGallery();
  }
  for(const group of ["all","photos","empty","apps"])bind("slots-"+group,()=>{
    if(!currentGallery())return;slotGroup=group;renderSlotGrid(pickedSlot()?.slot);
  },"");
  for(const page of ["image","photo"])bind(page+"-manage",async()=>{
    if(page==="photo" || editingPhoto())$("gallery-source").value=$("photo-source").value;
    selectTab($("tab-gallery"));
    if(client.ready)await readGallery();
  },"");
  bind("slot-back",()=>{
    const card=Array.from($("gallery-list").children).find(b=>b.dataset.slot===$("gallery-slot").value);
    if(card){card.focus();card.scrollIntoView?.({block:"center"});}
  },"");
  bind("cancel-replace",()=>{replaceTarget=null;update();},"");
  bind("slot-replace",()=>{
    const s=pickedSlot(),state=currentGallery();
    if(!state || !s || slotKind(s)!=="photo" || !canReadPhotos())return;
    planReplacement(s,state);
    if(returnToPhoto)multiPhoto=false;
    selectTab($("tab-image"),returnToPhoto?"photo":"gallery");
    result(OMI18n.t("选择新图片并保存，确认后才会替换。"));
  },"");
  bind("slot-fill",()=>{
    replaceTarget=null;
    const s=pickedSlot();if(!s || slotKind(s)!=="free" || s.slot>=gallery.photoCount || reservedForApps(gallery))return;
    $("save-auto").checked=false;$("save-slot").value=String(s.slot);$("manual-store-details").open=true;
    selectTab($("tab-image"),returnToPhoto?"photo":"gallery");result(OMI18n.t("已选空位，保存时会再次检查。")+" "+slotID(s.slot));
  },"");
  bind("slot-preview-read",()=>locked(async()=>{
    const slot=pickedSlot(),state=currentGallery();if(!isPicture(slot) || !canReadPhotos())return;
    const pixels=await client.readImage(slot.slot,state.external,progress);
    if(state!==currentGallery() || slot!==pickedSlot() || OMProtocol.crc16(OMProtocol.imageBytes(pixels,client.config.model))!==slot.crc)
      throw Error(OMI18n.t("槽位已变化，请重新读取。"));
    slot.pixels=pixels;renderSlotGrid(slot.slot);
    result(OMI18n.t("已读取并核对原图。"));
  }),"");
  bind("slot-export",async()=>{
    const s=pickedSlot();if(!s?.pixels)return;
    await photoPNG(s.pixels,s.slot,external());
  },OMI18n.t("已导出 PNG。"));
  bind("gallery-read",readGallery,OMI18n.t("图库元数据已读取。"));
  bind("photo-gallery-read",async()=>{
    $("gallery-source").value=$("photo-source").value;await readGallery();
    if($("photo-slot").value!=="")chosenPhoto=currentGallery()?.slots.find(s=>s.slot===Number($("photo-slot").value));
  },OMI18n.t("图库元数据已读取。"));
  $("photo-slot").addEventListener("change",()=>{
    $("photo-feedback").hidden=true;
    const state=currentGallery();
    chosenPhoto=state && $("photo-slot").value!==""?state.slots.find(s=>s.slot===Number($("photo-slot").value)):null;
    update();preview();
  });
  $("photo-source").addEventListener("change",()=>{$("photo-feedback").hidden=true;$("gallery-source").value=$("photo-source").value;$("save-auto").checked=true;chosenPhoto=replaceTarget=gallery=null;options("photo-slot",[]);$("photo-state").textContent=OMI18n.t("先读取图库并选择有效图片。");update();preview();if(client.ready)return action(readGallery,"");});
  $("gallery-slot").addEventListener("change",slotSelected);
  $("gallery-source").addEventListener("change",()=>{$("photo-source").value=$("gallery-source").value;chosenPhoto=replaceTarget=gallery=null;options("photo-slot",[]);$("save-auto").checked=true;update();});
  for (const [id,name] of [["slot-display","display"],["slot-background","background"],["slot-delete","delete"],["slot-remark-save","remark"]])bind(id,()=>locked(async()=>{
    const state=currentGallery(),entry=pickedSlot();
    if(!entry?.valid || !entry.available || slotKind(entry)==="blocked")return;
    const slot=entry.slot,source=state.external;
    if(name==="background"){
      if(slotKind(entry)!=="photo")return;
      if(canReadPhotos())return useSavedPhoto(state,entry,Number($("calendar-layout").value),$("calendar-language").value,$("photo-fit").value,Number($("auto-frequency").value));
      $("photo-source").value=String(Number(source));$("photo-slot").value=String(slot);
      selectTab($("tab-photo-calendar"));await startCalendar(true);await defaultRotation(slot,source,true);return;
    }
    if(name==="delete"){
      if(slotKind(entry)==="record" && state.current===slot)return;
      const label=[connectedName(),OMI18n.t(source?"外置":"内部"),slotID(slot),slotLabel(entry),entry.remark].filter(Boolean).join(" · ");
      if(!window.confirm(label+"\n"+OMI18n.t("确定删除此位置的内容和备注？此操作无法撤销。")))return;
    }
    await client.slotAction(name,slot,source,progress,$("slot-remark").value,entry);
    if(name==="display"){await rememberPicture(slot,source);state.current=slot;renderSlotGrid(slot);await defaultRotation(slot,source,false);}
    else {
      gallery=null;await readGallery();renderSlotGrid(slot);
      if(name==="delete" && OMRotation.supported(client)){
        const policy=await OMRotation.read(client);
        if(policy.active && policy.source===Number(source) && photoSpace(gallery).pictures.length<2)
          await OMRotation.configure(client,{frequency:0,slot,source:Number(source),photo:policy.photo});
      }
    }
    result(OMI18n.t(name==="delete"?"已删除并重新读取槽位。":name==="remark"?"备注已保存。":"已提交显示。")+" "+slotID(slot));
  }),"");
  bind("rotation-save", () => client.rotate(Number($("rotation-mode").value), Number($("rotation-interval").value), daysInput($("rotation-days").value), external(), progress));
  function showRegionYear(year){
    const rows=activeRegion().years[year]||[];
    $("holiday-year").value=String(year);
    $("holiday-text").value=rows.map(e=>[String(e.month).padStart(2,"0")+"-"+String(e.day).padStart(2,"0"),e.off?"off":"work",e.name].filter(Boolean).join(" ")).join("\n");
  }
  function editedYear(){
    const year=Number($("holiday-year").value);
    const rows=$("holiday-text").value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean).map(line=>{
      const m=/^(\d{1,2})-(\d{1,2})\s+(休|班|off|work)(?:\s+(.+))?$/.exec(line);
      if(!m)throw Error("请输入 MM-DD 休/班，可在后面填写名称");
      return {month:Number(m[1]),day:Number(m[2]),off:["off","休"].includes(m[3]),name:m[4]||""};
    });
    return {format:OMRegional.annualFormat,code:activeRegion().code,year,entries:OMRegional.annual(year,rows)};
  }
  $("region-profile").addEventListener("change",()=>action(()=>selectRegion($("region-profile").value),""));
  $("holiday-year").addEventListener("change",()=>showRegionYear(Number($("holiday-year").value)));
  bind("region-export",()=>jsonDownload("elink42-region-"+activeRegion().code+".json",activeRegion()),"已导出地区配置。");
  bind("region-year-export",()=>{const y=editedYear();jsonDownload("elink42-"+y.code+"-"+y.year+".json",y);},"已导出年度设置。");
  bind("region-year-save",()=>{const y=editedYear(),p=activeRegion();
    store.change(data=>OMRegional.install(data,{...p,years:{...p.years,[y.year]:y.entries}}));selectRegion(store.data.activeRegion,y.year);
  },"年度设置已保存到地区方案。");
  function showHolidays(value) { $("holiday-year").value = String(value.year); $("holiday-text").value = value.entries.map(e => `${String(e.month).padStart(2, "0")}-${String(e.day).padStart(2, "0")} ${e.off ? "off" : "work"}`).join("\n"); }
  bind("holiday-read", async () => showHolidays(await client.holidays()), OMI18n.t("已读取设备调休表。"));
  bind("holiday-write", async () => {
    const {year,entries:rows}=editedYear(),entries=rows.map(({month,day,off})=>({month,day,off}));
    OMProtocol.holidays(year,entries);
    const old = await client.holidays(); jsonDownload("om6626-holidays-before.json", old);
    showHolidays(await client.holidays(entries, year));
  }, OMI18n.t("原表已导出备份，新表已保存并读回核对。"));
  bind("job-add", () => {
    if (!client.ready) throw Error(OMI18n.t("先连接目标设备"));
    const date = new Date($("job-time").value); if (!Number.isFinite(+date) || date <= new Date()) throw Error(OMI18n.t("请选择将来的任务时间"));
    const job = {id: uid(), title: $("job-title").value.trim() || OMI18n.t("日程提醒"), text: $("job-text").value, kind: "todo",
      at: date.toISOString(), repeat: $("job-repeat").value, device: client.device.id, enabled: true};
    change(data => data.jobs.push(job));
  }, OMI18n.t("任务已保存，开启本页定时器后执行。"));
  async function runJob(job, manual = false) {
    if (schedulerRunning || uiBusy || client.busy) throw Error(OMI18n.t("设备正在操作，任务等待"));
    if (!client.ready || client.device.id !== job.device) throw Error(OMI18n.t("请先连接此任务绑定的设备"));
    const target = client.device;
    schedulerRunning = true; update();
    try {
      const canvas = newCanvas(), settings = F.clone(store.data.settings);
      if (job.kind === "template") {
        const spec = store.data.templates.find(t => t.id === job.templateId); if (!spec) throw Error(OMI18n.t("任务模板已删除"));
        await OMRender.template(canvas, spec, {title: job.title, content: job.text, todos: store.data.todos});
      } else OMRender.todos(canvas, [{title: job.title, description: job.text, done: false, due: job.at}], job.title, settings, true);
      const image = frameFrom(canvas, F.defaults().settings, client.config.model);
      if (!client.ready || client.device !== target || client.device.id !== job.device)
        throw Error(OMI18n.t("任务准备期间设备连接或身份改变，已停止发送"));
      // Persist before submitting; uncertain delivery must never auto-repeat after a restart.
      change(data => { const current = data.jobs.find(j => j.id === job.id); if (current) { current.enabled = false; current.status = OMI18n.t("已提交，显示待确认"); } });
      await client.publish(image, progress);
      change(data => { const i = data.jobs.findIndex(j => j.id === job.id); if (i >= 0) data.jobs[i] = {...(manual ? data.jobs[i] : F.nextJob(job)), status: OMI18n.t("已发送，实物待确认")}; });
    } catch (error) {
      change(data => { const current = data.jobs.find(j => j.id === job.id); if (current) { current.enabled = false; current.status = OMI18n.t("失败或结果不确定，请检查后手动重试"); } }); throw error;
    } finally { schedulerRunning = false; update(); }
  }
  async function tick() {
    if (schedulerRunning || uiBusy || client.busy || !client.ready) return;
    const due = F.dueJobs(store.data.jobs, new Date(), client.device.id);
    for (const job of due) {
      if (job.missed) { change(data => { const j = data.jobs.find(j => j.id === job.id); j.enabled = false; j.status = OMI18n.t("已错过，等待手动发送"); }); continue; }
      await action(() => runJob(job)); break;
    }
  }
  bind("scheduler-start", async () => {
    if (scheduler) return;
    try { wakeLock = await navigator.wakeLock?.request("screen"); } catch { log(OMI18n.t("浏览器未授予屏幕唤醒锁，请手动保持电脑唤醒")); }
    scheduler = setInterval(tick, 5000); $("scheduler-state").textContent = OMI18n.t("本页定时器运行中。关闭、休眠或断线会停止发送；超过 5 分钟的任务不自动补发。"); await tick();
  }, OMI18n.t("本页定时器已开启。"));
  bind("scheduler-stop", async () => { clearInterval(scheduler); scheduler = null; client.armIdleDisconnect(); await wakeLock?.release(); wakeLock = null; $("scheduler-state").textContent = OMI18n.t("本页定时器已停止。"); }, OMI18n.t("本页定时器已停止。"));
  function applyConsoleSettings() {
    for (const [id, key] of Object.entries(settingsMap)) $(id).value = String(store.data.settings[key]);
    document.documentElement.dataset.theme = store.data.settings.theme;
    if (client.transferPayload !== store.data.settings.packetBytes || client.packetDelay !== store.data.settings.packetDelay)
      client.setTransfer(store.data.settings.packetBytes, store.data.settings.packetDelay);
  }
  function applySettings() {
    applyConsoleSettings();
    $("calendar-layout").value=String(store.data.settings.calendarCountry);$("calendar-language").value=store.data.settings.calendarLanguage;$("image-target").value=store.data.settings.imageTarget;
  }
  for (const [id, key] of Object.entries(settingsMap)) {
    const field = $(id), numeric = key !== "theme" && key !== "dither";
    field.addEventListener(numeric && key !== "strength" ? "change" : "input", () => action(() => {
      if (field.disabled) return;
      const value = numeric ? (field.value === "" ? NaN : Number(field.value)) : field.value;
      try { store.change(data => { data.settings[key] = value; }); }
      finally { applyConsoleSettings(); }
      if (id in imageSettings) preview();
    }, ""));
  }
  bind("render-reset", () => {
    const defaults = F.defaults().settings;
    store.change(data => { for (const key of Object.values(imageSettings)) data.settings[key] = defaults[key]; });
    applyConsoleSettings();preview();
  });
  bind("workspace-export",()=>OMScreen.exportPlan(),"完整屏幕方案已导出，含课程、考试、布局和已备份背景。");
  $("workspace-import").addEventListener("change",e=>action(async()=>{
    if(client.busy || uiBusy || schedulerRunning || scheduler)throw Error("请等待设备操作结束再导入方案");
    try{const year=await OMScreen.importPlan(e.target.files[0]);applySettings();regionOptions();showRegionYear(year??OMRegional.localDate(activeRegion()).getFullYear());calendarInfo();refreshLists();preview();}
    finally{e.target.value="";}
  },""));
  bind("log-export", () => download("om6626-web-log.txt", new Blob([lines.join("\n")], {type: "text/plain"})), OMI18n.t("已导出日志。"));
  // Canvas dragging changes only editor coordinates; transmission uses an immutable frame snapshot.
  let drag;
  $("preview").addEventListener("pointerdown", e => {
    if (e.pointerType==="touch" || tab!=="image" || !bitmap) return;
    drag = {x: e.clientX, y: e.clientY, left: Number($("image-x").value), top: Number($("image-y").value)};
    $("preview").setPointerCapture(e.pointerId);
  });
  $("preview").addEventListener("pointermove", e => {
    if (!drag || tab!=="image") return; const scale = 400 / $("preview").getBoundingClientRect().width;
    const x = Math.round(drag.left + (e.clientX - drag.x) * scale), y = Math.round(drag.top + (e.clientY - drag.y) * scale);
    $("image-x").value = String(Math.max(-400, Math.min(400, x))); $("image-y").value = String(Math.max(-300, Math.min(300, y)));
    preview();
  });
  for (const event of ["pointerup", "pointercancel", "lostpointercapture"]) $("preview").addEventListener(event, () => { drag = null; });
  $("compatibility").textContent = supported ? OMI18n.t("浏览器支持蓝牙，连接由你点击发起。") : OMI18n.t("此浏览器不支持网页蓝牙，仍可选图和预览。连接设备请使用支持 Web Bluetooth 的浏览器。");
  $("stock-import").addEventListener("change",event=>action(async()=>{
    const file=event.target.files[0];event.target.value="";
    if(!file)return;
    if(stockImporting||uiBusy||client.busy)throw Error("已有操作正在进行，请完成后再导入行情。");
    stockImporting=true;update();
    try{
      if(file.size>100000)throw Error("行情文件最大 100 KB");
      const data=JSON.parse(await file.text());
      if(data?.format!=="elink42-stock-v1"||typeof data.codes!=="string")throw Error("请选择已保存的行情 JSON 文件。");
      const next=F.stockTencent(data.text,F.stockSymbols(data.codes));
      change(workspace=>{workspace.stocks=next;});
    }finally{stockImporting=false;update();}
  },""));
  setupShell();regionOptions();showRegionYear(OMRegional.localDate(activeRegion()).getFullYear());applySettings();refreshLists();
  OMI18n.onChange=()=>{
    for(const id of ["compatibility","result","photo-state","scheduler-state","ota-package","ota-kind","ota-service","gallery-state"])$(id).textContent=OMI18n.t($(id).textContent);
    if(currentGallery()){
      const slot=$("photo-slot").value;
      for(const item of $("photo-slot").children){
        const row=gallery.slots.find(s=>String(s.slot)===item.value);
        if(row)item.textContent=slotID(row.slot)+" · "+(row.remark||OMI18n.t("照片"));
      }
      $("photo-slot").value=slot;renderCapacity(gallery);renderSlotGrid(pickedSlot()?.slot);
    }
    regionOptions();update();refreshLists();calendarInfo();renderLibrary();preview();
  };
  $("ui-language").addEventListener("change",()=>OMI18n.setLanguage($("ui-language").value));
  OMI18n.apply();syncCalendar(false,false);
  renderLibrary();
  OMScreen.init({read:screenData,save:data=>store.commit(data),show:type=>{
    $("school-view").value=type==="day"?"day":"week";
    selectTab($(type==="photo"?"tab-photo-calendar":type==="reminder"?"tab-todo":type==="stock"?"tab-stock":["day","week"].includes(type)?"tab-course":"tab-calendar"));
  },regionChanged:selectRegion,preview,deviceSettings:()=>selectTab($("tab-settings")),download:jsonDownload,refresh:()=>{if(!uiBusy&&!client.busy){screenData();refreshLists();}},apply:p=>action(()=>locked(()=>applyScreen(p)),"")});
})();
