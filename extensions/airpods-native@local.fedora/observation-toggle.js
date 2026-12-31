import {validMicEpoch} from './status.js';
function parse(raw) {
    if(typeof raw!=='string'||raw.length>2048)return null;
    try {
        const d=JSON.parse(raw),p=d?.policy,s=d?.local_observation;
        if(d?.schema!==1||d.observer_available!==true||d.attachment!=='connected'||
            !validMicEpoch(d.lease_epoch)||d.iphone_state!=='unknown'||d.route_plan!==null||
            p?.mode!=='read-only'||p.authorized_intent!==false||!s||typeof s!=='object'||
            Array.isArray(s)||Object.keys(s).length!==2||typeof s.helper_active!=='boolean'||
            !['off','cli','gnome-session'].includes(s.source)||(s.source==='off'&&s.helper_active))return null;
        return {epoch:d.lease_epoch,source:s.source};
    } catch{return null;}
}
export class ObservationToggle {
    constructor(render){Object.assign(this,{render,epoch:null,reported:null,port:null,busy:null,revision:0});}
    observer(raw) {
        const epoch=validMicEpoch(raw)?raw:null;
        if(epoch!==this.epoch)++this.revision;
        if(this.epoch!==null&&epoch===null)this.reported=null;
        this.epoch=epoch;this.sync();
    }
    handoff(raw){this.reported=parse(raw);this.sync();}
    bind(port) {
        if(this.port!==port)++this.revision;
        if(!port){this.reported=null;this.busy=null;}
        this.port=port;this.sync();
    }
    eligible() {return this.port&&this.epoch!==null&&this.reported?.epoch===this.epoch&&
        ['off','gnome-session'].includes(this.reported.source);}
    sync() {
        const label=this.eligible()?(this.reported.source==='off'?
            'Включить наблюдение за локальным звуком':'Отключить наблюдение за локальным звуком'):null;
        this.render({label,sensitive:label!==null&&!this.busy});
    }
    async activate() {
        if(!this.eligible()||this.busy)return;
        const revision=this.revision,port=this.port;
        const enabled=this.reported.source==='off', expected=enabled?this.epoch:'';
        const task={};this.busy=task;this.sync();
        // Only StatusChanged/GetStatus determines displayed state; no optimistic flip.
        try {await port(expected,enabled);}
        catch {if(revision===this.revision&&this.port===port)this.bind(null);}
        finally {if(this.busy===task){this.busy=null;this.sync();}}
    }
}
