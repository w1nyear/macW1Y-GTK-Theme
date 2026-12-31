export function safeOutputLabel(text) {
    return typeof text==='string'?text.replace(/[\p{Cc}\p{Cf}]/gu,' ').trim().slice(0,120):'';
}
export function listeningRows(current,allowed=[]) {
    const keys=['transparency','adaptive','anc',...(allowed.includes('off')?['off']:[])];
    const labels={transparency:'Прозрачность',adaptive:'Адаптивный',anc:'Шумоподавление',off:'Выкл.'};
    return keys.map(key=>({key,label:labels[key],checked:key===current,available:allowed.includes(key)}));
}
export function conversationRows(configured){
    return ['on','off'].map(key=>({key,label:key==='on'?'Вкл.':'Выкл.',checked:key===configured}));
}
export const sliderValue=(value,max)=>Number.isFinite(value)&&Number.isFinite(max)&&max>0?
    Math.max(0,Math.min(value/max,1)):0;
