import {Tray} from './tray.js';
import {Advanced} from './advanced.js';
import {ManagedProviderMenu} from './managed-provider.js';
import {HdTrialMenu} from './hd-trial.js';
import {SoundPanel} from './sound-panel.js';
import {WearAutoPause} from './wear-autopause.js';
import {EarSession} from './ear-session.js';
import {ProviderReadback,readback,readbackScope} from './provider-readback.js';
import {ProviderConversation,modeLabels} from './provider-conversation.js';
import Clutter from 'gi://Clutter';
import St from 'gi://St';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as QuickSettings from 'resource:///org/gnome/shell/ui/quickSettings.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import {PairBatteryAlert} from './status.js';
import {Observer} from './observer.js';
import {ProviderGate,COMPETING_NAME} from './provider-conflict.js';
import {ObservationToggle} from './observation-toggle.js';
import {HandoffPolicyRow} from './handoff-policy.js';

import {AudioFrames,audioHelper} from './audio-status.js';
import {CompactAudio,AAC_ACTIVE} from './compact-audio.js';
function requestAudioSnapshot() {
    const child=Gio.Subprocess.new(['/usr/bin/python3',audioHelper],
        Gio.SubprocessFlags.STDOUT_PIPE|Gio.SubprocessFlags.STDERR_SILENCE);
    let timer=0, done=false;
    const stop=()=>{if(!done){done=true;child.force_exit();}};
    const answer=new Promise(resolve=>{
        timer=GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT,8,()=>{
            timer=0;stop();return GLib.SOURCE_REMOVE;
        });
        child.communicate_utf8_async(null,null,(p,r)=>{
            if(timer){GLib.Source.remove(timer);timer=0;}
            try{const [,out]=p.communicate_utf8_finish(r);
                resolve(!done&&p.get_successful()?out:null);
            }catch{resolve(null);}
            done=true;
        });
    });
    return {answer,stop};
}
import {MIC_HELPER} from './mic-watch.js';
import {MicMenu} from './mic-menu.js';

function launchMic(line, exited, eof) {
    if (!GLib.file_test(MIC_HELPER,GLib.FileTest.IS_REGULAR)) throw Error('helper missing');
    const child = Gio.Subprocess.new(['/usr/bin/python3', MIC_HELPER],
        Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
    const cancel = new Gio.Cancellable();
    const frames = new AudioFrames(256);
    const port = child.get_stdout_pipe();
    const pump = () => port.read_bytes_async(1024,GLib.PRIORITY_DEFAULT,cancel,(stream,result)=>{
        try {
            const bytes=stream.read_bytes_finish(result);
            if (cancel.is_cancelled()) return;
            if (!bytes.get_size()) { eof(); return; }
            for (const message of frames.feed(bytes.get_data())) line(message);
            if (!cancel.is_cancelled()) pump();
        } catch {
            if (!cancel.is_cancelled()) {
                eof();
                cancel.cancel();
                child.send_signal(15);
            }
        }
    });
    child.wait_async(null,(proc,result)=>{
        try { proc.wait_finish(result); } catch {}
        cancel.cancel();
        exited();
    });
    pump();
    return {stop() { cancel.cancel(); child.send_signal(15); }};
}

import {ProposalReview,quietEpoch} from './proposal-review.js';
import {menuConfirm,inlineAction} from './inline-confirm.js';
import {LocalConnectMenu} from './local-connect-menu.js';
import {NoticeReleaseMenu} from './notice-release-menu.js';
import {ReturnShortcutMenu} from './return-shortcut-menu.js';
import {ActiveTransfer} from './active-transfer.js';
import {ReturnedPlayback} from './returned-playback.js';
const proposalCopy={
    title:'Разрешить предпросмотр предложения?',
    description:'Только разрешение на предпросмотр до 30 секунд. Fedora не отключит AirPods, не изменит звук и не проверяет, подключён ли iPhone.',
    button:'Разрешить просмотр',
};
const Indicator = GObject.registerClass(class Indicator extends QuickSettings.SystemIndicator {
    constructor() {
        super();
        this.glyph = this._addIndicator();
        this.glyph.icon_name = 'audio-headphones-symbolic';
        this.glyph.visible = false;
        this.tile = new QuickSettings.QuickMenuToggle({title:'Звук · AirPods', iconName:'audio-headphones-symbolic', toggleMode:false});
        this.soundPanel=new SoundPanel(this.tile.menu,()=>this.micOpen&&
            Main.sessionMode.currentMode==='user'&&Main.sessionMode.allowSettings);
        const overflow=new PopupMenu.PopupSubMenuMenuItem('Параметры AirPods…',true);
        overflow.icon.icon_name='emblem-system-symbolic';
        // The real GNOME 51.2 Quick Settings closes on system-modal-opened.
        // Keep async confirmation in its originating open menu, never grab another modal.
        const anchor=()=>overflow.menu.isOpen?overflow.menu:this.tile.menu;
        const capture=()=>{
            const top=Main.panel?.statusArea?.quickSettings?.menu;
            if(!this.micOpen||!this.tile.menu.isOpen||!top?.isOpen||
                Main.sessionMode.currentMode!=='user'||!Main.sessionMode.allowSettings)return null;
            return [top,this.tile.menu,anchor(),this.micEpoch??null,this.readbackProviderKey??null,
                this.providerGate?.allowed()===true,this.proposalPort??null,this.localConnectPort??null,
                this.localReleasePort??null,this.noticeReleasePort??null,this.providerReadbackPort??null,
                this.providerConversationPort??null,this.providerListeningPort??null,
                this.wearAutoPausePort??null,this.wearAutoResumePort??null,this.earSessionPort??null,
                this.returnShortcutPort??null,this.activeTransferPort??null,this.managedPort??null,this.hdTrialPort??null,this.returnedPlaybackPort??null];
        };
        this.inlineConfirm=menuConfirm({capture,anchor});
        const inline=(kind)=>(copy,confirm,cancel)=>this.inlineConfirm.modal(kind,copy,confirm,cancel);
        const begin=(kind,fn)=>this.inlineConfirm.begin(kind,fn);
        this.inlineOverflow=overflow.menu;
        this.advanced=new Advanced(overflow.menu,()=>this.micOpen&&this.tile.menu.isOpen&&Main.sessionMode.currentMode==="user"&&Main.sessionMode.allowSettings);
        overflow.menu.actor.set_style('max-height: 220px;');
        const ensureOverflowScrollbar=()=>{
            if(overflow.menu.isOpen&&overflow.menu.actor.vscrollbar_policy!==St.PolicyType.AUTOMATIC)
                overflow.menu.actor.vscrollbar_policy=St.PolicyType.AUTOMATIC;
        };
        this.overflowScrollSignal=overflow.menu.actor.connect('notify::vscrollbar-policy',ensureOverflowScrollbar);
        this.inlineOverflowSignal=overflow.menu.connect('open-state-changed',(_m,open)=>{
            if(!open)this.inlineConfirm.invalidate();
            else ensureOverflowScrollbar();
        });
        this.inlineSessionSignal=Main.sessionMode.connect('updated',()=>this.inlineConfirm.invalidate());

        this.tile.connect('clicked', () => this.tile.menu.toggle());
        this._airpodsStatusSection = new PopupMenu.PopupMenuSection();
        overflow.menu.addMenuItem(this._airpodsStatusSection);
        const policyRow = new PopupMenu.PopupMenuItem('', {reactive:false,can_focus:false});
        policyRow.actor.hide();
        overflow.menu.addMenuItem(policyRow);
        const policy = new HandoffPolicyRow(text => {
            policyRow.label.text = text ?? '';
            policyRow.actor.visible = text !== null;
        });
        const conflictRow=new PopupMenu.PopupMenuItem('Другая служба AirPods активна',{reactive:false,can_focus:false});
        const resumeRow=new PopupMenu.PopupMenuItem('Продолжить в AirPods Native');
        conflictRow.actor.hide();resumeRow.actor.hide();
        overflow.menu.addMenuItem(conflictRow);overflow.menu.addMenuItem(resumeRow);
        const monitorRow=new PopupMenu.PopupMenuItem('');
        monitorRow.actor.hide();
        overflow.menu.addMenuItem(monitorRow);
        let observationView={label:null,sensitive:false};
        const renderObservation=()=>{
            const v=observationView;
            monitorRow.label.text=v.label??'';
            monitorRow.actor.visible=this.providerGate.allowed()&&v.label!==null;
            monitorRow.setSensitive(this.providerGate.allowed()&&v.sensitive);
        };
        const observation=new ObservationToggle(v=>{observationView=v;renderObservation();});
        this.providerGate=new ProviderGate(v=>{
            conflictRow.actor.visible=v.conflict;resumeRow.actor.visible=v.resume;
            if(!v.allow)this.observer?.cancelActivation();
            renderObservation();this.syncProviderReadback();this.syncLocalConnect();this.syncProposal();this.syncCompactAudio();this.micMenu.update(this.micOpen&&v.allow,this.micEpoch);
        },()=>this.observer.requestActivation());
        resumeRow.connect('activate',()=>{
            if(this.micOpen&&Main.sessionMode.currentMode==='user'&&Main.sessionMode.allowSettings)
                this.providerGate.resume();
        });
        monitorRow.connect('activate',()=>{
            if(this.providerGate.allowed()&&this.micOpen&&Main.sessionMode.currentMode==='user'&&Main.sessionMode.allowSettings)
                void observation.activate();
        });
        const row=(name,icon)=>new PopupMenu.PopupImageMenuItem(name,icon,{reactive:false,can_focus:false});
        const stereo=row('AAC-стерео: неизвестно','audio-headphones-symbolic');
        this.micRow=row('Микрофон AirPods: активный маршрут не подтверждён','audio-input-microphone-symbolic');
        const hdRow=new PopupMenu.PopupBaseMenuItem({reactive:false,can_focus:false});
        const hdBox=new St.BoxLayout({orientation:Clutter.Orientation.VERTICAL,x_expand:true});
        const hdCheck=new St.Button({label:'Проверить доступность HD-микрофона…',can_focus:true,style_class:'button'});
        const hdSample=new St.Button({label:'Проверить источник HD',can_focus:true,style_class:'button'});
        const hdStop=new St.Button({label:'Остановить HD-тест',can_focus:true,style_class:'button'});
        const hdFeedback=new St.Label();
        hdFeedback.clutter_text.line_wrap=true;
        for(const w of [hdCheck,hdSample,hdStop,hdFeedback]){w.hide();hdBox.add_child(w);}
        hdRow.add_child(hdBox);hdRow.actor.hide();
        this.hdTrial=new HdTrialMenu({modal:inline('hd-mic'),now:()=>GLib.get_monotonic_time()/1000,
            render:v=>{
                hdCheck.visible=v.arm;hdSample.visible=v.sample;hdStop.visible=v.stop;
                hdFeedback.text=v.message;hdFeedback.visible=!!v.message;
                hdRow.actor.visible=v.arm||v.sample||v.stop||!!v.message;
            },
            schedule:(ms,fn)=>{
                let id=GLib.timeout_add(GLib.PRIORITY_DEFAULT,Math.max(1,Math.ceil(ms)),()=>{
                    id=0;fn();return GLib.SOURCE_REMOVE;
                });
                return ()=>{if(id){GLib.Source.remove(id);id=0;}};
            },
        });
        hdCheck.connect('clicked',()=>{if(this.micOpen)begin('hd-mic',()=>this.hdTrial.arm());});
        hdSample.connect('clicked',()=>{if(this.micOpen)void this.hdTrial.sample();});
        hdStop.connect('clicked',()=>{if(this.micOpen)this.hdTrial.stop(true);});
        overflow.menu.addMenuItem(stereo);
        overflow.menu.addMenuItem(this.micRow);
        overflow.menu.addMenuItem(hdRow);
        const snapshotRow=new PopupMenu.PopupBaseMenuItem({reactive:false,can_focus:false});
        const snapshot=new St.Button({label:'Проверить AAC в PipeWire',can_focus:true,style_class:'button'});
        snapshotRow.add_child(snapshot);
        snapshotRow.actor.hide();
        overflow.menu.addMenuItem(snapshotRow);
        this.compactAudio=new CompactAudio({request:requestAudioSnapshot,
            render:(text,available)=>{
                stereo.label.text=text;
                this.soundPanel.stereo(text===AAC_ACTIVE);
                snapshotRow.actor.visible=this.micOpen&&this.providerGate.allowed();
                snapshot.reactive=available;snapshot.can_focus=available;
            },
            schedule:(ms,expire)=>{
                let id=GLib.timeout_add(GLib.PRIORITY_DEFAULT,ms,()=>{
                    id=0;expire();return GLib.SOURCE_REMOVE;
                });
                return ()=>{if(id){GLib.Source.remove(id);id=0;}};
            },
        });
        snapshot.connect('clicked',()=>{
            if(this.micOpen&&this.providerGate.allowed()&&Main.sessionMode.currentMode==='user'&&Main.sessionMode.allowSettings){
                this.soundPanel.beginStereo();
                void this.compactAudio.check();
            }
        });
        this.micMenu=new MicMenu(launchMic,visible=>{
            this.micRow.label.text=visible?'Микрофон AirPods: активный локальный маршрут':
                'Микрофон AirPods: активный маршрут не подтверждён';
        });
        this.compactSession=Main.sessionMode.connect('updated',()=>this.syncCompactAudio());
        const {row:reviewRow,button:reviewButton}=inlineAction('Разрешить предпросмотр предложения…');
        const revokeRow=new PopupMenu.PopupMenuItem('Отозвать разрешение на предпросмотр');
        const reviewStatus=new PopupMenu.PopupMenuItem('',{reactive:false,can_focus:false});
        const advisoryRow=new PopupMenu.PopupMenuItem('Сигнал с телефона · не подтверждён',{reactive:false,can_focus:false});
        for(const row of [reviewRow,revokeRow,reviewStatus,advisoryRow]){row.actor.hide();overflow.menu.addMenuItem(row);}
        this.proposal=new ProposalReview({modal:(confirm,cancel)=>inline('proposal')(proposalCopy,confirm,cancel),now:()=>GLib.get_monotonic_time()/1000,
            render:v=>{
                reviewRow.actor.visible=v.arm;revokeRow.actor.visible=v.revoke;advisoryRow.actor.visible=v.advisory;
                reviewStatus.label.text=v.message;reviewStatus.actor.visible=!!v.message;
            },
            schedule:(ms,fn)=>{
                let id=GLib.timeout_add(GLib.PRIORITY_DEFAULT,Math.ceil(ms),()=>{
                    id=0;fn();return GLib.SOURCE_REMOVE;
                });
                return ()=>{if(id){GLib.Source.remove(id);id=0;}};
            },
        });
        reviewButton.connect('clicked',()=>{if(this.micOpen)begin('proposal',()=>this.proposal.arm());});
        revokeRow.connect('activate',()=>this.proposal.revoke());
        this.proposalSession=Main.sessionMode.connect('updated',()=>this.syncProposal());
        const localMenu=release=>{
            const rows=new PopupMenu.PopupMenuSection();
            const status=new PopupMenu.PopupMenuItem('',{reactive:false,can_focus:false});
            status.actor.hide();
            overflow.menu.addMenuItem(rows);overflow.menu.addMenuItem(status);
            const kind=release?'release':'connect';
            const local=new LocalConnectMenu({release,modal:inline(kind),now:()=>GLib.get_monotonic_time()/1000,
                render:v=>{
                    rows.removeAll();
                    const action=release?'Освободить AirPods для другого устройства':'Подключить AirPods к Fedora';
                    for(const target of v.choices){
                        const {row,button}=inlineAction(action+' · '+target.label);
                        rows.addMenuItem(row);
                        button.connect('clicked',()=>{
                            if(this.micOpen&&!this.localConnect.job&&!this.localRelease.job&&!this.noticeRelease?.blocksManual()&&!this.returnShortcut?.blocksManual())
                                begin(kind,()=>local.choose(target.id));
                        });
                    }
                    status.label.text=v.message;status.actor.visible=!!v.message;
                },
                schedule:(ms,fn)=>{
                    let id=GLib.timeout_add(GLib.PRIORITY_DEFAULT,Math.ceil(ms),()=>{
                        id=0;fn();return GLib.SOURCE_REMOVE;
                    });
                    return ()=>{if(id){GLib.Source.remove(id);id=0;}};
                },
            });
            return local;
        };
        this.localConnect=localMenu(false);
        this.localRelease=localMenu(true);
        const {row:noticeArm,button:noticeButton}=inlineAction('');
        const noticeCancel=new PopupMenu.PopupMenuItem('Отозвать локальное разрешение');
        const noticeStatus=new PopupMenu.PopupMenuItem('',{reactive:false,can_focus:false});
        noticeStatus.label.clutter_text.line_wrap=true;
        for(const row of [noticeArm,noticeCancel,noticeStatus]){row.actor.hide();overflow.menu.addMenuItem(row);}
        let noticeTarget=null;
        this.noticeRelease=new NoticeReleaseMenu({modal:inline('notice'),now:()=>GLib.get_monotonic_time()/1000,
            render:v=>{
                noticeTarget=v.target?.id??null;
                noticeArm.actor.visible=noticeTarget!==null;
                if(v.target)noticeButton.label='Отключение по локальному уведомлению · '+v.target.label;
                noticeCancel.actor.visible=v.revoke;
                noticeStatus.label.text=v.message;noticeStatus.actor.visible=!!v.message;
            },
            schedule:(ms,fn)=>{
                let id=GLib.timeout_add(GLib.PRIORITY_DEFAULT,Math.max(1,Math.ceil(ms)),()=>{
                    id=0;fn();return GLib.SOURCE_REMOVE;
                });
                return ()=>{if(id){GLib.Source.remove(id);id=0;}};
            }});
        noticeButton.connect('clicked',()=>{if(this.micOpen&&noticeTarget&&!this.localConnect.job&&!this.localRelease.job&&!this.returnShortcut?.blocksManual())begin('notice',()=>this.noticeRelease.begin(noticeTarget));});
        noticeCancel.connect('activate',()=>{void this.noticeRelease.cancel();});
        const shortcutRows=new PopupMenu.PopupMenuSection();
        const shortcutCancel=new PopupMenu.PopupMenuItem('Отозвать разрешение возврата');
        const shortcutStatus=new PopupMenu.PopupMenuItem('',{reactive:false,can_focus:false});
        shortcutStatus.label.clutter_text.line_wrap=true;
        for(const row of [shortcutRows,shortcutCancel,shortcutStatus])overflow.menu.addMenuItem(row);
        shortcutRows.actor.hide();shortcutCancel.actor.hide();shortcutStatus.actor.hide();
        this.returnShortcut=new ReturnShortcutMenu({modal:inline('return'),now:()=>GLib.get_monotonic_time()/1000,
            render:v=>{
                shortcutRows.removeAll();
                for(const target of v.choices){
                    const {row,button}=inlineAction('Ручной возврат через локальную команду · '+target.label);
                    shortcutRows.addMenuItem(row);
                    button.connect('clicked',()=>{
                        if(this.micOpen&&!this.localConnect.job&&!this.localRelease.job&&!this.noticeRelease.blocksManual())
                            begin('return',()=>this.returnShortcut.begin(target.id));
                    });
                }
                shortcutRows.actor.visible=v.choices.length>0;
                shortcutCancel.actor.visible=v.revoke;
                shortcutStatus.label.text=v.message;shortcutStatus.actor.visible=!!v.message;
            },
            schedule:(ms,fn)=>{
                let id=GLib.timeout_add(GLib.PRIORITY_DEFAULT,Math.max(1,Math.ceil(ms)),()=>{
                    id=0;fn();return GLib.SOURCE_REMOVE;
                });
                return ()=>{if(id){GLib.Source.remove(id);id=0;}};
            }});
        shortcutCancel.connect('activate',()=>{void this.returnShortcut.cancel();});
        const {row:transferStart,button:transferButton}=inlineAction('Передать AirPods другому устройству…');
        const transferStop=new PopupMenu.PopupMenuItem('Отменить передачу AirPods');
        const transferText=new PopupMenu.PopupMenuItem('',{reactive:false,can_focus:false});
        transferText.label.clutter_text.line_wrap=true;
        for(const row of [transferStart,transferStop,transferText]){row.actor.hide();overflow.menu.addMenuItem(row);}
        let transferTarget=null;
        this.activeTransfer=new ActiveTransfer({modal:inline('transfer'),now:()=>GLib.get_monotonic_time()/1000,
            render:v=>{
                transferTarget=v.target?.id??null;transferStart.actor.visible=transferTarget!==null;
                transferStop.actor.visible=v.cancel;
                transferText.label.text=v.message;transferText.actor.visible=!!v.message;
            },
            schedule:(ms,fn)=>{
                let id=GLib.timeout_add(GLib.PRIORITY_DEFAULT,Math.max(1,Math.ceil(ms)),()=>{
                    id=0;fn();return GLib.SOURCE_REMOVE;
                });
                return ()=>{if(id){GLib.Source.remove(id);id=0;}};
            }});
        transferButton.connect('clicked',()=>{if(this.micOpen&&transferTarget&&!this.localConnect.job&&!this.localRelease.job&&!this.noticeRelease.blocksManual())
            begin('transfer',()=>this.activeTransfer.prepare(transferTarget));});
        transferStop.connect('activate',()=>{void this.activeTransfer.cancel();});
        const {row:handbackStart,button:handbackButton}=inlineAction('Продолжить после возврата на Fedora…');
        const handbackStop=new PopupMenu.PopupMenuItem('Не продолжать этот трек');
        const handbackText=new PopupMenu.PopupMenuItem('',{reactive:false,can_focus:false});
        handbackText.label.clutter_text.line_wrap=true;
        for(const row of [handbackStart,handbackStop,handbackText]){row.actor.hide();overflow.menu.addMenuItem(row);}
        this.returnedPlayback=new ReturnedPlayback({modal:inline('handback'),now:()=>GLib.get_monotonic_time()/1000,
            render:v=>{handbackStart.actor.visible=v.start;handbackStop.actor.visible=v.stop;
                handbackText.label.text=v.message;handbackText.actor.visible=!!v.message;},
            schedule:(ms,fn)=>{let id=GLib.timeout_add(GLib.PRIORITY_DEFAULT,Math.max(1,Math.ceil(ms)),()=>{
                id=0;fn();return GLib.SOURCE_REMOVE;
            });return ()=>{if(id){GLib.Source.remove(id);id=0;}};}});
        handbackButton.connect('clicked',()=>{if(this.micOpen)begin('handback',()=>this.returnedPlayback.prepare());});
        handbackStop.connect('activate',()=>{void this.returnedPlayback.cancel();});
        this.localConnectSession=Main.sessionMode.connect('updated',()=>this.syncLocalConnect());
        const managedRow=new PopupMenu.PopupBaseMenuItem({reactive:false,can_focus:false});
        const managedBox=new St.BoxLayout({orientation:Clutter.Orientation.VERTICAL,x_expand:true});
        const startManaged=new St.Button({label:'Запустить службу настроек AirPods…',can_focus:true,style_class:'button'});
        const stopManaged=new St.Button({label:'Остановить службу настроек AirPods',can_focus:true,style_class:'button'});
        const managedLabel=new St.Label();
        managedLabel.clutter_text.line_wrap=true;
        for(const w of [startManaged,stopManaged,managedLabel]){w.hide();managedBox.add_child(w);}
        managedRow.add_child(managedBox);overflow.menu.addMenuItem(managedRow,0);
        managedLabel.text='Проверяю доступность службы AirPods…';managedLabel.show();
        this.managedProvider=new ManagedProviderMenu({modal:inline('managed'),now:()=>GLib.get_monotonic_time()/1000,
            render:v=>{
                startManaged.label=v.mode==='hd-trial'?'Подготовить службу HD-теста…':v.mode==='ear-session'?'Запустить службу для автопаузы…':v.mode==='readback-events'?'Запустить наблюдение AirPods…':'Запустить службу настроек AirPods…';
                stopManaged.label=v.mode==='hd-trial'?'Остановить службу HD-теста':v.mode==='ear-session'?'Остановить службу посадки AirPods':v.mode==='readback-events'?'Остановить наблюдение AirPods':'Остановить службу настроек AirPods';
                startManaged.visible=!v.stop;startManaged.reactive=!!v.start;startManaged.can_focus=!!v.start;
                stopManaged.visible=!!v.stop;managedLabel.text=v.message;managedLabel.visible=!!v.message;
                managedRow.actor.show();
                const diagnostics=JSON.stringify({port:!!this.managedPort,family:!!this.managedPort?.confirmFamily,
                    start:!!v.start,stop:!!v.stop,visible:managedRow.actor.visible,reason:v.reason});
                if(this.managedRenderDiagnostic!==diagnostics){
                    this.managedRenderDiagnostic=diagnostics;console.debug('AirPods Native managed menu '+diagnostics);
                }
            },
            schedule:(ms,fn)=>{
                let id=GLib.timeout_add(GLib.PRIORITY_DEFAULT,Math.max(1,Math.ceil(ms)),()=>{
                    id=0;fn();return GLib.SOURCE_REMOVE;
                });
                return ()=>{if(id){GLib.Source.remove(id);id=0;}};
            }});
        startManaged.connect('clicked',()=>{if(this.micOpen&&!this.localConnect.job&&!this.localRelease.job&&!this.noticeRelease.blocksManual()&&!this.returnShortcut.blocksManual())begin('managed',()=>this.managedProvider.prepare());});
        stopManaged.connect('clicked',()=>{if(this.micOpen)this.managedProvider.cancel(true);});
        const providerRow=new PopupMenu.PopupBaseMenuItem({reactive:false,can_focus:false});
        const providerBox=new St.BoxLayout({orientation:Clutter.Orientation.VERTICAL,x_expand:true});
        const providerCheck=new St.Button({label:'Проверить данные внешней службы AirPods',can_focus:true,style_class:'button'});
        const providerText=new St.Label();
        providerText.clutter_text.line_wrap=true;
        providerBox.add_child(providerCheck);providerBox.add_child(providerText);
        providerRow.add_child(providerBox);providerRow.actor.hide();overflow.menu.addMenuItem(providerRow,1);
        const wearArm=new St.Button({label:'Автопауза при снятии AirPods…',can_focus:true,style_class:'button'});
        const wearStop=new St.Button({label:'Остановить автопаузу',can_focus:true,style_class:'button'});
        const wearFeedback=new St.Label();
        wearFeedback.clutter_text.line_wrap=true;
        for(const w of [wearArm,wearStop,wearFeedback]){w.hide();providerBox.add_child(w);}
        const settingControl=listening=>{
            const feedback=new St.Label();
            feedback.clutter_text.line_wrap=true;
            const controls=new Map((listening?Object.keys(modeLabels):['on','off']).map(mode=>{
                const button=new St.Button({can_focus:true,style_class:'button',label:listening?'Режим: '+modeLabels[mode]:
                    (mode==='on'?'Включить':'Выключить')+' распознавание разговора'});
                button.hide();providerBox.add_child(button);
                return [mode,button];
            }));
            feedback.hide();providerBox.add_child(feedback);
            const kind=listening?'listening':'conversation';
            const controller=new ProviderConversation({listening,modal:inline(kind),now:()=>GLib.get_monotonic_time()/1000,
                render:v=>{
                    for(const [mode,button] of controls)button.visible=v.targets.includes(mode);
                    feedback.text=v.msg;feedback.visible=!!v.msg;
                    if(listening)this.soundListeningTargets=v.targets;
                    else this.soundConversationTargets=v.targets;
                    this.syncSoundSettings();
                },
                schedule:(ms,fn)=>{
                    let id=GLib.timeout_add(GLib.PRIORITY_DEFAULT,Math.max(1,Math.ceil(ms)),()=>{
                        id=0;fn();return GLib.SOURCE_REMOVE;
                    });
                    return ()=>{if(id){GLib.Source.remove(id);id=0;}};
                }});
            for(const [mode,button] of controls)button.connect('clicked',()=>{if(this.micOpen)begin(kind,()=>controller.prepare(mode));});
            return controller;
        };
        this.providerConversation=settingControl(false);
        this.providerListening=settingControl(true);
        this.soundSettingActions={
            listening:mode=>{if(this.micOpen)begin('listening',()=>this.providerListening.prepare(mode));},
            conversation:mode=>{if(this.micOpen)begin('conversation',()=>this.providerConversation.prepare(mode));},
        };
        this.wearAutoPause=new WearAutoPause({canBegin:()=>!this.wearAutoResume?.blocked(),modal:inline('wear'),now:()=>GLib.get_monotonic_time()/1000,
            render:v=>{
                wearArm.visible=v.arm;wearStop.visible=v.disarm;
                wearFeedback.text=v.message;wearFeedback.visible=!!v.message;
            },
            schedule:(ms,fn)=>{
                let id=GLib.timeout_add(GLib.PRIORITY_DEFAULT,Math.ceil(ms),()=>{
                    id=0;fn();return GLib.SOURCE_REMOVE;
                });
                return ()=>{if(id){GLib.Source.remove(id);id=0;}};
            },
        });
        wearArm.connect('clicked',()=>{if(this.micOpen)begin('wear',()=>this.wearAutoPause.prepare());});
        wearStop.connect('clicked',()=>this.wearAutoPause.revoke());
        const resumeArm=new St.Button({label:'Пауза и продолжение при надевании…',can_focus:true,style_class:'button'});
        const resumeStop=new St.Button({label:'Отозвать паузу и продолжение',can_focus:true,style_class:'button'});
        const resumeFeedback=new St.Label();
        resumeFeedback.clutter_text.line_wrap=true;
        for(const w of [resumeArm,resumeStop,resumeFeedback]){w.hide();providerBox.add_child(w);}
        this.wearAutoResume=new WearAutoPause({resume:true,canBegin:()=>!this.wearAutoPause.blocked(),
            modal:inline('resume'),now:()=>GLib.get_monotonic_time()/1000,
            render:v=>{
                resumeArm.visible=v.arm;resumeStop.visible=v.disarm;
                resumeFeedback.text=v.message;resumeFeedback.visible=!!v.message;
            },
            schedule:(ms,fn)=>{
                let id=GLib.timeout_add(GLib.PRIORITY_DEFAULT,Math.ceil(ms),()=>{
                    id=0;fn();return GLib.SOURCE_REMOVE;
                });
                return ()=>{if(id){GLib.Source.remove(id);id=0;}};
            },
        });
        resumeArm.connect('clicked',()=>{if(this.micOpen)begin('resume',()=>this.wearAutoResume.prepare());});
        resumeStop.connect('clicked',()=>this.wearAutoResume.revoke());
        const earStart=new St.Button({label:'Фоновая автопауза и возврат звука…',can_focus:true,style_class:'button'});
        const earStop=new St.Button({label:'Остановить фоновую автопаузу',can_focus:true,style_class:'button'});
        const earText=new St.Label();
        earText.clutter_text.line_wrap=true;
        for(const row of [earStart,earStop,earText]){row.hide();providerBox.add_child(row);}
        this.earSession=new EarSession({modal:inline('ear'),now:()=>GLib.get_monotonic_time()/1000,
            render:v=>{
                earStart.visible=v.start;earStop.visible=v.stop;
                earText.text=v.message;earText.visible=!!v.message;
            },
            schedule:(ms,fn)=>{
                let id=GLib.timeout_add(GLib.PRIORITY_DEFAULT,Math.max(1,Math.ceil(ms)),()=>{
                    id=0;fn();return GLib.SOURCE_REMOVE;
                });
                return ()=>{if(id){GLib.Source.remove(id);id=0;}};
            },
        });
        earStart.connect('clicked',()=>{if(this.micOpen)begin('ear',()=>this.earSession.prepare());});
        earStop.connect('clicked',()=>{void this.earSession.stop();});
        this.providerReadback=new ProviderReadback({now:()=>GLib.get_monotonic_time()/1000,
            render:v=>{
                providerRow.actor.visible=v.show;
                providerCheck.reactive=!v.pending;providerCheck.can_focus=!v.pending;
                this.manualSoundMedia=v.media;
                this.syncSoundSettings();
                providerText.text=v.lines.filter(line=>!line.startsWith('Режим сообщён:')&&!line.startsWith('Допустимы по данным')&&!line.startsWith('Распознавание разговора:')).join('\n');
                providerText.visible=providerText.text.length>0;
                this.wearAutoPauseScope=v.wearScope;
                this.wearAutoPause.update(this.wearAutoPausePort??null,this.wearAutoPauseScope);
                this.wearAutoResume.update(this.wearAutoResumePort??null,this.wearAutoPauseScope);
            },
            schedule:(ms,fn)=>{
                let id=GLib.timeout_add(GLib.PRIORITY_DEFAULT,Math.ceil(ms),()=>{
                    id=0;fn();return GLib.SOURCE_REMOVE;
                });
                return ()=>{if(id){GLib.Source.remove(id);id=0;}};
            },
        });
        providerCheck.connect('clicked',()=>void this.providerReadback.refresh());
        this.providerReadbackSession=Main.sessionMode.connect('updated',()=>this.syncProviderReadback());
        this.micEpoch = null;
        this.micOpen = false;
        this.micSignal = this.tile.menu.connect('open-state-changed', (_menu,open) => {
            this.micOpen = open;
            if(!open)this.inlineConfirm.invalidate();
            this.soundPanel.setOpen(open);
            this.syncProviderReadback();
            this.syncCompactAudio();
            this.micMenu.update(open&&this.providerGate.allowed(),this.micEpoch);
        });
        this.tile.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this.tile.menu.addMenuItem(overflow);
        this.tile.menu.addSettingsAction('Параметры звука…', 'gnome-sound-panel.desktop');
        this.quickSettingsItems.push(this.tile);
        // The panel button already offers the same menu.
        this.tile.visible = false;
        const battery = new PairBatteryAlert();
        this.observer = new Observer(state => {
            this.micEpoch = state.connectedEpoch ?? null;
            this.localConnectState=state;this.syncManagedProvider();
            this.syncProviderReadback();
            this.syncLocalConnect();this.syncProviderReadback();
            this.syncProposal();
            this.syncCompactAudio();
            policy.observer(this.micEpoch);
            observation.observer(this.micEpoch);
            this.micMenu.update(this.micOpen&&this.providerGate.allowed(),this.micEpoch);
            const decision = battery.update(state);
            if (decision.clear) this.batteryNotification?.destroy();
            if (decision.notify !== null) this.notifyBattery(decision.notify);
            this.glyph.visible = false;
            this.tile.subtitle = state.summary;
            this._airpodsStatusSection.removeAll();
            for (const text of state.rows)
                this._airpodsStatusSection.addMenuItem(new PopupMenu.PopupMenuItem(text, {reactive:false, can_focus:false}));
        }, {activate:false, activationAllowed:()=>this.providerGate.allowed(), onHandoff:raw=>{this.noticeHandoff=raw;this.conversationHandoff=raw;this.managedHandoff=raw;this.syncManagedProvider();this.hdTrialHandoff=raw;this.proposalQuiet=quietEpoch(raw);this.providerGate.setCore(raw);this.syncProviderReadback();this.providerReadback.status(raw);this.wearAutoPause.status(raw);this.wearAutoResume.status(raw);this.syncProposal();this.syncLocalConnect();this.proposal.phone(raw);policy.handoff(raw);observation.handoff(raw);},
            onObservationPort:port=>observation.bind(port),
            onProposalReviewPort:port=>{this.proposalPort=port;this.syncProposal();},
            onLocalConnectPort:port=>{this.localConnectPort=port;this.syncLocalConnect();},
            onLocalReleasePort:port=>{this.localReleasePort=port;this.syncLocalConnect();},
            onNoticeReleasePort:port=>{this.noticeReleasePort=port;this.syncLocalConnect();},
            onReturnShortcutPort:port=>{this.returnShortcutPort=port;this.syncLocalConnect();},
            onProviderReadbackPort:port=>{this.providerReadbackPort=port;this.syncProviderReadback();},
            onProviderConversationPort:port=>{this.providerConversationPort=port;this.syncProviderReadback();},
            onProviderListeningPort:port=>{this.providerListeningPort=port;this.syncProviderReadback();},
            onWearAutoPausePort:port=>{this.wearAutoPausePort=port;this.inlineConfirm.refresh();this.wearAutoPause.update(port,this.wearAutoPauseScope??null);},
            onEarSessionPort:port=>{this.earSessionPort=port;this.syncProviderReadback();},
            onActiveTransferPort:port=>{this.activeTransferPort=port;this.syncLocalConnect();},
            onReturnedPlaybackPort:port=>{this.returnedPlaybackPort=port;this.syncLocalConnect();},
            onWearAutoResumePort:port=>{this.wearAutoResumePort=port;this.inlineConfirm.refresh();this.wearAutoResume.update(port,this.wearAutoPauseScope??null);},
            onManagedProviderPort:port=>{this.managedPort=port;this.syncManagedProvider();},
            onHdTrialPort:port=>{this.hdTrialPort=port;this.syncProviderReadback();}});
        this.observer.start();
        // Without AUTO_START Gio watches only GetNameOwner and NameOwnerChanged.
        this.providerWatch=Gio.bus_watch_name(Gio.BusType.SESSION,COMPETING_NAME,Gio.BusNameWatcherFlags.NONE,
            (conn,_name,owner)=>{
                this.readbackProviderKey=conn&&typeof owner==='string'&&/^:[0-9]+\.[0-9]+$/.test(owner)?owner:null;
                this.providerGate.update(conn,owner);this.syncProviderReadback();
            },
            conn=>{
                this.readbackProviderKey=null;
                this.providerGate.update(conn,null);this.syncProviderReadback();
            });
    }
    syncSoundSettings(){
        if(!this.soundPanel)return;
        let media=this.micOpen?this.manualSoundMedia:null;
        let batteryText='';
        try{
            const raw=this.conversationHandoff;
            const managed=JSON.parse(raw)?.managed_provider;
            if(this.micOpen&&managed?.mode==='interactive'&&managed.state==='managed'){
                const data=readback(raw,this.micEpoch);
                media=data?.media??null;
                batteryText=data?.items.filter(item=>item.kind==='battery').map(item=>item.text).join(' · ')??'';
            }
        }catch{}
        this.soundPanel.battery(batteryText);
        const listening=media?this.soundListeningTargets??[]:[];
        const conversation=media?this.soundConversationTargets??[]:[];
        this.soundPanel.media(media,{listening,conversation,actions:this.soundSettingActions});
    }
    syncProviderReadback() {
        this.inlineConfirm?.refresh();
        const port=this.providerReadbackPort??null;
        const userSession=Main.sessionMode.currentMode==='user'&&Main.sessionMode.allowSettings;
        this.hdTrial?.update(this.hdTrialPort??null,this.hdTrialHandoff??null,this.micEpoch,
            userSession&&!!this.readbackProviderKey&&this.localConnectState?.deviceModel==='A3047');
        // Separate explicitly scoped provider exceptions: the provider is present, all normal AirPods controls
        // remain blocked by ProviderGate, and only an already-running pinned owned port
        // can authorize observation. Nothing here activates either service.
        this.earSession?.update(this.earSessionPort??null,this.conversationHandoff??null,this.micEpoch??null,
            this.readbackProviderKey??null,userSession);
        this.providerListening?.update(this.providerListeningPort??null,this.conversationHandoff??null,
            this.micEpoch??null,this.readbackProviderKey??null,userSession);
        this.providerConversation?.update(this.providerConversationPort??null,this.conversationHandoff??null,
            this.micEpoch??null,this.readbackProviderKey??null,userSession);
        this.providerReadback?.update(port,this.micEpoch??null,
            readbackScope(port,this.micEpoch,this.readbackProviderKey,this.micOpen,userSession),
            this.readbackProviderKey??null);
        this.syncSoundSettings();
    }
    syncManagedProvider(){
        try{
            this.managedProvider?.update(this.managedPort??null,this.managedHandoff??null,this.localConnectState,
                this.micEpoch,Main.sessionMode.currentMode==='user'&&Main.sessionMode.allowSettings);
        }catch(e){
            // Do not expose D-Bus payload or device details from an exception message.
            console.error('AirPods Native managed menu callback failed ('+(e instanceof TypeError?'TypeError':'Error')+')');
        }
    }
    syncLocalConnect() {
        this.inlineConfirm?.refresh();
        this.syncManagedProvider();
        const allowed=this.providerGate.allowed()&&Main.sessionMode.currentMode==='user'&&Main.sessionMode.allowSettings&&
            !this.managedProvider?.job&&!['confirmation-required','starting','managed'].includes(this.managedProvider?.state);
        this.localConnect?.update(this.localConnectPort??null,this.localConnectState,this.micEpoch,allowed);
        const eligible=allowed&&this.micEpoch!==null&&this.micEpoch===this.proposalQuiet;
        const reason=this.localReleasePort&&allowed&&this.micEpoch!==null?
            this.localConnectState?.deviceModel!=='A3047'?
                'Отключение недоступно: BlueZ не подтвердил модель A3047':
            !eligible?'Отключение недоступно: простой AirPods не подтверждён':null:null;
        this.localRelease?.update(this.localReleasePort??null,this.localConnectState,this.micEpoch,eligible,reason);
        this.returnedPlayback?.update(this.returnedPlaybackPort??null,this.noticeHandoff??null,this.micEpoch??null,allowed);
        this.activeTransfer?.update(this.activeTransferPort??null,this.noticeHandoff??null,this.localConnectState,this.micEpoch??null,allowed);
        this.noticeRelease?.update(this.noticeReleasePort??null,this.noticeHandoff??null,this.localConnectState,
            this.micEpoch??null,this.proposalQuiet??null,allowed);
        this.returnShortcut?.update(this.returnShortcutPort??null,this.noticeHandoff??null,this.localConnectState,allowed);
    }
    syncProposal() {
        this.inlineConfirm?.refresh();
        this.proposal?.update(this.proposalPort??null,this.micEpoch??null,this.proposalQuiet??null,
            this.providerGate.allowed()&&Main.sessionMode.currentMode==='user'&&Main.sessionMode.allowSettings);
    }
    syncCompactAudio() {
        const visible=this.micOpen&&this.providerGate.allowed()&&
            Main.sessionMode.currentMode==='user'&&Main.sessionMode.allowSettings;
        this.compactAudio?.scope(visible,this.micEpoch);
    }
    notifyBattery(percent) {
        this.batteryNotification?.destroy();
        if (!this.notificationSource) {
            const source = new MessageTray.Source({title:'AirPods Native', iconName:'audio-headphones-symbolic'});
            this.notificationSource = source;
            source.connect('destroy', () => { this.notificationSource = null; });
            Main.messageTray.add(source);
        }
        const notification = new MessageTray.Notification({source:this.notificationSource,
            title:'Низкий заряд AirPods', body:'Общий сообщённый заряд подключённых AirPods: ' + percent + '%.'});
        this.batteryNotification = notification;
        notification.connect('destroy', () => {
            if (this.batteryNotification === notification) this.batteryNotification = null;
        });
        this.notificationSource.addNotification(notification);
    }
    destroy() {
        this.inlineConfirm.destroy();
        this.inlineOverflow.disconnect(this.inlineOverflowSignal);
        this.inlineOverflow.actor.disconnect(this.overflowScrollSignal);
        Main.sessionMode.disconnect(this.inlineSessionSignal);
        this.activeTransfer.destroy();
        this.returnedPlayback.destroy();
        this.noticeRelease.destroy();
        this.returnShortcut.destroy();
        this.localRelease.destroy();
        this.localConnect.destroy();
        Main.sessionMode.disconnect(this.localConnectSession);
        this.proposal.destroy();
        Main.sessionMode.disconnect(this.proposalSession);
        this.compactAudio.destroy();
        Main.sessionMode.disconnect(this.compactSession);
        this.earSession.destroy();
        this.managedProvider.destroy();
        this.hdTrial.destroy();
        this.wearAutoResume.destroy();
        this.providerConversation.destroy();
        this.providerListening.destroy();
        this.wearAutoPause.destroy();
        this.providerReadback.destroy();
        Main.sessionMode.disconnect(this.providerReadbackSession);
        this.providerGate.destroy();
        if(this.providerWatch)Gio.bus_unwatch_name(this.providerWatch);
        this.tile.menu.disconnect(this.micSignal);
        this.advanced.destroy();
        this.soundPanel.destroy();
        this.micMenu.close();
        this.notificationSource?.destroy();
        this.observer?.stop();
        for (const item of this.quickSettingsItems) item.destroy();
        super.destroy();
    }
});
export default class AirPodsNative extends Extension {
    enable() {
        this.indicator = new Indicator();
        Main.panel.statusArea.quickSettings.addExternalIndicator(this.indicator, 2);
        this.tray = new Tray(this,this.indicator);
    }
    disable() {
        this.tray?.destroy();this.tray=null;
        this.indicator?.destroy();
        this.indicator = null;
    }
}
