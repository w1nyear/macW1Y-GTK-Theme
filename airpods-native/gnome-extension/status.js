export const validMicEpoch = value => typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value);
export const pending = (summary = 'Ожидание службы…') => ({summary, rows: [summary], connected: false});
const channels = {active:'Аудиотранспорт Fedora активен', idle:'Аудиотранспорт Fedora простаивает', pending:'Аудиотранспорт Fedora запускается'};
const componentLabels = {left:'Левый наушник',right:'Правый наушник',case:'Кейс'};
function componentRows(components) {
    if (!components || typeof components !== 'object' || Array.isArray(components)) return [];
    const rows = [];
    for (const [key, label] of Object.entries(componentLabels)) {
        if (!Object.hasOwn(components,key)) continue;
        const measurement = components[key];
        const percent = measurement?.percentage;
        const known = Number.isInteger(percent) && percent >= 0 && percent <= 100;
        if (measurement?.stale === true) {
            if (key === 'case' && known) rows.push(label + ': ' + percent + '% (последнее известное значение)');
            continue;
        }
        if (measurement?.stale != null && measurement.stale !== false) continue;
        const power = measurement?.charging;
        if (!known && typeof power !== 'boolean') continue;
        const suffix = power === true ? ' · заряжается' : power === false ? ' · не заряжается' : '';
        rows.push(label + ': ' + (known ? percent + '%' : 'заряд неизвестен') + suffix);
    }
    return rows;
}
export function cachedDeviceInfo(data,epoch) {
    if (!validMicEpoch(epoch) || !data || typeof data !== 'object' || Array.isArray(data) ||
        data.source !== 'bluez-gatt-cache' || data.stale === true) return [];
    const model = typeof data.model_number === 'string' && /^A[0-9]{4}$/.test(data.model_number) ? data.model_number : null;
    const firmware = typeof data.firmware_revision === 'string' && /^[0-9]{1,2}[A-Z][0-9]{1,4}$/.test(data.firmware_revision) ?
        data.firmware_revision : null;
    return [...(model ? ['Модель: '+model] : []), ...(firmware ? ['Версия прошивки: '+firmware] : [])];
}
export function visibleDeviceInfo(rows,reveal) {
    return reveal === true && Array.isArray(rows) && rows.length ?
        'Последние данные BlueZ (из кэша, не проверено сейчас):\n' + rows.join('\n') : '';
}
export function project(s) {
    if (typeof s?.available !== 'boolean' || !Array.isArray(s.paired_airpods))
        return pending('Служба вернула неизвестное состояние');
    if (!s.available) return pending('Bluetooth недоступен');
    if (!s.paired_airpods.length) return pending('Сопряжённых AirPods нет');
    const rows = [], deviceCards = []; let connected = 0, measuredMinimum = null;
    for (const d of s.paired_airpods) {
        if (typeof d?.connected !== 'boolean') return pending('Служба вернула неизвестное состояние');
        const raw = d.battery_percent;
        const known = Number.isInteger(raw) && raw >= 0 && raw <= 100;
        const adapter = d.adapter_usb_id;
        deviceCards.push({
            adapterId: typeof adapter === 'string' && /^[a-f0-9]{4}:[a-f0-9]{4}$/i.test(adapter) ? adapter.toLowerCase() : null,
            connected:d.connected,
            battery:d.connected && known ? raw : null,
        });
        rows.push(d.connected ? 'Подключены · ' + (known ? 'заряд ' + raw + '%' : 'заряд неизвестен') : 'Не подключены');
        if (typeof adapter === 'string' && /^[0-9a-f]{4}:[0-9a-f]{4}$/i.test(adapter))
            rows.push('Модель USB-адаптера: ' + adapter.toLowerCase());
        if (!d.connected && d.battery_components?.case?.stale === true)
            rows.push(...componentRows({case:d.battery_components.case}));
        if (d.connected) {
            connected++;
            rows.push(...componentRows(d.battery_components));
            if (known) measuredMinimum = measuredMinimum === null ? raw : Math.min(raw, measuredMinimum);
            rows.push(Object.hasOwn(channels, d.transport_state) ? channels[d.transport_state] : 'Состояние аудиотранспорта неизвестно');
        }
    }
    const connectedEpoch = connected === 1 && validMicEpoch(s.connected_airpods_epoch) ? s.connected_airpods_epoch : null;
    const deviceInformation = cachedDeviceInfo(s.device_information,connectedEpoch);
    const deviceModel=deviceInformation.includes('Модель: A3047')?'A3047':null;
    return {summary:s.paired_airpods.length === 1 ? rows[0] : 'Подключено: ' + connected + ' из ' + s.paired_airpods.length, connected:connected > 0, connectedEpoch, deviceInformation, deviceModel, deviceCards, rows, batteryPercent:measuredMinimum};
}

// An unknown/disconnected report resets the baseline; it is not a battery reading.
export class LowBattery {
    constructor() { this.last = null; this.latched = false; }
    update(percent) {
        if (!Number.isInteger(percent) || percent < 0 || percent > 100) {
            this.last = null; this.latched = false;
            return false;
        }
        if (percent >= 25) this.latched = false;
        const warn = this.last !== null && this.last > 15 && percent <= 15 && !this.latched;
        if (percent <= 15) this.latched = true;
        this.last = percent;
        return warn;
    }
}

export const segmentEnabled = (match,busy) => Number.isInteger(match) && match >= 0 && busy === false;

// This is presentation only; callers never dispatch a target from a tile.
export function compactTiles(rows,adapterId) {
    if (!Array.isArray(rows)) return [];
    return rows.filter(r=>r && (!adapterId || r.adapterId===adapterId)).map(r=>({
        adapterId:r.adapterId ?? null,
        connected:r.connected===true,
        charge:r.connected===true && Number.isInteger(r.battery) && r.battery>=0 && r.battery<=100 ? r.battery+'%' : null,
    }));
}
// An aggregate minimum is not an identity: never treat a different pair's
// lower reading as a threshold crossing.
export class PairBatteryAlert {
    constructor() { this.epoch = null; this.alarm = new LowBattery(); }
    update(state) {
        const epoch = validMicEpoch(state?.connectedEpoch) ? state.connectedEpoch : null;
        const value = state?.batteryPercent;
        const switched = epoch !== this.epoch;
        if (switched || epoch === null) this.alarm = new LowBattery();
        this.epoch = epoch;
        if (epoch === null) return {clear:true,notify:null};
        const known = Number.isInteger(value) && value >= 0 && value <= 100;
        const notify = this.alarm.update(value) ? value : null;
        return {clear:switched || !known || value >= 25,notify};
    }
}
