import {releaseChoices} from './local-connect-menu.js';

const labels={off:'',checking:'Проверяю текущий плеер и точное подключение…',
    'confirmation-required':'Требуется подтверждение паузы и отключения.',
    pausing:'Запрашиваю паузу у текущего плеера…',
    'checking-quiet':'Пауза подтверждена. Проверяю, что другой звук или запись не начались…',
    disconnecting:'Отправляю один запрос на отключение от Fedora…',
    refused:'Условия не подтверждены. Ничего не отправлено.',
    'pause-uncertain':'Результат паузы неизвестен. Команда отключения не отправлена.',
    'paused-not-disconnected':'Пауза подтверждена, команда отключения не отправлена.',
    'disconnect-uncertain':'Результат отключения неизвестен. Повтора не будет.',
    'disconnect-accepted-unverified':'BlueZ принял запрос на отключение. Подключение к другому устройству не подтверждено.',
};
const active=new Set(['checking','confirmation-required','pausing','checking-quiet','disconnecting']);
export function transferState(raw){
    if(typeof raw!=='string'||raw.length>8192)return null;
    try{
        const d=JSON.parse(raw),v=d?.active_transfer;
        return d.schema===1&&v&&Object.keys(v).length===2&&v.scope==='local-pause-then-disconnect'&&
            Object.hasOwn(labels,v.state)?v.state:null;
    }catch{return null;}
}
export class ActiveTransfer{
    constructor(ports){Object.assign(this,ports,{port:null,scope:null,job:null,state:null,allowed:false,dead:false});}
    update(port,raw,observer,epoch,allowed){
        const state=transferState(raw);
        const target=allowed?releaseChoices(observer,epoch)[0]:null;
        const replace=port!==this.port||!allowed||state===null;
        const j=this.job;
        if(j&&(replace||!j.sent&&(epoch!==j.epoch||target?.id!==j.target.id)))void this.cancel();
        if(!j&&replace&&this.port&&active.has(this.state)&&this.state!=='disconnecting')void this.cancel();
        Object.assign(this,{port,state,scope:target?{epoch,target}:null,allowed});
        this.view();
    }
    view(message=null){
        if(this.dead)return;
        const visible=!!(this.port&&this.allowed&&this.state!==null);
        this.render({target:visible&&!this.job&&!active.has(this.state)?this.scope?.target??null:null,
            cancel:visible&&(!!this.job||active.has(this.state))&&this.state!=='disconnecting',
            message:visible?(message??labels[this.state]):''});
    }
    valid(j){return !this.dead&&this.job===j&&this.allowed&&this.port===j.port&&this.scope?.epoch===j.epoch&&
        this.scope?.target.id===j.target.id&&this.now()<j.until;}
    async prepare(adapter){
        if(this.dead||!this.port||!this.allowed||this.state===null||this.job||active.has(this.state)||this.scope?.target.id!==adapter)return;
        const j={...this.scope,port:this.port,until:this.now()+15000};
        this.job=j;this.view(labels.checking);
        let token;
        try{token=await j.port.prepare(j.target.id,j.epoch);}catch{}
        if(typeof token!=='string'||!/^[0-9a-f]{32}$/.test(token)){
            if(this.job===j){this.job=null;this.view(labels.refused);}
            return;
        }
        if(!this.valid(j)){
            try{await j.port.cancel();}catch{}
            if(this.job===j){this.job=null;this.view();}return;
        }
        j.token=token;j.timer=this.schedule(j.until-this.now(),()=>{void this.cancel();});
        const close=this.modal({title:'Передать AirPods другому устройству?',
            description:j.target.label+'. Fedora один раз поставит текущий плеер на паузу. Только после подтверждённой паузы '
                +'и новой проверки, что нет активного звука или записи, Fedora отключит эту пару. Подключение к iPhone '
                +'или другому устройству не гарантируется. Даже если отключение не удастся, Fedora не возобновит воспроизведение сама.',
            button:'Поставить звук на паузу и отключить AirPods'},()=>{void this.confirm(j);},()=>{void this.cancel();});
        if(!close){await this.cancel();return;}
        if(!this.valid(j))close();else j.close=close;
    }
    async cancel(){
        const j=this.job,p=j?.port??this.port;
        this.job=null;j?.timer?.();j?.close?.();
        let ok=null;
        if(p&&(j?.token||active.has(this.state)))try{ok=await p.cancel();}catch{}
        this.view(ok===false?'Команда уже могла быть отправлена. Отмена не подтверждена.':null);
    }
    async confirm(j){
        if(!this.valid(j)||!j.token||j.sent)return;
        j.sent=true;j.timer?.();j.close?.();this.view(labels.checking);
        let ok;
        try{ok=await j.port.confirm(j.target.id,j.epoch,j.token);}catch{}
        if(this.job!==j)return;
        this.job=null;
        this.view(ok===false?labels.refused:ok!==true?'Результат запроса неизвестен. Повтора не будет.':null);
    }
    destroy(){this.dead=true;void this.cancel();}
}
