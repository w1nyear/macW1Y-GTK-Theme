import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';
import Pango from 'gi://Pango';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {InlineConfirmController} from './inline-confirm-controller.js';

import {inlineView} from './inline-confirm-view.js';
const {inlineAction,renderer}=inlineView({St,Clutter,GLib,Pango,PopupMenu,stage:global.stage});
export {inlineAction};
export function menuConfirm({capture,anchor}) {
    return new InlineConfirmController({capture,render:(copy,actions)=>{
        const menu=anchor();
        if(!menu?.isOpen)return null;
        return renderer(menu,copy,actions);
    }});
}
