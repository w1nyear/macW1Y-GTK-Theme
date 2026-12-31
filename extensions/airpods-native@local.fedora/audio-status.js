export const audioHelper = '/usr/libexec/apple-native/audio-status.py';

export function audioSummary(text) {
    if (typeof text !== 'string' || text.length > 16384) throw Error('invalid audio snapshot');
    const data = JSON.parse(text);
    if (data?.schema !== 1 || !Array.isArray(data.cards)) throw Error('unknown audio schema');
    if (data.status === 'graph-unavailable-or-invalid') return 'Граф PipeWire недоступен.';
    if (data.status === 'no-matching-airpods-card') return 'В PipeWire нет подходящего аудиоустройства AirPods.';
    if (data.status !== 'observed' || data.cards.length < 1 || data.cards.length > 32)
        throw Error('inconsistent audio snapshot');
    return data.cards.map((card, i) => {
        if (!card || !['active_aac_stereo','active_same_card_capture','hfp_path_observed']
            .every(key => typeof card[key] === 'boolean')) throw Error('invalid device evidence');
        const prefix = data.cards.length > 1 ? 'AirPods ' + (i + 1) + ': ' : '';
        const playback = card.hfp_path_observed ? 'обнаружен маршрут HFP (режим гарнитуры, не AAC-стерео)' : card.active_aac_stereo ?
            'активный маршрут AAC-стерео' : 'маршрут воспроизведения не подтверждён';
        const capture = card.active_same_card_capture ?
            'в PipeWire активна связь с источником захвата тех же AirPods' :
            'активный захват AirPods не подтверждён';
        return prefix + playback + '\n' + capture;
    }).join('\n\n') + '\nЭто общий снимок PipeWire, не диагностика выбранного USB-адаптера. Фактический звук и запись по этому снимку не проверяются.';
}

// Frame one record at a time, never accumulate more than maxBytes.
export class AudioFrames {
    constructor(maxBytes = 16384) {
        this.bytes = new Uint8Array(maxBytes);
        this.used = 0;
        this.decoder = new TextDecoder('utf-8',{fatal:true});
    }
    feed(chunk) {
        const records = [];
        if (!(chunk instanceof Uint8Array)) throw Error('invalid audio bytes');
        for (const byte of chunk) {
            if (byte === 10) {
                if (!this.used) throw Error('empty audio frame');
                records.push(this.decoder.decode(this.bytes.subarray(0,this.used)));
                this.used = 0;
            } else {
                if (this.used >= this.bytes.length) throw Error('audio frame exceeds limit');
                this.bytes[this.used++] = byte;
            }
        }
        return records;
    }
}
