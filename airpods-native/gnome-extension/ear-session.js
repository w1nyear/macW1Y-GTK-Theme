import {validMicEpoch} from './status.js';

const labels={off:'','confirmation-required':'Требуется подтверждение.',checking:'Проверяю ту же пару, плеер и аудиовыход…',
    armed:'Фоновая автопауза включена для текущего трека.',paused:'Плеер поставлен на паузу. Ожидаю подтверждённое возвращение наушника.',
    refused:'Сеанс остановлен: точное состояние больше не подтверждено.',
    uncertain:'Результат действия неизвестен. Сеанс остановлен, повтора не будет.',
    expired:'Время фонового сеанса истекло.'};
const active=new Set(['armed','paused','checking']);
export function earView(raw,epoch){
    if(typeof raw!=='string'||raw.length>8192||!validMicEpoch(epoch))return null;
    try{
        const d=JSON.parse(raw),v=d?.provider_ear_session;
        return d?.schema===1&&d.lease_epoch===epoch&&d.provider_guard?.status==='foreign-provider-present'&&
            v&&Object.keys(v).length===3&&v.scope==='exact-ear-session-only'&&typeof v.eligible==='boolean'&&
            Object.hasOwn(labels,v.state)?v:null;
    }catch{return null;}
}
export class EarSession {
    constructor(ports){Object.assign(this,ports,{port:null,epoch:null,key:null,visible:false,job:null,viewData:null,dead:false});}
    update(port,raw,epoch,key,allowed){
        const data=earView(raw,epoch);
        const visible=!!(port&&allowed&&typeof key==='string'&&/^:[0-9]+\.[0-9]+$/.test(key)&&data);
        const changed=port!==this.port||this.epoch!==epoch||this.key!==key||!visible;
        if(changed&&(this.job||active.has(this.viewData?.state)))void this.stop();
        Object.assign(this,{port,epoch,key,visible,viewData:data});
        this.view();
    }
    view(message=null){
        if(this.dead)return;
        const v=this.viewData;
        this.render({start:this.visible&&!!v?.eligible&&!this.job&&!active.has(v.state)&&v.state!=='confirmation-required',
            stop:this.visible&&(!!this.job||active.has(v?.state)||v?.state==='confirmation-required'),
            message:this.visible?(message??labels[v.state]):''});
    }
    valid(j){
        return !this.dead&&this.job===j&&this.visible&&this.port===j.port&&this.epoch===j.epoch&&this.key===j.key&&this.now()<j.until;
    }
    async prepare(){
        if(!this.visible||!this.port||!this.viewData?.eligible||this.job||active.has(this.viewData.state))return;
        const j={port:this.port,epoch:this.epoch,key:this.key,until:this.now()+12000};
        this.job=j;this.view();
        let token;
        try{token=await j.port.prepare(j.epoch);}catch{}
        if(typeof token!=='string'||!/^[0-9a-f]{32}$/.test(token)){
            if(this.job===j){this.job=null;this.view('Локальное подтверждение недоступно.');}
            return;
        }
        if(!this.valid(j)){
            try{await j.port.stop(j.epoch);}catch{}
            if(this.job===j){this.job=null;this.view();}
            return;
        }
        j.token=token;j.timer=this.schedule(j.until-this.now(),()=>{void this.stop();});
        const close=this.modal({
            title:'Включить автопаузу и возврат звука на этот сеанс?',
            description:'До 30 минут, даже после закрытия меню. Только текущий трек в одном плеере на этой паре AirPods. '
                +'При подтверждённом снятии наушника служба может поставить на паузу, а при возвращении — возобновить только собственную паузу. '
                +'Смена трека или выхода и неопределённое состояние останавливают сеанс при обнаружении. '
                +'Это не переключение между устройствами. Можно остановить вручную.',
            button:'Включить на сеанс',
        },()=>{void this.confirm(j);},()=>{void this.stop();});
        if(!close){await this.stop();return;}
        if(!this.valid(j))close();else j.close=close;
    }
    async confirm(j){
        if(!this.valid(j)||!j.token||j.sent)return;
        j.sent=true;j.timer?.();j.close?.();
        this.view(labels.checking);
        let result;
        try{result=await j.port.confirm(j.epoch,j.token);}catch{}
        if(this.job!==j)return;
        this.job=null;
        this.view(result===false?labels.refused:result!==true?'Подтверждение не получено. Проверьте состояние или остановите сеанс.':null);
    }
    async stop(){
        const j=this.job;
        this.job=null;
        j?.timer?.();j?.close?.();
        const p=j?.port??this.port, e=j?.epoch??this.epoch;
        let ok=null;
        if(p&&e&&(j?.token||active.has(this.viewData?.state)||this.viewData?.state==='confirmation-required'))
            try{ok=await p.stop(e);}catch{}
        if(!this.dead&&this.port===p)this.view(ok===false?'Служба не подтвердила остановку.':null);
    }
    destroy(){this.dead=true;void this.stop();}
}
