"use strict";
const OMScreen = (() => {
  const $=id=>document.getElementById(id), types=["calendar","photo","day","week","reminder","stock"];
  let hooks=null,context="calendar",tableDirty=false,last=null,pendingDay=null;
  let reminderRows=[],deadlineMax="";
  const integer=(v,min,max)=>Number.isInteger(v)&&v>=min&&v<=max;
  function reminder({text="",due=""}={}) {
    if(typeof text!=="string" || text.length>10)throw Error(OMI18n.t("提醒内容最多 10 个字"));
    if(typeof due!=="string")throw Error(OMI18n.t("截止时间无效"));
    if(due) {
      const match=/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(due);
      if(!match)throw Error(OMI18n.t("截止时间无效"));
      const [year,month,day,hour,minute,second]=match.slice(1).map(v=>Number(v||0));
      if(year<1970 || year>2105 || month<1 || month>12 || day<1 || day>new Date(Date.UTC(year,month,0)).getUTCDate() || hour>23 || minute>59 || second>59)throw Error(OMI18n.t("截止时间无效"));
      if(!second)due=due.slice(0,16);
    }
    return {text,due};
  }
  const reminders=p=>[{text:p.reminderText,due:p.reminderDue},...(p.additionalReminders||[])];
  function normalise(value={}) {
    if(!value || typeof value!=="object" || Array.isArray(value))throw Error("屏幕方案格式无效");
    const first=reminder({text:value.reminderText??"",due:value.reminderDue??""});
    const p={version:1,content:value.content??"calendar",update:value.update??"auto",country:value.country??0,
      language:value.language??"zh",style:OMProtocol.calendarStyle(value.style??0),date:value.date??"",page:value.page??0,source:value.source??0,
      slot:value.slot??255,fit:value.fit??"contain",frequency:value.frequency??0,reminderText:first.text,reminderDue:first.due,background:value.background??null,confirmed:value.confirmed??null};
    if(value.additionalReminders!==undefined){
      if(!Array.isArray(value.additionalReminders) || value.additionalReminders.length>=OMReminder.maxItems)throw Error(OMI18n.t("最多添加 64 条提醒"));
      if(value.additionalReminders.length)p.additionalReminders=value.additionalReminders.map(row=>{
        if(!row || typeof row.text!=="string" || typeof row.due!=="string")throw Error(OMI18n.t("提醒列表格式无效"));
        return reminder(row);
      });
    }
    if(value.version!==undefined && value.version!==1 || !types.includes(p.content) || !["auto","snapshot"].includes(p.update) ||
       ![0,2,3].includes(p.country) || !["zh","en"].includes(p.language) || ![0,1,2,4,5,10,11,12,14].includes(p.style) ||
       !integer(p.page,0,15) || ![0,1].includes(p.source) || !(p.slot===255 || integer(p.slot,0,44)) ||
       !["prepared","contain"].includes(p.fit) || ![0,3,4,5].includes(p.frequency))throw Error("屏幕方案设置超出范围");
    if(p.date)CourseTable.dateValue(p.date);
    if(p.content==="calendar")p.update="auto";
    if(p.update==="auto")p.date="";
    if(p.content==="stock")p.update="snapshot";
    if(["day","week","reminder"].includes(p.content))p.language="zh";
    if(p.content==="calendar" && p.style && p.language!=="zh")throw Error("该日历布局使用中文，请切换中文或选择经典月历");
    if(p.background){
      const b=p.background;
      if(![2,5].includes(b.model) || typeof b.bytes!=="string" || b.bytes.length!==40000 || !/^[A-Za-z0-9+/]+$/.test(b.bytes))throw Error("方案背景图片格式无效");
      const raw=Uint8Array.from(atob(b.bytes),c=>c.charCodeAt(0));if(raw.length!==30000 || b.crc!==OMProtocol.crc16(raw))throw Error("方案背景图片校验失败");
      p.background={model:b.model,bytes:b.bytes,crc:b.crc};
    }
    if(p.confirmed && (typeof p.confirmed.at!=="string" || p.confirmed.at.length>64 || !Number.isFinite(Date.parse(p.confirmed.at)) || typeof p.confirmed.signature!=="string" || p.confirmed.signature.length>16 || typeof p.confirmed.name!=="string" || p.confirmed.name.length>80 || !integer(p.confirmed.bootId??0,0,0xFFFFFFFF)))throw Error("方案确认记录无效");
    return p;
  }
  function parse(data,current={}) {
    const result=OMFeatures.validate(data),fallback=normalise(current);
    result.screenProfile=normalise(result.screenProfile??{...fallback,country:result.settings.calendarCountry??fallback.country,language:result.settings.calendarLanguage??fallback.language});
    result.settings.calendarCountry=result.screenProfile.country;result.settings.calendarLanguage=result.screenProfile.language;
    result.screenProfile.confirmed=null;
    if(["day","week"].includes(result.screenProfile.content))CourseTable.parseWeek(result.courses);
    result.exams=CourseTable.normalizeExams(result.exams||[]);result.examDays=CourseTable.normalizeExamDays(result.examDays||{});
    return result;
  }
  function current(){const data=hooks?.read();return normalise(data?.screenProfile||{country:[0,2,3].includes(data?.settings.calendarCountry)?data.settings.calendarCountry:0,language:data?.settings.calendarLanguage});}
  function capture(){
    if(!hooks)return normalise();
    const old=current();return normalise({...old,content:$("screen-content").value,update:$("screen-update").value,
      country:Number($("calendar-layout").value),language:$("calendar-language").value,style:Number($("sdk-month-style").value)||0,
      date:$("screen-update").value==="auto"?"":$("calendar-date").value,page:Number($("school-page").value)-1,
      source:Number($("gallery-source").value),slot:$("screen-content").value==="photo"?($("photo-slot").value===""?255:Number($("photo-slot").value)):old.slot,fit:$("photo-fit").value,frequency:Number($("auto-frequency").value)||0,reminderText:$("reminder-text").value,reminderDue:$("reminder-due").value,
      additionalReminders:reminderRows.map(row=>({text:row.text.value,due:row.due.value}))});
  }
  function signature(data,p){
    const clean={...p,confirmed:null};let h=2166136261;
    const rendering=["fontSize","urgentHours","dither","strength","brightness","contrast","gamma","redThreshold"].map(key=>data.settings[key]);
    for(const c of JSON.stringify([clean,data.courses,data.exams||[],data.examDays||{},data.todos,data.stocks,rendering,...(p.content==="calendar" && data.activeRegion ? [data.activeRegion,data.regionProfiles?.[data.activeRegion.slice(7)]] : [])]))h=Math.imul(h^c.charCodeAt(0),16777619)>>>0;
    return h.toString(16);
  }
  function persist(){
    if(!hooks)return;const data=OMFeatures.clone(hooks.read());data.screenProfile=capture();data.settings.calendarCountry=data.screenProfile.country;data.settings.calendarLanguage=data.screenProfile.language;hooks.save(data);status();
  }
  function watchReminderInput(input){
    input.addEventListener("input",()=>{
      input.setCustomValidity?.("");
      try{persist();hooks.preview();}catch(error){input.setCustomValidity?.(error.message);input.reportValidity?.();}
    });
  }
  function addReminderRow({text="",due=""}={}){
    const row=document.createElement("div");row.className="reminder-row";
    function field(key,type,value){
      const label=document.createElement("label"),caption=document.createElement("span"),input=document.createElement("input");
      caption.dataset.i18n=key;caption.textContent=OMI18n.t(key);
      input.type=type;input.value=value;label.append(caption,input);row.append(label);watchReminderInput(input);
      return input;
    }
    const textInput=field("提醒内容","text",text),dueInput=field("截止时间","datetime-local",due);
    textInput.maxLength=10;textInput.setAttribute("aria-describedby","reminder-hint");
    dueInput.step="1";dueInput.max=deadlineMax;
    const remove=document.createElement("button");remove.type="button";remove.dataset.i18n="删除提醒";remove.textContent=OMI18n.t("删除提醒");row.append(remove);
    const entry={text:textInput,due:dueInput,remove};
    remove.addEventListener("click",()=>{row.remove();reminderRows=reminderRows.filter(item=>item!==entry);persist();hooks.preview();$("reminder-add").focus();});
    reminderRows.push(entry);$("reminder-more").append(row);return textInput;
  }
  function setReminderFields(items){
    const [first,...rest]=items;
    $("reminder-text").value=first?.text??"";$("reminder-due").value=first?.due??"";
    $("reminder-text").setCustomValidity?.("");$("reminder-due").setCustomValidity?.("");
    $("reminder-more").replaceChildren();reminderRows=[];rest.forEach(addReminderRow);
  }
  function setDeadlineMax(value){
    deadlineMax=value;$("reminder-due").max=value;
    for(const row of reminderRows)row.due.max=value;
  }
  function fields(p,previewDate=p.date){
    $("screen-content").value=p.content;$("screen-update").value=p.update;$("calendar-layout").value=String(p.country);$("calendar-language").value=p.language;
    $("photo-country").value=String(p.country);$("photo-language").value=p.language;
    $("sdk-month-style").value=String(p.style);$("calendar-date").value=previewDate;$("school-view").value=p.content==="day"?"day":"week";$("school-page").value=String(p.page+1);
    setReminderFields(reminders(p));
    $("gallery-source").value=$("photo-source").value=String(p.source);$("photo-fit").value=p.fit; // Rotation follows the connected device and explicit user choices only.
    $("calendar-date").disabled=p.update==="auto" && p.content!=="calendar";
    if(p.slot!==255 && !Array.from($("photo-slot").options||[]).some(o=>o.value===String(p.slot))){const o=document.createElement("option");o.value=String(p.slot);o.textContent="位置 "+p.slot;$("photo-slot").append(o);}
    $("photo-slot").value=p.slot===255?"":String(p.slot);
  }
  function restore(show=true){
    if(!hooks)return;fields(current());if(show)hooks.show(current().content);status();
  }
  function status(){
    if(!hooks)return;const p=capture(),saved=p.confirmed,same=saved?.signature===signature(hooks.read(),p),state=last||{};
    $("plan-state").textContent=tableDirty?"课表有未保存修改：请先保存表格，再应用或导出。":same?"最近确认 "+new Date(saved.at).toLocaleTimeString()+" · "+saved.name:hooks.read().screenProfile?"方案已在本机保存 · 有修改待应用":"初始方案 · 调整后自动保存";
    $("screen-apply").textContent=OMI18n.t(state.runtime?.bootId && saved?.bootId && state.runtime.bootId!==saved.bootId?"恢复方案到屏幕":p.update==="snapshot"?"发送当前画面":"应用并自动更新");
    const requiredSDK=OMProtocol.calendarStyleRevision(p.style);
    const scene=["calendar","photo-calendar","course","todo","stock"].includes(context),ready=state.ready&&!state.busy;
    $("screen-apply").hidden=!scene;$("screen-apply").disabled=!ready || !state.frame || (p.content==="reminder" && !reminders(p).some(row=>row.text.trim())) || tableDirty || (p.content==="calendar" && p.update==="auto" && state.regional && !state.regionSupported) || (p.content==="calendar" && !state.regional && p.update==="auto" && p.style>=9 && !(state.revision>=requiredSDK)) || (p.update==="auto" && (["day","week"].includes(p.content) && !state.school || p.content==="reminder" && !state.reminder)) || (p.content==="photo"&&!p.background);
    $("workspace-export").disabled=$("workspace-import").disabled=state.busy||tableDirty;
    $("course-frame").inert=!!state.busy;
    for(const id of ["screen-content","screen-update","calendar-layout","calendar-language","sdk-month-style","school-page","photo-country","photo-language","reminder-text","reminder-due"])$(id).disabled=!!state.busy;
    $("reminder-add").disabled=!!state.busy || reminderRows.length+1>=OMReminder.maxItems;
    $("reminder-remove").disabled=!!state.busy || (!p.reminderText && !p.reminderDue && !reminderRows.length);
    for(const row of reminderRows)row.text.disabled=row.due.disabled=row.remove.disabled=!!state.busy;
    $("screen-update-field").hidden=p.content==="calendar" || p.content==="stock";
    $("screen-update").disabled=!!state.busy || $("screen-update-field").hidden;
    $("calendar-date").disabled=!!state.busy || (p.update==="auto" && p.content!=="calendar");
    $("screen-update-note").textContent=OMI18n.t(p.update==="snapshot"?"将原样发送上方400×300画面，日期不会自行变化。":p.content==="calendar"&&p.style>=9&&state.ready&&!(state.revision>=requiredSDK)?"此款离线日历需要 SDK "+requiredSDK+"，请先升级固件。":p.content==="reminder"&&state.ready&&!state.reminder?"红底大字离线提醒需要 SDK 38。升级后可按设备时钟自动更新。": ["day","week"].includes(p.content)&&state.ready&&!state.school?"当前固件请选择“只发送静态画面”。升级到 SDK 16 后可离线换日。":"应用后由设备时钟离线更新，可关闭网页、断开蓝牙。需持续供电；重启后重新校时启用。");
    if(p.content==="calendar" && state.regional && p.update==="auto" && state.ready && !state.regionSupported)
      $("screen-update-note").textContent="此地区方案离线换日需要 SDK "+state.regionRevision+"，可在设置中升级。";
    $("screen-device-state").textContent=OMI18n.t(!state.ready?"设备未连接 · 预览是网页方案":state.runtime?.bootId&&saved?.bootId&&state.runtime.bootId!==saved.bootId?"设备已重新启动 · 网页方案保留，点击恢复":same?"设备已连接 · 最近一次应用已确认":"设备已连接 · 当前网页修改尚未发送");
  }
  function device(state){last=state;if(hooks)status();}
  function contextChanged(tab){
    context=tab;if(!hooks)return;
    const type=tab==="calendar"?"calendar":tab==="photo-calendar"?"photo":tab==="course"?$("school-view").value:tab==="todo"?"reminder":tab==="stock"?"stock":null;
    if(type && type!==$("screen-content").value){
      $("screen-content").value=type;
      if(type==="stock")$("screen-update").value="snapshot";
      else if(["calendar","photo","reminder"].includes(type)){$("screen-update").value="auto";$("calendar-date").value="";}
      persist();
    }
    if(tab==="course"&&!$("course-frame").getAttribute("src"))$("course-frame").src="timetable.html?embedded=1&v=0.8.42&h=f096045d8fbc";
    status();
  }
  function openCourse(day){
    pendingDay=integer(day,0,6)?day:null;
    const frame=$("course-frame");if(!frame.getAttribute("src"))frame.src="timetable.html?embedded=1&v=0.8.42&h=f096045d8fbc";
    sendSelection();
    frame.scrollIntoView?.({behavior:"smooth",block:"start"});
  }
  function sendSelection(){const p=capture(),date=p.date||CourseTable.formatDate(OMCalendar.localDate(OMCalendar.byId(p.country).code));$("course-frame").contentWindow?.postMessage({type:"elink-course-select",day:pendingDay,date,panel:$("preview-model").value==="2"?"three":"four"},location.origin);}
  function exportPlan(name="elink42-screen-plan.json"){
    if(tableDirty)throw Error("请先保存课表表格再导出方案");persist();hooks.download(name,OMFeatures.clone(hooks.read()));
  }
  function saveBeforeOTA(){
    if(tableDirty)throw Error('请先保存课表表格，再进行升级');
    persist();
    if(localStorage.getItem('om6626-workspace-v1')!==JSON.stringify(hooks.read()))throw Error('屏幕方案未能保存到本机，升级尚未开始。请先导出方案。');
  }
  async function importPlan(file){
    if(!file || file.size>6000000)throw Error("请选择不超过6MB的方案 JSON 文件");
    if(tableDirty)throw Error("请先保存课表表格再导入方案");
    const input=JSON.parse(await file.text());
    if(input?.format===OMRegional.format || input?.format===OMRegional.annualFormat ||
       (input && input.format===undefined && input.version===undefined && Array.isArray(input.entries))){
      let profile,year;
      const data=OMFeatures.clone(hooks.read());
      if(input.format===OMRegional.format)profile=input;
      else {
        const code=input.format===undefined?"CN":input.code;
        if(!OMRegional.validCode(code))throw Error("年度配置地区代码无效");
        const base=data.regionProfiles?.[code] || OMRegional.preset(code);
        year=input.year;
        profile={...base,years:{...base.years,[year]:OMRegional.annual(year,input.entries)}};
      }
      OMRegional.install(data,profile);
      if(hooks.read().regionProfiles?.[profile.code])hooks.download("elink42-before-region-import.json",OMFeatures.clone(hooks.read()));
      hooks.save(data);hooks.regionChanged(data.activeRegion,year);
      $("plan-state").textContent=profile.name+" · 地区方案已导入，点击应用后写入设备。";
      return year;
    }
    const next=parse(input,capture());exportPlan("elink42-screen-plan-before-import.json");hooks.save(next);tableDirty=false;restore();
    $("course-frame").removeAttribute("src");if(["day","week"].includes(current().content)){$("course-frame").src="timetable.html?embedded=1&v=0.8.42&h=f096045d8fbc";pendingDay=null;}
    $("plan-state").textContent="方案已导入到网页；原方案已导出备份。确认预览后再应用到设备。";
  }
  function confirmed(runtime,name,appliedSignature){
    const data=OMFeatures.clone(hooks.read()),p=capture();
    if(signature(data,p)!==appliedSignature){status();return;}
    p.confirmed={at:new Date().toISOString(),name,bootId:runtime?.bootId||0,signature:appliedSignature};data.screenProfile=p;hooks.save(data);status();
  }
  function setBackground(frame,model,slot,source,fit){
    const bytes=OMProtocol.imageBytes(frame,model);let text="";for(const byte of bytes)text+=String.fromCharCode(byte);
    const data=OMFeatures.clone(hooks.read()),p=capture();p.content="photo";p.slot=slot;p.source=Number(source);p.fit=fit;p.background={model,bytes:btoa(text),crc:OMProtocol.crc16(bytes)};data.screenProfile=p;hooks.save(data);restore();
  }
  function background(model){
    const p=capture();if(!p.background)return null;const b=p.background,bytes=Uint8Array.from(atob(b.bytes),c=>c.charCodeAt(0));
    const stored=b.model===5?{packed:bytes}:{black:bytes.slice(0,15000),red:bytes.slice(15000)};
    return b.model===model?stored:OMProtocol.planes(OMFeatures.process(OMProtocol.rgba(stored),model,OMFeatures.defaults().settings),false,model);
  }
  function paintBackground(canvas,model){
    const image=background(model);if(!image)return false;const rgba=OMProtocol.rgba(image),ctx=canvas.getContext("2d"),dst=ctx.getImageData(0,0,400,300),contain=capture().fit==="contain";
    for(let y=0;y<300;y++)for(let x=0;x<256;x++){
      const i=(y*400+x)*4;if(contain&&(y<54||y>=246)){dst.data.set([255,255,255,255],i);continue;}
      const sx=contain?Math.floor(x*400/256):x,sy=contain?Math.floor((y-54)*300/192):y;dst.data.set(rgba.subarray((sy*400+sx)*4,(sy*400+sx)*4+4),i);
    }
    ctx.putImageData(dst,0,0);return true;
  }
  function init(callbacks){
    hooks=callbacks;
    for(const id of ["reminder-text","reminder-due"])watchReminderInput($(id));
    $("reminder-add").addEventListener("click",()=>{
      if($("reminder-add").disabled)return;
      const input=addReminderRow();persist();input.focus();
    });
    $("reminder-remove").addEventListener("click",()=>{
      if($("reminder-remove").disabled)return;
      setReminderFields(reminders(capture()).slice(1));persist();hooks.preview();$("reminder-text").focus();
    });
    $("screen-content").addEventListener("change",()=>{if(["calendar","photo"].includes($("screen-content").value))$("screen-update").value="auto";const p=capture();fields(p);persist();hooks.show(p.content);if(["day","week"].includes(p.content))openCourse();});
    $("school-view").addEventListener("change",()=>{$("screen-content").value=$("school-view").value;persist();hooks.preview();});
    for(const id of ["screen-update","school-page","calendar-date","sdk-month-style","calendar-layout","calendar-language","photo-country","photo-language","photo-fit","photo-slot","gallery-source","auto-frequency"])
      $(id).addEventListener("change",()=>{
        if(id==="calendar-date" && $("screen-content").value==="calendar"){hooks.preview();return;}
        const p=capture();fields(p,p.content==="calendar"?$("calendar-date").value:p.date);persist();hooks.preview();
      });
    $("screen-apply").addEventListener("click",()=>hooks.apply(capture()));
    $("course-open-editor").addEventListener("click",()=>openCourse());
    $("course-frame").addEventListener("load",sendSelection);
    $("preview").addEventListener("click",e=>{
      if(!["calendar","photo-calendar","course"].includes(context))return;
      const rect=$("preview").getBoundingClientRect(),x=(e.clientX-rect.left)*400/rect.width,y=(e.clientY-rect.top)*300/rect.height;
      if(y>274){hooks.deviceSettings?.();$("device-details").open=true;$("device-details").scrollIntoView?.({behavior:"smooth"});}
      else if(context==="course"&&y>86){const p=capture(),date=p.date?CourseTable.dateValue(p.date):OMCalendar.localDate(OMCalendar.byId(p.country).code),day=p.content==="week"&&x>=74?Math.min(5,1+Math.floor((x-74)*5/314)):date.getDay();openCourse(day);}
      else{$("screen-date-settings").open=true;$("calendar-layout").focus();$("screen-date-settings").scrollIntoView?.({behavior:"smooth",block:"start"});}
    });
    window.addEventListener("message",e=>{if(e.origin!==location.origin||e.source!==$("course-frame").contentWindow)return;if(e.data?.type==="elink-course-draft"){tableDirty=!!e.data.dirty;status();}});
    window.addEventListener("storage",e=>{if(e.key==="om6626-workspace-v1"){hooks.refresh();hooks.preview();status();}});
    restore();
  }
  return {normalise,parse,current,capture,signature,persist,restore,device,context:contextChanged,init,exportPlan,importPlan,confirmed,setBackground,background,paintBackground,openCourse,saveBeforeOTA,reminders,setDeadlineMax,hasProfile:()=>!!hooks?.read().screenProfile,dirty:()=>tableDirty};
})();
