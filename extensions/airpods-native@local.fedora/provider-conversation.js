import {readback} from './provider-readback.js';
import {validMicEpoch} from './status.js';

const states=new Set(['off','checking','confirmation-required','confirmed','unconfirmed','refused','busy-other']);
const messages={
    off:'','busy-other':'',checking:'Проверяю состояние наушников…','confirmation-required':'Требуется подтверждение.',
    confirmed:'Наушники подтвердили изменение настройки.',
    unconfirmed:'Изменение могло произойти, но не подтверждено. Повтора до нового тестового сеанса не будет.',
    refused:'Не удалось подтвердить допустимость изменения. Команда не отправлена.',
};
export const modeLabels={off:'Выкл.',anc:'Шумоподавление',transparency:'Прозрачность',adaptive:'Адаптивный режим'};
export function controlView(raw,epoch,listening=false){
    if(typeof raw!=='string'||raw.length>8192||!validMicEpoch(epoch))return null;
    try{
        const d=JSON.parse(raw),c=d?.[listening?"provider_listening_control":"provider_conversation_control"];
        if(d?.schema!==1||d.lease_epoch!==epoch||d.provider_guard?.status!=='foreign-provider-present'||
            !c||Object.keys(c).length!==3||!states.has(c.state))return null;
        const data=readback(raw,epoch);
        if(listening&&c.scope==='supervised-dynamic-listening-only'){
            if(!Array.isArray(c.choices)||c.choices.length>3||new Set(c.choices).size!==c.choices.length||
                !c.choices.every(m=>Object.hasOwn(modeLabels,m)))return null;
            const current=data?.media?.current??'unknown';
            const choices=(!data||current==='unknown'||c.state==='unconfirmed'||c.choices.some(m=>
                m===current||!data.media.allowed.includes(m)))?[]:c.choices;
            return {target:choices.length===1?choices[0]:null,choices,state:c.state};
        }
        if(c.scope!==(listening?'supervised-listening-only':'supervised-conversation-only')||
            !(listening?[null,...Object.keys(modeLabels)]:[null,'on','off']).includes(c.desired))return null;
        const current=data?.media?.configured;
        const exact=listening?data?.media?.current!=='unknown'&&data?.media?.current!==c.desired&&data?.media?.allowed.includes(c.desired):
            current!=='unknown'&&c.desired===({'on':'off','off':'on'})[current];
        const target=data&&exact&&c.state!=='unconfirmed'?c.desired:null;
        return {target,choices:target?[target]:[],state:c.state};
    }catch{return null;}
}
export class ProviderConversation {
    constructor(ports){Object.assign(this,ports,{port:null,epoch:null,peer:null,visible:false,scope:null,job:null,dead:false,locked:false});}
    update(port,raw,epoch,peer,allowed){
        const data=controlView(raw,epoch,this.listening===true);
        const visible=!!(port&&allowed&&typeof peer==='string'&&/^:[0-9]+\.[0-9]+$/.test(peer)&&data);
        const choices=visible?data.choices:[];
        const mismatch=port!==this.port||peer!==this.peer||epoch!==this.epoch||!visible;
        if(mismatch&&this.job)this.cancel();
        if(port!==this.port||peer!==this.peer)this.locked=false;
        if(!mismatch&&this.job&&!this.job.sent&&!choices.includes(this.job.target))this.cancel();
        Object.assign(this,{port,epoch,peer,visible,scope:data});
        this.view();
    }
    view(msg=null){
        if(this.dead)return;
        const targets=this.visible&&!this.locked&&!this.job&&this.scope&&
            !['checking','confirmation-required','unconfirmed','busy-other'].includes(this.scope.state)?this.scope.choices:[];
        this.render({target:targets.length===1?targets[0]:null,targets,msg:this.visible?(msg??messages[this.scope.state]):''});
    }
    active(j){return !this.dead&&this.job===j&&this.visible&&this.port===j.port&&this.epoch===j.epoch&&
        this.peer===j.peer&&this.now()<j.until;}
    async prepare(mode=this.scope?.target){
        if(this.dead||this.locked||this.job||!this.visible||!this.scope?.choices?.includes(mode)||['checking','confirmation-required','unconfirmed','busy-other'].includes(this.scope.state))return;
        const j={port:this.port,epoch:this.epoch,peer:this.peer,target:mode,until:this.now()+15000};
        this.job=j;this.view('Проверяю точное подключение…');
        let key=null;
        try{key=await j.port.prepare(j.epoch,j.target);}catch{}
        if(typeof key!=='string'||!/^[a-f0-9]{32}$/.test(key)){
            if(this.job===j){this.job=null;this.view('Изменение недоступно.');}
            return;
        }
        if(!this.active(j)||!this.scope?.choices?.includes(j.target)){
            try{await j.port.cancel();}catch{}
            if(this.job===j){this.job=null;this.view();}return;
        }
        j.key=key;
        if(this.listening||this.direct?.())return this.confirm(j);
        j.timer=this.schedule(j.until-this.now(),()=>this.cancel());
        const verb=j.target==='on'?'Включить':'Выключить';
        const choice={title:`${verb} распознавание разговора?`,
            description:'Только настройка этой пары AirPods в контролируемом сеансе. Fedora не будет регулировать громкость, включать запись или переключать устройства.',
            button:verb};
        const close=this.modal(choice,()=>{void this.confirm(j);},()=>this.cancel());
        if(!close){this.cancel();return;}
        if(this.job!==j)close();else j.close=close;
    }
    cancel(){
        const j=this.job;
        if(!j)return;
        this.job=null;j.timer?.();j.close?.();
        if(j.sent)this.locked=true;
        if(j.key)try{void Promise.resolve(j.port.cancel()).catch(()=>{});}catch{}
        this.view(j.sent?messages.unconfirmed:'');
    }
    async confirm(j){
        if(!this.active(j)||!this.scope?.choices?.includes(j.target)||!j.key||j.sent)return;
        j.sent=true;j.timer?.();j.close?.();
        this.view(messages.checking);
        let result;
        try{result=await j.port.confirm(j.epoch,j.target,j.key);}catch{}
        if(this.job!==j)return;
        this.job=null;
        const outcome=['confirmed','refused'].includes(result)?result:'unconfirmed';
        if(outcome==='unconfirmed')this.locked=true;
        this.view(messages[outcome]);
    }
    destroy(){this.dead=true;this.cancel();}
}
