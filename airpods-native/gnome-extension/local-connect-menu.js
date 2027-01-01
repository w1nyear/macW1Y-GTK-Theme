import {validMicEpoch} from './status.js';
const usb=id=>typeof id==='string'&&/^[0-9a-f]{4}:[0-9a-f]{4}$/.test(id);
const chooseLabel=id=>({'0b05:17cb':'Broadcom','0bda:a728':'Realtek'})[id]??'USB Bluetooth';
export function connectChoices(state) {
    if(!Array.isArray(state?.deviceCards))return [];
    return state.deviceCards.flatMap(d=>d?.connected===false&&usb(d.adapterId)&&
        state.deviceCards.filter(o=>o?.adapterId===d.adapterId).length===1?
        [{id:d.adapterId,label:chooseLabel(d.adapterId)+' · '+d.adapterId}]:[]);
}
export function releaseChoices(state,epoch) {
    if(!validMicEpoch(epoch)||state?.connectedEpoch!==epoch||
        state.deviceModel!=='A3047'||!Array.isArray(state.deviceCards))return [];
    const connected=state.deviceCards.filter(d=>d?.connected===true);
    if(connected.length!==1)return [];
    const id=connected[0].adapterId;
    return usb(id)&&state.deviceCards.filter(d=>d?.adapterId===id).length===1?
        [{id,label:chooseLabel(id)+' · '+id}]:[];
}
const releaseCopy=target=>({
    title:'Освободить AirPods для другого устройства?',
    description:target.label+'. Fedora разорвёт локальное Bluetooth-подключение этой пары, включая её профили. Звук может прерваться, а Fedora может сменить выход. Подключение к iPhone или другому устройству не гарантируется.',
    button:'Отключить AirPods от Fedora',
});
const stamp=(state,epoch)=>JSON.stringify([epoch??null,
    state?.deviceCards?.map(d=>[d?.adapterId,d?.connected]).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)))??[],
    state?.deviceModel==='A3047']);
export class LocalConnectMenu {
    constructor(ports){Object.assign(this,ports,{port:null,allowed:false,choices:[],key:null,job:null,revision:0,dead:false});}
    view(message=''){
        if(!this.dead)this.render({choices:this.port&&this.allowed&&!this.job?this.choices:[],
            message:message||this.unavailable||''});
    }
    update(port,state,epoch,allowed,unavailable=null){
        const key=stamp(state,epoch);
        if(port===this.port&&this.key===key&&this.allowed===allowed&&this.unavailable===unavailable)return;
        this.revoke();
        Object.assign(this,{port,key,allowed,epoch,unavailable,choices:this.release?releaseChoices(state,epoch):connectChoices(state)});this.view();
    }
    async revoke(){
        ++this.revision;
        const t=this.job;
        t?.stop?.();t?.close?.();
        if(t?.challenge&&!t.sent&&!t.revoking){
            t.revoking=true;
            try{await t.port.cancel();}catch{}
            if(this.job===t){this.job=null;this.view();}
        }
    }
    valid(t){return !this.dead&&this.job===t&&this.revision===t.rev&&this.port===t.port&&
        this.allowed&&this.now()<t.until&&this.choices.some(c=>c.id===t.target.id);}
    async choose(id){
        const target=this.choices.find(t=>t.id===id);
        if(this.dead||!this.port||!this.allowed||this.job||!target)return;
        const t={target,port:this.port,epoch:this.epoch,rev:this.revision,until:this.now()+15000};
        this.job=t;this.view(this.release?'Проверяю, простаивает ли точное подключение…':'Проверяю сохранённую пару…');
        let message=this.release?'Простой AirPods не подтверждён. Ничего не отключено.':'Сохранённая отключённая пара не подтверждена.';
        try{
            const c=await t.port.prepare(...(this.release?[id,t.epoch]:[id]));
            if(typeof c!=='string'||!/^[0-9a-f]{32}$/.test(c))return;
            if(!this.valid(t)){try{await t.port.cancel();}catch{}return;}
            t.challenge=c;
            t.stop=this.schedule(t.until-this.now(),()=>this.revoke());
            const close=this.modal(this.release?releaseCopy(target):{
                title:'Подключить AirPods к Fedora?',
                description:target.label+'. Подключается только сохранённая отключённая пара. Обычная политика Fedora может сменить профиль или активный выход. Служба не задаёт выход напрямую; состояние iPhone неизвестно.',
                button:'Подключить AirPods',
            },()=>{void this.confirm(t);},()=>{if(this.job===t)void this.revoke();});
            if(!close){await this.revoke();return;}
            if(this.job!==t||!this.valid(t))close();else t.close=close;
            message='';
        }catch{}finally{
            if(this.job===t&&!t.close&&!t.sent&&!t.revoking)this.job=null;
            this.view(t.rev===this.revision?message:'');
        }
    }
    async confirm(t){
        if(!this.valid(t)||!t.challenge||t.sent)return;
        t.sent=true;t.stop?.();t.close?.();
        this.view(this.release?'Отправляю локальный запрос на отключение…':'Отправляю локальный запрос на подключение…');
        let text='Результат не подтверждён. Повтора не будет.';
        try{
            const r=await t.port.confirm(...(this.release?[t.target.id,t.epoch,t.challenge]:[t.target.id,t.challenge]));
            if(r==='accepted-unverified')text=this.release?'Запрос принят. Отключение ещё не подтверждено.':'Запрос принят. Подключение ещё не подтверждено.';
            else if(r==='refused')text='Запрос не подтверждён службой.';
        }catch{}finally{
            if(this.job===t)this.job=null;
            if(!this.dead&&this.port===t.port)this.view(this.revision===t.rev?text:
                'Проверьте текущий статус AirPods. Повтора не будет.');
        }
    }
    destroy(){this.dead=true;void this.revoke();}
}
