import {releaseChoices} from './local-connect-menu.js';

const labels={
    off:'',
    'confirmation-required':'Требуется отдельное подтверждение.',
    armed:'Разрешено одно локальное уведомление в течение 30 секунд.',
    checking:'Проверяю, нет ли активного звука или микрофона…',
    'dispatched-unverified':'Запрос на отключение отправлен. Результат пока неизвестен.',
    'accepted-unverified':'BlueZ принял запрос. Отключение и подключение к другому устройству не подтверждены.',
    uncertain:'Результат отключения неизвестен. Повтора не будет.',
    refused:'Условия не подтверждены. Повтора не будет.',
};
const active=new Set(['confirmation-required','armed','checking','dispatched-unverified']);
const cancelable=new Set(['confirmation-required','armed','checking']);
const tokenOk=x=>typeof x==='string'&&/^[0-9a-f]{32}$/.test(x);
export function noticeState(raw) {
    if(typeof raw!=='string'||raw.length>8192)return null;
    try {
        const d=JSON.parse(raw);
        const v=d?.notice_release;
        return d.schema===1&&v&&Object.keys(v).length===2&&v.authority==='local-account-only'&&
            Object.hasOwn(labels,v.state)?v.state:null;
    }catch{return null;}
}
const consent=target=>({
    title:'Разрешить одно отключение по локальному уведомлению?',
    description:target.label+'. На 30 секунд разрешается один запрос от этой учётной записи. '
        +'Уведомление может отправить настроенная быстрая команда или имитировать любой процесс этой учётной записи. '
        +'Это не подтверждение iPhone. Fedora может один раз отключить эту пару, если свежая проверка не видит звука '
        +'или записи; при неизвестном или занятом состоянии запрос отклоняется. Звук, начавшийся после проверки, '
        +'может прерваться. Подключение к iPhone и автоматический возврат не выполняются.',
    button:'Разрешить один запрос',
});
export class NoticeReleaseMenu {
    constructor(ports){Object.assign(this,ports,{port:null,state:null,scope:null,job:null,rev:0,allowed:false,dead:false,revoking:false,ownsGrant:false});}
    update(port,raw,observer,epoch,quiet,allowed){
        const status=noticeState(raw);
        const target=allowed&&epoch===quiet?releaseChoices(observer,epoch)[0]:null;
        const scope=target?{target,epoch}:null;
        const changed=port!==this.port||scope?.epoch!==this.scope?.epoch||scope?.target.id!==this.scope?.target.id;
        if(changed||status===null){
            // Best effort cancellation on the old owner; server separately fences epoch/owner/activity.
            if(this.job||this.ownsGrant&&(port!==this.port||status===null||active.has(status)))void this.cancel(true);
            this.rev++;
        }
        Object.assign(this,{port,state:status,scope,allowed});
        if(status&&!active.has(status)&&!this.job)this.ownsGrant=false;
        this.view();
    }
    blocksManual(){return !!(this.job||this.ownsGrant||this.revoking||active.has(this.state));}
    view(message=null){
        if(this.dead)return;
        const visible=!!(this.allowed&&this.port&&this.state!==null);
        this.render({target:visible&&this.scope&&!this.job&&!this.revoking&&!active.has(this.state)?this.scope.target:null,
            revoke:visible&&!this.revoking&&(cancelable.has(this.state)||
                (this.ownsGrant||!!this.job)&&this.state==='off'),message:visible?(message??labels[this.state]):''});
    }
    valid(job){
        return !this.dead&&this.job===job&&this.rev===job.rev&&this.port===job.port&&this.allowed&&
            this.scope?.epoch===job.epoch&&this.scope?.target.id===job.target.id&&this.now()<job.deadline;
    }
    async begin(id){
        const scope=this.scope;
        if(this.dead||!this.allowed||!scope||!this.port||this.state===null||this.job||this.revoking||
            active.has(this.state)||scope.target.id!==id)return;
        const j={...scope,port:this.port,rev:this.rev,deadline:this.now()+15000};
        this.job=j;this.view('Проверяю точную пару…');
        try {
            const t=await j.port.prepare(id,j.epoch);
            if(!tokenOk(t)){
                if(this.job===j){this.job=null;this.view('Разрешение не выдано.');}
                return;
            }
            if(!this.valid(j)){
                // An invalidated prepare can still allocate on the server, cancel it before rearm.
                try{await j.port.cancel();}catch{}
                if(this.job===j){this.job=null;this.view();}
                return;
            }
            j.token=t;
            j.stop=this.schedule(j.deadline-this.now(),()=>{void this.cancel();});
            const close=this.modal(consent(scope.target),()=>{void this.confirm(j);},()=>{void this.cancel();});
            if(!close){await this.cancel();return;}
            if(!this.valid(j))close();else{j.close=close;this.view();}
        }catch{
            if(this.job===j){this.job=null;this.view('Служба не ответила. Повтора не будет.');}
        }
    }
    async confirm(j){
        if(!this.valid(j)||!j.token||j.sent)return;
        j.sent=true;
        j.stop?.();j.close?.();
        this.view('Передаю отдельное разрешение…');
        let confirmed;
        try{confirmed=await j.port.confirm(j.target.id,j.epoch,j.token);}catch{}
        if(this.job!==j||this.rev!==j.rev)return;
        this.job=null;
        if(confirmed!==false)this.ownsGrant=true;
        // Transport failure may have delivered the request. Do not retry or imply it did not arm.
        this.view(confirmed===true?labels.armed:confirmed===false?'Разрешение не выдано.':
            'Не удалось подтвердить результат. Повтора не будет.');
    }
    async cancel(scopeLoss=false){
        const j=this.job,port=j?.port??this.port;
        if(!port||this.revoking||(!j&&!this.ownsGrant&&(scopeLoss||!cancelable.has(this.state))))return;
        this.rev++;this.revoking=true;
        j?.stop?.();j?.close?.();
        // Retain an invalidated pending prepare until it returns/cancels its possible late grant.
        if(j?.token||j?.sent)this.job=null;
        this.ownsGrant=false;
        this.view();
        let result=null;
        try{result=await port.cancel();}catch{}
        this.revoking=false;
        if(this.port===port&&this.state==='dispatched-unverified')this.view();
        else if(!scopeLoss&&this.port===port)this.view(result===true?'Локальное разрешение отозвано.':
            'Отмена не подтверждена. Повтора не будет.');
        else this.view();
    }
    destroy(){
        this.dead=true;
        if(this.job||this.ownsGrant)void this.cancel(true);
    }
}
