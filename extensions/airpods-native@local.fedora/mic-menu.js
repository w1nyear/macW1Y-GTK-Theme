import {micEligible,micPositive} from './mic-watch.js';

export class MicMenu {
    constructor(launch, render) {
        this.launch=launch; this.render=render; this.open=false; this.epoch=null;
        this.job=null; this.closed=false; this.revision=0;
    }
    update(open,epoch) {
        if (this.closed || (open===this.open && epoch===this.epoch)) return;
        this.open=open; this.epoch=epoch; this.revision++;
        this.render(false);
        if (this.job) this.stop(this.job);
        else this.start();
    }
    stop(job) {
        if (job.stopping) return;
        job.stopping=true;
        job.process?.stop();
    }
    start() {
        if (this.closed || this.job || !micEligible(this.open,false,null,this.epoch)) return;
        const job={epoch:this.epoch,revision:this.revision,stopping:false};
        this.job=job;
        try {
            job.process=this.launch(line=>{
                if (this.job!==job || job.stopping) return;
                try {
                    this.render(micPositive(line,job.epoch,this.epoch,micEligible(this.open,false,null,this.epoch)));
                } catch {
                    this.render(false);
                    this.stop(job);
                }
            },()=>{
                if (this.job!==job) return;
                this.job=null;
                if (this.closed) return;
                this.render(false);
                // Only reopen after an explicit menu/epoch update requested a replacement.
                if (job.revision!==this.revision) this.start();
            },()=>{
                if (this.job===job && !this.closed) this.render(false);
            });
        } catch {
            this.job=null;
            this.render(false);
        }
    }
    close() {
        this.closed=true;
        this.render(false);
        if (this.job) this.stop(this.job);
    }
}
