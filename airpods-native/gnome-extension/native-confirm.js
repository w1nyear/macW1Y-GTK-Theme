import Clutter from 'gi://Clutter';
import * as Dialog from 'resource:///org/gnome/shell/ui/dialog.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';
export function nativeConfirm({title,description,button},confirm,cancel) {
    const d=new ModalDialog.ModalDialog({destroyOnClose:true});
    d.contentLayout.add_child(new Dialog.MessageDialogContent({title,description}));
    let clicked=false;
    const abort=()=>{if(!clicked)cancel();};
    const b=d.addButton({label:'Отмена',default:true,action:abort});
    d.addButton({label:button,action:()=>{
        if(clicked||d.state!==ModalDialog.State.OPENED)return;clicked=true;confirm();
    }});
    d.setInitialKeyFocus(b);
    d.connect('key-press-event',(_a,e)=>{
        if(e.get_key_symbol()!==Clutter.KEY_Escape)return Clutter.EVENT_PROPAGATE;
        abort();return Clutter.EVENT_STOP;
    });
    d.connect('closed',abort);d.connect('destroy',abort);
    if(!d.open()){d.destroy();return null;}
    return ()=>{clicked=true;d.close();};
}
