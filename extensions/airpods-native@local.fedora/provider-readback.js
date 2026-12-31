import {validMicEpoch} from './status.js';
const keys=(o,n)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===n;
const modes=new Map([['off','Выкл.'],['anc','Шумоподавление'],['transparency','Прозрачность'],['adaptive','Адаптивный']]);
const wear=new Map([['in-ear','в ухе'],['out','снят'],['unknown','неизвестно']]);
const components=new Map([['left','Л'],['right','П'],['case','кейс']]);
const indicator=new Map([['charging','заряжается'],['optimized','оптимизированная зарядка'],['no-indicator',null]]);
const validInt=(n,min,max)=>Number.isInteger(n)&&n>=min&&n<=max;
export function readback(raw,epoch){
    if(typeof raw!=='string'||raw.length>8192||!validMicEpoch(epoch))return null;
    try{
        const d=JSON.parse(raw), p=d?.provider_readback;
        if(d?.schema!==1||d.observer_available!==true||d.lease_epoch!==epoch||d.attachment!=='connected'||
            d.iphone_state!=='unknown'||d.route_plan!==null||d.policy?.mode!=='read-only'||
            d.policy.authorized_intent!==false||!keys(p,7)||p.epoch!==epoch||!validMicEpoch(p.sample)||
            !validInt(p.expires_in_ms,1,5000))return null;
        const {listening:l,wear:w,battery:b,conversation:c}=p;
        if(!keys(l,2)||!Array.isArray(l.allowed)||l.allowed.length>4||!l.allowed.every(k=>modes.has(k))||
            new Set(l.allowed).size!==l.allowed.length||!(l.current==='unknown'||modes.has(l.current))||
            !keys(w,3)||!wear.has(w.left)||!wear.has(w.right)||(w.count!==null&&!validInt(w.count,0,2))||
            !Array.isArray(b)||b.length>3||!b.every(r=>keys(r,4)&&components.has(r.component)&&
                validInt(r.percent,0,100)&&indicator.has(r.indicator)&&validInt(r.age_ms,0,119999))||
            new Set(b.map(r=>r.component)).size!==b.length||
            !keys(c,3)||!['supported','unknown'].includes(c.capability)||
            !['on','off','unknown'].includes(c.configured)||c.activity!=='unknown'||
            (c.capability==='unknown'&&c.configured!=='unknown'))return null;
        const sides=[w.left,w.right], known=sides.filter(k=>k==='in-ear').length,
            unknown=sides.filter(k=>k==='unknown').length;
        if(w.count!==null&&(w.count<known||w.count>known+unknown))return null;
        const lines=[], items=[];
        const add=(kind,text,ttl=p.expires_in_ms)=>{lines.push(text);items.push({kind,text,ttl});};
        const charge=[...components.keys()].flatMap(key=>{
            const r=b.find(j=>j.component===key);
            if(!r)return [];
            return [{text:components.get(key)+' '+r.percent+'%'+(indicator.get(r.indicator)?' ('+indicator.get(r.indicator)+')':''),
                ttl:Math.min(p.expires_in_ms,120000-r.age_ms)}];
        });
        if(charge.length)lines.push('Заряд (данные поставщика): '+charge.map(r=>r.text).join(' · '));
        for(const r of charge)items.push({kind:'battery',text:r.text,ttl:r.ttl});
        add('mode','Режим сообщён: '+(modes.get(l.current)??'неизвестно'));
        if(l.allowed.length)add('mode','Допустимы по данным поставщика: '+l.allowed.map(k=>modes.get(k)).join(', '));
        add('wear','Посадка: Л '+wear.get(w.left)+' · П '+wear.get(w.right)+(w.count!==null?' · в ушах: '+w.count:''));
        add('ca','Распознавание разговора: '+({'on':'настроено: вкл.','off':'настроено: выкл.','unknown':'настройка неизвестна'})[c.configured]+' · активность неизвестна');
        return {sample:p.sample,ttl:Math.min(p.expires_in_ms,...b.map(r=>120000-r.age_ms)),lines,items,media:{current:l.current,allowed:l.allowed,configured:c.configured},wearReady:w.count!==null};
    }catch{return null;}
}
export function readbackScope(port,epoch,foreignOwner,menuOpen,userSession) {
    return typeof port==='function'&&validMicEpoch(epoch)&&typeof foreignOwner==='string'&&
        /^:[0-9]+\.[0-9]+$/.test(foreignOwner)&&menuOpen===true&&userSession===true;
}
export class ProviderReadback {
    constructor(ports){Object.assign(this,ports,{port:null,epoch:null,open:false,providerKey:null,job:null,events:null,items:[],stop:null,last:null,dead:false});}
    renderRows(lines=[],pending=false,media=null){
        if(!this.dead){
            const e=this.events;
            this.render({show:!!this.port&&this.open&&!!this.epoch,lines,pending,media,
                wearScope:e&&this.items.some(v=>v.kind==='wear'&&v.wearReady&&v.until>this.now())?
                    {identity:e,epoch:e.epoch,until:e.until,wearReady:true}:null});
        }
    }
    clear(){this.stop?.();this.stop=null;this.items=[];this.renderRows([],!!this.job);}
    stopEvents(e){
        if(e?.stopSent||typeof e?.port.stopEvents!=='function')return;
        e.stopSent=true;
        try {void Promise.resolve(e.port.stopEvents(e.epoch)).catch(()=>{});}catch{}
    }
    endEvents(){
        const e=this.events;
        if(!e)return;
        this.events=null;
        this.stopEvents(e);
    }
    drawEvents() {
        this.stop?.();this.stop=null;
        const e=this.events, now=this.now();
        if(!e||now>=e.until){this.endEvents();this.clear();return;}
        this.items=this.items.filter(v=>v.until>now);
        const battery=this.items.filter(v=>v.kind==='battery');
        const lines=battery.length?['Заряд (данные поставщика): '+battery.map(v=>v.text).join(' · ')]:[];
        lines.push(...this.items.filter(v=>v.kind!=='battery').map(v=>v.text));
        const mode=this.items.some(v=>v.kind==='mode'), ca=this.items.some(v=>v.kind==='ca');
        this.renderRows(lines,false,{
            current:mode?e.media.current:null,allowed:mode?e.media.allowed:[],configured:ca?e.media.configured:null,
        });
        const left=Math.min(e.until,...this.items.map(v=>v.until))-now;
        this.stop=this.schedule(Math.max(1,left),()=>this.drawEvents());
    }
    update(port,epoch,open,providerKey=null){
        if(this.port===port&&this.epoch===epoch&&this.open===open&&this.providerKey===providerKey)return;
        this.endEvents();
        if(this.port!==port||this.epoch!==epoch||this.providerKey!==providerKey)this.last=null;
        this.port=port;this.epoch=epoch;this.open=open;this.providerKey=providerKey;
        if(this.job)this.job.invalid=true;
        this.clear();
    }
    async refresh(){
        if(this.dead||!this.port||!this.epoch||!this.open||this.job)return;
        this.endEvents();this.clear();
        const start=this.now();
        const j={port:this.port,epoch:this.epoch,until:start+5000,eventUntil:start+30000,ok:null};
        this.job=j;this.renderRows([],true);
        j.stop=this.schedule(5000,()=>this.finish(j));
        let ok=false;try{ok=await j.port(j.epoch);}catch{}
        if(this.job!==j||j.invalid){
            if(ok===true)this.stopEvents(j);
            this.finish(j);return;
        }
        if(ok!==true){this.finish(j);return;}
        j.ok=true;
        if(j.candidate)this.show(j);
    }
    status(raw){
        const result=readback(raw,this.epoch);
        if(!result){this.clear();if(this.job)this.job.candidate=null;return;}
        const now=this.now(), e=this.events;
        if(e){
            if(this.now()>=e.until||this.port!==e.port||this.epoch!==e.epoch||!this.open)return;
            if(this.last!==null&&BigInt(result.sample)<=BigInt(this.last))return;
            this.last=result.sample;
            this.items=this.items.filter(v=>v.kind!=='wear');
            this.items.push(...result.items.filter(v=>v.kind==='wear').map(v=>({...v,wearReady:result.wearReady,until:now+v.ttl})));
            this.drawEvents();return;
        }
        const j=this.job;
        if(!j||j.invalid||this.now()>=j.until||
            (this.last!==null&&BigInt(result.sample)<=BigInt(this.last)))return;
        this.last=result.sample;
        j.candidate={...result,received:now,until:now+result.ttl};
        if(j.ok)this.show(j);
    }
    show(j){
        if(j.invalid||this.job!==j)return;
        const left=Math.min(j.until,j.candidate.until)-this.now();
        this.finish(j);
        if(typeof j.port.stopEvents==='function'){
            if(this.now()>=j.until){this.stopEvents(j);return;}
            this.events={port:j.port,epoch:j.epoch,until:j.eventUntil,media:j.candidate.media};
            this.items=j.candidate.items.map(v=>({...v,wearReady:v.kind==='wear'&&j.candidate.wearReady,until:Math.min(j.until,j.candidate.received+v.ttl)}));
            this.drawEvents();return;
        }
        if(left<=0)return;
        this.renderRows(j.candidate.lines,false,j.candidate.media);
        this.stop=this.schedule(left,()=>this.clear());
    }
    finish(j){
        if(this.job!==j)return;
        this.job=null;j.stop?.();this.renderRows();
    }
    destroy(){this.dead=true;this.endEvents();this.job?.stop?.();this.job=null;this.clear();}
}
