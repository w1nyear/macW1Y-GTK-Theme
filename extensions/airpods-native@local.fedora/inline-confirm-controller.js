// Single ephemeral menu-scoped confirmation. Does not grant authority itself.
const sameScope=(a,b)=>Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&a.every((v,i)=>v===b[i]);
export class InlineConfirmController {
    constructor({capture,render}) {
        this.capture=capture;this.render=render;this.ticket=null;this.dead=false;
    }
    valid(t) {
        if(this.dead||this.ticket!==t||!t.valid)return false;
        try{return sameScope(t.scope,this.capture());}catch{return false;}
    }
    begin(kind,action) {
        if(this.dead||this.ticket)return false;
        let scope;
        try{scope=this.capture();}catch{return false;}
        if(!Array.isArray(scope))return false;
        const t={kind,scope:[...scope],valid:true,preparing:true,shown:false,terminal:false};
        this.ticket=t;
        // The controller's own prepare checks/token/expiry remain the only authorization.
        let answer;
        try{answer=action();}catch{answer=Promise.reject();}
        Promise.resolve(answer).catch(()=>{}).finally(()=>{
            t.preparing=false;
            // A canceled preparing ticket stays reserved until the original action settles.
            if(this.ticket===t&&!t.shown)this.ticket=null;
        });
        return true;
    }
    modal(kind,copy,confirm,cancel) {
        const t=this.ticket;
        if(!t||t.kind!==kind||!t.preparing||t.shown||t.terminal||!this.valid(t))return null;
        t.shown=true;
        let ready=false;
        let closeActor=null;
        const finish=(how)=>{
            if(t.terminal)return;
            t.terminal=true;t.shown=false;t.valid=false;
            if(this.ticket===t&&!t.preparing)this.ticket=null;
            // Invalidate before closing. Destroy callbacks may reenter.
            try{closeActor?.();}catch{}
            if(how==='cancel')cancel();
            else if(how==='confirm')confirm();
        };
        t.abort=()=>finish('cancel');
        const accept=()=>{
            if(!ready||!this.valid(t)){finish('cancel');return;}
            finish('confirm');
        };
        try{closeActor=this.render(copy,{focusReady:()=>{if(this.valid(t)&&!t.terminal)ready=true;},
            confirm:accept,cancel:t.abort});}catch{closeActor=null;}
        if(!closeActor||t.terminal){
            closeActor?.();finish('silent');return null;
        }
        // Returning null will make the original asynchronous controller cancel its own challenge.
        return ()=>finish('silent');
    }
    refresh() {
        const t=this.ticket;
        if(t&&!this.valid(t)){t.valid=false;t.abort?.();}
    }
    invalidate() {
        const t=this.ticket;
        if(t){t.valid=false;t.abort?.();}
    }
    destroy(){this.dead=true;this.invalidate();}
}
