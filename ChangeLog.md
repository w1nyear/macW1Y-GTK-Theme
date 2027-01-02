# ChangeLog — macW1Y 0.12 (від `5fd076ff` до поточного стану)

## 1. Наші виправлення та QA-аудит (`done.txt` 1526–1538)

### Віджети та галерея (`desktop-widgets@r3nhick`)
- **Галерея віджетів** (`widgetGallery.js`):
  - Піднято галерею над Dock (`dockClear = 96 * k`), вирівняно скляну підкладку `glass.place(x, y, w * k, h * k)` із повними нижніми кутами.
  - Додано круглу кнопку закриття `✕` у верхньому правому куті, `Esc` у `captured-event`, захищений `Main.popModal` та гарантоване знищення `root` (`onComplete`/`onStopped`).
  - Додано перетягування панелі мишею та тачпадом за будь-яку неінтерактивну область (`captured-event` + фільтр `_isInteractive()` + поріг `4 px`), щоб звичайні кліки по «Готово», `✕`, вкладках і прев'ю ніколи не перехоплювалися.
  - Виправлено зникнення вікон без анімації: відкладено важкий `_show('all')` на `20 мс`, щоб `ease({opacity: 0, 280 мс})` на вікнах і плавний виїзд галереї (`opacity: 0 → 255` + `y`, `360 мс`) стартували з першого кадру.
  - Прибрано ~3-секундне зависання пошуку після однієї літери: debounce `160 мс`, кеш іконок сайдбару (`_iconCache` із безпечним відкріпленням), пропуск зайвих перебудов сайдбару (`_lastSideKey`) та інкрементальний рендер результатів через `GLib.idle_add` (`_renderToken`).
- **Мигання віджетів поверх вікон** (`extension.js`):
  - Замінено відкладений idle `_restack()` на синхронний `_restackNow()` (із захистом від рекурсії), підключений до `restacked`, `child-added`, `child-removed` і `window-created`.
  - Якщо `Desktop Icons 1` на мить опиняється вище за щойно створене вікно, `widget-layer` ставиться нижче за перше вікно — повністю прибрано мигання під час перемикання і відкриття програм.

### Сповіщення, менюбар і Liquid Glass
- **Центр повідомлень** (`kiwi@kemma/apps/tahoeNotifications.js`):
  - Виправлено обрізання нижнього краю карток сповіщень (`_syncNcHeight()` враховує реальну висоту chrome `108 px` і padding списку `+24 px`, задано `max-height` для `scroll`).
  - Увімкнено підтримку HTML/Pango та Markdown розмітки (`**bold**`, `*italic*`, `~~strike~~`, `` `code` ``) у спливаючих сповіщеннях (тостах) через `setLabelMarkup` (прибирає сирі теги на кшталт `<b>Ilya.nix</b>`).
- **Quick Look** (`kiwi@kemma/apps/tahoeQuickLook.js`):
  - Замінено XOR-хеш регіонів скла на rolling multiplicative hash (`Math.imul`), як у сповіщеннях (`1483`), щоб уникнути самознищення хешу.
- **Ліві меню менюбара (Apple / AppMenu)** (`dconf/*.dconf`, `liquid-glass/dist/uiManager.js`):
  - Приведено `panel-menu-corner-radius`, `menu-corner-radius`, `desktop-menu-corner-radius` до чітких `14 px` без `corner_smoothing` (`cse: 0`).
- **Праві меню менюбара** (`liquid-glass/stylesheet.css`, `dist/panelMenuManager.js`):
  - Зменшено внутрішні відступи з `12px 6px 8px 6px` до симетричних `5px 5px` (як у лівому `appmenu`; `dateMenu`/`quickSettings` не зачіпаються).
  - Додано `_wrapPanelMenuGap()` / `_unwrapPanelMenuGap()` на `BoxPointer._reposition`, щоб усі праві й центральні меню (клавіатура, Telegram, Zoom тощо) відкривалися на `panelBottom + 4 px` (`y = 38`) замість налізання на панель (`-8..-9 px`).
- **Меню звуку `airpods-native-sound`** (`airpods-native/gnome-extension/tray.js`):
  - Прибрано дублюючу іконку/меню звуку з правого менюбара (`BatteryOsd`, сам handoff і керування AirPods у Control Center збережено).
- **Анімація меню зміни мови** (`blur-my-shell@aunetx/components/mac_input_switcher_v11.js`):
  - Додано плавне відкриття/закриття з `opacity` і `scale` для капсули біля курсора (`180 мс` / `150 мс`), переходу у фінальну пілюлю (`180 мс` / `160 мс`), `fadeAndDestroy()` (без миттєвого `destroy()`) і центрованого OSD (`180 мс` / `220 мс`).
  - `_syncGlass()` масштабує `bgW`/`bgH` за `scale_x`/`scale_y`.
- **Анімація зміни стилю іконок у Dock** (`macw1y-tahoe@local/extension.js`):
  - Хвильова анімація внутрішніх `St.Icon` (`opacity`/`scale`) при перемиканні `icon-style`, `icon-style-mode`, `icon-tint` без зміни висоти `slab` і з пересинхронізацією лінз скла.

### GTK3 / GTK4, теми та QA-прогін
- **Заокруглення `titlebar` і тіла вікон у GTK3** (`bin/mac-build-theme`, усі 6 копій `gtk-3.0/macw1y-components.css`):
  - Залишено `border-radius: 14px` на `decoration`/`.window-frame`, `14px 14px 0 0` без `border-bottom` на `headerbar`/`.titlebar` (`dialog`, `messagedialog`), і `0 0 14px 14px` на тілі `window.csd.background` / `dialog.csd` / `messagedialog.csd` — прибрано щілину під `titlebar` (наприклад, у `apport-gtk`).
- **Помилки парсингу GTK4 CSS** (усі 7 копій `fixes4.css`): прибрано непідтримувані `!important` та `var(--accent-bg-color, ...)` у `alpha(...)` (`21 → 0` помилок).
- **Помилки парсингу GTK3 CSS** (усі 4 копії `fixes3.css`, `bin/mac-build-theme`, `bin/mac-leftbar-wallpaper`, `gtk-3.0/gtk.css`): прибрано `!important`, обмежено `@import url("macw1y-leftbar.css");` лише GTK4, відновлено `gtk3_css_text` stub і `sync_sandbox_leftbar(...)` (`2 → 0` помилок).
- **Текстовий редактор** (`src/mac_textedit.c`, перезібрано `lib/libmac_textedit.so`): видалено непідтримувану в GTK4 властивість `max-height: 0px;`.
- **Повноекранний режим** (`kiwi@kemma/apps/macWindowManagement.js`): видалено мертві посилання `_destroyFullscreenAnimClone` / `_fullscreenAnimClone` / `_fullscreenAnimWrapper` (`test_cross_distro_and_wizard.py`: `22/22 OK`).
- **`bin/mac-sync-applications`**: додано перевірку `Gdk.Display.get_default() is not None` перед `Gtk.IconTheme.get_default()` (прибрано `4×` `gtk_icon_theme_get_for_screen` assertion на безекранному старті).
- **`tests/test_mail_net.py`**: додано `shutdown()` / `server_close()` для мок-серверів у `tearDownClass` (виправлено `SIGABRT` exit `134 → 0`, `7/7 OK`).
- **`config/extensions.lock.json`**: оновлено хеші для `kiwi@kemma`, `liquid-glass@thinkingcoding1231.gmail.com`, `desktop-widgets@r3nhick`, `blur-my-shell@aunetx` (`mac-extension-guard verify`, `test_safety_regressions.py` `9/9 OK`, `mac-i18n-verify` — повний PASS `21/21`).

---

## 2. Зміни з нового білда redm00se (`done.txt` 1485–1525)

- **Звук входу** (`1485`): грає один раз (через `macw1y-tahoe@local`).
- **Екран блокування macOS 27** (`1486`) і налаштування.
- **Швидший вхід і старт без огляду GNOME** (`1489`, `1492`, `1500`, `1501`): порядок запуску розширень, `mac-shell-startup`, `gnome-shell-overlay/ui/layout.js`.
- **Stage Manager як у macOS** (`1493`), **Mission Control і перемикання столів** (`1516`), **кілька моніторів** (`1517`).
- **Меню зеленої кнопки й тайлінг вікон** (`1494`).
- **Мініатюра знімка екрана та перетягування в будь-яку програму** (`1495`, `1504`), **файли зі столу в будь-яку програму** (`1502`).
- **Буфер обміну** (`1496`), **закр. програми у Dock** (`1497`), **Dock не заважає drag** (`1503`), **підстрибування іконок** (`1521`).
- **Віджети macOS 27 з нуля** (`1505–1509`): `extensions/desktop-widgets@r3nhick`, віджети в NC, «Параметри → Віджети».
- **Тумблери macOS 27 з живим склом** (`1510–1512`) у C-застосунках, менюбарі та темі.
- **Повноекранний режим і вигляд менюбара** (`1514`, `1515`), **анімації «Джин», згортання та відкриття вікон** (`1518–1520`).
- **Оновлення меню, Центру керування, Центру сповіщень, першого кадру меню** (`1522–1525`).
- **AirPods повернення на ПК після сповіщення на iPhone** (`1488`), **служба тачпада** (`1491`), **ядро «Фото» на Rust** (`1513`).
