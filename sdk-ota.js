"use strict";
const OMSdkOTA=(()=>{
  const MAGIC="EL42OTA2",MAX=0x3C000;
  function crcUpdate(crc,bytes){for(const byte of bytes){crc^=byte;for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xEDB88320:0);}return crc>>>0;}
  const crc32=bytes=>(crcUpdate(0xFFFFFFFF,bytes)^0xFFFFFFFF)>>>0;
  function failure(message){const error=Error(OMI18n.t(message));error.code="OTA_PRECHECK";return error;}
  function checkRevision(revision){
    if(revision===30)throw failure("SDK 30 已撤回，请选择 SDK 31 或后续版本。");
  }
  async function parse(input){
    const bytes=input instanceof Uint8Array?input:new Uint8Array(input);
    if(bytes.length<268 || bytes.length>64+MAX || new TextDecoder().decode(bytes.subarray(0,8))!==MAGIC)
      throw failure("请选择独立 SDK 固件的 .e42ota 升级包。");
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),model=view.getUint32(8,true),revision=view.getUint32(12,true),size=view.getUint32(16,true);
    if(![2,5].includes(model) || revision<2 || revision>65535 || size!==bytes.length-64 ||
       view.getUint32(20,true)!==0x4000 || view.getUint32(60,true)!==crc32(bytes.subarray(0,60)))
      throw failure("升级包头或长度不正确，请重新取得完整文件。");
    checkRevision(revision);
    const image=bytes.slice(64),crc=view.getUint32(24,true);
    const digest=new Uint8Array(await crypto.subtle.digest("SHA-256",image));
    if(crc32(image)!==crc || digest.some((b,i)=>b!==bytes[28+i]))throw failure("升级包内容校验失败，没有向设备写入。");
    return {model,revision,size,crc,header:bytes.slice(0,64),image,sha256:Array.from(digest,b=>b.toString(16).padStart(2,"0")).join("")};
  }
  function supported(client){return OMProtocol.sdkBoard(client.board) && !!(client.sdkCapabilities&8) &&
    OMProtocol.hardware(client.board,client.config).kind !== "xl3n";}
  const minimumMillivolts=revision=>revision>=19?2800:2900;
  function requireVoltage(mv,revision){
    if(!mv)throw failure("未能读取有效电压，没有开始升级。请检查供电后重新读取设备信息。");
    const minimum=minimumMillivolts(revision);
    if(mv<minimum)throw failure(`当前 SDK ${revision} 实测 ${(mv/1000).toFixed(3)} V，最低 ${(minimum/1000).toFixed(2)} V；没有开始擦写。`);
  }
  async function request(client,op,data=[],allowFailed=false){
    const device=client.device;
    const seq=client.nextSequence(),bytes=Uint8Array.of(op,seq,...data);
    const reply=await client.request(bytes,b=>b[0]===0x70 && b[1]===seq,OMI18n.t("读取 SDK 升级回执"),15000);
    if(reply.length!==28 || reply[2]!==1 || reply[5]!==client.config.model || reply[3]>7)throw failure("升级回执格式不正确，已停止。");
    const view=new DataView(reply.buffer,reply.byteOffset,reply.byteLength);
    const value={state:reply[3],error:reply[4],model:reply[5],millivolts:view.getUint16(6,true),revision:view.getUint32(8,true),
      received:view.getUint32(12,true),crc:view.getUint32(16,true),size:view.getUint32(20,true),runningCrc:view.getUint32(24,true)};
    if(client.device===device)client.setVoltage?.(value.millivolts);
    client.sdkOtaState={...value,command:op,reply:Array.from(reply,b=>b.toString(16).padStart(2,'0')).join('')};
    if(value.state===7){
      client.log?.(describe(client.sdkOtaState));
      if(allowFailed)return value;
      let reason=value.error;
      if(reason===3 && op===0x61 && client.ready && client.device===device && device?.gatt.connected){
        // Older receivers checked the gallery before the boot record and shared one error code.
        try{await client.storageState(false);reason=10;}
        catch(error){if(error.code==="DISPLAY_NOT_READY")reason=9;}
      }
      let message=({1:`电压低于当前固件的 ${(minimumMillivolts(value.revision)/1000).toFixed(2)} V 门限，升级已停止。请稳定供电后重试。`,
      2:"升级包或当前状态不匹配，已停止。",3:"暂存区或启动记录不兼容，旧数据已保留。请先备份并核对布局。",
      4:"升级数据位置不一致，已停止发送；不会自动重传。",5:"闪存写入或读回失败，升级已停止。",
      6:"设备核对镜像失败，原应用仍保留。",7:"升级提交未确认，请核对设备状态，不要重复提交。",
      8:"升级等待超时，已停止。请重新连接并核对状态。",9:"设备无法挂载内部图库，升级已停止。请保留已有图片和操作记录。",
      10:"设备未确认可用的升级分区或启动记录，已在擦除前停止。",
      11:"升级暂存区已有数据，已在擦除前停止。请先备份设备数据。"}[reason]||"设备升级出错，操作已停止。");
      if(reason===5 && value.millivolts>0 && value.millivolts<minimumMillivolts(value.revision))message=`设备返回闪存错误，同时实测 ${(value.millivolts/1000).toFixed(3)} V 低于当前 ${(minimumMillivolts(value.revision)/1000).toFixed(2)} V 门限；旧固件可能覆盖了低压错误，尚不能据此判定闪存故障。请稳定供电后核对。`;
      const error=failure(`SDK ${value.revision} · ${value.model===2?"SSD1619":"JD79668"} · ${OMI18n.t(message)}`);error.otaState=client.sdkOtaState;throw error;
    }
    return value;
  }
  function describe(s){return `SDK ${s.revision} · ${s.model===2?'SSD1619':'JD79668'} · 升级状态=${s.state}，错误=${s.error}，已接收=${s.received}/${s.size} B，电压=${s.millivolts?s.millivolts+' mV':'未知'}，查询命令=0x${s.command.toString(16)}，回执=${s.reply}`;}
  async function inspect(client){
    if(!client.ready || !supported(client))throw failure('请先连接支持独立 OTA 的 SDK 设备。');
    return client.operation(async()=>{await request(client,0x60,[],true);return client.sdkOtaState;});
  }
  async function wait(client,wanted,progress){
    const deadline=Date.now()+70000;
    while(Date.now()<deadline){
      const state=await request(client,0x60);
      if(state.state===wanted)return state;
      if(![1,2,4].includes(state.state))throw failure("设备升级状态发生变化，已停止。");
      progress?.(wanted===3?1:98,OMI18n.t(wanted===3?"正在准备独立升级暂存区…":"设备正在读回核对镜像…"));
      await client.pause(50);
    }
    throw failure("设备准备或校验超时；原应用仍保留，请重新连接核对。");
  }
  async function transfer(client,pkg,progress){
    checkRevision(pkg.revision);
    const device=client.device;
    if(!supported(client) || pkg.model!==client.config?.model || pkg.revision<client.sdkRevision)
      throw failure("升级包与当前 SDK 版本或屏型不匹配，没有开始写入。");
    return client.operation(async()=>{
      client.otaActive=true;client.update();
      let phase='开始前检查';
      try{
        if(client.deviceInfoSupported){
          const info=await client.readDeviceInfo();requireVoltage(info?.millivolts,client.sdkRevision);
        }
        await client.waitForDisplay();
        if(client.ensureTransferCapacity)await client.ensureTransferCapacity();
        else await client.initialize();
        if(client.payload<66 || client.reportedPayload<28)throw failure("本连接传输容量不足，请使用支持 MTU 协商的浏览器重新连接。");
        const before=await request(client,0x60,[],true);
        requireVoltage(before.millivolts,before.revision);
        if(before.state!==0 && before.state!==7)throw failure("设备有未结束的升级，请先核对状态或手动取消。");
        if(before.state===7)client.log?.('已读取上次未提交的失败记录；本次点击开始新的升级。');
        phase='准备暂存区';await request(client,0x61,pkg.header);await wait(client,3,progress);
        phase='传输固件';
        let crc=0xFFFFFFFF;
        const began=Date.now();
        for(let off=0;off<pkg.image.length;){
          const data=pkg.image.subarray(off,off+client.payload-6),offset=new Uint8Array(4);
          new DataView(offset.buffer).setUint32(0,off,true);
          const state=await request(client,0x62,[...offset,...data]);crc=crcUpdate(crc,data);off+=data.length;
          if(state.state!==3 || state.received!==off || state.crc!==((crc^0xFFFFFFFF)>>>0))throw failure("设备接收位置或 CRC 未确认，已停止，不会自动重发。");
          const elapsed=(Date.now()-began)/1000,rate=off/elapsed;
          const speed=elapsed>=1?" · "+(rate/1024).toFixed(2)+" KiB/s · ETA "+Math.ceil((pkg.size-off)/rate)+" s":"";
          progress?.(Math.floor(off/pkg.size*96)+2,OMI18n.t("正在传输 SDK 固件，图库保持原样")+speed);
        }
        phase='完整镜像读回校验';await request(client,0x63);await wait(client,5,progress);
        phase='提交升级';
        const committed=await request(client,0x64);
        if(committed.state!==6)throw failure("升级提交未确认，请核对设备状态，不要重复提交。");
        return {device,model:pkg.model,revision:pkg.revision,crc:pkg.crc,identityChange:before.revision<11 && pkg.revision>=11};
      }catch(error){if(error.otaState)error.message+='（阶段：'+phase+'）';throw error;}
      finally{client.otaActive=false;client.update();}
    });
  }
  async function confirmBoot(client,receipt,progress){
    if(client.device!==receipt.device)throw failure("升级期间目标设备发生变化，已停止");
    client.disconnect();progress?.(99,OMI18n.t("已提交，正在等待设备重启并核对版本…"));
    await new Promise(resolve=>setTimeout(resolve,2500));
    await client.connect(receipt.device);
    return verifyBoot(client,receipt,receipt.device,progress);
  }
  async function confirmRestoredAddress(client,receipt,progress){
    const device=client.device;
    if(!receipt.identityChange || !supported(client) || client.config?.model!==receipt.model || client.sdkRevision!==(receipt.revision & 0xFF))
      throw failure("所选屏幕的型号或版本与刚提交的升级不符。");
    const info=await client.operation(()=>client.readDeviceInfo());
    if(!info?.mac || info.mac==="01:BF:66:26:A1:00")
      throw failure("尚未读到更新后的蓝牙地址，请重新连接屏幕。");
    const name=device.name;
    const formattedName = receipt.revision >= 35 ? /^ELINK42-[0-9A-F]{6}$/i : /^ELINK42-[34]C[0-9A-F]{4}$/i;
    if(formattedName.test(name) && name.toUpperCase()!==OMProtocol.sdkDeviceName(receipt.revision, receipt.model, info.mac))
      throw failure("设备广播名与读回的地址不符，请重新选择屏幕。");
    return verifyBoot(client,receipt,device,progress);
  }
  async function verifyBoot(client,receipt,device,progress){
    // The identity notification carries one revision byte; the OTA receipt below carries the full value.
    if(client.device!==device || !supported(client) || client.config?.model!==receipt.model || client.sdkRevision!==(receipt.revision & 0xFF))
      throw failure("重启后的固件内容尚未确认。没有重新发送升级，请核对设备。");
    const state=await client.operation(async()=>{
      if(receipt.sdkMigration)await client.waitForDisplay();
      else await client.initialize();
      const state=await request(client,0x60);
      if(state.state!==0 || state.error!==0 || state.model!==receipt.model || state.revision!==receipt.revision || state.runningCrc!==receipt.crc)
        throw failure("重启后的固件内容尚未确认。没有重新发送升级，请核对设备。");
      if(receipt.sdkMigration){
        if(receipt.revision!==21 || !(client.sdkCapabilities&1024))throw failure("迁移固件未提供图库初始化保护，已停止；请保留数据。");
        let reply;
        for(let page=0;page<64;page++){
          const seq=client.nextSequence();
          reply=await client.request(Uint8Array.of(0x24,0x54,seq,1),b=>b[0]===0x5E&&b[1]===seq,"核对迁移图库及升级区");
          if(client.device!==device || reply.length!==8 || reply[2]!==1 || reply[3]!==receipt.model || reply[4]!==21 || reply[5]!==0 || ![1,2].includes(reply[6]) || reply[7]<44)
            throw failure("迁移图库或升级区初始化尚未确认；保留数据，未自动重发。");
          if(reply[6]===1)break;
          progress?.(99,"正在逐页初始化迁移后的升级区；请保持供电");await client.pause(20);
        }
        if(reply[6]!==1)throw failure("迁移初始化未在限定步骤内完成，已停止。");
        client.reportedPayload=reply[7];client.payload=Math.min(reply[7],client.transferPayload||244);
        const gallery=await client.storageState(false);
        if(gallery.photoCount!==10 || !gallery.applicationSlots?.length)throw failure("迁移后的照片区或应用区未确认，已停止。");
        for(const slot of gallery.availableSlots){const row=await client.slotMetadata(slot,false);if(row.valid)throw failure("迁移图库不是已确认的空目录，已停止以保留数据。");}
      }
      return state;
    });
    if(client.device!==device || !client.ready || !device.gatt.connected ||
       state.state!==0 || state.error!==0 || state.model!==receipt.model || state.revision!==receipt.revision || state.runningCrc!==receipt.crc)
      throw failure("重启后的固件内容尚未确认。没有重新发送升级，请核对设备。");
    client.log("重启读回："+(state.model===2?"SSD1619":"JD79668")+" · SDK "+state.revision+" · CRC32 "+state.runningCrc.toString(16).toUpperCase().padStart(8,"0"));
    progress?.(100,OMI18n.t(receipt.sdkMigration?"已核对 SDK21、应用 CRC 和图库卡槽；高风险试用，仍待实机确认。":"升级完成，已读回版本及应用 CRC；图库仍保留。"));return state;
  }
  async function abort(client){return client.operation(async()=>{const state=await request(client,0x65);if(state.state!==0)throw failure("升级已经提交，不能取消。请等待重启并核对设备。");return state;});}
  return {parse,crc32,supported,minimumMillivolts,request,transfer,confirmBoot,confirmRestoredAddress,abort,inspect,describe};
})();
