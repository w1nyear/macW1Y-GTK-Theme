// Separate, explicit consent after a native manual return. No provider or
// direct MPRIS calls from Shell. The daemon owns all evidence and durability.
const scope='own-paused-track-after-manual-return';
const labels={
    off:'','waiting-for-manual-return':'Чтобы продолжить тот же трек, сначала подключите AirPods к Fedora вручную через это меню.',
    ready:'AirPods вернулись на Fedora. Можно отдельно продолжить поставленный на паузу трек.',
    'confirmation-required':'Требуется подтверждение.',
    checking:'Проверяю тот же плеер, трек и текущий путь звука…',
    'playing-unverified':'Отправлен один запрос на продолжение.',
    'play-accepted-unverified':'Плеер принял запрос. Звучание не подтверждено.',
    'play-uncertain':'Не удалось подтвердить результат. Повтора не будет.',
    refused:'Трек или текущее подключение не подтверждены. Команда не отправлена.',
};
export function returnedPlaybackState(raw){
    if(typeof raw!=='string'||raw.length>8192)return null;
    try{
        const s=JSON.parse(raw),v=s?.returned_playback;
        return s?.schema===1&&v?.scope===scope&&Object.keys(v).length===3&&
            typeof v.eligible==='boolean'&&Object.hasOwn(labels,v.state)?v:null;
    }catch{return null;}
}
export class ReturnedPlayback{
    constructor({modal,render,now,schedule}){
        Object.assign(this,{modal,render,now,schedule,port:null,epoch:null,v:null,job:null,enabled:false});
    }
    update(port,raw,epoch,enabled){
        const v=returnedPlaybackState(raw);
        if(this.job&&(this.port!==port||epoch!==this.epoch||!enabled||!v||
            (!v.eligible&&!this.job.sent)))void this.cancel();
        Object.assign(this,{port,epoch,v,enabled});this.view();
    }
    view(message=null){
        const show=this.enabled&&this.port&&this.v;
        this.render({start:!!(show&&this.epoch&&this.v.eligible&&this.v.state==='ready'&&!this.job),
            stop:!!(show&&this.v.state!=='off'&&!this.job?.sent&&!['playing-unverified','play-accepted-unverified','play-uncertain','refused'].includes(this.v.state)),
            message:show?(message??labels[this.v.state]):''});
    }
    valid(j){return this.job===j&&this.enabled&&this.port===j.port&&this.epoch===j.epoch&&this.now()<j.expires;}
    async prepare(){
        if(this.job||!this.enabled||!this.port||!this.epoch||!this.v?.eligible||this.v.state!=='ready')return;
        const j={port:this.port,epoch:this.epoch,expires:this.now()+15000};
        this.job=j;this.view(labels.checking);
        let t;
        try{t=await j.port.prepare(j.epoch);}catch{}
        if(typeof t!=='string'||!/^[0-9a-f]{32}$/.test(t)){
            if(this.job===j){this.job=null;this.view(labels.refused);}return;
        }
        if(!this.valid(j)){try{await j.port.cancel();}catch{}return;}
        j.token=t;j.timer=this.schedule(j.expires-this.now(),()=>void this.cancel());
        const close=this.modal({title:'Продолжить тот же трек на Fedora?',
            description:'AirPods уже подключены вручную. Fedora один раз попросит тот же плеер продолжить поставленный ею на паузу трек, только если заново подтвердит путь звука в эти AirPods. Если маршрут успеет измениться после проверки, гарантировать вывод нельзя. Автоматического повтора не будет.',
            button:'Продолжить трек'},()=>void this.confirm(j),()=>void this.cancel());
        if(!close){await this.cancel();return;}
        if(!this.valid(j))close();else j.close=close;
    }
    async cancel(){
        const j=this.job,p=j?.port??this.port;this.job=null;j?.timer?.();j?.close?.();
        if(p)try{await p.cancel();}catch{}
        this.view();
    }
    async confirm(j){
        if(!this.valid(j)||!j.token||j.sent)return;
        j.sent=true;j.timer?.();j.close?.();this.view(labels.checking);
        let ok;
        try{ok=await j.port.confirm(j.epoch,j.token);}catch{}
        if(this.job===j){this.job=null;this.view(ok===true?null:ok===false?labels.refused:labels['play-uncertain']);}
    }
    destroy(){void this.cancel();this.enabled=false;this.port=null;}
}
