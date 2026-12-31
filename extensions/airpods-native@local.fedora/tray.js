import {BatteryOsd} from './battery-osd.js';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {getMixerControl} from 'resource:///org/gnome/shell/ui/status/volume.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';
import {Advanced} from './advanced.js';
import {readback} from './provider-readback.js';

const center=Clutter.ActorAlign.CENTER;
const box=(vertical=false,style='')=>new St.BoxLayout({x_expand:true,style_class:style,
    orientation:vertical?Clutter.Orientation.VERTICAL:Clutter.Orientation.HORIZONTAL});
const label=(text,style='',expand=false)=>new St.Label({text,style_class:style,x_expand:expand,y_align:center});
const btn=(child,action,name)=> {
    const b=new St.Button({child,can_focus:true,x_expand:true,accessible_name:name,style_class:'airpods-sound-tray-button'});
    b.connect('clicked',action);return b;
};
const allowed=()=>Main.sessionMode.currentMode==='user'&&Main.sessionMode.allowSettings;

export class Tray {
    constructor(extension,owner){
        this.owner=owner;
        this.batteryOsd = new BatteryOsd();
        this.icons=extension.dir.get_child('icons');
        this.panel=new PanelMenu.Button(0.5,'Звук',false);
        this.owner.providerConversation.direct=()=>this.active();
        this.badge=box();
        this.panel.add_child(this.badge);
        const shift=Main.panel.statusArea['mist-next-shift']?.container;
        const position=Main.panel._rightBox.get_children().indexOf(shift)+1;
        Main.panel.addToStatusArea('airpods-native-sound',this.panel,position,'right');
        const menu=this.panel.menu;
        menu.box.add_style_class_name('airpods-sound-tray');
        const row=new PopupMenu.PopupBaseMenuItem({reactive:false,can_focus:false});
        row.set_style('padding: 0;');menu.addMenuItem(row);
        this.main=box(true,'airpods-sound-tray-main');
        row.add_child(this.main);
        const header=box(false,'airpods-sound-tray-head');
        header.add_child(label('Звук','airpods-sound-tray-title',true));
        this.stereo=label('Стерео','airpods-sound-tray-caption');
        header.add_child(this.stereo);
        header.add_child(this.icon('audio-x-generic-symbolic',16,'airpods-sound-tray-blue'));
        this.main.add_child(header);
        const volume=box(false,'airpods-sound-tray-volume');
        this.slider=new Slider(0);
        this.slider.x_expand=true;
        this.slider.y_align=center;
        this.slider.accessible_name='Громкость';
        this.slider.add_style_class_name('airpods-sound-tray-slider');
        this.slider.connect('notify::value',()=>{
            if(this.refreshing||!this.sink||!this.active()||this.sink!==this.mixer.get_default_sink())return;
            const value=Math.round(this.slider.value*this.mixer.get_vol_max_norm());
            if(this.sink.set_volume(value))this.sink.push_volume();
            if(this.sink.is_muted!==(value===0))this.sink.change_is_muted(value===0);
        });
        volume.add_child(this.icon('audio-volume-low-symbolic',16));volume.add_child(this.slider);
        volume.add_child(this.icon('audio-volume-high-symbolic',16));this.main.add_child(volume);
        this.title('Вывод');
        this.outputs=box(true);this.main.add_child(this.outputs);
        this.note=label('','airpods-sound-tray-caption');
        this.note.hide();this.main.add_child(this.note);
        this.groups=box(true);this.main.add_child(this.groups);
        this.separator(this.main);
        this.action('Параметры AirPods…','preferences-system-symbolic',()=>this.page(true));
        this.action('Параметры звука…','audio-speakers-symbolic',()=>{
            menu.close();Gio.DesktopAppInfo.new('gnome-sound-panel.desktop')?.launch([],null);
        });
        this.settings=box(true,'airpods-sound-tray-main');row.add_child(this.settings);
        const back=box(false,'airpods-sound-tray-line');
        back.add_child(this.icon('go-previous-symbolic'));back.add_child(label('Параметры AirPods','airpods-sound-tray-title',true));
        this.settings.add_child(btn(back,()=>this.page(false),'Назад к звуку'));
        this.battery=label('','airpods-sound-tray-caption');this.settings.add_child(this.battery);
        const scroll=new St.ScrollView({style:'height: 486px;',x_expand:true});
        scroll.set_policy(St.PolicyType.NEVER,St.PolicyType.AUTOMATIC);
        const section=new PopupMenu.PopupMenuSection();
        scroll.set_child(section.actor);this.settings.add_child(scroll);
        this.advanced=new Advanced({addMenuItem:x=>section.addMenuItem(x),connect:()=>0,disconnect:()=>{},get isOpen(){return menu.isOpen;}},()=>this.active()&&this.settings.visible);
        this.section=section;
        this.settings.hide();
        this.slider.connect("drag-begin",()=>{this.dragging=true;});this.slider.connect("drag-end",()=>{this.dragging=false;});
        this.mixer=getMixerControl();
        this.signals=['state-changed','default-sink-changed','stream-added','stream-removed','active-output-update']
            .map(signal=>this.mixer.connect(signal,()=>this.updateIcon()));
        this.updateIcon();
        menu.connect('open-state-changed',(_m,open)=>{
            this.page(false);
            if(open){
                this.notice('');
                this.sync();
                this.tick=GLib.timeout_add(GLib.PRIORITY_DEFAULT,500,()=>{this.sync();return GLib.SOURCE_CONTINUE;});
            }else this.stop();
        });
    }
    updateIcon(){
        if(this.dead)return;
        const sink=this.mixer.get_default_sink();
        const desc=sink?.get_description()??'';
        const name=sink?.get_name()??'';
        const icon=/airpods/i.test(desc)?'pods':
            /EA294WMi|DisplayPort|HDMI/i.test(desc)||name.endsWith('hdmi-stereo-extra5')?'video-display-symbolic':
            name.startsWith('bluez_output.')?'audio-headphones-symbolic':'audio-volume-high-symbolic';
        if(icon!==this.currentIcon){
            this.currentIcon=icon;
            this.badge.destroy_all_children();
            this.badge.add_child(this.icon(icon==='pods'?'audio-headphones-symbolic':icon,17,'system-status-icon'));
        }
        this.panel.accessible_name='Звук · '+(icon==='pods'?'AirPods Pro':icon==='video-display-symbolic'?'Монитор':desc||'Выход');
    }
    active(){return !this.dead&&this.panel.menu.isOpen&&allowed();}
    icon(name,size=18,style=''){
        const prop=name.endsWith('-symbolic')?{icon_name:name}:
            {gicon:new Gio.FileIcon({file:this.icons.get_child(name+'-symbolic.svg')})};
        return new St.Icon({...prop,icon_size:size,style_class:style,y_align:center});
    }
    page(show){
        this.main.visible=!show;this.settings.visible=show;
        this.advanced.cancel();
        if(show)this.advanced.refresh();
    }
    separator(parent){parent.add_child(new St.Widget({style_class:'airpods-sound-tray-rule'}));}
    title(text,parent=this.main){
        this.separator(parent);parent.add_child(label(text,'airpods-sound-tray-caption'));
    }
    action(text,icon,fn){
        const line=box(false,'airpods-sound-tray-line');
        line.add_child(this.icon(icon));line.add_child(label(text,'',true));
        this.main.add_child(btn(line,()=>{if(this.active())fn();},text));
    }
    notice(text){this.note.text=text;this.note.visible=!!text;}
    device(name,icon,current,action,detail){
        const line=box(false,'airpods-sound-tray-device');
        line.add_child(this.icon(icon,18,'airpods-sound-tray-disc'));
        const words=box(true);
        words.add_child(label(name,'airpods-sound-tray-device-name'));
        if(detail)words.add_child(label(detail,'airpods-sound-tray-detail'));
        line.add_child(words);
        if(current)line.add_child(this.icon('object-select-symbolic',17));
        const button=btn(line,()=>{if(this.active())action();},name);
        if(current)button.add_style_class_name('airpods-sound-tray-selected');
        this.outputs.add_child(button);
    }
    choose(pods){
        if(this.connecting||!this.active())return;
        this.connecting=true;
        this.notice(pods?'Подключение AirPods…':'Выбираю DisplayPort…');
        const api='org.airpodsnative.Output1';
        Gio.DBus.session.call(api,'/org/airpodsnative/Output1',api,pods?'SelectAirPods':'SelectMonitor',null,null,
            Gio.DBusCallFlags.NO_AUTO_START,23000,null,(bus,result)=>{
                this.connecting=false;
                if(this.dead)return;
                let status;
                try{status=bus.call_finish(result).deepUnpack()[0];}catch(e){console.warn('AirPods output:',e.message);}
                this.notice(({ok:'',busy:'Идёт звонок или занят микрофон',route:'Аудиовыход пока не готов',
                    denied:'Запрос не принят службой'})[status]??(pods?'Проверьте, открыты ли AirPods':'Монитор недоступен'));
                this.updateIcon();
                this.sync();
            });
    }
    option(text,icon,checked,can,controller,key){
        const line=box(false,'airpods-sound-tray-line');
        const mark=this.icon('object-select-symbolic',15,'airpods-sound-tray-blue');
        mark.opacity=checked?255:0;line.add_child(mark);
        line.add_child(this.icon(icon));line.add_child(label(text,'',true));
        const button=btn(line,()=>{
            if(this.active()&&can&&!checked)void controller.prepare(key);
        },text);
        button.reactive=can&&!checked;
        if(!can&&!checked)button.opacity=120;
        this.groups.add_child(button);
    }
    sync(){
        if(!this.active())return;
        const o=this.owner;
        const sink=this.mixer.get_default_sink();
        this.sink=sink;
        this.refreshing=true;
        this.slider.reactive=!!sink;
        if(!this.dragging)this.slider.value=sink&&!sink.is_muted?
            Math.min(1,sink.volume/this.mixer.get_vol_max_norm()):0;
        this.refreshing=false;
        this.stereo.visible=sink?.get_channel_map()?.get_num_channels()===2;
        const all=this.mixer.get_sinks();
        const dp=all.find(s=>/EA294WMi/i.test(s.get_description()))??
            all.find(s=>s.get_name()?.endsWith('hdmi-stereo-extra5'));
        const pods=all.find(s=>/airpods/i.test(s.get_description()));
        const data=readback(o.conversationHandoff,o.micEpoch);
        const charge=data?.items.filter(x=>x.kind==='battery').map(x=>x.text.replace(' (заряжается)','↯').replace(' (оптимизированная зарядка)','↯')).join(' · ')??'';
        this.battery.text=charge;this.battery.visible=!!charge;
        const token=JSON.stringify([sink?.get_id(),dp?.get_id(),pods?.get_id(),charge,data?.media,o.soundListeningTargets,o.soundConversationTargets]);
        if(this.token===token)return;
        this.token=token;
        this.outputs.destroy_all_children();
        if(dp)this.device('DisplayPort · EA294WMi','video-display-symbolic',dp===sink,()=>this.choose(false));
        this.device('AirPods Pro','pods',!!pods&&pods===sink,()=>this.choose(true),pods?charge:'Подключить');
        this.groups.destroy_all_children();
        if(!pods||pods!==sink)return;
        const m=data?.media;
        this.title('Режим прослушивания',this.groups);
        for(const [key,text] of [['transparency','Прозрачность'],['adaptive','Адаптивный'],['anc','Шумоподавление']])
            this.option(text,key,m?.current===key,o.soundListeningTargets?.includes(key),o.providerListening,key);
        this.title('Распознавание разговора',this.groups);
        for(const [key,text] of [['off','Выкл.'],['on','Вкл.']])
            this.option(text,key==='on'?'voice':'microphone-sensitivity-muted-symbolic',m?.configured===key,
                o.soundConversationTargets?.includes(key),o.providerConversation,key);
    }
    stop(){if(this.tick)GLib.Source.remove(this.tick);this.tick=0;this.token=null;}
    destroy(){this.batteryOsd.destroy();this.dead=true;for(const id of this.signals)this.mixer.disconnect(id);this.stop();this.advanced.destroy();this.panel.destroy();}
}
