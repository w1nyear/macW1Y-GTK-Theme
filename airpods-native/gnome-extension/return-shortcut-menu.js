import {connectChoices} from './local-connect-menu.js';

const labels={
    off:'',
    'confirmation-required':'Требуется отдельное подтверждение.',
    armed:'Разрешён один ручной запрос возврата от этой учётной записи в течение 30 секунд.',
    checking:'Проверяю сохранённую отключённую пару…',
    'dispatched-unverified':'Запрос на подключение отправлен. Результат пока неизвестен.',
    'accepted-unverified':'BlueZ принял запрос. Подключение не подтверждено.',
    uncertain:'Результат подключения неизвестен. Повтора не будет.',
    refused:'Условия не подтверждены. Повтора не будет.',
};
const active=new Set(['confirmation-required','armed','checking','dispatched-unverified']);
const cancelable=new Set(['confirmation-required','armed','checking']);
const tokenOk=x=>typeof x==='string'&&/^[0-9a-f]{32}$/.test(x);
export function returnState(raw) {
    if(typeof raw!=='string'||raw.length>8192)return null;
    try {
        const d=JSON.parse(raw);
        const v=d?.return_shortcut;
        return d.schema===1&&v&&Object.keys(v).length===2&&v.authority==='local-account-user-operated'&&
            Object.hasOwn(labels,v.state)?v.state:null;
    }catch{return null;}
}
const consent=target=>({
    title:'Разрешить один ручной возврат AirPods к Fedora?',
    description:target.label+'. В течение 30 секунд один запрос может отправить вручную запущенная быстрая команда '
        +'или любой процесс вашей учётной записи. Состояние iPhone неизвестно; звук или звонок на нём может прерваться. '
        +'Fedora будет запрашивать только подключение точной сохранённой отключённой пары A3047. '
        +'Это не автоматическое переключение Apple и не доказательство состояния телефона. Без повторов.',
    button:'Разрешить один ручной запрос',
});
export class ReturnShortcutMenu {
    constructor(ports){Object.assign(this,ports,{port:null,state:null,choices:[],signature:null,job:null,rev:0,allowed:false,dead:false,revoking:false,ownsGrant:false});}
    update(port,raw,observer,allowed){
        const status=returnState(raw);
        const choices=allowed&&!observer?.deviceCards?.some(d=>d?.connected===true)?connectChoices(observer):[];
        const signature=JSON.stringify(choices.map(d=>d.id).sort());
        const changed=port!==this.port||signature!==this.signature||allowed!==this.allowed;
        if(changed||status===null){
            // Best effort cancellation on the old owner; server separately fences epoch/owner/activity.
            if(this.job||this.ownsGrant&&(port!==this.port||status===null||active.has(status)))void this.cancel(true);
            this.rev++;
        }
        Object.assign(this,{port,state:status,choices,signature,allowed});
        if(status&&!active.has(status)&&!this.job)this.ownsGrant=false;
        this.view();
    }
    blocksManual(){return !!(this.job||this.ownsGrant||this.revoking||active.has(this.state));}
    view(message=null){
        if(this.dead)return;
        const visible=!!(this.allowed&&this.port&&this.state!==null);
        this.render({choices:visible&&!this.job&&!this.revoking&&!active.has(this.state)?this.choices:[],
            revoke:visible&&!this.revoking&&(cancelable.has(this.state)||
                (this.ownsGrant||!!this.job)&&this.state==='off'),message:visible?(message??labels[this.state]):''});
    }
    valid(job){
        return !this.dead&&this.job===job&&this.rev===job.rev&&this.port===job.port&&this.allowed&&
            this.choices.some(c=>c.id===job.target.id)&&this.now()<job.deadline;
    }
    async begin(id){
        const target=this.choices.find(c=>c.id===id);
        if(this.dead||!this.allowed||!target||!this.port||this.state===null||this.job||this.revoking||
            active.has(this.state))return;
        const j={target,port:this.port,rev:this.rev,deadline:this.now()+15000};
        this.job=j;this.view('Проверяю точную пару…');
        try {
            const t=await j.port.prepare(id);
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
            const close=this.modal(consent(target),()=>{void this.confirm(j);},()=>{void this.cancel();});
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
        try{confirmed=await j.port.confirm(j.target.id,j.token);}catch{}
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
