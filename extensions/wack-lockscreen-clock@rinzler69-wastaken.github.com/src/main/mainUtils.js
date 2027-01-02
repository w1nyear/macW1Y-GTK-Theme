import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export function _log(msg) {
    console.log(msg);
}

export function _logError(msg) {
    console.error(msg);
}

export function _setActorVisible(actor, visible, opacity) {
    if (!actor)
        return;

    actor.visible = visible;
    actor.opacity = opacity;
}

export const PowerProfilesIface = `<node>
<interface name="net.hadess.PowerProfiles">
    <property name="ActiveProfile" type="s" access="readwrite"/>
</interface>
</node>`;

const TOUCH_OR_PASSWORD = {
    'uk': 'TouchID або пароль',
    'es': 'TouchID o contraseña',
    'en': 'TouchID or Password',
    'pl': 'TouchID lub hasło',
    'de': 'TouchID oder Passwort',
    'fr': 'TouchID ou mot de passe',
    'it': 'TouchID o password',
    'pt': 'TouchID ou senha',
    'nl': 'TouchID of wachtwoord',
    'cs': 'TouchID nebo heslo',
    'sk': 'TouchID alebo heslo',
    'tr': 'TouchID veya parola',
    'zh': 'TouchID 或密码',
    'zh_tw': 'TouchID 或密碼',
    'ja': 'TouchID またはパスワード',
    'ko': 'TouchID 또는 암호',
    'ru': 'TouchID или пароль',
    'be': 'TouchID або пароль',
    'sr': 'TouchID или лозинка',
    'hr': 'TouchID ili lozinka',
    'sl': 'TouchID ali geslo',
    'sv': 'TouchID eller lösenord',
    'no': 'TouchID eller passord',
    'da': 'TouchID eller adgangskode',
    'fi': 'TouchID tai salasana',
    'et': 'TouchID või parool',
    'lt': 'TouchID arba slaptažodis',
    'lv': 'TouchID vai parole',
    'hu': 'TouchID vagy jelszó',
    'ro': 'TouchID sau parolă',
    'bg': 'TouchID или парола',
    'el': 'TouchID ή κωδικός πρόσβασης',
    'vi': 'TouchID hoặc mật khẩu',
    'th': 'TouchID หรือรหัสผ่าน',
    'ar': 'TouchID أو كلمة المرور',
    'fa': 'TouchID یا گذرواژه',
    'he': 'TouchID או סיסמה',
    'hi': 'TouchID या पासवर्ड',
    'bn': 'TouchID অথবা পাসওয়ার্ড',
};

const ENTER_PASSWORD = {
    'uk': 'Введіть пароль',
    'es': 'Introduce la contraseña',
    'en': 'Enter Password',
    'pl': 'Wprowadź hasło',
    'de': 'Passwort eingeben',
    'fr': 'Saisir le mot de passe',
    'it': 'Inserisci password',
    'pt': 'Digite a senha',
    'nl': 'Voer wachtwoord in',
    'cs': 'Zadejte heslo',
    'sk': 'Zadajte heslo',
    'tr': 'Parolayı girin',
    'zh': '输入密码',
    'zh_tw': '輸入密碼',
    'ja': 'パスワードを入力',
    'ko': '암호 입력',
    'ru': 'Введите пароль',
    'be': 'Увядзіце пароль',
    'sr': 'Унесите лозинку',
    'hr': 'Unesite lozinku',
    'sl': 'Vnesite geslo',
    'sv': 'Ange lösenord',
    'no': 'Skriv inn passord',
    'da': 'Indtast adgangskode',
    'fi': 'Syötä salasana',
    'et': 'Sisesta parool',
    'lt': 'Įveskite slaptažodį',
    'lv': 'Ievadiet paroli',
    'hu': 'Írja be a jelszót',
    'ro': 'Introduceți parola',
    'bg': 'Въведете парола',
    'el': 'Εισαγάγετε κωδικό',
    'vi': 'Nhập mật khẩu',
    'th': 'ป้อนรหัสผ่าน',
    'ar': 'أدخل كلمة المرور',
    'fa': 'گذرواژه را وارد کنید',
    'he': 'הזן סיסמה',
    'hi': 'पासवर्ड दर्ज करें',
    'bn': 'পাসওয়ার্ড লিখুন',
};

const NO_PASSWORD_HINT = {
    'uk': 'Підказку до пароля не задано',
    'ru': 'Подсказка для пароля не задана',
    'en': 'No password hint is set',
    'pl': 'Nie ustawiono podpowiedzi hasła',
    'de': 'Keine Merkhilfe für das Passwort festgelegt',
    'fr': 'Aucun indice de mot de passe défini',
    'es': 'No hay indicación de contraseña',
    'it': 'Nessun suggerimento per la password',
    'pt': 'Nenhuma dica de senha definida',
    'be': 'Падказка да пароля не зададзена',
    'cs': 'Nápověda k heslu není nastavena',
};

function languageCode() {
    for (const file of [
        `${GLib.get_home_dir()}/.config/mac-styling/locale`,
        '/etc/macw1y/locale',
    ]) {
        try {
            const [ok, bytes] = GLib.file_get_contents(file);
            const text = ok ? new TextDecoder().decode(bytes).trim() : '';
            if (text)
                return normalize(text);
        } catch (_) {}
    }
    return normalize(GLib.getenv('LANGUAGE') || GLib.getenv('LANG') || 'en');
}

function normalize(locale) {
    const full = locale.toLowerCase().split(/[:.@]/)[0].replace('-', '_');
    return full === 'zh_tw' || full === 'zh_hk' ? 'zh_tw' : full.split('_')[0];
}

const translate = table => table[languageCode()] ?? table.en;

export const getEnterPasswordText = () => translate(ENTER_PASSWORD);
export const getNoPasswordHintText = () => translate(NO_PASSWORD_HINT);

// user name -> whether a finger is enrolled; filled in the background
const _fingers = new Map();
const _listeners = new Set();

/** Calls `callback` when it turns out that there is another way to log in. */
export function onAuthMethodsChanged(callback) {
    _listeners.add(callback);
    return () => _listeners.delete(callback);
}

const callFprint = (path, iface, method, args) => new Promise((resolve, reject) => {
    Gio.DBus.system.call('net.reactivated.Fprint', path, `net.reactivated.Fprint.${iface}`, method,
        args, null, Gio.DBusCallFlags.NONE, 3000, null, (bus, result) => {
            try {
                resolve(bus.call_finish(result).deepUnpack());
            } catch (e) {
                reject(e);
            }
        });
});

async function lookForFingers(userName) {
    let enrolled = false;
    try {
        const settings = new Gio.Settings({ schema_id: 'org.gnome.login-screen' });
        if (settings.get_boolean('enable-fingerprint-authentication')) {
            const [device] = await callFprint('/net/reactivated/Fprint/Manager', 'Manager', 'GetDefaultDevice', null);
            const [fingers] = await callFprint(device, 'Device', 'ListEnrolledFingers',
                new GLib.Variant('(s)', [userName]));
            enrolled = fingers.length > 0;
        }
    } catch (_) {
        // no reader, no service or no finger enrolled
    }
    _fingers.set(userName, enrolled);
    if (enrolled)
        _listeners.forEach(callback => callback());
}

export function hasFingerprint(userName) {
    if (!_fingers.has(userName)) {
        _fingers.set(userName, false);
        lookForFingers(userName);
    }
    return _fingers.get(userName);
}

let _face = null;

/** Howdy and the like: a face module in the PAM stack of the login. */
export function hasFaceRecognition() {
    if (_face === null) {
        _face = ['gdm-password', 'gdm-face', 'system-auth', 'password-auth', 'common-auth'].some(name => {
            try {
                const [, bytes] = GLib.file_get_contents(`/etc/pam.d/${name}`);
                return /^\s*auth\s.*(howdy|pam_face|facelock)/m.test(new TextDecoder().decode(bytes));
            } catch (_) {
                return false;
            }
        });
    }
    return _face;
}

/** The line under the password field: only worth saying when there is another way. */
export function getPromptNoteText(user) {
    const text = getAuthSubtitleText(user);
    return text === getEnterPasswordText() ? '' : text;
}

/** The line under the name: how this person can log in on this computer. */
export function getAuthSubtitleText(user) {
    const userName = (typeof user === 'string' ? user : user?.get_user_name?.()) || GLib.get_user_name();
    if (hasFingerprint(userName))
        return translate(TOUCH_OR_PASSWORD);
    if (hasFaceRecognition())
        return translate(TOUCH_OR_PASSWORD).replace('TouchID', 'FaceID');
    return getEnterPasswordText();
}
