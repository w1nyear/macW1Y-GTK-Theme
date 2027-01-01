import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {pending, project} from './status.js';

const NAME = 'org.airpodsnative.Observer1';
const PATH = '/org/airpodsnative/Observer1';
const HANDOFF = 'org.airpodsnative.Handoff1';
const HPATH = '/org/airpodsnative/Handoff1';
const BUS = 'org.freedesktop.DBus';
const BUS_PATH = '/org/freedesktop/DBus';

export class Observer {
    constructor(render, {activate = false, onHandoff = null, onObservationPort = null, onProposalReviewPort = null, onLocalConnectPort = null, onLocalReleasePort = null, onNoticeReleasePort = null, onReturnShortcutPort = null, onProviderReadbackPort = null, onProviderConversationPort = null, onProviderListeningPort = null, onWearAutoPausePort = null, onWearAutoResumePort = null, onEarSessionPort = null, onManagedProviderPort = null, onHdTrialPort = null, onActiveTransferPort = null, onReturnedPlaybackPort = null, activationAllowed = () => true} = {}) {
        this.render = render;
        this.onHandoff = onHandoff;
        this.onObservationPort = onObservationPort;
        this.onProposalReviewPort = onProposalReviewPort;
        this.onLocalConnectPort = onLocalConnectPort;
        this.onLocalReleasePort = onLocalReleasePort;
        this.onNoticeReleasePort = onNoticeReleasePort;
        this.onReturnShortcutPort = onReturnShortcutPort;
        this.onProviderReadbackPort = onProviderReadbackPort;
        this.onProviderConversationPort = onProviderConversationPort;
        this.onProviderListeningPort = onProviderListeningPort;
        this.onWearAutoPausePort = onWearAutoPausePort;
        this.onWearAutoResumePort = onWearAutoResumePort;
        this.onEarSessionPort = onEarSessionPort;
        this.onManagedProviderPort = onManagedProviderPort;
        this.onHdTrialPort = onHdTrialPort;
        this.onActiveTransferPort = onActiveTransferPort;
        this.onReturnedPlaybackPort = onReturnedPlaybackPort;
        this.activationAllowed = activationAllowed;
        this.serial = 0;
        this.activationPending = activate;
        this.watchGeneration = 0;
    }
    start() {
        this.stop();
        this.render(pending());
        const generation = this.watchGeneration;
        this.watch = Gio.bus_watch_name(Gio.BusType.SESSION, NAME, Gio.BusNameWatcherFlags.NONE,
            (conn, _name, owner) => {
                if (generation !== this.watchGeneration) return;
                this.activationPending = false;
                this.absentConn=null;
                this.attach(conn, owner);
            },
            conn => {
                if (generation !== this.watchGeneration) return;
                this.detach();
                this.absentConn=conn;
                this.render(pending('Служба AirPods Native не запущена'));
                if (!this.activationPending) return;
                this.activationPending = false;
                if (!conn) return;
                this.activateOnce(conn, generation);
            });
    }
    requestActivation() {
        if(!this.watch||this.conn||this.activationRequest||!this.activationAllowed())return;
        if(this.absentConn)this.activateOnce(this.absentConn,this.watchGeneration);
        else this.activationPending=true;
    }
    cancelActivation() {
        this.activationPending=false;
        this.activationRequest?.cancel();
        this.activationRequest=null;
    }
    activateOnce(conn, generation) {
        if(!this.activationAllowed())return;
        const request = new Gio.Cancellable();
        this.activationRequest = request;
        this.render(pending('Запрашиваю запуск службы AirPods Native…'));
        conn.call(BUS, BUS_PATH, BUS, 'StartServiceByName',
            new GLib.Variant('(su)',[NAME,0]),new GLib.VariantType('(u)'),
            Gio.DBusCallFlags.NO_AUTO_START,3000,request,(c,r)=>{
                let failed=false;
                try { c.call_finish(r); } catch { failed=true; }
                if (generation !== this.watchGeneration || this.activationRequest !== request) return;
                this.activationRequest = null;
                if (failed && !this.conn) this.render(pending('Не удалось запустить службу AirPods Native'));
            });
    }
    publish(raw) {
        let state;
        try { state = typeof raw === 'string' && raw.length <= 65536 ? project(JSON.parse(raw)) : pending('Неизвестное состояние'); }
        catch { state = pending('Неизвестное состояние'); }
        this.render(state);
    }
    attach(conn, owner) {
        this.detach();
        this.render(pending());
        const seq = this.serial;
        this.conn = conn;
        this.cancel = new Gio.Cancellable();
        if (this.onHandoff) this.attachHandoff(conn, owner, seq);
        if (this.onObservationPort) this.probeObservation(conn,owner,seq);
        if (this.onProposalReviewPort || this.onLocalConnectPort || this.onLocalReleasePort || this.onNoticeReleasePort || this.onReturnShortcutPort || this.onProviderReadbackPort || this.onProviderConversationPort || this.onProviderListeningPort || this.onWearAutoPausePort || this.onWearAutoResumePort || this.onEarSessionPort || this.onManagedProviderPort || this.onHdTrialPort || this.onActiveTransferPort || this.onReturnedPlaybackPort) this.probeProposalReview(conn,owner,seq);
        let signalled = false;
        this.subscription = conn.signal_subscribe(owner, NAME, 'StatusChanged', PATH, null,
            Gio.DBusSignalFlags.NONE, (_c,_s,_p,_i,_n,params) => {
                if (seq !== this.serial) return;
                signalled = true;
                this.publish(params.deepUnpack()[0]);
            });
        conn.call(owner, PATH, NAME, 'GetStatus', null, new GLib.VariantType('(s)'),
            Gio.DBusCallFlags.NO_AUTO_START, 3000, this.cancel, (c,r) => {
                let value;
                try { value = c.call_finish(r).deepUnpack()[0]; }
                catch {
                    if (seq === this.serial && !signalled) this.render(pending('Служба не ответила'));
                    return;
                }
                if (seq === this.serial && !signalled) this.publish(value);
            });
    }
    probeProposalReview(conn,owner,seq) {
        const review={PrepareProposalReview:['s','s'],ConfirmProposalReview:['ss','b'],CancelProposalReview:['','b']};
        const listening={PrepareProviderListening:['ss','s'],ConfirmProviderListening:['sss','s'],CancelProviderListening:['','b']};
        const conversation={PrepareProviderConversation:['ss','s'],ConfirmProviderConversation:['sss','s'],CancelProviderConversation:['','b']};
        const readback={RefreshProviderReadback:['s','b']};
        const wearPause={PrepareWearAutoPause:['s','s'],ConfirmWearAutoPause:['ss','b'],StopWearAutoPause:['s','b']};
        const earSession={PrepareEarSession:['s','s'],ConfirmEarSession:['ss','b'],StopEarSession:['s','b']};
        const managedFamily={ConfirmManagedProviderFamily:['ssss','b']};
        const managed={PrepareManagedProvider:['ss','s'],ConfirmManagedProvider:['sss','b'],StopManagedProvider:['','b']};
        const wearResume={PrepareWearPauseAndResume:['s','s'],ConfirmWearPauseAndResume:['ss','b'],StopWearPauseAndResume:['s','b']};
        const eventStop={StopProviderReadbackEvents:['s','b']};
        const release={PrepareLocalRelease:['ss','s'],ConfirmLocalRelease:['sss','s'],CancelLocalRelease:['','b']};
        const shortcut={PrepareReturnShortcut:['s','s'],ConfirmReturnShortcut:['ss','b'],CancelReturnShortcut:['','b']};
        const handback={PrepareReturnedPlayback:['s','s'],ConfirmReturnedPlayback:['ss','b'],CancelReturnedPlayback:['','b']};
        const transfer={PrepareActiveTransfer:['ss','s'],ConfirmActiveTransfer:['sss','b'],CancelActiveTransfer:['','b']};
        const notice={PrepareNoticeRelease:['ss','s'],ConfirmNoticeRelease:['sss','b'],CancelNoticeRelease:['','b']};
        const connect={PrepareLocalConnect:['s','s'],ConfirmLocalConnect:['ss','s'],CancelLocalConnect:['','b']};
        conn.call(owner,HPATH,'org.freedesktop.DBus.Introspectable','Introspect',
            null,new GLib.VariantType('(s)'),Gio.DBusCallFlags.NO_AUTO_START,3000,this.cancel,(c,r)=>{
                try {
                    const [xml]=c.call_finish(r).deepUnpack();
                    if(seq!==this.serial||typeof xml!=='string'||xml.length>16384)return;
                    const i=Gio.DBusNodeInfo.new_for_xml(xml).lookup_interface(HANDOFF);
                    const supports=api=>Object.entries(api).every(([name,[input,output]])=>{
                        const m=i?.lookup_method(name);
                        return m&&(m.in_args??[]).map(a=>a.signature).join('')===input&&
                            (m.out_args??[]).map(a=>a.signature).join('')===output;
                    });
                    const call=(api,name,values)=>new Promise(resolve=>{
                        if(seq!==this.serial){resolve(null);return;}
                        const [input,output]=api[name];
                        conn.call(owner,HPATH,HANDOFF,name,input?new GLib.Variant('('+input+')',values):null,
                            new GLib.VariantType('('+output+')'),Gio.DBusCallFlags.NO_AUTO_START,
                            name==='PrepareActiveTransfer'?7500:['ConfirmProviderConversation','ConfirmProviderListening'].includes(name)?14000:['ConfirmLocalConnect','ConfirmLocalRelease'].includes(name)?18000:3000,this.cancel,(bus,result)=>{
                                let value=null;
                                try{value=bus.call_finish(result).deepUnpack()[0];}catch{}
                                resolve(seq===this.serial?value:null);
                            });
                    });
                    if(this.onProposalReviewPort&&supports(review))this.onProposalReviewPort({
                        prepare:epoch=>call(review,'PrepareProposalReview',[epoch]),
                        confirm:(epoch,challenge)=>call(review,'ConfirmProposalReview',[epoch,challenge]),
                        cancel:()=>call(review,'CancelProposalReview',[]),
                    });
                    if(this.onLocalConnectPort&&supports(connect))this.onLocalConnectPort({
                        prepare:adapter=>call(connect,'PrepareLocalConnect',[adapter]),
                        confirm:(adapter,challenge)=>call(connect,'ConfirmLocalConnect',[adapter,challenge]),
                        cancel:()=>call(connect,'CancelLocalConnect',[]),
                    });
                    if(this.onWearAutoPausePort&&supports(wearPause))this.onWearAutoPausePort({
                        prepare:epoch=>call(wearPause,'PrepareWearAutoPause',[epoch]),
                        confirm:(epoch,token)=>call(wearPause,'ConfirmWearAutoPause',[epoch,token]),
                        stop:epoch=>call(wearPause,'StopWearAutoPause',[epoch]),
                    });
                    const hdTrial={PrepareHdTrial:['s','s'],ConfirmHdTrial:['ss','b'],RefreshHdTrial:['s','b'],StopHdTrial:['s','b']};
                    if(this.onHdTrialPort&&supports(hdTrial))this.onHdTrialPort({
                        prepare:e=>call(hdTrial,'PrepareHdTrial',[e]),
                        confirm:(e,ticket)=>call(hdTrial,'ConfirmHdTrial',[e,ticket]),
                        refresh:e=>call(hdTrial,'RefreshHdTrial',[e]),
                        stop:e=>call(hdTrial,'StopHdTrial',[e]),
                    });
                    if(this.onEarSessionPort&&supports(earSession))this.onEarSessionPort({
                        prepare:epoch=>call(earSession,'PrepareEarSession',[epoch]),
                        confirm:(epoch,token)=>call(earSession,'ConfirmEarSession',[epoch,token]),
                        stop:epoch=>call(earSession,'StopEarSession',[epoch]),
                    });
                    if(this.onManagedProviderPort&&supports(managed))this.onManagedProviderPort({
                        prepare:(adapter,epoch)=>call(managed,'PrepareManagedProvider',[adapter,epoch]),
                        confirm:(adapter,epoch,token)=>call(managed,'ConfirmManagedProvider',[adapter,epoch,token]),
                        confirmFamily:supports(managedFamily)?
                            (adapter,epoch,token,ack)=>call(managedFamily,'ConfirmManagedProviderFamily',[adapter,epoch,token,ack]):null,
                        stop:()=>call(managed,'StopManagedProvider',[]),
                    });
                    if(this.onWearAutoResumePort&&supports(wearResume))this.onWearAutoResumePort({
                        prepare:epoch=>call(wearResume,'PrepareWearPauseAndResume',[epoch]),
                        confirm:(epoch,token)=>call(wearResume,'ConfirmWearPauseAndResume',[epoch,token]),
                        stop:epoch=>call(wearResume,'StopWearPauseAndResume',[epoch]),
                    });
                    if(this.onProviderListeningPort&&supports(listening))this.onProviderListeningPort({
                        prepare:(epoch,desired)=>call(listening,'PrepareProviderListening',[epoch,desired]),
                        confirm:(epoch,desired,ticket)=>call(listening,'ConfirmProviderListening',[epoch,desired,ticket]),
                        cancel:()=>call(listening,'CancelProviderListening',[]),
                    });
                    if(this.onProviderConversationPort&&supports(conversation))this.onProviderConversationPort({
                        prepare:(epoch,desired)=>call(conversation,'PrepareProviderConversation',[epoch,desired]),
                        confirm:(epoch,desired,ticket)=>call(conversation,'ConfirmProviderConversation',[epoch,desired,ticket]),
                        cancel:()=>call(conversation,'CancelProviderConversation',[]),
                    });
                    if(this.onProviderReadbackPort&&supports(readback)){
                        const refresh=epoch=>call(readback,'RefreshProviderReadback',[epoch]);
                        if(supports(eventStop))refresh.stopEvents=epoch=>call(eventStop,'StopProviderReadbackEvents',[epoch]);
                        this.onProviderReadbackPort(refresh);
                    }
                    if(this.onReturnShortcutPort&&supports(shortcut))this.onReturnShortcutPort({
                        prepare:adapter=>call(shortcut,'PrepareReturnShortcut',[adapter]),
                        confirm:(adapter,token)=>call(shortcut,'ConfirmReturnShortcut',[adapter,token]),
                        cancel:()=>call(shortcut,'CancelReturnShortcut',[]),
                    });
                    if(this.onReturnedPlaybackPort&&supports(handback))this.onReturnedPlaybackPort({
                        prepare:epoch=>call(handback,'PrepareReturnedPlayback',[epoch]),
                        confirm:(epoch,token)=>call(handback,'ConfirmReturnedPlayback',[epoch,token]),
                        cancel:()=>call(handback,'CancelReturnedPlayback',[]),
                    });
                    if(this.onActiveTransferPort&&supports(transfer))this.onActiveTransferPort({
                        prepare:(adapter,epoch)=>call(transfer,'PrepareActiveTransfer',[adapter,epoch]),
                        confirm:(adapter,epoch,token)=>call(transfer,'ConfirmActiveTransfer',[adapter,epoch,token]),
                        cancel:()=>call(transfer,'CancelActiveTransfer',[]),
                    });
                    if(this.onNoticeReleasePort&&supports(notice))this.onNoticeReleasePort({
                        prepare:(adapter,epoch)=>call(notice,'PrepareNoticeRelease',[adapter,epoch]),
                        confirm:(adapter,epoch,token)=>call(notice,'ConfirmNoticeRelease',[adapter,epoch,token]),
                        cancel:()=>call(notice,'CancelNoticeRelease',[]),
                    });
                    if(this.onLocalReleasePort&&supports(release))this.onLocalReleasePort({
                        prepare:(adapter,epoch)=>call(release,'PrepareLocalRelease',[adapter,epoch]),
                        confirm:(adapter,epoch,challenge)=>call(release,'ConfirmLocalRelease',[adapter,epoch,challenge]),
                        cancel:()=>call(release,'CancelLocalRelease',[]),
                    });
                } catch{}
            });
    }
    probeObservation(conn,owner,seq) {
        conn.call(owner,HPATH,'org.freedesktop.DBus.Introspectable','Introspect',
            null,new GLib.VariantType('(s)'),Gio.DBusCallFlags.NO_AUTO_START,3000,this.cancel,(c,r)=>{
                try {
                    const [xml]=c.call_finish(r).deepUnpack();
                    if(seq!==this.serial||typeof xml!=='string'||xml.length>16384)return;
                    const m=Gio.DBusNodeInfo.new_for_xml(xml).lookup_interface(HANDOFF)?.lookup_method('SetLocalObservationEnabled');
                    if(m?.in_args.map(a=>a.signature).join('')!=='sb'||m.out_args.map(a=>a.signature).join('')!=='b')return;
                    this.onObservationPort((epoch,enabled)=>new Promise((resolve,reject)=>{
                        if(seq!==this.serial||typeof enabled!=='boolean'||
                            (enabled?(typeof epoch!=='string'||!/^[1-9][0-9]{0,19}$/.test(epoch)):epoch!=='')){
                            resolve(null);return;
                        }
                        conn.call(owner,HPATH,HANDOFF,'SetLocalObservationEnabled',new GLib.Variant('(sb)',[epoch,enabled]),
                            new GLib.VariantType('(b)'),Gio.DBusCallFlags.NO_AUTO_START,3000,this.cancel,(bus,result)=>{
                                try {const [effective]=bus.call_finish(result).deepUnpack();
                                    resolve(seq===this.serial&&typeof effective==='boolean'?effective:null);
                                } catch(e){
                                    if(Gio.DBusError.get_remote_error(e)==='org.airpodsnative.Handoff1.Error.StaleEpoch')
                                        resolve(null);
                                    else reject(e);
                                }
                            });
                    }));
                } catch {}
            });
    }
    attachHandoff(conn, owner, seq) {
        const replyType = new GLib.VariantType('(s)');
        let signalled = false;
        this.handoffSubscription = conn.signal_subscribe(owner,HANDOFF,'StatusChanged',HPATH,
            null,Gio.DBusSignalFlags.NONE,(_c,_s,_p,_i,_n,params)=>{
                if(seq!==this.serial)return;
                signalled=true;
                this.onHandoff(params.is_of_type(replyType)?params.deepUnpack()[0]:null);
            });
        conn.call(owner,HPATH,HANDOFF,'GetStatus',null,replyType,Gio.DBusCallFlags.NO_AUTO_START,
            3000,this.cancel,(bus,result)=>{
                let raw=null;
                try {raw=bus.call_finish(result).deepUnpack()[0];}catch {}
                if(seq===this.serial&&!signalled)this.onHandoff(raw);
            });
    }
    detach() {
        ++this.serial;
        this.cancel?.cancel();
        if (this.subscription) this.conn.signal_unsubscribe(this.subscription);
        if (this.handoffSubscription) this.conn.signal_unsubscribe(this.handoffSubscription);
        this.handoffSubscription = 0;
        this.onHandoff?.(null);
        this.onObservationPort?.(null);
        this.onProposalReviewPort?.(null);
        this.onLocalConnectPort?.(null);
        this.onLocalReleasePort?.(null);
        this.onNoticeReleasePort?.(null);
        this.onReturnShortcutPort?.(null);
        this.onProviderReadbackPort?.(null);
        this.onProviderConversationPort?.(null);
        this.onProviderListeningPort?.(null);
        this.onWearAutoPausePort?.(null);
        this.onWearAutoResumePort?.(null);
        this.onEarSessionPort?.(null);
        this.onManagedProviderPort?.(null);
        this.onHdTrialPort?.(null);
        this.onActiveTransferPort?.(null);
        this.onReturnedPlaybackPort?.(null);
        this.subscription = 0; this.conn = null; this.cancel = null;
    }
    stop() {
        ++this.watchGeneration;
        this.activationRequest?.cancel();
        this.activationRequest = null;
        if (this.watch) Gio.bus_unwatch_name(this.watch);
        this.watch = 0;
        this.absentConn=null;
        this.detach();
    }
}
