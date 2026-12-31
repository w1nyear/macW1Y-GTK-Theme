import {validMicEpoch} from './status.js';
const tags=new Set(['unavailable','available','confirmation-required','armed-unverified','stopped','stop-unconfirmed','arm-unconfirmed']);
const hex=s=>typeof s==='string'&&/^[a-f0-9]{32}$/.test(s);
export function hdTrialState(raw,epoch){
    if(typeof raw!=='string'||raw.length>8192||!validMicEpoch(epoch))return null;
    try{
        const s=JSON.parse(raw),h=s?.hd_trial;
        if(s?.schema!==1||s.lease_epoch!==epoch||s.attachment!=='connected'||s.observer_available!==true||
           !h||typeof h!=='object'||Object.keys(h).length!==3||!tags.has(h.state)||h.physical_duplex_verified!==false||
           !['unknown','bound-graph'].includes(h.source)||h.source==='bound-graph'&&h.state!=='armed-unverified')return null;
        return h;
    }catch{return null;}
}
export class HdTrialMenu{
    constructor(ports){Object.assign(this,ports);this.port=null;this.epoch=null;}
    update(port,raw,epoch,allowed){
        if(this.port!==port||this.epoch!==epoch||!allowed){
            if(this.job||this.status?.state==='armed-unverified')this.stop(false);
            this.note='';
        }
        this.port=port;this.epoch=epoch;this.allowed=allowed;
        this.status=allowed&&port?hdTrialState(raw,epoch):null;this.view();
    }
    view(){
        if(this.dead)return;
        const state=this.status?.state,armed=state==='armed-unverified';
        const notes={
            'stopped':'HD-тест остановлен.',
            'stop-unconfirmed':'Остановка не подтверждена. Повтора не будет; временный срок ограничен провайдером.',
            'arm-unconfirmed':'Включение HD не подтверждено. Повтора не будет.',
        };
        this.render({arm:state==='available'&&!this.job&&!this.stopping,stop:armed&&!this.stopping,
            sample:armed&&!this.sampling&&!this.stopping,
            message:armed?(this.status.source==='bound-graph'?
                'Привязанный HD-источник подтверждён в графе. Наличие звука и качество не проверены.':
                'Запрос HD принят. Микрофон и качество звука не подтверждены.'):(this.note||notes[state]||'')});
    }
    valid(j){return this.job===j&&this.port===j.port&&this.epoch===j.epoch&&this.allowed&&this.now()<j.until;}
    async arm(){
        if(this.dead||this.job||this.stopping||this.status?.state!=='available')return;
        const j={port:this.port,epoch:this.epoch,until:this.now()+12000};
        this.job=j;this.note='';this.view();
        try{
            const t=await j.port.prepare(j.epoch);
            if(!hex(t))return;
            if(!this.valid(j)){void j.port.stop(j.epoch);return;}
            j.secret=t;j.timer=this.schedule(j.until-this.now(),()=>this.stop(false));
            j.dialog=this.modal({title:'Временно включить HD-микрофон AirPods?',
                description:'До 45 секунд будет доступен отдельный источник для подключённых AirPods. Проверка не записывает звук и не меняет выход по умолчанию. Качество и одновременная работа микрофона со стерео не гарантированы.',
                button:'Разрешить один HD-тест'},()=>void this.confirm(j),()=>this.stop(false));
            if(!j.dialog||!this.valid(j))this.stop(false);
        }catch{}finally{if(this.job===j&&!j.dialog){this.job=null;this.note='Подготовка HD-теста не подтверждена.';}this.view();}
    }
    async confirm(j){
        if(!this.valid(j)||!j.secret||j.confirming)return;
        j.confirming=true;j.dialog?.();j.timer?.();
        try{
            const a=await j.port.confirm(j.epoch,j.secret);
            if(this.job===j)this.note=a===true?'Запрос HD принят, источник ещё не проверен.':'Включение HD не подтверждено. Повтора не будет.';
        }catch{if(this.job===j)this.note='Включение HD не подтверждено. Повтора не будет.';}
        finally{if(this.job===j)this.job=null;this.view();}
    }
    async sample(){
        if(this.sampling||this.stopping||this.status?.state!=='armed-unverified')return;
        const p=this.port,e=this.epoch;
        this.sampling=true;this.view();
        try{await p.refresh(e);}catch{}
        finally{this.sampling=false;this.view();}
    }
    stop(force){
        const j=this.job,p=j?.port??this.port,e=j?.epoch??this.epoch;
        this.job=null;j?.timer?.();j?.dialog?.();
        if((force||j?.secret||this.status?.state==='armed-unverified')&&p&&!this.stopping&&validMicEpoch(e)){
            this.stopping=true;
            void Promise.resolve(p.stop(e)).catch(()=>{}).finally(()=>{this.stopping=false;this.view();});
        }
        this.view();
    }
    destroy(){this.dead=true;this.stop(false);}
}
