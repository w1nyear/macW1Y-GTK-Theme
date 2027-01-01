import {validMicEpoch} from './status.js';
export const AAC_ACTIVE='Снимок PipeWire: маршрут AAC-стерео активен';
export function compactSnapshot(raw) {
    if(typeof raw!=='string'||raw.length>16384)return 'AAC-стерео: неизвестно';
    try{
        const d=JSON.parse(raw), c=d?.cards;
        if(d?.schema!==1||d.status!=='observed'||d.physical_duplex_verified!==false||
            !Array.isArray(c)||c.length!==1||
            !['active_aac_stereo','active_same_card_capture','hfp_path_observed'].every(k=>typeof c[0]?.[k]==='boolean'))
            return 'AAC-стерео: неизвестно';
        if(c[0].hfp_path_observed&&c[0].active_aac_stereo)return 'AAC-стерео: данные противоречат друг другу';
        if(c[0].hfp_path_observed)return 'Снимок PipeWire: HFP, не AAC-стерео';
        if(c[0].active_aac_stereo)return AAC_ACTIVE;
    }catch{}
    return 'AAC-стерео: неизвестно';
}
export class CompactAudio {
    constructor({request,render,schedule}) {
        Object.assign(this,{request,render,schedule,key:null,job:null,timeout:null,dead:false});
    }
    scope(open,epoch) {
        const key=open&&validMicEpoch(epoch)?epoch:null;
        if(key===this.key)return;
        this.key=key;
        if(this.job&&!this.job.dropped){this.job.dropped=true;this.job.stop();}
        this.timeout?.();this.timeout=null;
        if(!this.dead)this.render('AAC-стерео: неизвестно',!!key&&!this.job);
    }
    async check() {
        if(this.dead||!this.key||this.job)return;
        this.timeout?.();this.timeout=null;
        let job;
        try {job=this.request();}catch{this.render('AAC-стерео: неизвестно',true);return;}
        this.job=job;
        const key=this.key;
        this.render('AAC-стерео: проверяю…',false);
        let raw=null;
        try {raw=await job.answer;}catch{}
        this.job=null;
        if(this.dead)return;
        // Scope invalidation marks the in-flight operation as dropped even if A→B→A.
        if(this.key!==key||job.dropped){this.render('AAC-стерео: неизвестно',!!this.key);return;}
        this.render(compactSnapshot(raw),true);
        this.timeout=this.schedule(8000,()=>{
            this.timeout=null;
            if(!this.dead)this.render('AAC-стерео: неизвестно',!!this.key&&!this.job);
        });
    }
    destroy(){this.dead=true;this.scope(false,null);}
}
