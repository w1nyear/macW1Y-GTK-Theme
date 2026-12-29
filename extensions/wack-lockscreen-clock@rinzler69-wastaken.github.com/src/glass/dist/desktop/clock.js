import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';
import { BackdropGlass } from '../rendering/backdropGlass.js';
import { ensureGlassAllocated, isActorValid } from '../actors.js';
import { hexToColorArray } from '../animation.js';
import { AdaptiveTextColor, sanitizeColorPreference } from '../contrastSampler.js';
import { connectClicks, PREFERRED_MIN_CONTRAST } from './widgets.js';
import { FIELD_RANGE, DigitsMaker } from './glassText.js';
import { coglContext } from '../shellVersion.js';
import { WorkerProcess } from '../workers/workerProcess.js';

const SHADOW_REACH = 40;


const FONT_DELAY_MS = 120;

const DATE_GAP = 6;

const DATE_SIZE_RATIO = 0.13;
const SIZE_KEYS = ['glass-clock-size', 'glass-clock-stretch', 'glass-clock-height'];


function keyRange(settings, key) {
    const [, range] = settings.settings_schema.get_key(key).get_range().recursiveUnpack();
    return range;
}

function clamp(value, [min, max]) {
    return Math.min(Math.max(value, min), max);
}





export class GlassClock {
    id = 'clock';
    actor;
    shown = true;
    _env;
    _glass;
    _date;
    _source;

    _font = null;


    _prepared = new Map();
    _text = '';

    _digitHeight = 0;

    _shownFont = null;
    _shownSize = [1, 1];

    _fieldSize = [1, 1];
    _fieldScale = [1, 1];
    _size = [1, 1];
    _bounds = [0, 0, 1, 1];
    _sizeChanged = true;
    _timerId = 0;
    _fontTimerId = 0;
    _settingsIds = [];
    _interfaceSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });
    _interfaceIds = [];
    _adaptive;

    constructor(env) {
        this._env = env;
        this.actor = new St.Widget({ name: 'liquid-glass-desktop-clock', reactive: true });
        this._glass = new BackdropGlass({
            extensionPath: env.path, settings: env.settings, logger: env.logger, owner: 'desktop-clock', shapeTexture: true, underWindows: true,
        });
        this._glass.setPadding(0);
        this._glass.setIsDock(false);
        this._glass.setShadowMaxRadius(SHADOW_REACH);
        this._source = new DigitsSource(env.path, env.logger);
        this._date = new St.Label({ style_class: 'liquid-glass-clock-date' });
        this.actor.add_child(this._glass);
        this.actor.add_child(this._date);
        connectClicks(this.actor, () => { }, (x, y) => env.menu(this, x, y));
        this._adaptive = new AdaptiveTextColor(() => [this._date], () => [this._glass], env.logger, 'clock');
        const watch = (key, fn) => this._settingsIds.push(env.settings.connect(`changed::${key}`, fn));
        for (const key of ['glass-clock-font', 'glass-clock-size', 'glass-clock-stretch', 'glass-clock-height', 'glass-clock-tall-style'])
            watch(key, () => {
                this._fitShown();
                this._queueFont();
            });
        watch('glass-clock-format', () => this._tick());
        watch('glass-clock-show-date', () => this._tick());
        for (const key of ['tint-color', 'tint-strength', 'blur-radius', 'brightness', 'contrast', 'saturation'])
            watch(`glass-clock-${key}`, () => this._applyMaterial());
        for (const key of ['enable-adaptive-text-color', 'sample-interval-ms', 'adaptive-text-preference'])
            watch(`desktop-widget-${key}`, () => this._syncAdaptive());
        this._interfaceIds.push(this._interfaceSettings.connect('changed::clock-format', () => this._tick()));
        this._interfaceIds.push(this._interfaceSettings.connect('changed::font-name', () => this._queueFont()));
        this._applyMaterial();
        this._syncAdaptive();
        this._loadFont();
    }

    _applyMaterial() {
        const s = this._env.settings;
        const g = this._glass;
        g.setTintColor(...hexToColorArray(s.get_string('glass-clock-tint-color')));
        g.setTintStrength(s.get_double('glass-clock-tint-strength'));
        g.setBlurRadius(s.get_int('glass-clock-blur-radius'));
        g.setBrightness(s.get_double('glass-clock-brightness'));
        g.setContrast(s.get_double('glass-clock-contrast'));
        g.setSaturation(s.get_double('glass-clock-saturation'));
    }

    _syncAdaptive() {
        const s = this._env.settings;
        if (!s.get_boolean('desktop-widget-enable-adaptive-text-color')) {
            this._adaptive.clear();
            return;
        }
        this._adaptive.start(s.get_int('desktop-widget-sample-interval-ms'), sanitizeColorPreference(s.get_string('desktop-widget-adaptive-text-preference')), PREFERRED_MIN_CONTRAST);
    }


    _fontDescription() {
        const chosen = this._env.settings.get_string('glass-clock-font').trim();
        if (chosen)
            return chosen;
        const ui = Pango.FontDescription.from_string(this._interfaceSettings.get_string('font-name'));
        return `${ui.get_family() ?? 'Sans'} Bold`;
    }

    _queueFont() {
        if (this._fontTimerId)
            GLib.Source.remove(this._fontTimerId);
        this._fontTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, FONT_DELAY_MS, () => {
            this._fontTimerId = 0;
            this._loadFont();
            return GLib.SOURCE_REMOVE;
        });
    }

    _wantedFont() {
        const s = this._env.settings;
        const style = s.get_string('glass-clock-tall-style') === 'upright' ? 'upright' : 'even';
        return {
            extensionPath: this._env.path, font: this._fontDescription(), size: s.get_int('glass-clock-size'),
            stretch: s.get_double('glass-clock-stretch'), height: s.get_double('glass-clock-height'), style,
        };
    }



    _fitShown() {
        const shown = this._shownFont;
        if (!shown)
            return;
        const wanted = this._wantedFont();
        let grow = [1, 1];
        if (wanted.font === shown.font && wanted.style === shown.style)
            grow = [wanted.size * wanted.stretch / (shown.size * shown.stretch), wanted.size * wanted.height / (shown.size * shown.height)];

        const size = this._shownSize.map((v, i) => Math.max(v - 2 * FIELD_RANGE, 1) * grow[i] + 2 * FIELD_RANGE);
        if (size[0] === this._fieldSize[0] && size[1] === this._fieldSize[1])
            return;
        this._fieldScale = [size[0] / this._shownSize[0], size[1] / this._shownSize[1]];
        this._fieldSize = size;

        this._glass.set_size(...size);
        this._sizeChanged = true;
        this._layout();
        if (typeof this._env?.relayout === 'function')
            this._env.relayout();
    }

    _loadFont() {
        const next = this._wantedFont();
        if (this._font && JSON.stringify(next) === JSON.stringify(this._font))
            return;
        this._font = next;
        this._prepared.clear();
        this._date.set_style(`font-size: ${Math.max(11, Math.round(next.size * DATE_SIZE_RATIO))}px;`);
        this._text = '';
        this._tick();
    }


    get resized() {
        const s = this._env.settings;
        return SIZE_KEYS.some(key => !s.get_value(key).equal(s.get_default_value(key)));
    }







    resizeBy(sx, sy) {
        const s = this._env.settings;
        if (sx === 1 && this._digitHeight) {
            const added = (sy - 1) * this._bounds[3] / this._digitHeight;
            const height = clamp(s.get_double('glass-clock-height') + added, keyRange(s, 'glass-clock-height'));
            s.set_double('glass-clock-height', Math.round(height * 100) / 100);
            this._loadFont();
            return;
        }
        const size = s.get_int('glass-clock-size');
        const newSize = Math.round(clamp(size * sy, keyRange(s, 'glass-clock-size')));

        const stretch = clamp(s.get_double('glass-clock-stretch') * sx * size / newSize, keyRange(s, 'glass-clock-stretch'));
        s.set_int('glass-clock-size', newSize);
        s.set_double('glass-clock-stretch', Math.round(stretch * 100) / 100);
        this._loadFont();
    }

    resetSize() {
        for (const key of SIZE_KEYS)
            this._env.settings.reset(key);
        this._loadFont();
    }

    _timeText(now) {
        const format = this._env.settings.get_string('glass-clock-format');
        const twelve = format === '12h' || (format !== '24h' && this._interfaceSettings.get_string('clock-format') === '12h');
        return now.format(twelve ? '%-I:%M' : '%H:%M') ?? '';
    }

    _getDateLocale() {
        try {
            const p = GLib.build_filenamev([GLib.get_home_dir(), '.config', 'mac-styling', 'locale']);
            if (GLib.file_test(p, GLib.FileTest.EXISTS)) {
                const [ok, bytes] = GLib.file_get_contents(p);
                if (ok && bytes) {
                    const code = new TextDecoder().decode(bytes).trim().toLowerCase();
                    if (code) {
                        const map = { uk: 'uk-UA', ru: 'ru-RU', en: 'en-US', pl: 'pl-PL', de: 'de-DE', fr: 'fr-FR', es: 'es-ES', it: 'it-IT' };
                        return map[code] || code.replace('_', '-');
                    }
                }
            }
            const env = GLib.getenv('LC_TIME') || GLib.getenv('LC_ALL') || GLib.getenv('LANG') || '';
            if (env)
                return env.split('.')[0].replace('_', '-');
        } catch (_) {}
        return undefined;
    }

    _tick() {
        if (this._timerId)
            GLib.Source.remove(this._timerId);
        const now = GLib.DateTime.new_now_local();
        this._date.visible = this._env.settings.get_boolean('glass-clock-show-date');
        this._date.text = new Date().toLocaleDateString(this._getDateLocale(), { weekday: 'long', month: 'long', day: 'numeric' });
        this._setText(this._timeText(now));
        this._sizeChanged = true;
        const wait = 60 - now.get_seconds() + 0.05;
        this._timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.ceil(wait * 1000), () => {
            this._timerId = 0;
            this._tick();
            return GLib.SOURCE_REMOVE;
        });
    }


    _glassFor(text) {
        let glass = this._prepared.get(text);
        if (!glass) {
            glass = this._source.make({ ...this._font, text }).then(digits => {
                this._digitHeight = digits.digitHeight;
                const texture = Cogl.Texture2D.new_from_data(coglContext(), digits.width, digits.height * 2, Cogl.PixelFormat.RGBA_8888, digits.width * 4, digits.bytes);
                return { texture, band: digits.band, width: digits.width, height: digits.height };
            });
            glass.catch(() => this._prepared.delete(text));
            this._prepared.set(text, glass);
        }
        return glass;
    }

    async _setText(text) {
        const font = this._font;
        if (text === this._text || !font)
            return;
        this._text = text;
        let glass;
        try {
            glass = await this._glassFor(text);
            if (font !== this._font || text !== this._text)
                return;
        }
        catch (e) {

            if (font !== this._font || text !== this._text)
                return;
            if (!(e instanceof GLib.Error && e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)))
                this._env.logger.error(`[Liquid Glass] Could not draw the clock's digits: ${e}`);

            if (text === this._text)
                this._text = '';
            return;
        }
        const { texture, band, width, height } = glass;
        this._shownFont = font;
        this._shownSize = [width, height];
        this._fieldSize = [width, height];
        this._fieldScale = [1, 1];
        this._glass.set_size(width, height);
        this._glass.setResolution(width, height);
        this._glass.setGlassGeometry(0, 0, width, height);
        this._glass.setShapeTexture(texture, FIELD_RANGE, band);
        this._sizeChanged = true;
        this._layout();
        this._adaptive.invalidate();
        if (typeof this._env?.relayout === 'function')
            this._env.relayout();
        for (const key of [...this._prepared.keys()]) {
            if (key !== text)
                this._prepared.delete(key);
        }

        this._glassFor(this._timeText(GLib.DateTime.new_now_local().add_minutes(1))).catch(() => { });
    }



    _layout() {
        const [fw, fh] = this._fieldSize;
        const [rx, ry] = this._fieldScale.map(k => FIELD_RANGE * k);
        const [, dateH] = this._date.visible ? this._date.get_preferred_height(-1) : [0, 0];
        const [, dateW] = this._date.visible ? this._date.get_preferred_width(-1) : [0, 0];
        const glassY = Math.max(dateH + DATE_GAP - ry, 0);
        const width = Math.max(fw, dateW);
        const glassX = Math.round((width - fw) / 2);
        this._glass.set_position(glassX, glassY);
        const dateX = Math.round((width - dateW) / 2);
        const dateY = Math.max(glassY + ry - DATE_GAP - dateH, 0);
        this._date.set_position(dateX, dateY);
        this._size = [Math.ceil(width), Math.ceil(glassY + fh)];
        this.actor.set_size(...this._size);
        let [x0, y0, x1, y1] = [glassX + rx, glassY + ry, glassX + fw - rx, glassY + fh - ry];
        if (this._date.visible) {
            x0 = Math.min(x0, dateX);
            x1 = Math.max(x1, dateX + dateW);
            y0 = Math.min(y0, dateY);
        }
        this._bounds = [x0, y0, Math.max(x1 - x0, 1), Math.max(y1 - y0, 1)];
    }

    size() {
        return this._size;
    }

    bounds() {
        return this._bounds;
    }

    sync() {
        const changed = this._sizeChanged;
        if (changed) {
            this._sizeChanged = false;
            this._layout();
        }
        if (this.actor.mapped) {
            ensureGlassAllocated(this._glass);
            this._glass.syncSources();
        }
        return changed;
    }

    destroy() {
        if (this._timerId)
            GLib.Source.remove(this._timerId);
        if (this._fontTimerId)
            GLib.Source.remove(this._fontTimerId);
        this._timerId = this._fontTimerId = 0;
        for (const id of this._settingsIds)
            this._env.settings.disconnect(id);
        for (const id of this._interfaceIds)
            this._interfaceSettings.disconnect(id);
        this._settingsIds = [];
        this._interfaceIds = [];
        this._adaptive.clear();
        this._source.destroy();
        this._font = null;
        this._shownFont = null;
        this._prepared.clear();
        this._glass.cleanup();
        if (isActorValid(this.actor))
            this.actor.destroy();
    }
}





export class DigitsSource {
    _logger;
    _worker;
    _local = null;
    _cancellable = new Gio.Cancellable();

    constructor(extensionPath, _logger) {
        this._logger = _logger;
        this._worker = new WorkerProcess(`${extensionPath}/dist/workers/digitsWorker.js`, 'clock\'s worker', _logger);
    }


    async make(request) {
        if (!this._local && !this._worker.available) {
            this._logger.log('[Liquid Glass] The clock\'s digits are made in the shell');
            this._local = new DigitsMaker();
        }
        if (this._local)
            return this._local.make(request);
        const message = await this._worker.request(request);
        const file = Gio.File.new_for_path(message.path);
        try {
            const bytes = await new Promise((resolve, reject) => {
                file.load_contents_async(this._cancellable, (_f, res) => {
                    try {
                        resolve(file.load_contents_finish(res)[1]);
                    }
                    catch (e) {
                        reject(e);
                    }
                });
            });
            return { bytes, width: message.width, height: message.height, band: message.band, digitHeight: message.digitHeight };
        }
        finally {
            file.delete_async(GLib.PRIORITY_DEFAULT, null, (_f, res) => {

                try {
                    file.delete_finish(res);
                }
                catch {
                }
            });
        }
    }

    destroy() {
        this._cancellable.cancel();
        this._worker.destroy();
        this._local?.destroy();
        this._local = null;
    }
}
