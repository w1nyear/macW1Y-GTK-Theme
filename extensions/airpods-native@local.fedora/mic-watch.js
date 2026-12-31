export const MIC_HELPER='/usr/libexec/apple-native/mic_watch.py';
import {validMicEpoch} from './status.js';
export const micEligible=(visible,busy,adapter,epoch)=>visible===true && busy===false && adapter===null && validMicEpoch(epoch);
export const micPositive=(line,jobEpoch,liveEpoch,eligible)=>micEvent(line) && eligible===true &&
    validMicEpoch(jobEpoch) && jobEpoch===liveEpoch;
export function micEvent(line) {
    const data=JSON.parse(line);
    if (!data || Object.keys(data).length!==1 || typeof data.mic_active!=='boolean')
        throw Error('invalid mic watch frame');
    return data.mic_active;
}
