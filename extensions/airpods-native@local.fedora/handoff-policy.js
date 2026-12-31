import {validMicEpoch} from './status.js';
const wire=s=>typeof s==='string'&&s.length<=2048;
export function routeEvidence(raw) {
    if(!wire(raw))return null;
    try {
        const d=JSON.parse(raw),p=d?.policy;
        if(d?.schema!==1||d.observer_available!==true||!validMicEpoch(d.lease_epoch)||
            d.attachment!=='connected'||d.local_playback!=='airpods'||
            !['same-pair','other','none','unknown'].includes(d.local_capture)||
            !['observed','unknown'].includes(d.local_communication)||
            d.iphone_state!=='unknown'||d.route_plan!==null||
            !p||typeof p!=='object'||Array.isArray(p)||Object.keys(p).length!==4||
            p.mode!=='read-only'||p.authorized_intent!==false||p.local_route!=='fedora-airpods'||
            p.reason!=='explicit-intent-required')return null;
        return d.lease_epoch;
    } catch {return null;}
}
export class HandoffPolicyRow {
    constructor(render){Object.assign(this,{render,epoch:null,reported:null,visible:false});}
    observer(epoch) {
        const next=validMicEpoch(epoch)?epoch:null;
        if(this.epoch!==null&&next===null)this.reported=null;
        this.epoch=next;this.sync();
    }
    handoff(raw){this.reported=routeEvidence(raw);this.sync();}
    sync() {
        const show=this.epoch!==null&&this.epoch===this.reported;
        if(show!==this.visible){
            this.visible=show;
            this.render(show?'PipeWire: локальный маршрут вывода AirPods подтверждён':null);
        }
    }
}
