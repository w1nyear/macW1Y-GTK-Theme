import {validMicEpoch} from './status.js';
const states=new Set(['off','confirmation-required','armed','checking',
    'pause-accepted-unverified','uncertain','refused']);
const outcomes=new Map([
    ['pause-accepted-unverified','Запрос паузы принят плеером. Фактическая пауза не подтверждена.'],
    ['uncertain','Результат неизвестен: воспроизведение могло измениться. Повтора не будет.'],
    ['refused','Пауза не подтверждена службой. Повтора не будет.'],
]);
const resumePending=new Set(['resume-awaiting-paused','resume-armed','resume-checking']);
const resumeEnd=new Map([
    ['resume-accepted-unverified','Плеер принял команду продолжения. Звук не подтверждён. Повтора не будет.'],
    ['resume-uncertain','Результат неизвестен: воспроизведение могло продолжиться. Повтора не будет.'],
    ['uncertain','Результат запроса паузы неизвестен. Повтора не будет.'],
    ['refused','Условия паузы или продолжения не подтверждены. Повтора не будет.'],
]);
const copyPause={ title:'Автопауза при снятии AirPods?',
    description:'До 12 секунд один подтверждённый локальный плеер может получить паузу, если замечено снятие хотя бы одного AirPod. Это не непрерывное отслеживание: одновременное ручное действие может остаться незамеченным. Автовозобновления нет.',
    button:'Включить одну автопаузу' };
const copyResume={ title:'Пауза и продолжение при надевании AirPods?',
    description:'До 12 секунд служба может один раз поставить локальный плеер на паузу при снятии AirPods. Возобновление возможно один раз при надевании, только если служба сама запросила паузу, плеер сообщил о ней, и подтверждены прежние плеер, трек, поток и выход AirPods. При потере маршрута или замеченном ручном действии служба не продолжит звук. Незамеченное действие или смена выхода между проверкой и командой могут остаться незамеченными.',
    button:'Разрешить паузу и продолжение' };
export function wearPauseState(raw,epoch,resume=false){
    if(typeof raw!=='string'||raw.length>8192||!validMicEpoch(epoch))return null;
    try {
        const d=JSON.parse(raw),v=d?.provider_ear_autopause;
        return d?.schema===1&&d.observer_available===true&&d.attachment==='connected'&&
            d.lease_epoch===epoch&&d.iphone_state==='unknown'&&d.route_plan===null&&
            d.policy?.mode==='read-only'&&d.policy.authorized_intent===false&&v&&
            typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===1&&(states.has(v.state)||resume&&(resumePending.has(v.state)||resumeEnd.has(v.state)))?v.state:null;
    }catch{return null;}
}
const challengeOK=s=>typeof s==='string'&&/^[0-9a-f]{32}$/.test(s);
export class WearAutoPause {
    constructor(ports){Object.assign(this,ports,{port:null,scope:null,job:null,grant:null,stopping:0,preparing:0,backendState:null,outcome:null,dead:false});}
    eligible(){
        return !this.dead&&!!this.port&&!!this.scope&&validMicEpoch(this.scope.epoch)&&
            this.now()<this.scope.until&&this.scope.wearReady===true;
    }
    blocked(){return !!(this.job||this.grant||this.preparing||this.stopping);}
    armedState(state) {return ['armed','checking'].includes(state)||this.resume===true&&resumePending.has(state);}
    view(message=''){
        if(!this.dead)this.render({available:this.eligible()||!!this.grant,
            arm:this.eligible()&&this.backendState==='off'&&!this.job&&!this.grant&&!this.stopping&&!this.preparing&&(this.canBegin?.()??true),
            disarm:!!this.grant,message:message||this.outcome||''});
    }
    update(port,scope){
        if(this.port!==port||this.scope?.identity!==scope?.identity||(!scope?.wearReady&&(this.job||this.grant))){
            this.backendState=null;this.outcome=null;this.revoke(false);
        }
        this.port=port;this.scope=scope;
        this.view();
    }
    status(raw){
        this.backendState=this.scope&&this.port?wearPauseState(raw,this.scope.epoch,this.resume===true):null;
        const state=this.backendState;
        if(state===null){
            this.outcome=null;
            if(this.job||this.grant)this.revoke(false);
            this.view();return;
        }
        if(this.job?.confirming&&this.armedState(state))this.job.sawArm=true;
        if(this.grant&&this.armedState(state))this.grant.sawArm=true;
        const ending=this.resume===true?resumeEnd:outcomes;
        if(this.grant&&ending.has(state)&&this.grant.sawArm){
            this.grant.timer?.();this.grant=null;this.outcome=ending.get(state);this.view();return;
        }
        if(this.grant&&state==='off'){
            this.grant.timer?.();this.grant=null;this.view(this.resume?'Разрешение истекло. Повтора не будет.':'Автопауза завершена.');return;
        }
        if(this.grant&&state==='checking')this.view('Проверяю условия для одного запроса паузы…');
        else if(this.resume&&this.grant&&state==='resume-awaiting-paused')this.view('Ожидаю подтверждение паузы от плеера…');
        else if(this.resume&&this.grant&&state==='resume-armed')this.view('Пауза подтверждена. Ожидаю повторное надевание AirPods.');
        else if(this.resume&&this.grant&&state==='resume-checking')this.view('Проверяю условия для одной команды продолжения…');
        else this.view();
    }
    async stop(original) {
        if(!original||original.stopSent)return;
        original.stopSent=true;this.stopping++;
        try{await original.port.stop(original.epoch);}catch{}
        finally{this.stopping--;this.view();}
    }
    revoke(tell=true) {
        const j=this.job,g=this.grant;
        this.job=null;this.grant=null;
        j?.timer?.();j?.close?.();g?.timer?.();
        if(g||j?.challenge)void this.stop(g??j);
        if(tell)this.view(this.resume?'Разрешение отозвано. Уже отправленную команду нельзя отменить.':'Наблюдение для автопаузы закрыто. Воспроизведение не возобновляется.');
    }
    valid(j){
        return this.job===j&&this.eligible()&&this.port===j.port&&this.scope.identity===j.identity&&
            this.scope.epoch===j.epoch&&this.now()<j.until;
    }
    async prepare(){
        if(!this.eligible()||this.backendState!=='off'||this.job||this.grant||this.stopping||this.preparing||!(this.canBegin?.()??true))return;
        this.outcome=null;
        const j={port:this.port,identity:this.scope.identity,epoch:this.scope.epoch,
            until:Math.min(this.scope.until,this.now()+12000)};
        this.job=j;++this.preparing;this.view('Проверяю текущие AirPods и локальный плеер…');
        let message=this.resume?'Подготовить паузу и продолжение не удалось.':'Подготовить автопаузу не удалось.';
        try{
            const token=await j.port.prepare(j.epoch);
            if(!challengeOK(token))return;
            j.challenge=token;
            if(!this.valid(j)){await this.stop(j);return;}
            j.timer=this.schedule(j.until-this.now(),()=>this.revoke());
            const close=this.modal(this.resume?copyResume:copyPause,()=>{void this.confirm(j);},()=>{if(this.job===j)this.revoke();});
            if(!close){this.revoke();return;}
            if(this.job!==j||!this.valid(j))close();else j.close=close;
            message='';
        }catch{}finally{
            --this.preparing;
            if(this.job===j&&!j.close)this.job=null;
            if(this.job===j||!this.job&&!this.grant)this.view(this.scope?.identity===j.identity?message:'');
        }
    }
    async confirm(j){
        if(!this.valid(j)||!j.challenge||j.confirming)return;
        j.confirming=true;j.timer?.();j.close?.();
        const until=Math.min(this.scope.until,this.now()+12000);
        let message=this.resume?'Разрешение на паузу и продолжение не подтверждено.':'Автопауза не подтверждена.';
        try{
            const ack=await j.port.confirm(j.epoch,j.challenge);
            if(ack===true&&this.valid(j)&&this.now()<until){
                this.grant={...j,sawArm:j.sawArm||this.armedState(this.backendState),timer:this.schedule(until-this.now(),()=>this.revoke())};
                message=this.resume?'Пауза и продолжение разрешены на срок до 12 секунд.':'Автопауза разрешена до 12 секунд. Состояние плеера не подтверждено.';
                if(this.resume&&this.grant.sawArm&&resumeEnd.has(this.backendState)){
                    this.grant.timer?.();this.grant=null;this.outcome=resumeEnd.get(this.backendState);message='';
                }
            }else if(ack===true)await this.stop(j);
        }catch{}finally{
            if(this.job===j)this.job=null;
            this.view(this.grant?message:(this.scope?.identity===j.identity?message:''));
        }
    }
    destroy(){this.dead=true;this.revoke(false);}
}
