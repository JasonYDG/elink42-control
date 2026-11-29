"use strict";
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.resolve(__dirname,'..'),context={TextEncoder,TextDecoder,Uint8Array,Uint8ClampedArray,DataView,atob,btoa,console};
const {Screen,F,P}=vm.runInNewContext(['i18n.js','features.js','planner.js','course-table.js','protocol.js','reminder-native.js','screen-workbench.js'].map(n=>fs.readFileSync(path.join(root,n),'utf8')).join('\n')+';({Screen:OMScreen,F:OMFeatures,P:OMProtocol})',context);
test('screen plan roundtrip preserves course/exam/layout/background and clears prior confirmation',()=>{
 const bytes=new Uint8Array(30000).fill(85),data=F.defaults();data.courses[0]='09:00 周末阅读';data.courses[1]='08:00 数学';data.exams=[{date:'2026-11-13',start:'09:00',end:'10:00',subject:'数学'}];data.examDays={'2026-11-13':'morning'};
 data.screenProfile={version:1,content:'week',update:'auto',country:2,language:'zh',style:4,page:1,source:1,slot:4,fit:'contain',frequency:3,background:{model:5,bytes:Buffer.from(bytes).toString('base64'),crc:P.crc16(bytes)},confirmed:{at:'2026-11-13T01:00:00Z',name:'ELINK42-4CB32B',signature:'1234',bootId:4}};
 const restored=Screen.parse(JSON.parse(JSON.stringify(data)));
 assert.equal(restored.courses[0],data.courses[0]);assert.equal(restored.exams[0].subject,'数学');assert.equal(restored.screenProfile.content,'week');assert.equal(restored.screenProfile.page,1);assert.equal(restored.screenProfile.background.bytes,data.screenProfile.background.bytes);assert.equal(restored.screenProfile.confirmed,null);assert.equal(restored.settings.calendarCountry,2);
});
test('bad plans fail before the saved workspace can be replaced',()=>{
 for(const patch of [{content:'unknown'},{update:'device-code'},{country:9},{page:1.5},{slot:45},{date:'2026-02-30'},{frequency:1},{background:{model:5,bytes:'x',crc:0}}])assert.throws(()=>Screen.normalise(patch));
 const data=F.defaults(),before=JSON.stringify(data);assert.throws(()=>Screen.parse({...data,screenProfile:{page:16}}));assert.equal(JSON.stringify(data),before);
});
test('old workspace remains importable and a different plan cannot appear already applied',()=>{
 const data=F.defaults();data.settings.calendarCountry=3;const restored=Screen.parse(data,{content:'day',page:1});assert.equal(restored.screenProfile.country,3);assert.equal(restored.screenProfile.content,'day');
 const p=Screen.normalise(),first=Screen.signature(data,p);data.courses[1]='08:00 英语';assert.notEqual(Screen.signature(data,p),first);assert.notEqual(Screen.signature(data,{...p,content:'week'}),first);
});
test('old reminder headings are ignored when importing a screen plan',()=>{
 const data=F.defaults();
 data.screenProfile={content:'reminder',reminderTitle:'放学提醒',reminderId:'meeting'};
 const p=Screen.parse(JSON.parse(JSON.stringify(data))).screenProfile;
 assert.equal(p.reminderTitle,undefined);
 assert.equal(p.reminderId,undefined);assert.equal(p.reminderText,'');
 assert.equal(p.update,'auto');
 const signature=Screen.signature(data,p);
 assert.equal(Screen.signature(data,Screen.normalise({...p,reminderTitle:'周末提醒'})),signature);
 data.settings.fontSize=20;assert.notEqual(Screen.signature(data,p),signature);
});

test('reminder deadlines preserve seconds and reject impossible dates',()=>{
 const normalise=reminderDue=>Screen.normalise({content:'reminder',reminderDue}).reminderDue;
 assert.equal(normalise('2028-02-29T23:59:37'),'2028-02-29T23:59:37');
 assert.equal(normalise('2026-11-29T09:30:00'),'2026-11-29T09:30');
 for(const value of ['2027-02-29T09:30:37','2026-11-31T09:30:37','2026-11-29T09:30:60'])
   assert.throws(()=>normalise(value));
});

test('screen plans keep the existing first reminder and validate each additional reminder',()=>{
 const data=F.defaults();
 data.screenProfile={content:'reminder',reminderText:'复诊',reminderDue:'2026-12-16T08:15',additionalReminders:[{text:'取药',due:'2026-12-17T09:00:45'}]};
 const profile=Screen.parse(data).screenProfile;
 assert.deepEqual(JSON.parse(JSON.stringify(Screen.reminders(profile))),[
   {text:'复诊',due:'2026-12-16T08:15'},{text:'取药',due:'2026-12-17T09:00:45'}]);
 assert.throws(()=>Screen.normalise({...profile,additionalReminders:[{text:'无效时间',due:'2026-02-29T09:00'}]}));
 assert.throws(()=>Screen.normalise({...profile,additionalReminders:Array(64).fill({text:'一条',due:''})}));
});
