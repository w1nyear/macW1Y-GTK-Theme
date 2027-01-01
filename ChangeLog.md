# macW1Y 0.12 — Що нового

Порівняно з `24b95113` (останній білд на `main` до нового архіву від `redm00se`, `324` файли змінено, `+58265 / -743` рядків):

---

### Нові програми та функції macOS (з білда `redm00se`)
- **Нова програма «Пошта» (`mac-mail`)**: повноцінний клієнт IMAP/SMTP у стилі Mail із macOS Tahoe (`src/mac_mail.c`, `src/mac_mail_*.h`, `bin/mac-mail`, `applications/org.macw1y.Mail.desktop`).
  - Підтримка iCloud, Google, Yahoo, Outlook (через «Облікові записи в мережі» GNOME), паролі у звʼязці ключів, миттєве отримання листів (IMAP IDLE).
  - Трьохпанельне вікно, розмови, категорії, фільтр/сортування, прапорці, VIP, правила, смарт-скриньки, імпорт/експорт mbox, чернетки та відкладене надсилання.
  - Безпека: мережеві зображення вимкнені за замовчуванням, сценарії не виконуються.
  - Вікно додавання другого облікового запису відкривається один раз поверх активного вікна, прибирає пробіли в паролях програм і показує відповідь сервера при помилці.
- **Рідні C-програми macW1Y**: додано `mac-calculator`, `mac-notes` (із Math Notes), `mac-clock`, `mac-activity-monitor` (`src/mac_app.h`, `src/mac_math.h`, `src/mac_notes_math.h`, `src/mac_ink.h`, `bin/mac-*`, `applications/org.macw1y.*.desktop`).
  - Колір системного акценту оновлюється наживо без перезапуску вікон (зокрема в «Калькуляторі», «Годиннику», «Нотатках», «Моніторингу системи» та Math Notes).
- **Нові розділи «Параметрів» Tahoe (`control-center/mac_tahoe_more.c`)**:
  - «Сховище» (смуга за категоріями, рекомендації, великі файли, очищення Кошика, усі томи).
  - «Обʼєкти входу та розширення» та «Фокусування» (режими з розкладом у `macw1y-tahoe@local`).
  - «Основні»: «Автозаповнення й паролі», «Диск запуску», «Time Machine».
- **Mission Control**: додано модуль `extensions/eval-helper@mactheme/missionControl.js`.
- **Плавні діалогові вікна / попередження (`src/mac_app.h`)**: додано CSS-анімації появи й закриття (`.ma-scrim` і `.ma-sheet`, `240ms cubic-bezier`) у Нотатках та спільних програмах.
- **Liquid Glass перемикач вкладок у headerbar (`src/mac_tahoe_segments.h`, `src/mac_popover.c`)**:
  - Плавний переїзд активної пілюлі по кліку; при утриманні ЛКМ (поріг `260 мс / 12 px`) пілюля перетворюється на збільшену скляну лінзу з перетягуванням.
  - Переведено рендер у `GskGLShader` (`MAC_TAHOE_SEG_FRAG`) із реальною рефракцією Снелла й premultiplied-alpha клампом — без дублювання тексту.

---

### Вбудований AirPods Native Handoff
- **Вбудовано `Redm00use/airpods-native` прямо в `macW1Y` (`airpods-native/`, 2.5 МБ, без `.git`)**: більше не потрібно окремо клонувати репозиторій.
  - `bin/mac-airpods-handoff-setup` — лаунчер, що запускає вбудований `install.py` від звичайного користувача (`/usr/share/mactheme/airpods-native` або `<repo>/airpods-native`).
  - `install.sh` — підключено копіювання `airpods-native/` та лаунчера в обох гілках (чиста інсталяція і `--mac-update`).
  - Розширено сумісність на **AirPods Pro `0x2027`** (на додачу до `0x2024`) у `airpods-native/install.py`, `core/src/managed_provider.rs`, `session/session.py`, а також підказки пакетів для `apt-get`, `dnf` і `pacman`.
  - Оновлено `shell-version` до `["50","51"]` у `metadata.json` обох копій розширення (`extensions/airpods-native@local.fedora` і `airpods-native/gnome-extension`).
  - Перевірено наживо на Ubuntu (GNOME Shell 50.1, `rustc/cargo 1.93.1`): обидва сервіси `active (running)`, **`AirPods A2DP AAC confirmed`**, розширення `ACTIVE`. *(Фізичний handoff ПК ↔ iPhone, ANC і автопауза ще потребують ручної перевірки; правило WirePlumber `80-airpods-native-no-handsfree.conf` глобально вимикає HFP/HSP-мікрофон для всіх BT-гарнітур.)*

---

### Liquid Glass, Dock, Центр сповіщень, Центр керування та Огляд
- **Док (`dash2dock-motion@unmade.space`, `cupertino-dock-lite`, `liquid-glass/dist/dockManager.js`)**:
  - Прибрано ривки ширини при `magnify` (`+12*(scale-1)` на крайніх іконках, deadband у `_stretchBackground()`, `this._hoverBox.hover` перед `has_allocation()` під час layout-проходів `items-allocated`).
  - Відступ крапки запущеної програми піднято (`rest: 0.065 → 0.03`) і зафіксовано при `2x magnify`.
  - Виправлено зникнення та відставання скляних лінз під час запуску/підстрибування іконок (`_ensureDockVisible()`, `_syncGlassLenses()`, перевірка `slideX < 0.999` замість `_dockState === 1 || 3`).
  - Виправлено стрибки нижньої грані доку під час перемикання стилю іконок (`get_abs_allocation_vertices()` замість `get_transformed_size()`).
  - Виправлено нерухому бірку (tooltip) над прикріпленими файлами й папками під час `magnify` (`Dash.DashItemContainer.prototype.updateLabelPosition`).
  - **Підігнано заокруглення лінзи під іконками (`glass.frag` → `sdLens()`)**: замінено `R=0.56*h, n=2.6` на `R=0.75*h, n=3.15` (`rmse: 1.22 → 0.34 px`) і звужено AA-перо (`smoothstep(-0.75, 0.15, d)`), щоб скляний фон не вилазив за білий бордер на кутах при `magnify`.
- **Меню менюбара / контекстні меню (`glass.frag`, `liquidEffect.js`, `uiManager.js`)**: вимкнено continuous squircle (`corner_smoothing_enabled = false`) для `panel-menu`, повернуто чисті кругові кути.
- **Центр повідомлень (`tahoeNotifications.js`, `tahoeNotificationCard.js`)**:
  - Виправлено розсинхрон скла під час слайду, надто темний тон (вирівняно під вхідні тости), обрізану кнопку закрити (перенесено всередину, іконка `window-close-symbolic`) та біле коло на першій картці (`tahoe-card-icon-tile`).
  - **Виправлено XOR-самознищення хешу `extraH`** (`dxh ^ dxh === 0` при парній кількості карток із однаковим `r.x`), через яке скляний фон заморожувався посеред в'їзду. Замінено на rolling multiplicative hash + скидання `_lastExtraH` / `remove_all_transitions()` у `_destroyNC()`.
- **Центр керування (`tahoeControlCenter.js`, `glass.frag`)**: активні 1×1 перемикачі (зокрема Stage Manager) тепер мають чисто білий фон (`#ffffff`) замість затемненого 35% білого.
- **Огляд (`desktop-widgets@r3nhick/workspaceIntegration.js`, `appmenu/workspaceIndicator.js`)**:
  - Віджети робочого столу плавно зникають і з'являються синхронно з Оглядом (`smoothstep` від `_stateAdjustment`).
  - Кнопку `+` додавання робочого столу збільшено (`18×18` в `38×34px`) і перенесено у верхній правий кут екрану.

---

### Встановлення, оновлення та системні фікси
- **Повне й сумісне з `<=0.11` оновлення (`install.sh`, `bin/mac-update-checker`, `bin/mac-ensure-extensions.sh`, `dependencies/*`)**:
  - Додано перевірку й довстановлення відсутніх пакетів до ребуту (`verify_and_install_deps()`), зокрема `sqlite`.
  - `--mac-update` оновлено до повного in-place оновлення (overlay, `libmac_settings.so`, теми, іконки, шрифти, `.desktop`, systemd user-юніти, `post-update-pending` міграції).
- **Приховано дублюючі системні програми**: `net.nokyan.Resources` (на користь `org.macw1y.ActivityMonitor.desktop`) і **Thunderbird** (на користь `org.macw1y.Mail.desktop`) через `Hidden=true` та міграцію `favorite-apps` (самі deb-пакети не видаляються через залежність від `ubuntu-desktop`).
- **Виправлено запуск `Text Editor` і `Disk Utility` через D-Bus**: додано встановлення враперів `bin/gnome-text-editor` і `bin/gnome-disks` у гілці чистого встановлення `install.sh`.
- **Виправлено архіватор `mac-archive-utility` (`src/mac_archive_utility.c`)**: коректна обробка симлінків через `lstat()` і `AE_IFLNK` (прибрано дублювання й помилку розпакування `The file is not a directory`).
- **Очищення Steam-обгорток (`bin/steam`, видалено `bin/mac-steam-shader-optimizer`)**:
  - Видалено `bin/mac-steam-shader-optimizer` (містив `rm -rf` для `anv_*`/`mesa_shader_cache_sf` та підміну `fossilize_replay`).
  - У `bin/steam` прибрано виклик `mac-steam-shader-optimizer`, примусове вимкнення VSync/FPS-лімітів, старий шлях `$HOME/MACTHEMEFILES` і `FOSSILIZE_THREADS=4`. Маршрутизація GPU (RTX/Intel) та `NVAPI` залишені.
  - Збережено `MESA_SHADER_CACHE_MAX_SIZE=2G`, `__GL_SHADER_DISK_CACHE=1`, `__GL_SHADER_DISK_CACHE_SKIP_CLEANUP=1` (вони запобігають очищенню кешу драйверами).

---

### Відкочені експерименти та примітки
- **Штучний відступ з боків збільшеного доку (`halfExtra`, `1463`)**: спочатку додавалось вирівнювання ширини біля країв доку, але на запит користувача відкочено в `1477` — біля Finder/Кошика док знову акуратно звужується без порожніх полів.
- **Steam `fossilize_replay` обгортка / VSync-вимкнення / CS2-перевірка**: повністю прибрано (`1474`, `1484`).
- **Візуальна перевірка після перелогіну**: частина останніх правок розширень і `glass.frag` (зокрема `sdLens` та rolling hash сповіщень) потребує одного перелогіну для остаточного завантаження в живий GNOME Shell; `glslangValidator` у системі не встановлений.
