// SPDX-License-Identifier: MIT
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

const provider='io.github.Lucenx9.PlasmaPods';
const toggle=['Выкл.', 'Вкл.'];
const rows=[
    ['microphone','Микрофон',['Авто','Правый','Левый']],
    ['one','Шумоподавление с одним наушником',toggle],
    ['personal','Персональная громкость',toggle],
    ['level','Адаптивное подавление',[0,25,50,75,100]],
    ['chime','Громкость сигналов',[0,20,40,60,80,100]],
    ['swipe','Громкость свайпом',toggle],
    ['swipeInterval','Длина свайпа',['Обычная','Длиннее','Макс.'],1],
    ['press','Темп нажатий',['Обычный','Медленнее','Мин.']],
    ['hold','Удержание',['Обычное','Короче','Мин.']],
    ['calls','Выключить микрофон в звонке',['Одно нажатие','Два нажатия']],
    ['stem','Смена трека через Fedora',toggle],
];

export class Advanced {
    constructor(menu,allowed) {
        this.allowed=allowed;
        this.seq=0;
        this.menu=menu;
        const row=new PopupMenu.PopupBaseMenuItem({reactive:false,can_focus:false});
        this.box=new St.BoxLayout({orientation:Clutter.Orientation.VERTICAL,x_expand:true});
        row.add_child(this.box);
        menu.addMenuItem(row);
        this.signal=menu.connect('open-state-changed',(_m,open)=>{
            this.cancel();
            if(open)this.refresh();
        });
    }
    cancel(){
        this.seq++;
        if(this.timer) GLib.Source.remove(this.timer);
        this.timer=0;
        this.pending?.cancel();
        this.pending=null;
    }
    destroy(){this.cancel();this.menu.disconnect(this.signal);}
    label(text){
        const item=new St.Label({text,style_class:'airpods-sound-section',x_expand:true});
        item.clutter_text.line_wrap=true;
        this.box.add_child(item);
    }
    request(method,args,cb){
        this.cancel();
        const id=this.seq;
        this.pending=new Gio.Cancellable();
        Gio.DBus.session.call(provider,'/PlasmaPods/Controls','org.airpodsnative.Controls1',method,
            args,null,Gio.DBusCallFlags.NO_AUTO_START,1800,this.pending,(bus,result)=>{
                if(this.seq!==id||!this.menu.isOpen)return;
                this.pending=null;
                let value=null;
                try{value=bus.call_finish(result).deepUnpack()[0];}catch{}
                cb(value);
            });
    }
    refresh(edit=null,attempt=0){
        this.request('Settings',null,raw=>{
            let data;
            try{data=JSON.parse(raw);}catch{}
            this.box.destroy_all_children();
            if(!data){this.label('Настройки доступны при подключении AirPods');return;}
            if(edit && data[edit.key]!==edit.value && attempt<3){
                this.label('Ждём ответ AirPods…');
                this.timer=GLib.timeout_add(GLib.PRIORITY_DEFAULT,500,()=>{
                    this.timer=0;this.refresh(edit,attempt+1);return GLib.SOURCE_REMOVE;
                });
                return;
            }
            if(edit && data[edit.key]!==edit.value)this.label('AirPods не подтвердили изменение');
            for(const [key,title,options,base=0] of rows){
                const old=data[key];
                if(!Number.isInteger(old))continue;
                const pct=typeof options[0]==='number';
                this.label(title+(pct?' · '+old+'%':old===255?' · неизвестно':''));
                const line=new St.BoxLayout({x_expand:true,style:'spacing: 4px;'});
                this.box.add_child(line);
                options.forEach((option,i)=>{
                    const value=pct?option:i+base;
                    const button=new St.Button({label:String(option),style_class:'button',
                        style:'padding: 5px 6px; font-size: 0.9em;'+(value===old?' background-color: #3678f5; color: #ffffff;':''),
                        accessible_name:title+' '+option,can_focus:true,x_expand:true});
                    button.connect('clicked',()=>{
                        if(this.pending||value===old||!this.menu.isOpen||!this.allowed())return;
                        this.request('Change',new GLib.Variant('(syy)',[key,old,value]),ok=>{
                            if(ok)this.refresh({key,value});
                            else this.refresh({key,value},3);
                        });
                    });
                    line.add_child(button);
                });
                if(key==='stem')this.label('2 — далее, 3 — назад · до отключения');
            }
        });
    }
}
