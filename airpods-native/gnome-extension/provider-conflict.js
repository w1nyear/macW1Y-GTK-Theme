export const COMPETING_NAME='io.github.Lucenx9.PlasmaPods';
export class ProviderGate {
    constructor(render,activate) {
        Object.assign(this,{render,activate,state:'unknown',core:null,blocked:false,initial:true,dead:false});
    }
    update(conn,owner) {
        if(this.dead)return;
        const state=(!conn?'unknown':owner===null?'clear':
            typeof owner==='string'&&/^:[0-9]+\.[0-9]+$/.test(owner)?'conflict':'unknown');
        this.state=state;
        if(state==='conflict')this.blocked=true;
        const first=this.initial&&state==='clear';
        if(state!=='unknown')this.initial=false;
        this.view();
        if(first&&this.allowed())this.activate();
    }
    setCore(raw) {
        if(this.dead)return;
        let status=null;
        if(typeof raw==='string'&&raw.length<=4096) {
            try {
                const d=JSON.parse(raw), p=d?.provider_guard;
                if(d?.schema===1&&Object.hasOwn(d,'provider_guard'))
                    status=p&&typeof p.cli_restart_required==='boolean'&&
                        ['clear','foreign-provider-present','unknown'].includes(p.status)?p.status:'unknown';
            } catch {}
        }
        this.core=status;
        if(status==='foreign-provider-present')this.blocked=true;
        this.view();
    }
    clear() {return this.state==='clear'&&(this.core===null||this.core==='clear');}
    view() {
        this.render({allow:this.allowed(),conflict:this.state==='conflict',
            resume:this.clear()&&this.blocked});
    }
    allowed(){return !this.dead&&this.clear()&&!this.blocked;}
    resume() {
        if(this.dead||!this.clear()||!this.blocked)return;
        this.blocked=false;this.view();this.activate();
    }
    destroy(){this.dead=true;}
}
