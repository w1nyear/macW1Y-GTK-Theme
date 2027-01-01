import {validMicEpoch} from './status.js';
const validId=s=>typeof s==='string'&&/^[0-9a-f]{4}:[0-9a-f]{4}$/.test(s);
const tokenOK=s=>typeof s==='string'&&/^[0-9a-f]{32}$/.test(s);
const familyAck='I CONFIRM THIS EXACT CONNECTED PAIR IS MY AIRPODS PRO 2 MODEL A3047';
const familyModes=new Set(['interactive','readback-events']);
const modes=new Set(["interactive","readback-events","ear-session","hd-trial"]);
const states=new Set(['off','confirmation-required','starting','managed','unavailable']);
const stopLabels={
    'session-expired':'Сеанс службы завершился по времени.',
    'startup-timeout':'Служба не успела запуститься.',
    'confirmation-expired':'Время подтверждения истекло.',
    'bluetooth-scope-changed':'Подключение AirPods изменилось.',
    'provider-conflict':'Обнаружена другая служба AirPods.',
    'stopped-by-user':'Служба остановлена по запросу.',
    'scope-ended':'Сеанс службы завершён.',
};
function fromWire(raw){
    if(typeof raw!=='string'||raw.length>8192)return null;
    try {const d=JSON.parse(raw),v=d?.managed_provider;
        if(d?.schema!==1||!v||Array.isArray(v)||!states.has(v.state))return null;
        // Previously verified .40 managed interactive source omitted mode.
        const keys=Object.keys(v);
        const mode=keys.length===1?'interactive':v.mode;
        if(!keys.every(k=>['state','mode','family_attestation_eligible','stop_reason'].includes(k))||!modes.has(mode)||
            Object.hasOwn(v,'family_attestation_eligible')&&typeof v.family_attestation_eligible!=='boolean')return null;
        return {state:v.state,mode,family:v.family_attestation_eligible===true,epoch:d.lease_epoch,stop:typeof v.stop_reason==='string'&&Object.hasOwn(stopLabels,v.stop_reason)?v.stop_reason:null};
    }catch{return null;}
}
function adapter(status,epoch,family){
   if(!validMicEpoch(epoch)||status?.connectedEpoch!==epoch||status.deviceModel!=='A3047'&&!family)return null;
   const cards=status.deviceCards?.filter(d=>d?.connected===true);
   return cards?.length===1&&validId(cards[0].adapterId)?cards[0].adapterId:null;
}
export class ManagedProviderMenu{
    constructor(ports){Object.assign(this,ports);}
    update(port,raw,status,epoch,allowed){
        const wire=port&&allowed?fromWire(raw):null;
        const state=wire?.state??null,mode=wire?.mode??null;
        const family=!!(wire?.family&&wire.epoch===epoch&&familyModes.has(mode)&&
            status?.deviceModel===null&&typeof port?.confirmFamily==='function');
        const target=adapter(status,epoch,family);
        if(this.job&&(port!==this.job.port||!allowed|| mode!==null&&mode!==this.job.mode || !this.job.confirming&&
            (epoch!==this.job.epoch||target!==this.job.target||family!==this.job.family||!['off','confirmation-required'].includes(state))))this.cancel(false);
        if(this.port!==port||!allowed){
            if(this.port&&this.mode!=='interactive'&&['starting','managed'].includes(this.state))void this.stopPort(this.port);
            this.msg='';
        }
        Object.assign(this,{port,state,mode,epoch,target,allowed,family,stopReason:wire?.stop??null});this.view();
    }
    view(){
        const reason=!this.allowed?'session':!this.port?'port':!this.state?'status':
            !validMicEpoch(this.epoch)?'epoch':this.state==='unavailable'?'service':
            this.state==='off'&&!this.target?'eligibility':null;
        const unavailable={session:'Действие недоступно в текущем сеансе.',port:'GNOME не получил интерфейс службы AirPods.',
            status:'Нет подтверждённого статуса службы.',epoch:'Нет точной текущей привязки AirPods.',
            service:'Служба AirPods недоступна.',eligibility:'Подключённая пара не допущена к запуску службы.'};
        if(!this.dead)this.render({reason,start:this.state==='off'&&this.target!==null&&!this.job&&!this.stopping,
            stop:['starting','managed'].includes(this.state)&&!this.stopping,
            mode:this.mode,
            message:this.state==='managed'?(this.mode==='hd-trial'?
                'Служба готова. Для микрофона отдельно разрешите временный HD-тест.':this.mode==='ear-session'?
                'Служба готова. Обновите данные и отдельно разрешите фоновую автопаузу.':this.mode==='readback-events'?
                'Служба готова к чтению. Сеанс до 30 минут. Обновите данные, чтобы начать наблюдение.':
                'Служба готова. Сеанс до 30 минут. Обновите данные перед изменением настроек.'):
                this.state==='starting'?'Проверяю запуск службы и новую привязку AirPods…':stopLabels[this.stopReason]||this.msg||unavailable[reason]||''});
    }
    valid(j){return this.job===j&&this.port===j.port&&this.allowed&&this.target===j.target&&
        this.epoch===j.epoch&&this.family===j.family&&this.now()<j.until;}
    async prepare(){
        if(this.dead||this.job||this.stopping||this.state!=='off'||!this.target||!this.port)return;
        const j={port:this.port,mode:this.mode,family:this.family,target:this.target,epoch:this.epoch,until:this.now()+15000};
        this.job=j;this.msg='';this.view();
        try{
            const token=await j.port.prepare(j.target,j.epoch);
            if(!tokenOK(token))return;
            j.token=token;
            if(!this.valid(j)){await this.stopPort(j.port);return;}
            j.timer=this.schedule(j.until-this.now(),()=>this.cancel(false));
            const consent=j.family?{
                title:'Подтвердить, что подключены ваши AirPods Pro 2 A3047?',
                description:'Fedora распознала семейство устройства, но не точную модель и не прошивку. Подтвердите модель A3047 только для этой уже подключённой пары ('+
                    j.target+'). Это разрешает только запуск обычной службы на срок до 30 минут. Микрофон, HD и изменения настроек не разрешаются.',
                button:'Подтверждаю A3047 и запускаю службу',
            }:j.mode==='hd-trial'?{
                title:'Подготовить службу HD-теста AirPods?',
                description:'Проверенная служба будет подготовлена только для уже подключённых AirPods A3047 ('+j.target+
                    '). Это не включает микрофон и не разрешает запись. Для временного HD-теста понадобится отдельное подтверждение.',
                button:'Подготовить службу HD',
            }:j.mode==='ear-session'?{
                title:'Запустить службу для фоновой автопаузы AirPods?',
                description:'Проверенная служба до 30 минут читает события только у уже подключённой пары AirPods A3047 ('+j.target+
                    '). Сам запуск не разрешает паузу, возобновление, изменение настроек или микрофон. Затем отдельно обновите данные и подтвердите фоновый сеанс.',
                button:'Запустить чтение посадки',
            }:j.mode==='readback-events'?{
                title:'Запустить службу наблюдения AirPods?',
                description:'Служба до 30 минут читает данные уже подключённых AirPods A3047 ('+j.target+
                    '). Наблюдение за событиями начнётся после отдельного обновления данных. Настройки, звук и микрофон не управляются.',
                button:'Запустить чтение событий',
            }:{title:'Запустить службу настроек AirPods?',
                description:'Проверенная локальная служба запустится на срок до 30 минут только для уже подключённых AirPods A3047 ('+j.target+
                    '). Это не разрешает менять настройки. После запуска обновите данные и подтвердите каждое изменение отдельно.',
                button:'Запустить службу'};
            j.close=this.modal(consent,()=>void this.confirm(j),()=>{if(this.job===j)this.cancel(false);});
            if(!j.close||!this.valid(j))this.cancel(false);
        }catch{}finally{
            if(this.job===j&&!j.close){this.job=null;this.msg='Службу запустить не удалось.';}
            this.view();
        }
    }
    async confirm(j){
        if(!this.valid(j)||!j.token||j.confirming)return;
        j.confirming=true;j.timer?.();j.close?.();
        this.msg='Проверяю запрос на запуск…';this.view();
        try{
            const ok=j.family?await j.port.confirmFamily(j.target,j.epoch,j.token,familyAck):
                await j.port.confirm(j.target,j.epoch,j.token);
            if(this.job===j)this.msg=ok===true?'Запрос на запуск принят. Готовность ещё не подтверждена.':'Службу запустить не удалось.';
        }catch{if(this.job===j)this.msg='Запуск не подтверждён. Автоматического повтора не будет.';}
        finally{if(this.job===j)this.job=null;this.view();}
    }
    async stopPort(port){
        if(this.stopping||!port)return;
        this.stopping=true;this.view();
        try{await port.stop();}catch{}
        finally{this.stopping=false;this.view();}
    }
    cancel(explicit){
        const j=this.job;this.job=null;j?.timer?.();j?.close?.();
        if(explicit||j?.token)void this.stopPort(j?.port??this.port);
        if(explicit)this.msg='Запрос на остановку отправлен.';this.view();
    }
    // Locking the screen or toggling another extension also destroys this; only
    // the Stop button may stop the everyday provider that does the switching.
    destroy(){this.dead=true;this.cancel(this.mode!=='interactive'&&['starting','managed'].includes(this.state));}
}
