import Clutter from 'gi://Clutter';
import St from 'gi://St';
import Gvc from 'gi://Gvc';
import Pango from 'gi://Pango';
import {getMixerControl} from 'resource:///org/gnome/shell/ui/status/volume.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {safeOutputLabel,listeningRows,conversationRows,sliderValue} from './sound-model.js';

const icons={transparency:'audio-headphones-symbolic',adaptive:'audio-volume-medium-symbolic',
    anc:'audio-volume-muted-symbolic',off:'process-stop-symbolic'};
export class SoundPanel {
    constructor(menu,canWrite) {
        this.canWrite=canWrite;this.open=false;this.signals=[];this.sinkSignals=[];
        this.row=new PopupMenu.PopupBaseMenuItem({reactive:false,can_focus:false,style_class:'airpods-sound-wrapper'});
        this.box=new St.BoxLayout({orientation:Clutter.Orientation.VERTICAL,style_class:'airpods-sound-panel',x_expand:true});
        this.row.add_child(this.box);menu.addMenuItem(this.row);
        const header=new St.BoxLayout({style_class:'airpods-sound-heading'});
        header.add_child(new St.Label({text:'Звук',x_expand:true}));
        this.badge=new St.Label({text:'Стерео',style_class:'airpods-sound-badge'});this.badge.hide();
        header.add_child(this.badge);this.box.add_child(header);
        this.charge=new St.Label({style_class:'airpods-sound-section'});
        this.charge.clutter_text.line_wrap=true;
        this.charge.hide();
        this.box.add_child(this.charge);
        this.volume=new Slider(0);this.volume.accessible_name='Громкость текущего выхода';
        this.volume.add_style_class_name('airpods-sound-slider');this.box.add_child(this.volume);
        this.volume.connect('drag-begin',()=>{this.dragging=true;this.dragSink=this.sink;});
        this.volume.connect('drag-end',()=>{
            const s=this.dragSink;this.dragging=false;this.dragSink=null;
            this.setVolume(s);this.syncVolume();
        });
        this.volume.connect('notify::value',()=>{if(!this.setting&&!this.dragging)this.setVolume(this.sink);});
        this.outputs=this.section('Вывод');
        this.listening=this.section('Режим прослушивания');
        this.conversation=this.section('Распознавание разговора');
        this.media(null);
    }
    section(title){
        this.box.add_child(new St.Label({text:title,style_class:'airpods-sound-section'}));
        const box=new St.BoxLayout({orientation:Clutter.Orientation.VERTICAL});
        this.box.add_child(box);return box;
    }
    add(box,label,icon,checked,action=null){
        const line=new St.BoxLayout({style_class:'airpods-sound-line'});
        line.add_child(new St.Icon({icon_name:icon,style_class:'airpods-sound-icon'}));
        const name=new St.Label({text:label,x_expand:true});
        name.clutter_text.ellipsize=Pango.EllipsizeMode.END;
        line.add_child(name);
        if(checked)line.add_child(new St.Icon({icon_name:'emblem-ok-symbolic',style_class:'airpods-sound-check'}));
        if(action){
            const btn=new St.Button({child:line,can_focus:true,reactive:true,x_expand:true,style_class:'airpods-sound-action',
                accessible_name:label});
            btn.connect('clicked',action);box.add_child(btn);
        }else{
            line.add_style_class_name(checked?'airpods-sound-reported':'airpods-sound-muted');
            box.add_child(line);
        }
    }
    battery(text){
        if(this.charge.text===text)return;
        this.charge.text=text;
        this.charge.visible=!!text;
    }
    media(state,{listening=[],conversation=[],actions}={}){
        const renderKey=JSON.stringify([state,listening,conversation]);
        if(this.mediaKey===renderKey)return;
        this.mediaKey=renderKey;
        this.listening.destroy_all_children();this.conversation.destroy_all_children();
        const allowed=Array.isArray(state?.allowed)?state.allowed:[];
        for(const row of listeningRows(state?.current,allowed)){
            const action=actions&&row.available&&listening.includes(row.key)?()=>actions.listening(row.key):null;
            const label=row.label+(row.checked||action?'':row.available?' · только просмотр':' · недоступно');
            this.add(this.listening,label,icons[row.key],row.checked,action);
        }
        for(const row of conversationRows(state?.configured)){
            const action=actions&&conversation.includes(row.key)?()=>actions.conversation(row.key):null;
            this.add(this.conversation,row.label+(row.checked||action?'':' · недоступно'),
                'audio-input-microphone-symbolic',row.checked,action);
        }
    }
    stereo(confirmed){this.badge.visible=confirmed===true&&this.stereoSink===this.sink&&this.uniqueCurrentAirPods;}
    beginStereo(){this.stereoSink=this.sink;this.stereo(false);}
    setOpen(open){
        if(this.open===open)return;
        this.open=open;
        if(open){
            try {
                this.control=getMixerControl();
                for(const name of ['state-changed','default-sink-changed','stream-added','stream-removed','output-added','output-removed','active-output-update'])
                    this.signals.push(this.control.connect(name,()=>this.sync()));
            }catch{}
        }else{
            for(const id of this.signals)this.control?.disconnect(id);
            this.signals=[];this.dragging=false;this.dragSink=null;this.stereo(false);
        }
        this.sync();
    }
    sync(){
        let next=null,sinks=[];
        try{
            if(this.open&&this.control?.get_state()===Gvc.MixerControlState.READY){
                next=this.control.get_default_sink();sinks=this.control.get_sinks()??[];
            }
        }catch{}
        if(next!==this.sink){
            if(this.dragging)this.dragSink=null;
            for(const id of this.sinkSignals)this.sink?.disconnect(id);
            this.sink=next;this.sinkSignals=[];this.stereoSink=null;this.stereo(false);
            if(next)for(const name of ['notify::volume','notify::is-muted'])
                this.sinkSignals.push(next.connect(name,()=>this.syncVolume()));
        }
        this.syncVolume();this.outputs.destroy_all_children();
        const id=next?.get_id();
        const actual=sinks.map(s=>({s,id:s.get_id(),name:safeOutputLabel(s.get_description())}))
            .filter(p=>p.name).sort((a,b)=>Number(b.id===id)-Number(a.id===id));
        const airpods=actual.filter(p=>/\bairpods\b/i.test(p.name));
        this.uniqueCurrentAirPods=airpods.length===1&&airpods[0].id===id;
        if(!this.uniqueCurrentAirPods)this.stereo(false);
        if(!actual.length)this.add(this.outputs,'Выход неизвестен','audio-speakers-symbolic',false);
        for(const p of actual.slice(0,4)){
            const output=this.control.lookup_device_from_stream(p.s);
            const current=p.id===id, icon=/airpods|headphones|наушники/i.test(p.name)?
                'audio-headphones-symbolic':'audio-speakers-symbolic';
            this.add(this.outputs,p.name,icon,current,!current&&output?()=>{
                if(!this.open||!this.canWrite())return;
                try {
                    const live=this.control.lookup_stream_id(p.id);
                    if(live!==p.s||!this.control.get_sinks().some(s=>s===live))return;
                    const selected=this.control.lookup_device_from_stream(live);
                    if(selected===output)this.control.change_output(selected);
                }catch{}
            }:null);
        }
    }
    syncVolume(){
        if(this.dragging)return;
        const ready=!!this.sink&&this.open;
        this.volume.reactive=ready;this.volume.can_focus=ready;
        this.setting=true;
        try{this.volume.value=ready&&!this.sink.is_muted?sliderValue(this.sink.volume,this.control.get_vol_max_norm()):0;}
        finally{this.setting=false;}
    }
    setVolume(sink){
        if(!sink||!this.open||!this.canWrite()||this.setting)return;
        try{
            if(this.control.get_default_sink()!==sink)return;
            const max=this.control.get_vol_max_norm(), value=Math.round(this.volume.value*max);
            if(!Number.isSafeInteger(value)||max<=0||value<0||value>max)return;
            if(sink.set_volume(value))sink.push_volume();
            if(sink.is_muted!==(value===0))sink.change_is_muted(value===0);
        }catch{}
    }
    destroy(){this.setOpen(false);}
}
