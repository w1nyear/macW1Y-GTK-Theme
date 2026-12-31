export function inlineView({St,Clutter,GLib,Pango,PopupMenu,stage}) {
// PopupMenuItem.activate() closes its containing popup; an inert native row with a
// real St.Button is the required initiating control for async confirmation.
function inlineAction(label) {
    const row=new PopupMenu.PopupBaseMenuItem({reactive:false,can_focus:false,activate:false});
    const button=new St.Button({label,can_focus:true,reactive:true,x_expand:true,style_class:'button'});

    row.add_child(button);return {row,button};
}
function renderer(menu, copy, actions) {
    const row=new PopupMenu.PopupBaseMenuItem({reactive:false,can_focus:false,activate:false});
    const box=new St.BoxLayout({orientation:Clutter.Orientation.VERTICAL,x_expand:true});
    row.add_child(box);
    const title=new St.Label({text:copy.title,x_expand:true});
    const desc=new St.Label({text:copy.description,x_expand:true});
    for(const label of [title,desc]) {
        label.clutter_text.line_wrap=true;
        label.clutter_text.line_wrap_mode=Pango.WrapMode.WORD_CHAR;
        box.add_child(label);
    }
    // Keep buttons compact, vertically stacked to prevent a long named effect
    // widening the opaque menu. No theme changes.
    const cancel=new St.Button({label:'Отмена',can_focus:true,reactive:true,x_expand:true,style_class:'button'});
    const confirmLabel=new St.Label({text:copy.button});
    confirmLabel.clutter_text.line_wrap=true;
    confirmLabel.clutter_text.line_wrap_mode=Pango.WrapMode.WORD_CHAR;
    const confirm=new St.Button({child:confirmLabel,accessible_name:copy.button,can_focus:false,reactive:false,x_expand:true,style_class:'button'});
    box.add_child(cancel);box.add_child(confirm);
    let dead=false,id=0;
    const teardown=()=>{
        if(dead)return;dead=true;
        if(id){GLib.Source.remove(id);id=0;}
        row.destroy();
    };
    row.connect('destroy',()=>{if(!dead){dead=true;if(id){GLib.Source.remove(id);id=0;}actions.cancel();}});
    cancel.connect('clicked',actions.cancel);
    confirm.connect('clicked',actions.confirm);
    row.connect('key-press-event',(_actor,e)=>{
        const symbol=e.get_key_symbol();
        if(symbol===Clutter.KEY_Escape){
            actions.cancel();return Clutter.EVENT_STOP;
        }
        if([Clutter.KEY_Tab,Clutter.KEY_ISO_Left_Tab,Clutter.KEY_Up,Clutter.KEY_Down].includes(symbol)){
            const current=stage.get_key_focus();
            if(current===cancel||current===confirm){
                (current===cancel&&confirm.can_focus?confirm:cancel).grab_key_focus();
                return Clutter.EVENT_STOP;
            }
        }
        // Focus traversal may be handled by the ancestor controller on Escape;
        // closure of any containing menu is an independent cancellation hook.
        return Clutter.EVENT_PROPAGATE;
    });
    menu.addMenuItem(row,0);
    // Wait one main-loop turn for mapping before establishing safe default focus.
    id=GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE,()=>{
        id=0;
        if(dead||!row.mapped||!cancel.mapped){actions.cancel();return GLib.SOURCE_REMOVE;}
        cancel.grab_key_focus();
        if(stage.get_key_focus()!==cancel){actions.cancel();return GLib.SOURCE_REMOVE;}
        confirm.reactive=true;confirm.can_focus=true;
        actions.focusReady();
        return GLib.SOURCE_REMOVE;
    });
    return teardown;
}
    return {inlineAction,renderer};
}
