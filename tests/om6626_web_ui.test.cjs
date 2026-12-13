"use strict";
// Execute the real UI and transport against a DOM/peripheral model. Optical checks use Edge separately.
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const root=process.env.OM6626_WEB_ROOT||path.resolve(__dirname,"..");
const firmwareFixture=process.env.OM6626_OTA_PACKAGE_ROOT||path.resolve(__dirname,"../../build/elink42-calendar-0.6.5");
const firmwareMetadata=fs.existsSync(path.join(firmwareFixture,"independent-ota-manifest.json"))?JSON.parse(fs.readFileSync(path.join(firmwareFixture,"independent-ota-manifest.json"),"utf8")):null;
function firmwareZip(model=5){const info=firmwareMetadata.variants[model===5?"fourcolor-jd79668":"tricolor-ssd1619"];return fs.readFileSync(path.join(firmwareFixture,info.ota_zip||info.binary.replace(/\.bin$/,".zip")));}
const transitionFixture=process.env.OM6626_TRANSITION_BUILD;
const repairFixture=process.env.OM6626_REPAIR_ROOT;
function ui(model=5,ota=false,language="zh",international=true,initial={}){
  const html=fs.readFileSync(path.join(root,"index.html"),"utf8"),elements=new Map(),packets=[],rendered=[],downloads=[],local=new Map(),session=new Map(),httpRequests=[];let scriptRequests=0,pendingScript,lastFetchURL,fetchCount=0;
  const pixels=new Uint8ClampedArray(480000).fill(255);pixels.set([184,25,40,255]);
  const catalogRequests=[];
  const ctx={getImageData:()=>({data:pixels}),putImageData(){},drawImage(){},fillRect(){},fillText(){},measureText(text){return {width:String(text).length*8};}};
  function element(tag="div",id=""){
    const attrs={},classes=new Set();
    return {id,tagName:tag,children:[],value:"",checked:false,disabled:false,hidden:false,textContent:"",listeners:{},dataset:{},style:{},files:[],
      classList:{contains:c=>classes.has(c),toggle(c,on){on?classes.add(c):classes.delete(c);}},setAttribute(k,v){attrs[k]=v;},getAttribute:k=>attrs[k],removeAttribute(k){delete attrs[k];},
      addEventListener(k,f){const previous=this.listeners[k];this.listeners[k]=previous?async e=>{await previous(e);return f(e);}:f;},append(...nodes){this.children.push(...nodes);if(tag==="select"&&!this.value&&nodes.length)this.value=nodes[0].value;},
      replaceChildren(...nodes){this.children=[];if(tag==="select")this.value="";this.append(...nodes);},querySelector(selector){return this.children.find(child=>child.tagName===selector)||null;},getContext:()=>ctx,focus(){},
      click(){if(this.download)downloads.push({name:this.download,url:this.href});return this.listeners.click?.();},remove(){},
      toBlob(callback){callback(new Blob(["PNG"]));},getBoundingClientRect:()=>({width:400}),setPointerCapture(){}};
  }
  for(const match of html.matchAll(/<(\w+)\b([^>]*\bid="([^"]+)"[^>]*)>/g)){
    const [whole,tag,attrs,id]=match,e=element(tag,id);e.value=(attrs.match(/\bvalue="([^"]*)"/)||[])[1]||"";e.checked=/\bchecked\b/.test(attrs);
    e.open=/\bopen\b/.test(attrs);e.dataset.firmwareSrc=(attrs.match(/data-firmware-src="([^"]*)"/)||[])[1];
    e.dataset.catalogSrc=attrs.match(/data-catalog-src="([^"]*)"/)?.[1];
    if(tag==="select")e.value=(html.slice(match.index+whole.length).split("</select>")[0].match(/<option value="([^"]*)"/)||[])[1]||"";
    if(tag==="textarea")e.value=html.slice(match.index+whole.length).split("</textarea>")[0];
    elements.set(id,e);
  }
  const get=id=>{assert.ok(elements.has(id),"missing DOM id "+id);return elements.get(id);};
  const tabs=[...html.matchAll(/<button\b[^>]*id="([^"]+)"[^>]*aria-controls="([^"]+)"[^>]*data-tab="([^"]+)"/g)].map(m=>{
    const b=get(m[1]);b.dataset.tab=m[3];b.setAttribute("aria-controls",m[2]);return b;
  });
  let notify,stored=Array(initial.count??22).fill(null),chunks=[],target=0,external=false,calendarOption=initial.flags||0,calendarCountry=initial.country||0,calendarMode=initial.mode||0,photoSlot=initial.slot??255,photoSource=initial.source||0,offlineFrequency=initial.frequency||0,offlinePhoto=!!(initial.flags&1),selectionBusy=false;
  const text=s=>new TextEncoder().encode(s);
  function emit(bytes){control.value=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);notify({target:control});}
  const images=[],labels=[];
  function savePixels(slot,data){images[slot]=data;stored[slot]=api.P.crc16(data);}
  function meta(slot,ext){const b=new Uint8Array(18),v=new DataView(b.buffer);b.set([ext?0x74:0x49,slot]);
    if(stored[slot]){b.set([1,(model===5?3:2)|(initial.records?.includes(slot)?128:0),0x90,1,0x2c,1],2);v.setUint32(8,30000,true);v.setUint16(12,stored[slot],true);}return b;}
  const control={addEventListener(k,f){notify=f;},removeEventListener(){},async startNotifications(){const c=new Uint8Array(15);c.set(initial.pins || [21,15,22,20,16,3,255,model,255,17,7]);c[11]=1;emit(c);},
    async writeValueWithResponse(bytes){packets.push(bytes.slice());const op=bytes[0];
      if(op===0x23 && bytes[1]<=1)calendarOption=bytes[1];
      if(op===0x20){calendarMode=bytes[6];if(!initial.sdkRevision && calendarMode!==1)offlineFrequency=0;}
      if(op===0x56){photoSlot=bytes[1];photoSource=bytes[2];if(initial.nativeSelection && calendarMode===1)selectionBusy=true;}
      if(op===0x26 && selectionBusy)return; // Native GATT rejects mutations while the unacknowledged 0x56 refresh is busy.
      if(op===0x24 && bytes[1]===0x44){const mv=initial.voltage??2901;emit(Uint8Array.of(0x59,bytes[2],initial.infoModel??model,initial.adcError??0,mv&255,mv>>8,0x2b,0x97,0xc4,0xb3,0xa2,0xd1));return;}
      if(op===0x27){calendarMode=0;photoSlot=255;offlineFrequency=0;}
      if(op===0x24 && bytes[1]===0x49 && bytes[2]===0x52){emit(Uint8Array.of(0x58,photoSource,offlineFrequency,photoSlot,Number(offlinePhoto),Number(!!offlineFrequency && calendarMode===1)));return;}
      if(op===0x26){offlineFrequency=bytes[1];offlinePhoto=!!bytes[2];if(offlineFrequency){calendarMode=1;calendarOption=(calendarOption&6)|bytes[2];}}
      if(op===0x24 && bytes[1]===0x4A && international){if(bytes.length===5 && calendarMode===0){calendarCountry=bytes[2];calendarOption=bytes[3];}emit(Uint8Array.of(0x55,calendarOption,0x4A,calendarCountry,calendarMode,photoSlot,photoSource));return;}
      if(op===0x24 && bytes.length===1){emit(Uint8Array.of(0x55,calendarOption));return;}
      if(op===0x24 && bytes.length===3 && bytes[1]===0x49 && international){emit(Uint8Array.of(0x55,calendarOption,0x49));return;}
      if(op===0)emit(Uint8Array.of(0x42,1,...text(initial.sdkRevision?"BOARD_ELSDK":ota?"BOARD_ELINK":"BOARD_ZKWEB")));
      if(op===0x24 && bytes[1]===0x53 && initial.sdkRevision){emit(Uint8Array.of(0x5B,bytes[2],1,initial.sdkRevision,initial.caps??1,(initial.caps??1)>>>8,model,0));return;}
      if(op===0x24&&bytes[1]===0x54&&initial.sdkRevision){
        const b=new Uint8Array(18);b.set([0x5e,bytes[2],initial.sdkRevision,model,1]);b[14]=calendarMode;b[15]=calendarOption;emit(b);return;
      }
      if(op===0x24 && bytes[1]===0x50 && initial.formats){
        const id=bytes.length===5?bytes[3]:photoSlot,seq=bytes.length===5?bytes[4]:bytes[2];
        const record=initial.formats[id]||0,crc=stored[id]||0;
        const row=Uint8Array.of(0x5c,seq,record,id,0,0,calendarOption,calendarMode,crc&255,crc>>8,Number(!!record),0,0,0,0);
        emit(bytes.length===3?row.slice(0,11):row);return;
      }
      if(op===0x24 && bytes[1]===0x55 && (initial.caps&4096)){emit(Uint8Array.of(0x5e,bytes[2],1,180));return;}
      if(op===0x24 && bytes[1]===0x47 && (initial.caps&512)){
        const layout=new Uint8Array(12);layout.set([0x5f,bytes[3],1,bytes[2],stored.length,Math.min(10,stored.length)]);
        stored.forEach((_,i)=>{if(!initial.protected?.includes(i))layout[6+(i>>3)]|=1<<(i&7);});
        emit(layout);return;
      }
      if(op===0x58){
        const off=bytes[3]|bytes[4]<<8,n=bytes[5],slot=bytes[2];
        emit(Uint8Array.of(0x5d,bytes[6],slot,bytes[1],bytes[3],bytes[4],n,...images[slot].slice(off,off+n)));return;
      }
      if(initial.sdkRevision>=39 && [0x42,0x4e,0x56].includes(op))emit(Uint8Array.of(0x51,op,bytes.at(-1),0xa0));
      if(op===1 || op===0x25){if(initial.displaceForRotation && calendarMode===1)photoSlot=5;emit(text("mtu=180"));emit(text("t="+(initial.epoch??Math.floor(Date.now()/1000))));}
      if([5,6,0x20,0x24,0x25,0x26,0x27,0x45,0x50].includes(op))emit(Uint8Array.of(0x51,op,bytes.at(-1),initial.displayFailure && [0x45,0x50].includes(op)?0xA8:0xA0));
      if(op===0x46||op===0x51){const b=new Uint8Array(36+(initial.count||0)),v=new DataView(b.buffer);b[0]=op===0x46?0x53:0x73;b.set(text("EIMG"),2);
        v.setUint16(6,400,true);v.setUint16(8,300,true);b[10]=model===5?3:2;b[11]=model===5?0x30:0x20;v.setUint32(12,30000,true);v.setUint32(16,32768,true);b[20]=stored.length;b[21]=photoSlot;if(initial.count){b[1]=stored.length;b.set(stored.map(v=>Number(!!v)),36);}b[23]=60;b.fill(255,25,32);
        if(rotation){b[22]=rotation[1];b[23]=rotation[2];b.set(rotation.slice(3),25);}emit(b);}
      if(op===0x4B||op===0x52)emit(meta(bytes[1],op===0x52));
      if(op===0x49||op===0x53)labels[bytes[1]]=bytes.slice(2);
      if(op===0x4A||op===0x54){const b=new Uint8Array(66).fill(255);b[0]=op===0x4A?0x52:0x75;b[1]=bytes[1];b.set(labels[bytes[1]]||[],2);emit(b);}
      if(op===0x40||op===0x4C){target=bytes[1];chunks=[];}
      if(op===0x41||op===0x4D)chunks.push(...bytes.slice(1));
      if(op===0x42||op===0x4E)savePixels(target,new Uint8Array(chunks));
      if(op===0x43||op===0x4F)stored[bytes[1]]=null;
      if(op===0x44||op===0x55)rotation=bytes.slice();
    }};
  let rotation=null;
  const device={name:"GCLab_EPD_test",id:"test-device",addEventListener(){},gatt:{connected:false,async connect(){this.connected=true;return {getPrimaryService:async()=>({getCharacteristic:async()=>control})};},disconnect(){this.connected=false;}}};
  let serial=0,clockTime=initial.now?Date.parse(initial.now):Date.now(),interval,respond,rejectFetch,confirm=initial.confirm??true,requestOptions;
  const alerts=[],confirmations=[],idleTimers=new Map(),versionQueries=[];
  const windowListeners={};
  let versionListener;
  const version={properties:{write:true,notify:true},addEventListener(k,f){versionListener=f;},removeEventListener(){versionListener=null;},async startNotifications(){},
    async writeValueWithResponse(bytes){versionQueries.push([...bytes]);const b=new Uint8Array(12),v=new DataView(b.buffer);
      v.setUint32(0,0x5A4B4F54,true);v.setUint32(4,initial.versionModel??model,true);v.setUint32(8,initial.revision??9,true);
      this.value=new DataView(b.buffer);versionListener({target:this});}};
  device.gatt.getPrimaryService=async()=>({getCharacteristic:async id=>{
    if(id==="00000003-0000-1000-8000-00805f9b34fb"){if(initial.versionFailure)throw Error("version unavailable");return version;}
    return id.startsWith("8ec90001")?{properties:{write:true,notify:true}}:{properties:{writeWithoutResponse:true}};
  }});
  class ClockDate extends Date {constructor(...args){super(...(args.length?args:[clockTime]));}static now(){return clockTime;}}
  const sandbox={TextEncoder,TextDecoder,Uint8Array,Uint8ClampedArray,Float32Array,DataView,Blob,DecompressionStream,AbortSignal,console,
    fetch:(url,options)=>(httpRequests.push({url:String(url),options}),fetchCount++,lastFetchURL=String(url),String(url).startsWith('assets/')?Promise.resolve({ok:true,blob:async()=>{const b=fs.readFileSync(path.join(root,url.split("?")[0])),blob=new Blob([b],{type:'image/png'});blob.width=b.readUInt32BE(16);blob.height=b.readUInt32BE(20);return blob;}}):new Promise((resolve,reject)=>{rejectFetch=reject;respond=(value,status=200)=>resolve({ok:status>=200&&status<300,status,json:async()=>value,arrayBuffer:async()=>{if(value instanceof Error)throw value;return value instanceof Uint8Array?Uint8Array.from(value).buffer:new TextEncoder().encode(String(value)).buffer;}});})),
    Date:ClockDate,atob,btoa,location:{origin:"http://localhost",hostname:initial.hostname||"localhost",port:initial.port||""},setTimeout(callback,ms){const timer=setTimeout(callback,ms===65000?1000:ms===60000&&initial.firmwareFailure==='timeout'?5:ms);if(ms===30000 || callback.name==="preview")timer.unref();if(ms===180000)idleTimers.set(timer,callback);return timer;},clearTimeout(timer){idleTimers.delete(timer);clearTimeout(timer);},setInterval(callback){interval=callback;return 1;},clearInterval(){interval=null;},crypto:{randomUUID:()=>"id-"+(++serial),subtle:require("node:crypto").webcrypto.subtle},URL:class extends URL{static createObjectURL(){return "blob:test"}static revokeObjectURL(){}},
    ImageData:class{constructor(data){this.data=data;}},createImageBitmap:async file=>({width:file.width??400,height:file.height??300,close(){}}),
    localStorage:{getItem:k=>local.get(k)||null,setItem:(k,v)=>local.set(k,v)},window:{isSecureContext:true,alert:text=>alerts.push(text),confirm:text=>{confirmations.push(text);return confirm;},addEventListener(k,f){windowListeners[k]=f;},sessionStorage:{getItem:k=>session.get(k)||null,setItem:(k,v)=>session.set(k,v),removeItem:k=>session.delete(k)}},
    navigator:{bluetooth:{requestDevice:async options=>{requestOptions=options;return device;},getDevices:async()=>[device]}},
    document:{currentScript:{src:"http://localhost/school-native.js"},getElementById:get,querySelectorAll:()=>tabs,createElement:tag=>element(tag),documentElement:{dataset:{}},head:{append(script){
      if(/^wallpapers\.js\?/.test(script.src)){
        catalogRequests.push(script.src);
        setImmediate(()=>{if(initial.catalogFailure && catalogRequests.length===1)script.onerror();else{vm.runInContext(fs.readFileSync(path.join(root,'wallpapers.js'),'utf8'),context);script.onload();}});
        return;
      }
      scriptRequests++;assert.match(script.src,/^firmware\.js(?:\?|$)/);
      if(scriptRequests===1 && initial.firmwareFailure==='timeout'){pendingScript=script;return;}
      setImmediate(()=>{if(scriptRequests===1 && initial.firmwareFailure==='error')script.onerror();else{vm.runInContext(fs.readFileSync(path.join(root,'firmware.js'),'utf8'),context);script.onload();}});
    }}},
    OMSdkPreview:initial.sdkRevision?{async calendar(...args){rendered.push({kind:'sdk-calendar',args});}}:undefined,
    OMRender:Object.fromEntries(["calendar","todos","image","template","course","weather","reminderCalendar","stockCalendar"].map(k=>[k,(...args)=>{rendered.push({kind:k,args});if(k==='reminderCalendar')return {today:Math.floor(clockTime/86400000),zone:0,next:0};if(k==='stockCalendar')return initial.stockRender?.(...args);}]))};
  // Mock only course pixels here; real date helpers run, and verify-school.py checks actual rendering.
  const code=["i18n.js","holidays.js","calendar.js","charset.js","protocol.js","ble.js","features.js","archive.js","ota.js","sdk-ota.js","firmware.js","rotation.js","planner.js","course-table.js","school-native.js","reminder-native.js","regional-calendar.js","german-font.js","german-month.js","region-record.js","screen-workbench.js"].filter(f=>!initial.noBuiltin||f!=='firmware.js').map(f=>fs.readFileSync(path.join(root,f),"utf8")).join("\n")+"\nOMSchool.render=async(...args)=>OMRender.course(...args);"+
    `\nOMI18n.setLanguage('${language}');OMClient.prototype.pause=async()=>{};${initial.corruptBuiltin?"OMFirmware.packages[5].sha256='0'.repeat(64);":''}${initial.otaBootRevision?`OMClient.prototype.ota=async function(){this.firmwareRevision=${initial.otaBootRevision};return {status:"boot-verified"};};`:''}${initial.defaultFails?'OMClient.prototype.internationalCalendar=async()=>{throw Error("refresh unconfirmed");};':''}\n`+fs.readFileSync(path.join(root,"app.js"),"utf8")+";({P:OMProtocol,school:OMSchool,archive:OMArchive})";
  const context=vm.createContext(sandbox),api=vm.runInContext(code,context);
  return {get,api,savePixels,photo:slot=>images[slot],httpRequests,catalogRequests,packets,pixels,rendered,downloads,local,session,device,stored,windowListeners,alerts,confirmations,versionQueries,idleTimers,scriptRequests:()=>scriptRequests,finishFirmware(){vm.runInContext(fs.readFileSync(path.join(root,'firmware.js'),'utf8'),context);pendingScript.onload();},expireIdle(){const [timer,callback]=[...idleTimers].at(-1);clearTimeout(timer);idleTimers.delete(timer);callback();},confirmation(value){confirm=value;},requestOptions:()=>requestOptions,lastFetchURL:()=>lastFetchURL,fetchCount:()=>fetchCount,failFetch(error=new TypeError("Failed to fetch")){rejectFetch(error);},respond(value,status=200){assert.ok(respond);respond(value,status);},advance(ms){clockTime+=ms;},async tick(){await interval?.();},async click(id){await get(id).listeners.click();await new Promise(setImmediate);},async input(id,value,event="input"){
    get(id).value=value;await get(id).listeners[event]?.({target:get(id)});await new Promise(setImmediate);},async file(id,file){await get(id).listeners.change({target:{files:[file]}});await new Promise(setImmediate);}};
}

test('seven primary destinations group nine calendar presets without weather navigation',async()=>{
  const html=fs.readFileSync(path.join(root,'index.html'),'utf8'),nav=html.match(/<nav class="primary-nav"[^>]*>(.*?)<\/nav>/s)[1];
  assert.deepEqual([...nav.matchAll(/id="nav-([^"]+)"/g)].map(m=>m[1]),['calendar','photo','reminder','course','stock','gallery','settings']);
  const u=ui(),groups=u.get('calendar-presets').children;
  assert.deepEqual(groups.map(g=>g.children[0].dataset.i18n),['月视图','周视图','日视图']);
  assert.deepEqual(groups.flatMap(g=>g.children[1].children.map(b=>b.dataset.style)),['0','1','4','2','12','5','10','11','14']);
  for(const [nav,content] of [['nav-photo','photo'],['nav-reminder','reminder'],['nav-stock','stock'],['nav-course','week'],['nav-calendar','calendar']]){
    await u.click(nav);assert.equal(u.get('screen-content').value,content);if(content==='calendar')assert.equal(u.get('screen-update').value,'auto');assert.equal(u.get('feature-tabs').hidden,true);
  }
  await u.click('nav-settings');assert.doesNotMatch(html,/id="tab-weather"|id="weather-editor"/);assert.equal(u.get('screen-workbench').hidden,true);
  await u.click('nav-course');await u.input('school-view','day','change');assert.equal(JSON.parse(u.local.get('om6626-workspace-v1')).screenProfile.content,'day');
});

test('stock snapshots can be imported offline and the display requires saved data',async()=>{
  const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
  assert.doesNotMatch(html,/id="stock-(save|desktop-download|local-download)"/);
  const u=ui(5,false,'zh',true);await u.click('connect');await u.click('nav-stock');
  assert.equal(u.get('screen-apply').disabled,true);
  await u.file('stock-import',new Blob([JSON.stringify({format:'elink42-stock-v1',codes:'sh000001',text:liveQuote()})]));
  assert.equal(u.get('screen-apply').disabled,false);assert.equal(u.fetchCount(),0);
});
function liveQuote(){const f=Array(33).fill('');Object.assign(f,{1:'Index',2:'000001',3:'3200',30:'20261113113000',32:'0.5'});return 'v_sh000001="'+f.join('~')+'";';}
test('importing local quotes revalidates the original data and only changes the stock snapshot',async()=>{
  const u=ui(5,false,'zh',true,{now:'2026-11-13T10:00:00+08:00'});await u.click('connect');await u.click('nav-stock');
  const before=u.packets.length;
  const record={format:'elink42-stock-v1',codes:'sh000001',text:liveQuote()};
  const importData=data=>u.file('stock-import',new Blob([JSON.stringify(data)]));
  await importData(record);
  const snapshot=JSON.parse(u.local.get('om6626-workspace-v1'));
  assert.equal(snapshot.stocks.quotes[0].time,'2026-11-13 11:30:00');
  assert.equal(u.rendered.at(-1).kind,'stockCalendar');
  await importData({...record,codes:'sz000001'});
  assert.match(u.get('result').textContent,/股票行情字段无效/);
  assert.deepEqual(JSON.parse(u.local.get('om6626-workspace-v1')),snapshot);
  assert.equal(u.packets.length,before);assert.equal(u.fetchCount(),0);
});
for(const model of [2,5])for(const revision of [33,34])test(`UI model ${model} v${revision}: withdrawn migration cannot fetch or write`,async()=>{
  const u=ui(model,true,'zh',true,{revision});await u.click('connect');
  assert.equal(u.get('ota-migration').disabled,revision!==33);const before=u.packets.length;
  assert.equal(u.fetchCount(),0);assert.equal(u.packets.length,before);
  const bytes=fs.readFileSync(path.join(root,'firmware/elink42-v33-sdk19-migration.zip'));
  await u.get('ota-file').listeners.change({target:{files:[{name:'old-migration.zip',size:bytes.length,arrayBuffer:async()=>bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength)}]}});
  assert.match(u.get('result').textContent,/迁移已停用/);assert.equal(u.get('ota-start').disabled,true);assert.equal(u.packets.length,before);
});
for(const model of [2,5])test(`UI model ${model}: SDK19 retains its own OTA panel and rejects the legacy migration loader`,async()=>{
  const u=ui(model,false,'zh',true,{sdkRevision:19});await u.click('connect');
  assert.equal(u.get('legacy-ota-content').hidden,true);assert.equal(u.get('sdk-ota-panel').hidden,false);
  assert.equal(u.get('ota-migration').disabled,true);const before=u.packets.length;
  await u.click('ota-migration');assert.match(u.get('result').textContent,/迁移已停用/);
  assert.equal(u.fetchCount(),0);assert.equal(u.packets.length,before);
});
for(const model of [2,5])for(const revision of [33,35])test(`UI model ${model} v${revision}: latest migration is explicit and keeps the high risk warning`,async()=>{
 const u=ui(model,true,'zh',true,{revision,confirm:false});await u.click('connect');assert.equal(u.get('ota-migration').disabled,false);
 const before=u.packets.length,pending=u.click('ota-migration');assert.equal(u.lastFetchURL(),'firmware/elink42-v33-sdk21-migration.zip');
 u.respond(fs.readFileSync(path.join(root,'firmware/elink42-v33-sdk21-migration.zip')));await pending;
 assert.match(u.get('ota-package').textContent,/33 → 35 → SDK 21/);assert.match(u.get('ota-capability').textContent,/高风险/);
 assert.equal(u.get('ota-start').disabled,true);u.get('ota-consent').checked=true;await u.get('ota-consent').listeners.change();assert.equal(u.get('ota-start').disabled,false);
 await u.click('ota-start');assert.match(u.confirmations.at(-1),/高风险.*SDK21/);assert.match(u.confirmations.at(-1),/有线恢复/);assert.equal(u.packets.length,before);
});

for(const model of [2,5])test("v34 reconnect verifies the retained FE59 receiver for panel "+model,async()=>{
  const u=ui(model,true,'zh',true,{revision:34,voltage:3000});
  const service=u.device.gatt.getPrimaryService;
  let probes=0;
  u.device.gatt.getPrimaryService=async id=>{
    if(id==='000001bf-5f00-0000-0000-4f4d2d4f5441')probes++;
    return service(id);
  };
  await u.click('connect');
  assert.equal(probes,0);
  assert.match(u.get('ota-service').textContent,new RegExp((model===2?'SSD1619':'JD79668')+' · v34 · V 系列 FE59 接收器已确认'));
  assert.equal(u.get('ota-migration').disabled,true);
  assert.equal(u.get('sdk-ota-bundled').disabled,true);
  await u.click('ota-inspect');
  assert.equal(probes,0);
  assert.ok(u.device.gatt.connected);
});

for(const model of [2,5])test(`UI ${model}: v32 reads real MAC and two-decimal voltage without initializing the panel`,async()=>{
 const u=ui(model,true,'zh',true,{revision:32});await u.click('connect');
 assert.equal(u.get('device-mac').textContent,'D1:A2:B3:C4:97:2B');assert.equal(u.get('device-voltage').textContent,'2.90 V');
 assert.equal(u.get('device-summary').hidden,false);assert.match(u.get('device-summary').textContent,/OM6626B.*v32.*2.90 V/);assert.equal(u.get('device-details').open,true);
 for(const tab of ['nav-stock','nav-course','nav-settings']){await u.click(tab);assert.equal(u.get('device-summary').hidden,false);assert.match(u.get('device-summary').textContent,/2.90 V/);}
 assert.equal(u.get('device-home').disabled,false);assert.ok(!u.packets.some(p=>[1,0x20,0x25,0x27].includes(p[0])));
 const before=u.packets.length;await u.click('device-info-refresh');
 assert.deepEqual(u.packets.slice(before).map(p=>[...p.slice(0,2)]),[[0x24,0x44]]);
 await u.click('disconnect');assert.equal(u.get('device-mac').textContent,'—');assert.equal(u.get('device-voltage').textContent,'—');
 assert.equal(u.get('device-summary').hidden,true);assert.equal(u.get('device-summary').textContent,'');
});
for (const [model,panel] of [[2,"SSD1619"],[5,"JD79668"]]) test("SDK43 OM6626 keeps its own controller, panel and upgrade route "+model,async()=>{
  const u=ui(model,false,"zh",true,{sdkRevision:43,caps:9,voltage:2920});
  await u.click("connect");
  assert.equal(u.get("controller-model").textContent,"OM6626B");
  assert.equal(u.get("device-summary").textContent,"OM6626B · "+panel+" · SDK 43 · 2.92 V");
  assert.equal(u.get("board-update-note").hidden,true);
  assert.equal(u.get("sdk-ota-panel").hidden,false);
  assert.equal(u.get("sdk-ota-inspect").disabled,false);
});

for(const lang of ["zh","en"]) test("SDK43 XL3N identifies the board independently of its name and disables OM OTA "+lang,async()=>{
  const settings={sdkRevision:43,voltage:2920,pins:[14,13,12,31,28,1,255,2,255,255,15]};
  const u=ui(2,false,lang,true,settings);
  await u.click("connect");
  assert.equal(u.get("controller-model").textContent,"Telink B85 (XL3N)");
  assert.match(u.get("device-summary").textContent,/Telink B85 \(XL3N\) · UC8276 (兼容|compatible) · SDK 43 · 2\.92 V/);
  assert.match(u.get("screen-model").textContent,/UC8276/);
  assert.doesNotMatch(u.get("log").textContent,/SSD1619/);
  assert.equal(u.get("board-update-note").hidden,false);
  assert.match(u.get("board-update-note").textContent,/BDT/);
  for (const id of ["sdk-ota-panel","legacy-ota-content"]) assert.equal(u.get(id).hidden,true);
  for (const id of ["sdk-ota-file","sdk-ota-inspect","sdk-ota-bundled","sdk-ota-start"]) assert.equal(u.get(id).disabled,true);
  await u.click("sdk-ota-bundled");
  assert.equal(u.fetchCount(),0);
  assert.ok(!u.packets.some(p=>p[0]>=0x60 && p[0]<=0x65));
  await u.click("disconnect");
  assert.equal(u.get("device-summary").textContent,"");
  assert.doesNotMatch(u.get("controller-model").textContent,/B85/);
  settings.pins=null;settings.caps=9;
  await u.click("connect");
  assert.match(u.get("device-summary").textContent,/OM6626B · SSD1619/);
  assert.equal(u.get("board-update-note").hidden,true);
  assert.equal(u.get("sdk-ota-inspect").disabled,false);
});

test("Unknown SDK43 wiring never inherits a controller from its name or panel code",async()=>{
  const u=ui(2,false,"zh",true,{sdkRevision:43,caps:9,pins:[14,13,12,31,28,1,255,2,255,255,16]});
  u.device.name="ELINK42-H5FFFF";
  await u.click("connect");
  assert.match(u.get("device-summary").textContent,/主控待确认 · 黑白红/);
  assert.equal(u.get("sdk-ota-panel").hidden,true);
  assert.equal(u.get("sdk-ota-bundled").disabled,true);
});

test('SDK 15 keeps its actual version and battery visible across stock and settings pages',async()=>{
 const u=ui(5,false,'zh',true,{sdkRevision:15,voltage:2930});await u.click('connect');
 assert.equal(u.get('device-summary').hidden,false);assert.match(u.get('device-summary').textContent,/OM6626B.*JD79668.*SDK 15.*2.93 V/);
 for(const tab of ['nav-stock','nav-settings','nav-calendar']){await u.click(tab);assert.equal(u.get('device-summary').hidden,false);assert.match(u.get('device-summary').textContent,/SDK 15.*2.93 V/);}
 assert.ok(!u.packets.some(p=>[1,0x25,0x27,0x40].includes(p[0])));
});

for(const [voltage,low] of [[2699,true],[2700,true],[2799,true],[2800,false],[2900,false]])test(`UI voltage ${voltage}: warning preserves connection`,async()=>{
 const u=ui(5,true,'zh',true,{revision:32,voltage});await u.click('connect');
 assert.equal(u.get('device-voltage').textContent,(Math.floor(voltage/10)/100).toFixed(2)+' V');
 assert.equal(u.get('device-voltage').classList.contains('low-voltage'),low);assert.equal(u.device.gatt.connected,true);
 assert.equal(u.get('device-summary').classList.contains('low-voltage'),low);
 assert.match(u.get('device-info-hint').textContent,voltage<2700?/停止新刷新/:voltage<2800?/仍可刷屏/:/最近一次采样/);
});
test('UI ADC fault retains the real MAC and shows unknown voltage without disconnecting',async()=>{
 const u=ui(5,true,'zh',true,{revision:32,adcError:4,voltage:0});await u.click('connect');
 assert.equal(u.get('device-mac').textContent,'D1:A2:B3:C4:97:2B');assert.equal(u.get('device-voltage').textContent,'—');assert.equal(u.device.gatt.connected,true);
 assert.match(u.get('device-summary').textContent,/电压尚未读出/);assert.doesNotMatch(u.get('device-summary').textContent,/0.00 V/);
});
test('UI voltage truncates integer millivolts at half-hundredths',async()=>{
 const u=ui(5,true,'zh',true,{revision:32,voltage:3005});await u.click('connect');
 assert.equal(u.get('device-voltage').textContent,'3.00 V');
});
test('course preview and editor handoff receive the actual connected name and measured voltage',async()=>{
 const u=ui(5,true,'zh',true,{revision:32,voltage:3005});await u.click('connect');await u.click('tab-course');
 const options=u.rendered.filter(row=>row.kind==='course').at(-1).args[1];
 assert.equal(options.deviceName,u.get('device-name').textContent);assert.equal(options.millivolts,3005);
 const cached=JSON.parse(u.session.get('elink42-course-device-v1'));
 assert.equal(cached.deviceName,options.deviceName);assert.equal(cached.millivolts,3005);
 await u.click('disconnect');assert.equal(u.session.has('elink42-course-device-v1'),false);
});
test('UI older firmware never receives the new query or home command',async()=>{
 const u=ui(5,true,'zh',true,{revision:30,confirm:false});await u.click('connect');
 assert.equal(u.get('device-home').disabled,true);assert.equal(u.get('device-info-refresh').disabled,true);
 assert.match(u.get('device-info-hint').textContent,/v32/);assert.ok(!u.packets.some(p=>p[0]===0x27 || p[0]===0x24 && p[1]===0x44));
});
for(const model of [2,5])test(`UI ${model}: return home pauses the calendar and renders once without deleting saved pictures`,async()=>{
 const u=ui(model,true,'zh',true,{revision:32,mode:1,flags:3,slot:2});await u.click('connect');
 u.stored[2]=123;const before=u.packets.length;await u.click('device-home');const sent=u.packets.slice(before);
 assert.equal(sent.filter(p=>p[0]===0x27).length,1);assert.equal(sent.filter(p=>p[0]===0x25).length,1);
 assert.ok(sent.findIndex(p=>p[0]===0x20 && p[6]===0)<sent.findIndex(p=>p[0]===0x25));
 assert.ok(!sent.some(p=>[2,5,0x43,0x4f,0x99,0x91].includes(p[0])));assert.equal(u.stored[2],123);assert.equal(u.device.gatt.connected,true);
 assert.match(u.get('result').textContent,/已回到设备初始页/);
});
for(const language of ['en','zh-Hant'])test(`UI device-management labels translate to ${language}`,async()=>{
 const u=ui(5,true,language,true,{revision:32});await u.click('connect');
 assert.match(u.get('device-info-hint').textContent,language==='en'?/Voltage is the last measurement/:/電壓為最近一次採樣/);
});

for(const model of [2,5])test(`UI ${model}: old firmware prompts and loads the signed v32 bundle without starting OTA`,async()=>{
  const u=ui(model,true,"zh",true,{revision:11});await u.click("connect");
  assert.deepEqual(u.versionQueries,[[0]]);assert.equal(u.confirmations.length,1);
  assert.match(u.confirmations[0],/v11.*v33.*清空图库/);assert.match(u.get("firmware-state").textContent,/v11/);
  assert.equal(u.get("tab-ota").getAttribute("aria-selected"),"true");
  assert.match(u.get("ota-package").textContent,new RegExp(model===5?"JD79668 四色":"SSD1619 三色"));
  assert.match(u.get("ota-package").textContent,/版本 31.*30/);assert.match(u.get("ota-kind").textContent,/校验通过/);
  assert.equal(u.get("ota-consent").checked,false);assert.equal(u.get("ota-start").disabled,true);
  assert.ok(!u.packets.some(p=>[5,6,0x20].includes(p[0])));
});
for(const model of [2,5])test(`UI ${model}: v5 enables upgrade after loading the built-in bundle and consenting`,async()=>{
 const u=ui(model,true,'zh',true,{revision:5});await u.click('connect');
 assert.match(u.get('firmware-state').textContent,/v5.*v33/);
 assert.match(u.get('ota-package').textContent,/版本 31.*30/);
 assert.equal(u.get('ota-start').disabled,true);
 u.get('ota-consent').checked=true;await u.get('ota-consent').listeners.change();
 assert.equal(u.get('ota-start').disabled,false);assert.equal(u.idleTimers.size,0);
 assert.ok(!u.packets.some(p=>[1,5,6,0x20].includes(p[0])));
});
test("declining update leaves the page and package unchanged; the bundled button remains available",async()=>{
  const u=ui(5,true,"en",true,{revision:1,confirm:false});await u.click("connect");
  assert.match(u.confirmations[0],/Current firmware v1; bundled update v33/);
  assert.equal(u.get("tab-calendar").getAttribute("aria-selected"),"true");assert.equal(u.get("ota-bundled").disabled,false);
  await u.click("ota-bundled");assert.match(u.get("ota-package").textContent,/revision 31.*32/);
});

test("the built-in bundle needs one start confirmation and finishes on v32",async()=>{
 const u=ui(5,true,'zh',true,{revision:14,confirm:false,otaBootRevision:32});await u.click('connect');await u.click('ota-bundled');
 u.get('ota-consent').checked=true;await u.get('ota-consent').listeners.change();assert.equal(u.get('ota-start').disabled,false);
 const before=u.confirmations.length;u.confirmation(true);await u.click('ota-start');
 assert.equal(u.confirmations.length,before+1);assert.match(u.confirmations.at(-1),/最多两次刷写.*v31.*v32.*确认开始/s);
 assert.match(u.get('firmware-state').textContent,/v32/);assert.match(u.get('ota-service').textContent,/升级完成/);assert.equal(u.get('ota-start').disabled,true);
});
for(const model of [2,5])test(`v33 model ${model} still starts its calendar after an offline SDK theme selection`,async()=>{
  const u=ui(model,true,"zh",true,{revision:33});
  u.get("sdk-month-style").value="5";
  await u.click("connect");
  assert.equal(u.get("sdk-month-style-field").hidden,true);
  assert.equal(u.get("sdk-month-style").value,"0");
  await u.click("native-calendar");
  const settings=u.packets.filter(p=>p[0]===0x24 && p[1]===0x4A && p.length===5);
  assert.deepEqual(settings.map(p=>p[3]),[2]);
  assert.ok(u.packets.some(p=>p[0]===0x20 && p[6]===1));
  assert.equal(u.confirmations.length,0);
});
for(const revision of [33,34])test(`firmware v${revision} is not prompted or offered a bundled downgrade`,async()=>{
  const u=ui(5,true,"zh",true,{revision});await u.click("connect");
  assert.equal(u.confirmations.length,0);assert.equal(u.get("ota-bundled").disabled,true);
  if(revision===33)assert.match(u.get('ota-capability').textContent,/高风险.*SDK21/);
  await u.click("ota-bundled");assert.match(u.get("result").textContent,/没有更高版本的内置升级包/);
});
for(const model of [2,5])for(const revision of [30,32])test(`UI model ${model} v${revision}: built-in v33 matches the connected panel and requires consent`,async()=>{
 const u=ui(model,true,'zh',true,{revision,otaBootRevision:33,confirm:false});await u.click('connect');
 assert.equal(u.get('ota-bundled').disabled,false);assert.match(u.get('ota-bundled').textContent,/v33/);
 await u.click('ota-bundled');assert.match(u.get('ota-package').textContent,model===2?/SSD1619.*版本 33/:/JD79668.*版本 33/);
 assert.equal(u.get('ota-consent').checked,false);assert.equal(u.get('ota-start').disabled,true);
 u.get('ota-consent').checked=true;await u.get('ota-consent').listeners.change();assert.equal(u.get('ota-start').disabled,false);
 u.confirmation(true);await u.click('ota-start');assert.match(u.get('firmware-state').textContent,/v33/);assert.equal(u.get('ota-bundled').disabled,true);
});
test('UI old v31 uses its pinned v32 first, then offers v33 without automatic third writes',async()=>{
 const u=ui(5,true,'zh',true,{revision:31,otaBootRevision:32,confirm:false});await u.click('connect');
 await u.click('ota-bundled');assert.match(u.get('ota-bundled').textContent,/v32/);assert.match(u.get('ota-package').textContent,/版本 31 → 32/);
 u.get('ota-consent').checked=true;await u.get('ota-consent').listeners.change();u.confirmation(true);await u.click('ota-start');
 assert.match(u.get('ota-capability').textContent,/已升级到 v32.*v33/);assert.equal(u.get('ota-bundled').disabled,false);
 await u.click('ota-bundled');assert.match(u.get('ota-package').textContent,/版本 33/);assert.equal(u.get('ota-consent').checked,false);assert.equal(u.get('ota-start').disabled,true);
});
test('UI rejects a mismatched embedded archive checksum before any device write',async()=>{
 const u=ui(5,true,'zh',true,{revision:32,confirm:false,corruptBuiltin:true});await u.click('connect');
 const before=u.packets.length;await u.click('ota-bundled');
 assert.match(u.get('result').textContent,/不匹配/);assert.equal(u.get('ota-start').disabled,true);assert.equal(u.get('ota-consent').checked,false);assert.equal(u.packets.length,before);
});
test("v14 reports the bundled baseline and transition route without claiming latest firmware",async()=>{
 const u=ui(5,true,"zh",true,{revision:14});await u.click("connect");
 assert.match(u.get("firmware-state").textContent,/v14.*内置 v33/);
 assert.doesNotMatch(u.get("firmware-state").textContent,/最新/);
 assert.match(u.get("ota-capability").textContent,/最多两次刷写/);
});
test("v14 cannot start a real signed v16 package even after consenting",{skip:!repairFixture},async()=>{
 const m=JSON.parse(fs.readFileSync(path.join(repairFixture,'independent-ota-manifest.json'),'utf8'));
 const row=m.variants['fourcolor-jd79668'],bytes=fs.readFileSync(path.join(repairFixture,row.binary.replace(/\.bin$/,'.zip')));
 const u=ui(5,true,'zh',true,{revision:14});await u.click('connect');
 await u.file('ota-file',{name:'v16.zip',size:bytes.length,arrayBuffer:async()=>bytes});
 u.get('ota-consent').checked=true;await u.get('ota-consent').listeners.change();
 assert.equal(u.get('ota-start').disabled,true);assert.match(u.get('ota-capability').textContent,/v15.*v16/);
 assert.deepEqual(u.versionQueries,[[0]]);
});
for(const initial of [{versionFailure:true},{versionModel:2}])test(`unverified firmware cannot trigger a bundled upgrade: ${JSON.stringify(initial)}`,async()=>{
  const u=ui(5,true,"zh",true,initial);await u.click("connect");
  assert.equal(u.confirmations.length,0);assert.equal(u.get("ota-start").disabled,true);
  assert.match(u.get("result").textContent,/无法核对固件版本/);
});
test("idle timeout disconnects first, reports the reason and displays one popup; user input resets the timer",async()=>{
  const u=ui();await u.click("connect");let timer=[...u.idleTimers.keys()][0];
  for(const event of ["pointerdown","keydown","input","wheel"]){u.windowListeners[event]();const next=[...u.idleTimers.keys()][0];assert.notEqual(next,timer);timer=next;}
  u.expireIdle();assert.equal(u.device.gatt.connected,false);assert.equal(u.get("connection-state").textContent,"未连接");
  assert.equal(u.alerts.length,1);assert.match(u.alerts[0],/空闲 3 分钟.*重新连接/);
  assert.match(u.get("result").textContent,/空闲 3 分钟/);assert.equal(u.idleTimers.size,0);
});
test("manual disconnect does not display an idle popup",async()=>{
  const u=ui();await u.click("connect");await u.click("disconnect");assert.equal(u.alerts.length,0);assert.equal(u.idleTimers.size,0);
});

test("OTA tab cancels idle timers, rejects an already queued timeout and restarts a full interval on exit",async()=>{
  const u=ui();await u.click("connect");const stale=[...u.idleTimers.values()][0];assert.ok(stale);
  await u.click("tab-ota");assert.equal(u.idleTimers.size,0);
  for(const event of ["pointerdown","keydown","input","wheel"])u.windowListeners[event]();
  stale();assert.equal(u.device.gatt.connected,true);assert.equal(u.idleTimers.size,0);assert.equal(u.alerts.length,0);
  await u.click("tab-settings");assert.equal(u.idleTimers.size,1);
  u.expireIdle();assert.equal(u.device.gatt.connected,false);assert.equal(u.alerts.length,1);
});

test("connecting from OTA keeps that tab active and does not arm idle disconnect",async()=>{
  const u=ui();await u.click("tab-ota");await u.click("connect");
  assert.equal(u.get("tab-ota").getAttribute("aria-selected"),"true");assert.equal(u.idleTimers.size,0);
  await u.click("tab-calendar");assert.equal(u.idleTimers.size,1);
});
test("independent OTA UI verifies project ZIP, requires data-loss consent and cancels before commands",{skip:!firmwareMetadata},async()=>{
  const u=ui(5,true,'zh',true,{revision:firmwareMetadata.revision>=32?32:11,confirm:false});await u.click("tab-ota");assert.equal(u.get("ota-start").disabled,true);assert.equal(u.get("preview-panel").hidden,true);
  const bytes=firmwareZip();
  await u.file("ota-file",{name:"independent.zip",size:bytes.length,arrayBuffer:async()=>bytes});
  assert.match(u.get("ota-package").textContent,/JD79668 四色/);assert.match(u.get("ota-kind").textContent,/不恢复原版激活流程/);
  await u.click("connect");assert.ok(u.requestOptions().optionalServices.includes("0000fe59-0000-1000-8000-00805f9b34fb"));
  const before=u.packets.length;await u.click("ota-inspect");assert.match(u.get("ota-service").textContent,/未进入升级/);assert.equal(u.packets.length,before);
  u.get("ota-consent").checked=true;await u.get("ota-consent").listeners.change();assert.equal(u.get("ota-start").disabled,false);
  u.confirmation(false);await u.click("ota-start");assert.equal(u.packets.length,before);
  await u.file("ota-file",{name:"wrong.hex",size:10});assert.equal(u.get("ota-start").disabled,true);
  assert.equal(u.get("ota-consent").checked,false);
});
for(const model of [2,5])test(`manual signed OTA for model ${model} can start from v32 and cancels before device writes`,{skip:!firmwareMetadata||firmwareMetadata.revision<33},async()=>{
 const u=ui(model,true,'zh',true,{revision:32,confirm:false}),bytes=firmwareZip(model);
 await u.click('connect');await u.click('tab-ota');
 await u.file('ota-file',{name:`model${model}.zip`,size:bytes.length,arrayBuffer:async()=>bytes});
 u.get('ota-consent').checked=true;await u.get('ota-consent').listeners.change();assert.equal(u.get('ota-start').disabled,false);
 const before=u.packets.length;await u.click('ota-start');assert.equal(u.packets.length,before);
});
test("v18 keeps display actions disabled while selecting its original v19",async()=>{
 const u=ui(5,true,'zh',true,{revision:18});await u.click('connect');
 for(const id of ['native-calendar','set-time','photo-calendar-start','publish','store-frame','scheduler-start'])assert.equal(u.get(id).disabled,true);
 assert.match(u.get('ota-package').textContent,/版本 19/);assert.equal(u.get('ota-start').disabled,true);
 assert.match(u.get('ota-capability').textContent,/v18 → v19/);assert.equal(u.idleTimers.size,0);
});
test("v15 loads v16 before offering the v32 bundle",async()=>{
 const u=ui(5,true,'zh',true,{revision:15});await u.click('connect');
 assert.equal(u.get('ota-start').disabled,true);assert.match(u.get('ota-package').textContent,/版本 16/);
 assert.match(u.get('ota-capability').textContent,/v15 → v16/);
});
test("verified OTA leaves the device idle and never enables a calendar",{skip:!firmwareMetadata||firmwareMetadata.revision<9},async()=>{
 const u=ui(5,true,"zh",true,{country:3,flags:2,mode:1,slot:1,otaBootRevision:9});
 await u.click('connect');assert.equal(u.get('calendar-layout').value,'3');
 const bytes=firmwareZip();await u.file('ota-file',{name:'v9.zip',size:bytes.length,arrayBuffer:async()=>bytes});
 const before=u.packets.length;u.get('ota-consent').checked=true;await u.click('ota-start');
 assert.equal(u.packets.length,before);
 assert.match(u.get('ota-service').textContent,/日历需手动启用/);
});
test("verified OTA does not call the former default-calendar path",{skip:!firmwareMetadata||firmwareMetadata.revision<9},async()=>{
 const u=ui(5,true,'zh',true,{otaBootRevision:9,defaultFails:true});await u.click('connect');
 const bytes=firmwareZip();await u.file('ota-file',{name:'v9.zip',size:bytes.length,arrayBuffer:async()=>bytes});
 u.get('ota-consent').checked=true;await u.click('ota-start');
 assert.match(u.get('ota-service').textContent,/升级完成.*日历需手动启用/);
 assert.doesNotMatch(u.get('result').textContent,/refresh unconfirmed/);
});

test("verified signed v15 stays on OTA and never initializes or enables a calendar",{skip:!transitionFixture},async()=>{
 const m=JSON.parse(fs.readFileSync(path.join(transitionFixture,'independent-ota-manifest.json'),'utf8'));
 assert.equal(m.revision,15);const row=m.variants['fourcolor-jd79668'];
 const bytes=fs.readFileSync(path.join(transitionFixture,row.binary.replace(/\.bin$/,'.zip')));
 const u=ui(5,true,'zh',true,{revision:14,otaBootRevision:15});await u.click('connect');await u.click('tab-ota');
 await u.file('ota-file',{name:'v15.zip',size:bytes.length,arrayBuffer:async()=>bytes});
 const before=u.packets.length;u.get('ota-consent').checked=true;await u.click('ota-start');
 assert.match(u.get('ota-service').textContent,/v15.*v16/);assert.equal(u.get('tab-ota').getAttribute('aria-selected'),'true');
 assert.equal(u.packets.length,before);assert.equal(u.get('ota-consent').checked,false);assert.equal(u.get('ota-start').disabled,true);
 assert.match(u.get('firmware-state').textContent,/v15/);
});
test("legacy device OTA UI explains wired bootstrap and keeps start disabled",async()=>{
  const u=ui();await u.click("connect");await u.click("tab-ota");
  assert.match(u.get("ota-capability").textContent,/先有线刷入/);assert.equal(u.get("ota-inspect").disabled,true);assert.equal(u.get("ota-start").disabled,true);
});
test("English default and Chinese switching update live status without touching content",async()=>{
  const u=ui(5,false,"en");assert.equal(u.get("connection-state").textContent,"Disconnected");
  assert.match(u.get("compatibility").textContent,/Bluetooth is supported/);
  u.get("reminder-text").value="不要翻译我的内容";await u.input("ui-language","zh","change");
  assert.equal(u.get("connection-state").textContent,"未连接");assert.match(u.get("compatibility").textContent,/浏览器支持蓝牙/);
  assert.equal(u.get("reminder-text").value,"不要翻译我的内容");assert.equal(u.local.get("elink42-ui-language"),"zh");
});

test("Traditional Chinese changes only the interface and keeps v14 calendar bytes in Chinese",async()=>{
  const u=ui(5,false,"en",true,{country:3,flags:2});await u.click("connect");
  u.get("reminder-text").value="用户自己的简体标题";
  await u.input("ui-language","zh-Hant","change");
  assert.equal(u.get("connection-state").textContent,"已連接");assert.match(u.get("compatibility").textContent,/瀏覽器支持藍牙/);
  assert.equal(u.local.get("elink42-ui-language"),"zh-Hant");assert.equal(u.get("reminder-text").value,"用户自己的简体标题");
  assert.equal(u.get("calendar-language").value,"zh");assert.equal(u.get("calendar-layout").value,"3");
  const before=u.packets.length;await u.click("native-calendar");
  assert.ok(u.packets.slice(before).some(p=>p[0]===0x24&&p.length===5&&p[2]===3&&p[3]===2));
  await u.input("ui-language","en","change");assert.equal(u.get("connection-state").textContent,"Connected");
});
test("legacy calendar capability rejection sends no configuration or time mutations",async()=>{
  const u=ui(5,false,"en",false);await u.click("connect");const before=u.packets.length;await u.click("native-calendar");
  assert.match(u.get("result").textContent,/revision 6/);assert.deepEqual(u.packets.slice(before).map(p=>p[0]),[0x24]);
});
test("photo calendar shares country and language and uses the selected persistent gallery slot",async()=>{
  const u=ui(5,false,"en");await u.click("connect");await u.click("tab-image");await u.file("image-file",{type:"image/png",size:100,name:"photo.png"});
  await u.input("image-target","calendar","change");await u.click("store-frame");await u.click("photo-gallery-read");
  await u.input("photo-country","3","change");await u.input("photo-language","zh","change");
  assert.equal(u.get("calendar-layout").value,"3");assert.equal(u.get("calendar-language").value,"zh");
  const before=u.packets.length;await u.click("photo-calendar-start");const packets=u.packets.slice(before);
  assert.ok(packets.some(p=>p[0]===0x24 && p[1]===0x4A && p[2]===3 && p[3]===3));assert.ok(!packets.some(p=>p[0]===0x23));
  assert.ok(packets.some(p=>p[0]===0x56 && p[1]===0 && p[2]===0));assert.equal(packets.filter(p=>p[0]===0x20).at(-1)[6],1);
  assert.ok(!packets.some(p=>[0x40,0x41,0x42].includes(p[0]))); // Reuses gallery data without uploading again.
});
for(const model of [2,5])test(`UI ${model}: native calendar has no static image frame; clock capability is honest`,async()=>{
  const u=ui(model);assert.equal(u.get("preview-panel").hidden,false);assert.equal(u.get("publish").disabled,true);assert.equal(u.packets.length,0);
  await u.click("connect");assert.equal(u.get("preview-model").value,String(model));assert.equal(u.get("native-calendar").disabled,false);
  assert.equal(u.get("native-clock").disabled,model===5);assert.equal(u.get("led-off").disabled,model!==5);
  await u.click("native-calendar");assert.deepEqual(u.packets.map(p=>p[0]),[0,0x24,0x24,0x24,0x24,0x20,0x24,1,0x24,0x24,0x24,0x20,0x24,0]);assert.equal(u.packets.filter(p=>p[0]===0x20).at(-1)[6],1);
  assert.ok(u.rendered.every(r=>r.kind==="calendar"));assert.ok(!u.packets.some(p=>p[0]===3||p[0]===4));
  if(model===5){u.get("clock-full").checked=true;await u.get("clock-full").listeners.change();assert.equal(u.get("native-clock").disabled,false);}
  await u.click("native-clock");assert.equal(u.packets.filter(p=>p[0]===0x20).at(-1)[6],2);
});
for(const model of [2,5])test(`UI ${model}: live single reminder, image and immutable frame transport`,async()=>{
  const u=ui(model);await u.click("connect");await u.click("tab-todo");
  await u.input("reminder-text","会议");
  assert.equal(JSON.parse(u.local.get("om6626-workspace-v1")).screenProfile.reminderText,"会议");assert.equal(u.rendered.at(-1).kind,"reminderCalendar");
  assert.equal(u.get("screen-apply").disabled,true);assert.match(u.get("screen-update-note").textContent,/SDK 38/);
  await u.input("screen-update","snapshot","change");
  assert.equal(u.get("screen-apply").disabled,false);assert.equal(u.get("publish").disabled,true);
  const operation=u.click("screen-apply");
  for(let n=0;n<100&&!u.packets.some(p=>p[0]===3);n++)await Promise.resolve();
  assert.ok(u.packets.some(p=>p[0]===3));u.pixels.set([255,210,0,255]);await u.input("rotate","");await operation;
  const start=u.packets.findIndex(p=>p[0]===3&&p[1]===(model===5?0x10:0x24));assert.ok(start>0);
  assert.equal(u.packets.slice(start+1).find(p=>p[0]===4)[1],model===5?0xD5:0xFF);
  await u.click("tab-image");assert.equal(u.get("publish").disabled,true);
  await u.file("image-file",{type:"image/png",size:123,name:"check.png"});assert.equal(u.rendered.at(-1).kind,"image");assert.equal(u.get("publish").disabled,false);
  await u.click("store-frame");assert.ok(u.packets.some(p=>p[0]===(model===5?0x40:0x40)));assert.ok(u.stored[0]);
});
test("multiple reminder fields persist on input and pass all rows to the preview",async()=>{
  const u=ui(5,false,"zh");await u.click("tab-todo");
  await u.input("reminder-text","机场接人");await u.input("reminder-due","2026-12-21T09:30");
  await u.click("reminder-add");
  const [textLabel,dueLabel]=u.get("reminder-more").children[0].children;
  const text=textLabel.children[1],due=dueLabel.children[1];
  text.value="医院复检";await text.listeners.input();
  due.value="2026-12-22T00:04:50";await due.listeners.input();
  const p=JSON.parse(u.local.get("om6626-workspace-v1")).screenProfile;
  assert.equal(p.reminderText,"机场接人");assert.equal(p.reminderDue,"2026-12-21T09:30");
  assert.deepEqual(p.additionalReminders,[{text:"医院复检",due:"2026-12-22T00:04:50"}]);
  assert.deepEqual(JSON.parse(JSON.stringify(u.rendered.at(-1).args[1].reminders)),[{text:p.reminderText,due:p.reminderDue},...p.additionalReminders]);
  await u.click("reminder-remove");
  assert.equal(u.get("reminder-text").value,"医院复检");
  assert.equal(u.get("reminder-due").value,"2026-12-22T00:04:50");
  assert.equal(u.get("reminder-more").children.length,0);
});
test("the template editor and NFC are removed while imported template jobs still run",async()=>{
  const html=fs.readFileSync(path.join(root,"index.html"),"utf8");
  assert.doesNotMatch(html,/id="(?:tab-template|template-editor|job-template|nfc-[^"]+)"/);
  const u=ui();await u.click("connect");await u.click("workspace-export");
  assert.equal(u.downloads.at(-1).name,"elink42-screen-plan.json");
  const data=JSON.parse(u.local.get("om6626-workspace-v1"));
  data.templates.push({id:"old-template",name:"晨间便笺",width:400,height:300,elements:[
    {type:"text",x:20,y:15,width:360,height:32,color:"black",fontSize:16,text:"{{title}}"}]});
  data.jobs.push({id:"old-job",kind:"template",templateId:"old-template",title:"早上好",text:"今日计划",device:u.device.id,
    at:new Date(Date.now()+120000).toISOString(),repeat:"once",enabled:true});
  await u.file("workspace-import",new Blob([JSON.stringify(data)]));
  u.advance(121000);const before=u.packets.length;await u.click("scheduler-start");
  const render=u.rendered.findLast(row=>row.kind==="template");
  assert.equal(render.args[1].id,"old-template");assert.equal(render.args[2].title,"早上好");
  assert.ok(u.packets.slice(before).some(p=>p[0]===5));
});
test("photo calendar prepares the left image and resets only its image processing settings",async()=>{
  const u=ui();
  await u.click("nav-settings");await u.input("theme","dark");await u.input("packet-bytes","180","change");
  await u.click("tab-schedule");await u.input("font-size","23","change");
  await u.click("nav-photo");await u.click("photo-choose-new");
  assert.equal(u.get("nav-photo").getAttribute("aria-pressed"),"true");
  assert.equal(u.get("image-target-field").hidden,true);assert.equal(u.get("screen-workbench").hidden,true);
  await u.file("image-file",{type:"image/png",size:100,name:"wide.png",width:800,height:600});
  assert.equal(u.rendered.findLast(row=>row.kind==="image").args[2].target,"calendar");
  assert.equal(u.get("red-threshold-field").hidden,true);
  await u.input("preview-model","2");assert.equal(u.get("red-threshold-field").hidden,false);
  await u.input("dither","floyd");assert.equal(u.get("red-threshold-field").hidden,true);
  await u.input("dither-strength","0.5");assert.equal(u.get("dither-strength-value").textContent,"50%");
  await u.input("brightness","24","change");await u.click("render-reset");
  const settings=JSON.parse(u.local.get("om6626-workspace-v1")).settings;
  assert.equal(settings.dither,"none");assert.equal(settings.brightness,0);assert.equal(settings.strength,1);
  assert.equal(settings.theme,"dark");assert.equal(settings.fontSize,23);assert.equal(settings.packetBytes,180);
  assert.equal(settings.imageTarget,"full");
  await u.click("photo-editor-back");assert.equal(u.get("photo-calendar-editor").hidden,false);
  await u.click("nav-gallery");assert.equal(u.get("image-target-field").hidden,false);
});
test("course menu uses the shared screen workbench and removes the obsolete seven-picture route",async()=>{
  const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
  assert.doesNotMatch(html,/id="(?:school-sync|course-send-week|course-slots|course-text)"/);
  const u=ui();await u.click('tab-course');
  assert.match(u.get('course-frame').src,/^timetable\.html\?embedded=1&/);
  assert.equal(u.get('screen-apply').disabled,true);
});
test("page scheduler submits a due one-shot once, disables it before BLE and never replays after completion",async()=>{
  const u=ui();await u.click("connect");u.get("job-title").value="提醒喝水";u.get("job-text").value="测试日程";
  u.get("job-time").value=new Date(Date.now()+120000).toISOString();await u.click("job-add");
  u.advance(121000);const before=u.packets.length;await u.click("scheduler-start");
  assert.ok(u.packets.slice(before).some(p=>p[0]===5));
  const job=JSON.parse(u.local.get("om6626-workspace-v1")).jobs[0];assert.equal(job.enabled,false);assert.match(job.status,/已发送/);
  const after=u.packets.length;await u.tick();assert.equal(u.packets.length,after);
});
test("page scheduler marks stale jobs missed and never overwrites screen with late content",async()=>{
  const u=ui();await u.click("connect");u.get("job-title").value="过期提醒";u.get("job-time").value=new Date(Date.now()+120000).toISOString();await u.click("job-add");
  u.advance(600000);const before=u.packets.length;await u.click("scheduler-start");assert.equal(u.packets.length,before);
  const job=JSON.parse(u.local.get("om6626-workspace-v1")).jobs[0];assert.equal(job.enabled,false);assert.match(job.status,/错过/);
});
test("connection restores actual photo presentation and time sync preserves its slot and fitting",async()=>{
  const u=ui(5,false,"en",true,{flags:7,country:3,mode:1,slot:2,source:0});u.stored[2]=123;await u.click("connect");
  assert.equal(u.get("photo-calendar-editor").hidden,false);assert.equal(u.get("calendar-layout").value,"3");assert.equal(u.get("photo-slot").value,"2");assert.equal(u.get("photo-fit").value,"contain");
  u.get("custom-time").value="2026-11-04T12:00";const before=u.packets.length;await u.click("set-time");
  const packets=u.packets.slice(before);assert.ok(packets.some(p=>p[0]===0x56 && p[1]===2));assert.ok(packets.some(p=>p[0]===0x24 && p.length===5 && p[2]===3 && p[3]===7));
  assert.ok(!packets.some(p=>[0x40,0x41,0x42].includes(p[0])));assert.equal(u.device.gatt.connected,true);
});
test("existing full-screen gallery images default to uncropped calendar fitting",async()=>{
  const u=ui(5,false,"en");await u.click("connect");assert.equal(u.get("photo-fit").value,"contain");u.stored[0]=123;await u.click("photo-gallery-read");const before=u.packets.length;await u.click("photo-calendar-start");
  assert.ok(u.packets.slice(before).some(p=>p[0]===0x24 && p.length===5 && p[3]===7));
});

test("country holiday summaries show local upcoming holidays and China overrides stay scoped",async()=>{
 const u=ui(5,false,"en");await u.click("connect");await u.input("calendar-date","2026-11-04","change");await u.input("calendar-layout","3","change");
 assert.match(u.get("holiday-summary").textContent,/Taiwan: government-office calendar/);assert.equal(u.get("holiday-read").disabled,true);assert.equal(u.get("holiday-write").disabled,true);
 await u.input("calendar-layout","2","change");assert.match(u.get("holiday-summary").textContent,/Next holiday: Deepavali/);
 await u.input("calendar-layout","0","change");assert.equal(u.get("holiday-read").disabled,false);assert.equal(u.get("holiday-write").disabled,false);
});

test('homepage works without the firmware payload and creates wallpaper cards only after opening the library',async()=>{
 const u=ui(5,true,'zh',true,{revision:33,noBuiltin:true,catalogFailure:true});
 assert.equal(u.get('library-grid').children.length,0);assert.equal(u.scriptRequests(),0);
 assert.equal(u.catalogRequests.length,0);assert.equal(u.fetchCount(),0);
 await u.click('connect');assert.match(u.get('firmware-state').textContent,/v33/);assert.equal(u.scriptRequests(),0);
 await u.click('nav-gallery');assert.equal(u.get('library-grid').children.length,0);
 assert.equal(u.get('wallpaper-library').open,false);assert.equal(u.catalogRequests.length,0);
 u.get('wallpaper-library').open=true;await u.get('wallpaper-library').listeners.toggle();
 assert.match(u.get('library-state').textContent,/重试/);
 await u.get('library-state').children.at(-1).click();assert.equal(u.get('library-grid').children.length,54);
 assert.equal(u.fetchCount(),0);
 u.get('wallpaper-library').open=false;await u.get('wallpaper-library').listeners.toggle();assert.equal(u.get('library-grid').children.length,0);
 u.get('wallpaper-library').open=true;await u.get('wallpaper-library').listeners.toggle();assert.equal(u.get('library-grid').children.length,54);
 const before=u.packets.length;
 await u.get('library-grid').children[0].click();
 assert.equal(u.fetchCount(),1);assert.equal(u.packets.length,before);
 await u.click('nav-calendar');assert.equal(u.get('library-grid').children.length,0);assert.equal(u.scriptRequests(),0);
 assert.equal(u.catalogRequests.length,2);
});

test('the signed built-in is fetched only on demand and reused after successful verification',async()=>{
 const u=ui(5,true,'zh',true,{revision:32,noBuiltin:true,confirm:false});await u.click('connect');assert.equal(u.scriptRequests(),0);
 const before=u.packets.length;await u.click('ota-bundled');assert.equal(u.scriptRequests(),1);
 assert.match(u.get('ota-package').textContent,/版本 33/);assert.equal(u.get('ota-start').disabled,true);assert.equal(u.packets.length,before);
 await u.click('ota-bundled');assert.equal(u.scriptRequests(),1);assert.equal(u.packets.length,before);
});

test('a failed built-in download invalidates prior consent and can be retried without device writes',async()=>{
 const u=ui(5,true,'zh',true,{revision:32,noBuiltin:true,confirm:false,firmwareFailure:'error'});await u.click('connect');
 const pack=vm.runInNewContext(fs.readFileSync(path.join(root,'firmware.js'),'utf8')+';OMFirmware').packages[5],bytes=Buffer.from(pack.data,'base64');
 await u.file('ota-file',{name:'current.zip',size:bytes.length,arrayBuffer:async()=>bytes});
 u.get('ota-consent').checked=true;await u.get('ota-consent').listeners.change();assert.equal(u.get('ota-start').disabled,false);
 const before=u.packets.length;await u.click('ota-bundled');assert.match(u.get('result').textContent,/载入内置升级包失败/);
 assert.equal(u.get('ota-start').disabled,true);assert.equal(u.get('ota-consent').checked,false);assert.equal(u.device.gatt.connected,true);assert.equal(u.packets.length,before);
 await u.click('ota-bundled');assert.equal(u.scriptRequests(),2);assert.match(u.get('ota-package').textContent,/版本 33/);assert.equal(u.packets.length,before);
});

test('a timed-out built-in download releases the UI and late success does not start an upgrade',async()=>{
 const u=ui(5,true,'zh',true,{revision:32,noBuiltin:true,confirm:false,firmwareFailure:'timeout'});await u.click('connect');
 const before=u.packets.length;await u.click('ota-bundled');assert.match(u.get('result').textContent,/载入内置升级包超时/);
 assert.equal(u.get('ota-bundled').disabled,false);assert.equal(u.get('ota-start').disabled,true);
 await u.click('ota-bundled');assert.equal(u.scriptRequests(),1);assert.equal(u.packets.length,before);
 u.finishFirmware();await new Promise(setImmediate);assert.equal(u.get('ota-start').disabled,true);assert.equal(u.packets.length,before);
 await u.click('ota-bundled');assert.equal(u.scriptRequests(),1);assert.match(u.get('ota-package').textContent,/版本 33/);assert.equal(u.packets.length,before);
});

test('wallpaper categories separate months, individual solar terms, holidays and original art',async()=>{
 const u=ui();await u.click('nav-gallery');
 u.get('wallpaper-library').open=true;await u.get('wallpaper-library').listeners.toggle();
 assert.equal(u.get('library-category-label').hidden,true);
 await u.click('library-calendar');assert.equal(u.get('library-category-label').hidden,false);
 assert.equal(u.get('library-grid').children.length,84);
 assert.equal(u.get('library-grid').children[0].dataset.wallpaper,'calendar-201');
 for(const [category,count]of [['verse',22],['month',12],['term',24],['holiday',20],['art',6],['all',84]]){
  await u.input('library-category',category,'change');assert.equal(u.get('library-grid').children.length,count);
 }
 await u.click('library-full');assert.equal(u.get('library-grid').children.length,54);
 assert.equal(u.get('library-category-label').hidden,true);
 await u.input('ui-language','zh-Hant','change');
 const cards=u.get('library-grid').children;
 assert.equal(cards.find(c=>c.dataset.wallpaper==='full-01').children.at(-1).textContent,'招財貓');
 assert.equal(cards.find(c=>c.dataset.wallpaper==='full-60').children.at(-1).textContent,'月下雙鶴');
});

for(const dimensions of [[256,300],[1159,1358]])test(`calendar-aspect ${dimensions} resets stale transforms and fills the prepared left image`,async()=>{
 const u=ui();await u.click('tab-image');
 for(const [id,value] of [['image-angle','90'],['image-zoom','0.6'],['image-x','20'],['image-y','-30']])await u.input(id,value);
 await u.file('image-file',{name:'calendar.png',size:100,type:'image/png',width:dimensions[0],height:dimensions[1]});
 assert.equal(u.get('image-target').value,'calendar');assert.equal(u.get('photo-fit').value,'contain');
 const call=u.rendered.filter(r=>r.kind==='image').at(-1),options=call.args[2];assert.equal(options.target,'calendar');assert.equal(options.zoom,1);assert.equal(options.angle,0);assert.equal(options.x,0);assert.equal(options.y,0);
 await u.click('download');assert.match(u.downloads.at(-1).name,/256x300/);
 await u.click('connect');await u.click('nav-gallery');await u.click('store-frame');assert.ok(u.stored[0]);assert.equal(u.get('photo-fit').value,'prepared');
});
test('saving chooses the next position and wraps to holes without overwriting',async()=>{
 const u=ui();await u.click('connect');await u.click('nav-gallery');await u.file('image-file',{type:'image/png',size:100,name:'new.png'});
 u.stored[0]=123;u.stored[3]=124;await u.click('store-frame');assert.ok(u.stored[4]);assert.equal(u.stored[0],123);
 u.stored[21]=125;await u.click('store-frame');assert.ok(u.stored[1]);assert.ok(!u.packets.some(p=>[0x43,0x4f].includes(p[0])));
});
test('full storage stops both save and quick change before any storage write or deletion',async()=>{
 const u=ui();await u.click('connect');await u.click('nav-gallery');await u.file('image-file',{type:'image/png',size:100,name:'new.png'});u.stored.fill(123);const before=u.packets.length;
 await u.click('store-frame');assert.match(u.get('result').textContent,/已满/);await u.click('quick-change');assert.match(u.get('result').textContent,/已满/);
 assert.ok(!u.packets.slice(before).some(p=>[0x40,0x41,0x42,0x43,0x4c,0x4d,0x4e,0x4f].includes(p[0])));
});
test('quick change uses the device photo mode even when the full-image editor is open, and enables daily offline policy',async()=>{
 const u=ui(5,true,'zh',true,{revision:24,mode:1,flags:3,slot:2});await u.click('connect');u.stored[2]=123;u.stored[5]=124;await u.click('nav-gallery');await u.input('image-target','full','change');await u.input('auto-frequency','3','change');const before=u.packets.length;
 await u.click('quick-change');const packets=u.packets.slice(before);assert.match(u.get('result').textContent,/已保存并提交/,JSON.stringify(packets.slice(-8).map(p=>[...p])));
 assert.ok(packets.some(p=>p[0]===0x40 && p[1]===6));assert.ok(packets.some(p=>p[0]===0x56 && p[1]===6));assert.ok(packets.some(p=>p[0]===0x26 && p[1]===3 && p[2]===1));assert.ok(!packets.some(p=>p[0]===0x45));
 assert.equal(u.get('image-target').value,'calendar');assert.match(u.get('auto-state').textContent,/关闭网页后仍会执行/);
 await u.input('auto-frequency','4','change');await u.click('auto-apply');assert.ok(u.packets.some(p=>p[0]===0x26 && p[1]===4));
 await u.input('auto-frequency','5','change');await u.click('auto-apply');assert.ok(u.packets.some(p=>p[0]===0x26 && p[1]===5));
});
test('full-image quick change leaves rotation off by default',async()=>{
 const u=ui(5,true,'zh',true,{revision:24});await u.click('connect');u.stored[0]=123;await u.click('quick-change');await u.click('quick-change');
 assert.equal(u.get('image-target').value,'full');assert.equal(u.packets.filter(p=>p[0]===0x45).length,2);assert.equal(u.packets.filter(p=>p[0]===0x26).length,0);
});
test('a saved image survives unconfirmed display and reports its position without retrying storage',async()=>{
 const u=ui(5,false,'zh',true,{displayFailure:true});await u.click('connect');await u.click('nav-gallery');await u.file('image-file',{type:'image/png',size:100,name:'new.png'});await u.click('publish');
 assert.ok(u.stored[0]);assert.equal(u.packets.filter(p=>p[0]===0x40).length,1);assert.match(u.get('result').textContent,/已保存到位置 0.*请勿重复保存/);assert.equal(u.get('gallery-slot').value,'0');
});
for(const revision of [18,20,23])test(`quiet v${revision} disables new image and rotation controls`,async()=>{
 const u=ui(5,true,'zh',true,{revision,confirm:false});await u.click('connect');for(const id of ['quick-change','store-frame','auto-apply'])assert.equal(u.get(id).disabled,true,id);
});
test('native active-calendar selection cannot cause a second refresh and drop the rotation command',async()=>{
 const u=ui(5,true,'zh',true,{revision:24,nativeSelection:true});await u.click('connect');u.stored[0]=123;await u.input('auto-frequency','3','change');
 await u.click('nav-gallery');await u.file('image-file',{type:'image/png',size:100,width:256,height:300,name:'photo.png'});
 const start=u.packets.length;await u.click('publish');const packets=u.packets.slice(start);
 assert.match(u.get('result').textContent,/已保存并提交/);assert.equal(u.device.gatt.connected,true);
 assert.equal(packets.filter(p=>p[0]===0x20 && p[6]===1).length,1);
 assert.equal(packets.filter(p=>p[0]===0x56).length,1,'Only the paused calendar setup may select a picture');
 assert.equal(packets.filter(p=>p[0]===0x26).length,1);
 const after=u.packets.length;await u.input('auto-frequency','4','change');await u.click('auto-apply');
 assert.ok(!u.packets.slice(after).some(p=>p[0]===0x56 || (p[0]===0x20 && p[6]===1)),'Frequency changes must not redraw');
 assert.equal(u.packets.slice(after).filter(p=>p[0]===0x26).length,1);assert.equal(u.device.gatt.connected,true);
 const stop=u.packets.length;await u.input('auto-frequency','0','change');await u.click('auto-apply');
 const stopped=u.packets.slice(stop),index=stopped.findIndex(p=>p[0]===0x26 && p[1]===0);
 assert.ok(index>=0 && stopped.slice(0,index).some(p=>p[0]===0x24 && p.length===2),'Stopping rotation must also wait for the current refresh');
 assert.ok(!stopped.some(p=>p[0]===0x56));assert.equal(u.device.gatt.connected,true);
});
test('rotation target readback mismatch preserves the saved picture and stops before a setter or reselection',async()=>{
 const u=ui(5,true,'zh',true,{revision:24,nativeSelection:true,displaceForRotation:true});await u.click('connect');u.stored[0]=123;await u.input('auto-frequency','3','change');
 await u.click('nav-gallery');await u.file('image-file',{type:'image/png',size:100,width:256,height:300,name:'photo.png'});const start=u.packets.length;
 await u.click('publish');const packets=u.packets.slice(start);assert.ok(u.stored[1]);assert.match(u.get('result').textContent,/已保存到位置 1.*当前图片位置与轮播目标不符/);
 assert.ok(!packets.some(p=>p[0]===0x26));assert.equal(packets.filter(p=>p[0]===0x56).length,1);
 assert.equal(u.device.gatt.connected,true,'A read-only target mismatch must preserve the stable connection');
});

for(const revision of [1,2])test(`UI v${revision}: incompatible receiver cannot start v32 bundle or send preparation commands`,async()=>{
 const u=ui(5,true,'zh',true,{revision});await u.click('connect');await u.click('ota-bundled');
 u.get('ota-consent').checked=true;await u.get('ota-consent').listeners.change();assert.equal(u.get('ota-start').disabled,true);
 assert.match(u.get('ota-capability').textContent,/HEX/);
 assert.ok(!u.packets.some(p=>[1,5,6,0x20].includes(p[0])));
});
for(const model of [2,5])for(const revision of [15,18,20,23,27])test(`UI model ${model} v${revision}: only the paired first hop is offered`,async()=>{
 const u=ui(model,true,'zh',true,{revision,confirm:false});await u.click('connect');await u.click('ota-bundled');
 assert.match(u.get('ota-package').textContent,new RegExp((model===2?'SSD1619':'JD79668')+'.*版本 '+(revision+1)));
 assert.equal(u.get('ota-start').disabled,true);
 u.get('ota-consent').checked=true;await u.get('ota-consent').listeners.change();assert.equal(u.get('ota-start').disabled,false);
 assert.ok(!u.packets.some(p=>[1,5,6,0x20].includes(p[0])));
 const old=vm.runInNewContext(fs.readFileSync(path.join(root,'firmware.js'),'utf8')+';OMFirmware.legacy.packages[2]');
 const bytes=Buffer.from(old.data,'base64');await u.file('ota-file',{name:old.name,size:bytes.length,arrayBuffer:async()=>Uint8Array.from(bytes).buffer});
 u.get('ota-consent').checked=true;await u.get('ota-consent').listeners.change();assert.equal(u.get('ota-start').disabled,true);
 assert.match(u.get('ota-capability').textContent,new RegExp('v'+revision+' → v'+(revision+1)));
});
for(const model of [2,5])for(const revision of [3,4,6,7,8,9,10,12,13])test(`UI model ${model} v${revision}: older firmware can load and start the matching bundle`,async()=>{
 const u=ui(model,true,'zh',true,{revision});await u.click('connect');
 u.get('ota-consent').checked=true;await u.get('ota-consent').listeners.change();
 assert.equal(u.get('ota-start').disabled,false);assert.equal(u.idleTimers.size,0);
 assert.ok(!u.packets.some(p=>[1,5,6,0x20].includes(p[0])));assert.equal(u.device.gatt.connected,true);
});
test('UI stable v24 offers the matching v31 to v32 bundle while the OTA idle timer stays paused',async()=>{
 const u=ui(5,true,'zh',true,{revision:24});await u.click('connect');
 u.get('ota-consent').checked=true;await u.get('ota-consent').listeners.change();assert.equal(u.get('ota-start').disabled,false);
 assert.match(u.get('ota-capability').textContent,/v31.*v32/);assert.equal(u.idleTimers.size,0);assert.equal(u.device.gatt.connected,true);
});

test('calendar profiles round trip without device writes or changes to personal settings',async()=>{
  const u=ui(),state=()=>JSON.parse(u.local.get('om6626-workspace-v1'));
  const upload=data=>u.file('workspace-import',new Blob([JSON.stringify(data)]));
  const choose=key=>u.input('region-profile',key,'change');
  assert.deepEqual(u.get('region-profile').children.map(item=>item.value),['CN','SG','TW','DE']);
  for(const [code,id] of [['SG','2'],['TW','3'],['CN','0']]){
    await choose(code);assert.equal(u.get('calendar-layout').value,id);assert.equal(u.get('calendar-language').value,'zh');
  }
  await choose('DE');const originals=state();
  assert.equal(originals.activeRegion,'DE');
  const day={month:11,day:3,off:true,name:'Lokaler Feiertag'};
  const profile={format:'elink42-region-v1',code:'DE-NW',name:'Nordrhein-Westfalen',locale:'de-DE',timeZone:'Europe/Berlin',weekStart:1,weekend:[0,6],years:{2027:[day]}};
  await upload(profile);
  assert.equal(state().activeRegion,'custom:DE-NW');assert.deepEqual(state().regionProfiles['DE-NW'],profile);
  assert.deepEqual(state().todos,originals.todos);assert.deepEqual(state().settings,originals.settings);
  await upload({format:'elink42-region-year-v1',code:'DE-NW',year:2028,entries:[day]});
  assert.equal(u.get('holiday-year').value,'2028');assert.deepEqual(state().regionProfiles['DE-NW'].years,{2027:[day],2028:[day]});
  const raw=JSON.stringify(state());
  await upload({...profile,years:{2027:[day,day]}});assert.equal(JSON.stringify(state()),raw);
  await u.click('region-export');await u.click('region-year-export');await u.click('workspace-export');
  assert.ok(u.downloads.some(d=>d.name==='elink42-region-DE-NW.json'));assert.ok(u.downloads.some(d=>d.name==='elink42-DE-NW-2028.json'));
  const backup=state();await choose('SG');await upload(backup);
  assert.equal(u.get('region-profile').value,'custom:DE-NW');assert.deepEqual(state().regionProfiles,backup.regionProfiles);
  assert.equal(u.packets.length,0);
});

test('standard calendars restore old static plans as automatic and keep preview dates off the device',async()=>{
  const u=ui();await u.click('nav-calendar');await u.input('region-profile','DE','change');
  const plan=JSON.parse(u.local.get('om6626-workspace-v1'));
  plan.screenProfile.update='snapshot';plan.screenProfile.date='2026-12-25';
  await u.file('workspace-import',new Blob([JSON.stringify(plan)]));
  assert.equal(u.get('screen-update-field').hidden,true);
  assert.equal(u.get('screen-update').value,'auto');
  assert.equal(u.get('calendar-date').value,'');assert.equal(u.get('calendar-date').disabled,false);
  await u.input('calendar-date','2027-04-02','change');assert.equal(u.get('calendar-date').value,'2027-04-02');
  const saved=JSON.parse(u.local.get('om6626-workspace-v1')).screenProfile;
  assert.equal(saved.update,'auto');assert.equal(saved.date,'');assert.equal(u.packets.length,0);
  await u.click('nav-photo');assert.equal(u.get('screen-update-field').hidden,false);
});

const xlPins=[14,13,12,31,28,1,255,2,255,255,15];
const sdkGallery=(options={})=>ui(2,false,'zh',true,{sdkRevision:43,pins:xlPins,caps:67,count:8,mode:0,flags:2,slot:255,...options});
function fillPhotos(u){
  for(let i=0;i<u.stored.length;i++){
    const bytes=new Uint8Array(30000).fill(255);bytes[0]=i;u.savePixels(i,bytes);
  }
}
function noGalleryWrites(packets){
  assert.deepEqual(packets.filter(p=>[0x40,0x41,0x42,0x43,0x49,0x4c,0x4d,0x4e,0x4f,0x53].includes(p[0])).map(p=>p[0]),[]);
}
test('H5 full 8-slot gallery, mode 0 slot 255: quick change displays a stored picture, then advances',async()=>{
  const u=sdkGallery();fillPhotos(u);await u.click('connect');
  const before=u.packets.length;
  await u.click('quick-change');await u.click('quick-change');
  const sent=u.packets.slice(before);
  assert.deepEqual(sent.filter(p=>p[0]===0x45).map(p=>p[1]),[0,1],u.get('result').textContent);
  noGalleryWrites(sent);assert.equal(u.fetchCount(),0);
  assert.match(u.get('log').textContent,/8 \/ 8/);
});
test('H5 full gallery, ordinary grid calendar applies without any gallery access',async()=>{
  const u=sdkGallery();fillPhotos(u);await u.click('connect');
  await u.click('nav-calendar');await u.input('sdk-month-style','1','change');
  const before=u.packets.length;await u.click('screen-apply');
  const sent=u.packets.slice(before);noGalleryWrites(sent);
  assert.ok(sent.some(p=>p[0]===0x24&&p[1]===0x4a&&p[3]===10),u.get('result').textContent);
  assert.equal(sent.some(p=>[0x46,0x4b,0x56].includes(p[0])),false);
  assert.ok(sent.some(p=>p[0]===0x20&&p[6]===1));
});
test('H5 full photo calendar from slot 3 selects the next compatible photo, preserves layout and rotation',async()=>{
  const u=sdkGallery({mode:1,flags:3,slot:3,country:2,frequency:4,records:[4,5]});fillPhotos(u);await u.click('connect');
  const before=u.packets.length;
  await u.click('quick-change');const sent=u.packets.slice(before);noGalleryWrites(sent);
  assert.deepEqual(sent.filter(p=>p[0]===0x56).map(p=>p[1]),[6],u.get('result').textContent);
  assert.ok(sent.some(p=>p[0]===0x24&&p[1]===0x4a&&p[2]===2&&p[3]===3));
  assert.ok(sent.some(p=>p[0]===0x26&&p[1]===4&&p[2]===1));assert.equal(u.get('photo-slot').value,'6');
  assert.equal(u.fetchCount(),0);
});
test('H6 photo calendar wraps to slot 0, skips records, leaves rotation off',async()=>{
  const u=sdkGallery({count:3,mode:1,flags:7,slot:2,caps:0x4043,records:[1]});fillPhotos(u);await u.click('connect');
  const before=u.packets.length;await u.click('quick-change');const sent=u.packets.slice(before);noGalleryWrites(sent);
  assert.deepEqual(sent.filter(p=>p[0]===0x56).map(p=>p[1]),[0],u.get('result').textContent);
  assert.ok(sent.some(p=>p[0]===0x24&&p[1]===0x4a&&p[3]===7));
  assert.equal(sent.some(p=>p[0]===0x26&&p[1]),false);
});
test('H5 full gallery from home in photo calendar editor stays a calendar, not a full-frame picture',async()=>{
  const u=sdkGallery();fillPhotos(u);await u.click('connect');await u.click('nav-photo');
  const before=u.packets.length;await u.click('quick-change');const sent=u.packets.slice(before);noGalleryWrites(sent);
  assert.ok(sent.some(p=>p[0]===0x56&&p[1]===0),u.get('result').textContent);
  assert.equal(sent.some(p=>p[0]===0x45),false);
  assert.ok(sent.some(p=>p[0]===0x20&&p[6]===1));
});
test('H5 full calendar with only application records stops without choosing a record',async()=>{
  const u=sdkGallery({records:[0,1,2,3,4,5,6,7]});fillPhotos(u);await u.click('connect');
  const before=u.packets.length;await u.click('quick-change');const sent=u.packets.slice(before);
  noGalleryWrites(sent);assert.equal(sent.some(p=>[0x45,0x56,0x20,0x26].includes(p[0])),false);
  assert.match(u.get('result').textContent,/没有.*照片/);
});
test('H5 full SDK gallery reuses exact saved background for auto-save and blocks a different image',async()=>{
  const u=sdkGallery();await u.click('connect');await u.click('nav-gallery');
  await u.file('image-file',{type:'image/png',size:100,width:256,height:300,name:'saved.png'});
  await u.click('store-frame');assert.ok(u.stored[0],u.get('result').textContent);
  const photo=u.photo(0);fillPhotos(u);u.savePixels(5,photo);await u.click('nav-gallery');
  const before=u.packets.length;await u.click('store-frame');
  assert.equal(u.get('photo-slot').value,'5',u.get('result').textContent);
  assert.ok(u.packets.slice(before).some(p=>p[0]===0x58&&p[2]===5));
  fillPhotos(u);await u.click('nav-gallery');await u.click('store-frame');
  assert.match(u.get('result').textContent,/已满/);noGalleryWrites(u.packets.slice(before));
});
test('H5 selected saved photo has a direct calendar action without allocating a new slot',async()=>{
  const u=sdkGallery();fillPhotos(u);await u.click('connect');await u.click('nav-photo');await u.click('photo-gallery-read');
  assert.equal(u.get('photo-calendar-start').hidden,false);
  await u.input('photo-slot','5','change');const before=u.packets.length;await u.click('photo-calendar-start');
  const sent=u.packets.slice(before);noGalleryWrites(sent);
  assert.deepEqual(sent.filter(p=>p[0]===0x56).map(p=>p[1]),[5],u.get('result').textContent);
});

test('slot manager reads metadata on entry, one image on demand, saves PNG and clears on disconnect',async()=>{
  const u=sdkGallery();u.savePixels(3,new Uint8Array(30000).fill(255));await u.click('connect');
  await u.click('nav-gallery');const before=u.packets.length;await u.click('tab-gallery');
  const cards=()=>u.get('gallery-list').children;
  assert.equal(cards().length,8,u.get('result').textContent);assert.match(u.get('gallery-state').textContent,/1 \/ 8.*空闲 7/);
  assert.equal(u.packets.some(p=>p[0]===0x58),false);
  await u.click('slots-empty');assert.equal(cards().length,7);assert.equal(u.get('slot-delete').hidden,true);
  await u.click('slots-photos');assert.equal(cards().length,1);assert.equal(cards()[0].dataset.slot,'3');
  await u.click('slot-preview-read');assert.equal(u.get('slot-preview').hidden,false,u.get('result').textContent);
  assert.deepEqual([...new Set(u.packets.filter(p=>p[0]===0x58).map(p=>p[2]))],[3]);
  await u.click('slot-export');assert.equal(u.downloads.at(-1).name,'ELINK42-internal-3.png');
  noGalleryWrites(u.packets.slice(before));await u.click('disconnect');assert.equal(cards().length,0);assert.ok(u.get('slot-browser').hidden);
});
test('slot manager separates OM6626 four-color photos, app records and locked positions on both sources',async()=>{
  const u=ui(5,false,'en',true,{sdkRevision:43,caps:595,count:13,records:[10],protected:[12]});
  fillPhotos(u);u.stored[11]=null;await u.click('connect');await u.click('nav-gallery');await u.click('image-manage');
  const cards=()=>u.get('gallery-list').children;
  assert.match(u.get('gallery-state').textContent,/10 \/ 10.*1 \/ 2.*Protected 1/,u.get('result').textContent);
  cards()[12].click();assert.ok(u.get('slot-delete').disabled);assert.ok(u.get('slot-display').disabled);
  await u.click('slots-apps');assert.deepEqual(cards().map(c=>c.dataset.kind),['record','free']);
  assert.ok(u.get('slot-background').disabled);cards()[1].click();assert.ok(u.get('slot-fill').hidden);
  await u.input('gallery-source','1','change');assert.equal(cards().length,0);
  await u.click('gallery-read');assert.equal(cards().length,13);assert.ok(u.packets.some(p=>p[0]===0x51));
  await u.click('slot-preview-read');assert.equal(u.get('slot-preview').hidden,false,u.get('result').textContent);
  assert.ok(u.packets.some(p=>p[0]===0x58 && p[1]===1));noGalleryWrites(u.packets);
});
test('slot manager confirms selected deletion and blocks a changed position before writing',async()=>{
  const u=sdkGallery();fillPhotos(u);await u.click('connect');await u.click('nav-photo');await u.click('photo-manage');
  u.get('gallery-list').children[5].click();u.confirmation(false);await u.click('slot-delete');
  assert.match(u.confirmations.at(-1),/#05/);u.stored[5]^=1;u.confirmation(true);await u.click('slot-delete');
  noGalleryWrites(u.packets);assert.match(u.get('result').textContent,/已变化/);
  await u.click('gallery-read');u.get('gallery-list').children[5].click();await u.click('slot-delete');
  assert.deepEqual(u.packets.filter(p=>p[0]===0x43).map(p=>p[1]),[5],u.get('result').textContent);
  assert.equal(u.stored.filter(Boolean).length,7);assert.match(u.get('gallery-state').textContent,/7 \/ 8/);
});
test('slot manager keeps photo editor context, fills only the selected free slot and resets automatic selection',async()=>{
  const u=sdkGallery({count:3});await u.click('connect');await u.click('nav-photo');await u.click('photo-choose-new');
  await u.file('image-file',{type:'image/png',size:100,width:256,height:300,name:'sample.png'});
  await u.click('image-manage');u.get('gallery-list').children[2].click();await u.click('slot-fill');
  assert.equal(u.get('photo-editor-back').hidden,false);assert.match(u.get('image-slot-summary').textContent,/#02/);
  await u.click('store-frame');assert.deepEqual(u.packets.filter(p=>p[0]===0x40).map(p=>p[1]),[2],u.get('result').textContent);
  assert.equal(u.get('save-auto').checked,true);assert.equal(u.get('photo-slot').value,'2');
});
test('slot manager allows labels on legacy panels and never offers an unsupported download',async()=>{
  const u=ui(2);fillPhotos(u);await u.click('connect');await u.click('nav-gallery');await u.click('image-manage');
  assert.equal(u.get('gallery-list').children.length,22);assert.ok(u.get('slot-preview-read').hidden);
  u.get('slot-remark').value='杭州';await u.click('slot-remark-save');
  assert.equal(u.get('slot-remark').value,'杭州',u.get('result').textContent);assert.ok(u.packets.some(p=>p[0]===0x49));
});
test('slot manager switches an existing calendar photo via Next and Apply with no storage writes',async()=>{
  const u=sdkGallery({records:[0]});fillPhotos(u);await u.click('connect');await u.click('nav-photo');
  assert.equal(u.get('photo-next-saved').hidden,false);await u.click('photo-next-saved');
  await u.input('photo-slot','6','change');await u.click('screen-apply');
  assert.deepEqual(u.packets.filter(p=>p[0]===0x56).map(p=>p[1]),[1,6],u.get('result').textContent);
  noGalleryWrites(u.packets);
});

test('single by default, multi is explicit, counts exclude records, stopping keeps every slot',async()=>{
  const u=sdkGallery({count:4,records:[2,3],caps:0x4043});fillPhotos(u);
  await u.click('nav-photo');await u.click('photo-multi');
  assert.equal(u.get('photo-multi').getAttribute('aria-pressed'),'true');
  await u.click('connect');await u.click('nav-photo');
  assert.equal(u.get('photo-single').getAttribute('aria-pressed'),'true');
  assert.equal(u.get('auto-frequency').value,'0');
  assert.match(u.get('photo-slot-summary').textContent,/已用 4\/4.*照片 2.*应用 2.*空闲 0/);
  assert.equal(u.get('photo-multi-options').hidden,true);
  const before=u.packets.length,original=u.stored.slice();
  await u.click('photo-multi');assert.equal(u.get('photo-multi-options').hidden,false);
  assert.match(u.get('photo-participants').textContent,/2 张.*#00、#01$/);
  assert.equal(u.packets.length,before);
  await u.click('photo-calendar-start');
  assert.match(u.get('photo-feedback').textContent,/已开启轮播.*2 张.*每天/,u.get('result').textContent);
  assert.match(u.get('photo-live').textContent,/轮播中.*每天.*2 张/);
  await u.click('photo-single');assert.match(u.get('photo-explain').textContent,/仍保留/);
  await u.input('photo-slot','1','change');await u.click('photo-calendar-start');
  assert.match(u.get('photo-live').textContent,/轮播已关闭/,u.get('result').textContent);
  const packets=u.packets.slice(before);
  assert.deepEqual(packets.filter(p=>p[0]===0x26).map(p=>p[1]),[3,0]);
  assert.deepEqual(u.stored,original);noGalleryWrites(packets);
});
async function pickWallpaper(u,black=false){
  await u.click('photo-choose-new');
  if(black){u.pixels.fill(0);for(let i=3;i<u.pixels.length;i+=4)u.pixels[i]=255;}
  await u.file('image-file',{type:'image/png',size:100,width:256,height:300,name:'sample.png'});
}
test('multi add waits for two distinct images and explicit start',async()=>{
  const u=sdkGallery({count:4});await u.click('connect');await u.click('nav-photo');await u.click('photo-multi');
  await pickWallpaper(u);await u.click('publish');
  assert.equal(u.get('photo-calendar-start').disabled,true,u.get('result').textContent);
  assert.match(u.get('photo-participants').textContent,/还需添加 1 张/);
  await pickWallpaper(u);await u.click('publish');assert.equal(u.stored.filter(Boolean).length,1);
  await pickWallpaper(u,true);await u.click('publish');
  assert.equal(u.stored.filter(Boolean).length,2,u.get('result').textContent);
  assert.equal(u.get('photo-calendar-start').disabled,false);
  assert.equal(u.packets.some(p=>p[0]===0x26 || p[0]===0x43),false);
});
test('single photo replacement stages and verifies a new photo, cancellation keeps the old one',async()=>{
  const u=sdkGallery({count:3});await u.click('connect');await u.click('nav-photo');
  await pickWallpaper(u);await u.click('publish');
  assert.ok(u.stored[0],u.get('result').textContent);assert.equal(u.packets.some(p=>p[0]===0x26),false);
  await u.click('nav-photo');await pickWallpaper(u,true);
  const start=u.packets.length;u.confirmation(false);await u.click('publish');
  assert.match(u.confirmations.at(-1)||'',/#00/,u.get('result').textContent);
  noGalleryWrites(u.packets.slice(start));u.confirmation(true);await u.click('publish');
  const sent=u.packets.slice(start);
  assert.deepEqual(sent.filter(p=>[0x40,0x42,0x43].includes(p[0])).map(p=>p[0]),[0x40,0x42,0x43],u.get('result').textContent);
  assert.equal(u.stored.filter(Boolean).length,1);assert.ok(u.stored[1]);
});
test('single full gallery backs up only the confirmed slot and preserves the other photo and app',async()=>{
  const u=sdkGallery({count:3,records:[2]});fillPhotos(u);const initial=u.stored.slice();
  await u.click('connect');await u.click('nav-photo');await u.input('photo-slot','1','change');await pickWallpaper(u,true);
  const start=u.packets.length;u.confirmation(false);await u.click('publish');
  assert.match(u.confirmations.at(-1)||'',/#01/,u.get('result').textContent);
  assert.deepEqual(u.stored,initial);noGalleryWrites(u.packets.slice(start));assert.equal(u.downloads.length,0);
  u.confirmation(true);await u.click('publish');
  assert.equal(u.downloads.length,1,u.get('result').textContent);
  assert.deepEqual(u.packets.slice(start).filter(p=>p[0]===0x43 || p[0]===0x40).map(p=>p[1]),[1,1]);
  assert.equal(u.stored[2],initial[2]);assert.equal(u.stored[0],initial[0]);assert.notEqual(u.stored[1],initial[1]);
});
for(const model of [2,5])test('midnight policy sets clock before enabling on a cold SDK43 device '+model,async()=>{
  const opts={count:8,slot:0,flags:2,mode:0,epoch:0,sdkRevision:43,caps:67};
  const u=model===2?sdkGallery(opts):ui(5,false,'zh',true,opts);fillPhotos(u);await u.click('connect');
  const start=u.packets.length;await u.input('auto-frequency','3','change');await u.click('auto-apply');
  const sent=u.packets.slice(start),sync=sent.findIndex(p=>p[0]===0x20&&p[6]===3);
  assert.ok(sync>=0 && sent.findIndex(p=>p[0]===0x26 && p[1]===3)>sync,u.get('result').textContent);
  assert.match(u.get('result').textContent,/已确认每天/);noGalleryWrites(sent);
});

test('same-format app records only: changing reminders preserves timetable and photos, even at capacity',async()=>{
  for(const full of [false,true]){
    const {api}=sdkGallery(),changes=[],data=Uint8Array.of(1,2,3),crc=api.P.crc16(data);
    const rows=[{slot:0,valid:true,color:2},{slot:1,valid:true,color:130,crc:11,format:2},
      {slot:2,valid:true,color:130,crc:22,format:4}];
    if(!full)rows.push({slot:3,valid:false});
    let selected=1,mode=1,approve=false;
    const client={sdkRevision:43,sdkCapabilities:163,config:{layout:0},device:{id:'fixture'},board:{id:1,name:'BOARD_ELSDK'},
      nextSequence:()=>9,operation:fn=>fn(),requireRefreshStatus(){},waitForDisplay(){},
      request(bytes){
        if(bytes[1]===0x49)return Uint8Array.of(0x58,0,0,255,0,0);
        const row=rows[bytes.length===5?bytes[3]:selected];
        const b=Uint8Array.of(0x5c,9,row.format,row.slot,0,0,66,mode,row.crc&255,row.crc>>8,1,0,0,0,0);
        new DataView(b.buffer).setUint32(11,row.hash||0,true);return bytes.length===3?b.slice(0,11):b;
      },
      gallery:()=>({availableSlots:rows.map(r=>r.slot),slots:rows}),
      confirmRecordChange(format,slot,external,fullWarning){assert.deepEqual([format,slot,external,fullWarning],[4,2,false,full]);return approve;},
      removeApplicationRecord(slot){changes.push('del'+slot);rows[slot].valid=false;},
      store(_,slot){changes.push('add'+slot);return rows[slot]={slot,valid:true,color:130,format:4,crc,hash:api.archive.crc32(data)};},
      command(b){if(b[0]===0x57)selected=b[1];else mode=b[6];},
      internationalCalendar(){mode=1;changes.push('active'+selected);}
    };
    const run=()=>api.school.apply(client,{date:new Date()},false,()=>{},{bytes:data,format:4,supported:()=>true});
    await assert.rejects(run,/取消替换/);assert.deepEqual(changes,[]);
    approve=true;await run();
    assert.deepEqual(changes,full?['del2','add2','active2']:['add3','active3','del2']);
    assert.equal(rows[0].valid,true);assert.equal(rows[1].crc,11);
    changes.length=0;await run();assert.deepEqual(changes,[full?'active2':'active3']);
  }
});

test('single mode uses SDK metadata without initializing the display or requesting a photo',async()=>{
  const u=sdkGallery({count:3,caps:4096|67});fillPhotos(u);await u.click('connect');
  const start=u.packets.length;await u.click('nav-photo');const sent=u.packets.slice(start);
  assert.ok(sent.some(p=>p[0]===0x24 && p[1]===0x55));
  assert.equal(sent.filter(p=>p[0]===0x4b).length,3);
  assert.equal(sent.some(p=>[0x25,0x20,0x26,0x58].includes(p[0])),false);noGalleryWrites(sent);
});
test('multi restores the actual SDK device setting and leaves it alone on navigation',async()=>{
  const u=sdkGallery({count:8,slot:1,flags:3,mode:1,frequency:4});fillPhotos(u);
  await u.click('connect');await u.click('nav-photo');
  assert.equal(u.get('photo-multi').getAttribute('aria-pressed'),'true');
  assert.equal(u.get('photo-period').value,'4');assert.match(u.get('photo-live').textContent,/每周一.*8 张/);
  await u.click('nav-calendar');await u.click('nav-photo');await u.click('disconnect');
  assert.equal(u.get('photo-single').getAttribute('aria-pressed'),'true');
  assert.equal(u.packets.some(p=>p[0]===0x26),false);noGalleryWrites(u.packets);
});

test('H6 small gallery hides all slideshow entry points, reads existing state, and only stops on request',async()=>{
  for(const count of [2,3]){
    const u=sdkGallery({count,records:[2],mode:1,slot:1,flags:3,frequency:3});fillPhotos(u);
    await u.click('connect');await u.click('nav-photo');
    assert.equal(u.get('photo-modes').hidden,true);
    assert.equal(u.get('photo-multi').disabled,true);
    assert.equal(u.get('keep-extra-field').hidden,true);
    assert.equal(u.get('photo-stop').hidden,false);
    assert.equal(u.packets.some(p=>p[0]===0x26),false);
    assert.match(u.get('photo-live').textContent,/轮播中.*2 张/);
    if(count===3)assert.match(u.get('photo-slot-summary').textContent,/已用 3\/3.*照片 2.*应用 1.*空闲 0/);
    await u.click('photo-stop');
    assert.equal(u.get('photo-stop').hidden,true,u.get('result').textContent);
    assert.match(u.get('photo-live').textContent,/单图模式/);
    await u.click('photo-manage');
    assert.ok(u.get('auto-rotation-panel').hidden && u.get('advanced-rotation').hidden);
    await u.input('auto-frequency','3','change');await u.click('auto-apply');
    assert.deepEqual(u.packets.filter(p=>p[0]===0x26).map(p=>p[1]),[0]);
    noGalleryWrites(u.packets);
  }
});
test('single default at capacity selects lowest matching purpose, never another photo or a record',async()=>{
  const u=sdkGallery({count:3,records:[0],slot:2,mode:1,flags:3});fillPhotos(u);
  const mark=slot=>({slot,crc:u.stored[slot],remark:'',hash:u.api.archive.crc32(u.photo(slot))});
  const key='elink42.photo.v1.'+JSON.stringify([u.device.id,2,false,'calendar']);
  u.local.set(key,JSON.stringify([mark(2),mark(1)]));
  await u.click('connect');await u.click('nav-photo');
  assert.equal(u.get('photo-slot').value,'1');
  assert.match(u.get('photo-choose-new').textContent,/#01/);
  await pickWallpaper(u,true);u.confirmation(false);await u.click('publish');
  assert.match(u.confirmations.at(-1)||'',/#01/,u.get('result').textContent);
  noGalleryWrites(u.packets);
});

test('shared vs dedicated record capacity follows the advertised layout on B85 and both OM panels',async()=>{
  for(const [model,count,split] of [[2,3,false],[2,8,false],[2,13,true],[5,13,true]]){
    const id=split?10:2;
    const opts={count,sdkRevision:43,records:[id],formats:{[id]:4},caps:split?0x1fff:0x19e7,protected:split?[12]:[]};
    const u=split?ui(model,false,'zh',true,opts):sdkGallery(opts);
    for(const slot of [0,1,id])u.savePixels(slot,new Uint8Array(30000).fill(slot+1));
    await u.click('connect');await u.click('nav-photo');
    assert.match(u.get('photo-slot-summary').textContent,split?/照片 2\/10.*空闲 8.*应用独立存储/:/照片 2.*日程提醒 1/,u.get('result').textContent);
    assert.equal(u.get('photo-modes').hidden,count===3);
    await u.click('photo-manage');
    assert.match(u.get('gallery-list').children[id].children[1].textContent,/日程提醒/);
    await u.click('nav-reminder');
    assert.equal(u.get('screen-storage-note').hidden,false);
    assert.match(u.get('screen-storage-note').textContent,split?/所有提醒.*不占照片槽/:/所有提醒.*与照片共享/);
    await u.input('screen-update','snapshot','change');assert.equal(u.get('screen-storage-note').hidden,true);
    await u.click('nav-calendar');assert.equal(u.get('screen-storage-note').hidden,true);
    noGalleryWrites(u.packets);
  }
});

test('compact layout shares one photo across purposes and protects free slots regardless of manual controls',async()=>{
  const u=sdkGallery({count:3,records:[2]});
  u.savePixels(0,new Uint8Array(30000).fill(255));u.savePixels(2,new Uint8Array(30000).fill(127));
  const record=u.stored[2];await u.click('connect');await u.click('nav-photo');await u.click('photo-manage');
  u.get('gallery-list').children[1].click();
  assert.ok(u.get('slot-fill').hidden && u.get('slot-fill').disabled);
  assert.match(u.get('slot-block-note').textContent,/留给提醒/);
  await u.click('tab-image');
  await u.file('image-file',{type:'image/png',size:100,width:400,height:300,name:'full.png'});
  u.get('keep-extra').checked=true;u.get('save-auto').checked=false;u.get('save-slot').value='1';
  u.confirmation(false);let start=u.packets.length;await u.click('store-frame');
  assert.match(u.confirmations.at(-1)||'',/#00/,u.get('result').textContent);noGalleryWrites(u.packets.slice(start));
  u.confirmation(true);await u.click('store-frame');
  assert.equal(u.stored[2],record);assert.ok(u.stored[1] && !u.stored[0]);
  await u.click('nav-photo');await pickWallpaper(u,true);await u.click('publish');
  assert.match(u.confirmations.at(-1)||'',/#01/,u.get('result').textContent);
  assert.equal(u.stored.filter(Boolean).length,2);assert.equal(u.stored[2],record);
  assert.equal(u.packets.some(p=>p[0]===0x26 && p[1]),false);
});
