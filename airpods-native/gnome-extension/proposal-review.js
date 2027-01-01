import {validMicEpoch} from './status.js';
export function quietEpoch(raw){
    if(typeof raw!=='string'||raw.length>4096)return null;
    try {
        const d=JSON.parse(raw);
        return d?.schema===1&&d.observer_available===true&&d.attachment==='connected'&&
            validMicEpoch(d.lease_epoch)&&d.local_idle_view==='quiet-view'&&d.local_playback==='none'&&
            d.local_capture==='none'&&d.local_media_demand==='unknown'&&d.local_communication==='unknown'&&
            d.iphone_state==='unknown'&&d.route_plan===null&&d.provider_guard?.status==='clear'&&
            d.policy?.mode==='read-only'&&d.policy.authorized_intent===false&&d.policy.local_route==='unknown'?
            d.lease_epoch:null;
    }catch{return null;}
}
export function reportedPhoneReview(raw,currentEpoch){
    if(!validMicEpoch(currentEpoch)||quietEpoch(raw)!==currentEpoch)return false;
    try{
        const v=JSON.parse(raw)?.phone_review_advisory;
        return !!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===2&&
            v.verification==='reported-not-verified'&&v.scope==='local-review-only';
    }catch{return false;}
}
const challengeOK=value=>typeof value==='string'&&/^[0-9a-f]{32}$/.test(value);
export class ProposalReview {
    constructor(ports){Object.assign(this,ports,{port:null,epoch:null,quiet:null,allowed:false,busy:null,revoking:0,grant:null,rev:0,dead:false});}
    eligible(){return !this.dead&&this.allowed&&this.port&&this.epoch!==null&&this.epoch===this.quiet;}
    view(message=''){
        if(!this.dead)this.render({arm:!!this.eligible()&&!this.busy&&!this.revoking&&!this.grant,
            revoke:!!this.grant,advisory:this.advisory===true&&this.liveGrant(),message});
    }
    liveGrant() {
        return !!this.grant&&this.grant.port===this.port&&this.grant.epoch===this.epoch&&
            this.now()<this.grant.until&&!!this.eligible();
    }
    phone(raw){
        const visible=this.liveGrant()&&reportedPhoneReview(raw,this.epoch);
        if(visible===this.advisory)return;
        this.advisory=visible;
        this.view();
    }
    update(port,epoch,quiet,allowed){
        if(this.port===port&&this.epoch===epoch&&this.quiet===quiet&&this.allowed===allowed)return;
        this.revoke(false);
        Object.assign(this,{port,epoch,quiet,allowed});this.view();
    }
    revoke(tell=true){
        ++this.rev;
        const g=this.grant;this.grant=null;this.advisory=false;
        const job=this.busy;
        g?.stop?.(); job?.stop?.();job?.close?.();
        if(g||job?.challenge)void this.cancelPort((g??job).port);
        if(job?.challenge&&!job.confirming)this.busy=null;
        if(tell)this.view('Предпросмотр закрыт. Звук не изменён.');
    }
    async cancelPort(port){
        ++this.revoking;
        try{await port.cancel();}catch{}
        finally{--this.revoking;this.view();}
    }
    healthy(job){return this.busy===job&&this.rev===job.rev&&!!this.eligible()&&this.now()<job.until;}
    async arm(){
        if(!this.eligible()||this.busy||this.revoking||this.grant)return;
        const job={port:this.port,epoch:this.epoch,rev:this.rev,until:this.now()+15000};
        this.busy=job;this.view('Запрашиваю разрешение для предпросмотра…');
        let message='Просмотр недоступен. Звук не изменён.';
        try{
            const challenge=await job.port.prepare(job.epoch);
            if(!challengeOK(challenge))return;
            if(!this.healthy(job)){await this.cancelPort(job.port);return;}
            job.challenge=challenge;
            job.stop=this.schedule(job.until-this.now(),()=>this.revoke());
            const close=this.modal(()=>{void this.confirm(job);},()=>{if(this.busy===job)this.revoke();});
            if(!close){this.revoke();return;}
            if(this.busy!==job)close();else job.close=close;
            message='';
        }catch{}finally{
            if(this.busy===job&&!job.close)this.busy=null;
            if(this.rev===job.rev)this.view(message);else this.view();
        }
    }
    async confirm(job){
        if(!this.healthy(job)||!job.challenge||job.confirming)return;
        job.confirming=true;
        const until=this.now()+30000;
        job.stop?.();job.close?.();
        let message='Разрешение на просмотр не подтверждено.';
        try{
            const ok=await job.port.confirm(job.epoch,job.challenge);
            if(ok===true&&this.rev===job.rev&&this.eligible()&&this.now()<until){
                this.advisory=false;
                this.grant={port:job.port,epoch:job.epoch,until,stop:this.schedule(until-this.now(),()=>this.revoke())};
                message='Просмотр разрешён до 30 секунд. Звук и Bluetooth не изменены.';
            }else if(ok===true)await this.cancelPort(job.port);
        }catch{}finally{
            if(this.busy===job)this.busy=null;
            this.view(this.rev===job.rev?message:'');
        }
    }
    destroy(){this.dead=true;this.revoke(false);}
}
