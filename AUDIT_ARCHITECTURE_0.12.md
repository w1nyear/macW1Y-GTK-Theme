# macW1Y 0.12 — Глибокий архітектурний аудит: дубляжі, хардкоди, накладання стилів і причини фрагментації глобального UI

Дата аудиту: **2026-12-28**  
Об'єкт перевірки: репозиторій `macW1Y` та жива система хоста (GTK 4 / Libadwaita, GTK 3, C-ін'єкції `.so`, GNOME Shell, Snap/Flatpak).

---

## Зміст

1. [Головний діагноз: чому «глобальні стилі» не працюють по всій системі (кейс програми «Ресурси» vs «Параметри» і «Nautilus»)](#1-головний-діагноз-чому-глобальні-стилі-не-працюють-по-всій-системі)
2. [Накладання стилів і війна пріоритетів CSS (6 рівнів перекриття)](#2-накладання-стилів-і-війна-пріоритетів-css-6-рівнів-перекриття)
3. [Повний реєстр дубляжів і розбіжностей файлів у проєкті](#3-повний-реєстр-дубляжів-і-розбіжностей-файлів-у-проєкті)
4. [Реєстр хардкодів (програми, розміри, кольори, світла тема, шляхи)](#4-реєстр-хардкодів-програми-розміри-кольори-світла-тема-шляхи)
5. [Ізоляція Snap / Flatpak: чому пісочниці втрачають 100% `macw1y-*.css`](#5-ізоляція-snap--flatpak-чому-пісочниці-втрачають-100-macw1y-css)
6. [Сліпі зони `mac-audit-sync` (чому аудит показує `100% PASS` за наявності розбіжностей)](#6-сліпі-зони-mac-audit-sync)
7. [Покроковий архітектурний план виправлення (Roadmap уніфікації)](#7-покроковий-архітектурний-план-виправлення-roadmap-уніфікації)

---

## 1. Головний діагноз: чому «глобальні стилі» не працюють по всій системі

На прикладі нативної GTK4/Libadwaita-програми **«Ресурси»** (`/usr/bin/resources`, `net.nokyan.Resources`, шаблони з `/usr/share/resources/resources.gresource`) та будь-якої іншої сторонньої або системної програми (`Калькулятор`, `Календар`, `Годинник`, `Журнали`, `Аналізатор дисків`, `Tweaks` тощо) виявлено **8 фундаментальних архітектурних причин**, чому вигляд **Leftbar, Пошуку, Кнопок, Перемикачів, Headerbar і Трафік-лайтів** у них відрізняється від `Параметрів` (`gnome-control-center`) та `Nautilus`.

### Причина 1.1 — Потрійне накладання непрозорого фону `#202020` під напівпрозорим Leftbar
У програмі «Ресурси» (`window.ui`) дерево віджетів стандартне для Libadwaita:
`AdwApplicationWindow.background.csd` -> `GtkBox` -> `AdwOverlaySplitView` -> `.sidebar-pane` (`AdwToolbarView.undershoot-top` -> `ResStackSidebar` -> `GtkListBox.navigation-sidebar`).

Чому в «Параметрах» і «Nautilus» сайдбар скляний/розмитий, а в «Ресурсах» та всіх інших програмах — глухий темно-сірий:
1. У `bin/mac-leftbar-wallpaper` (рядки 44–74, генерує `macw1y-leftbar.css`) прозорий фон вікна (`background-color: transparent`) заданий **виключно для трьох захардкоджених класів вікон**:
   - `window.mac-settings-window`
   - `window.nautilus-window`
   - `window.mac-du-window`
2. Для всіх інших програм (зокрема «Ресурсів») одночасно малюються **три непрозорі шари `#202020` один поверх одного**:
   - **Шар 1** (`bin/mac-build-theme`, рядки 147–158): `window.background:not(.desktopwindow) { background-color: #202020; }`
   - **Шар 2** (`bin/mac-leftbar-wallpaper`, рядки 83–88): `window.background.csd > box { background-color: #202020; }`
   - **Шар 3** (`bin/mac-build-theme`, рядки 187–190): `overlay-split-view, navigation-split-view { background-color: #202020; }`
   - **Шар 4** (`macw1y-leftbar.css`, рядок 124): `.sidebar-pane { background-color: rgba(24, 24, 28, 0.56); }`
3. Навіть попри те, що розширення `eval-helper@mactheme` створює актор розмиття `mac-leftbar-blur` позаду вікна `Resources`, **жоден піксель цього розмиття фізично не може просвітитися** крізь три непрозорі шари `#202020`!
4. Додатково `bin/mac-build-theme` (рядки 3180–3225) малює на `.sidebar-pane scrolledwindow undershoot.top` та `undershoot.bottom` непрозорий градієнт від `#202020`, тоді як для `window.mac-settings-window` (рядки 2925–2950) цей `undershoot` приховано (`opacity: 0; background: transparent;`). У «Ресурсах» `AdwToolbarView` сайдбару має клас `undershoot-top`, що створює темну смугу зверху сайдбару.

### Причина 1.2 — Захардкоджені списки програм і фіксована ширина розмиття Leftbar у двох розширеннях одночасно
Замість динамічного визначення наявності та ширини сайдбару, розмиття позаду лівої панелі реалізовано **двічі у двох різних розширеннях** із захардкодженими `WM_CLASS` і пікселями:
- `extensions/eval-helper@mactheme/extension.js` (рядки 7345–7361, 7501–7505): працює **лише для 4 програм** (`settings`: `280px`, `nautilus`: `215..260px`, `resources`: `220px`, `diskutility`: `208px`). Усі інші програми отримують `0` (жодного розмиття).
- `extensions/blur-my-shell@aunetx/components/applications.js` (рядки 50–65, `SYSTEM_SIDEBAR_WIDTHS`): дублюючий хардкод на **8 програм** (`280`, `240`, `208`, `220`, `280`, `240`, `280`, `280`).
- Коли вікно «Ресурсів» звужується (`< 780sp`), `AdwBreakpoint` згортає `AdwOverlaySplitView` (`collapsed = True`, сайдбар ховається), але захардкоджений прямокутник розмиття `220px` не знає про реальний стан `AdwOverlaySplitView`.

### Причина 1.3 — Чотири різні стилі рядків Leftbar в одній системі + руйнівний селектор `row:selected *`
Замість одного глобального правила для `list.navigation-sidebar > row` у системі діють **4 несумісні реалізації**:
1. **Глобальний `macw1y-components.css`** (`bin/mac-build-theme`, рядки 380–580): `border-radius: 10px`, `margin: 1.5px 15px 1.5px 10px`, виділення нейтрально-сірим `rgba(255, 255, 255, 0.10)`, а при `:selected:hover` — глухим непрозорим `#3e3e41`.
2. **Параметри** (`bin/mac-build-theme`, рядки 3015–3055 + `control-center/libmac_settings.c`): `min-height: 28px`, `border-radius: 7px`, `margin: 1.5px 26px 1.5px 10px`, виділення системним акцентом `@accent_bg_color`!
3. **Nautilus** (`gtk-4.0/fixes4.css`, рядок 40 + `src/mac_nautilus.c`, рядки 4241–4450): `min-height: 32px` + власні C-правила відступів та іконок.
4. **Диски** (`src/mac_diskutility.c`, рядки 1974–2016): власні класи `.mac-du-sidebar`, `.mac-du-sb-list` із зашитими темними кольорами та оранжевим `#ff7a1a`.
5. **Критичний баг для «Ресурсів»** (`bin/mac-build-theme`, рядки 567–586):
   ```css
   .navigation-sidebar row:selected * {
     background: transparent;
     background-color: transparent;
     background-image: none;
   }
   ```
   У «Ресурсах» кожен елемент сайдбару (`stack_sidebar_item.ui`) містить індикатор завантаження `GtkProgressBar.slim` (`progressbar > trough > progress`). Правило `row:selected *` примусово робить `trough` і `progress` прозорими, **повністю стираючи смужку завантаження CPU/ОЗП/GPU на вибраному пункті лівої панелі**!

### Причина 1.4 — Повна відсутність GTK4-вузла `searchentry` у глобальному `mac-build-theme`
У GTK 3 поле пошуку мало CSS-вузол `entry.search`. У **GTK 4** віджет `<GtkSearchEntry>` (який використовують «Ресурси» у `applications.ui` / `processes.ui` та майже всі сучасні програми GNOME) має окремий CSS-вузол **`searchentry`** (і дочірні `searchentry > text`, `searchentry > image`, `searchentry > button`), який **НЕ збігається із селектором `entry`**!
- У `bin/mac-build-theme` (Розділ 7, рядки 2258–2289) стилізовані лише `entry`, `searchbar entry`, `entry.search`, `headerbar entry` — **слово `searchentry` у глобальному компіляторі теми відсутнє взагалі (0 входжень)**!
- Також глобально не очищений контейнер `searchbar > revealer > box` (він очищений лише локально для `window.mac-settings-window .sidebar-pane searchbar > revealer > box` у рядках 3120–3136).
- Чому пошук працював у Nautilus і Параметрах? Бо для Nautilus `window.nautilus-window headerbar searchentry` зашили прямо в C-код `src/mac_nautilus.c` (рядки 4106–4185), а для Параметрів — у `libmac_settings.c`! У всіх інших програмах `searchentry` бере старий вигляд із 12 000-рядкового базового `gtk.css`.

### Причина 1.5 — 3 933 рядки CSS, зашиті всередину C-бібліотек із пріоритетом вищим за користувацьку тему
У GTK4 файл `~/.config/gtk-4.0/gtk.css` (куди імпортується `macw1y-components.css`) завантажується з пріоритетом `GTK_STYLE_PROVIDER_PRIORITY_USER` (**`800`**).  
Натомість 5 C-бібліотек завантажують власні гігантські CSS-рядки з пріоритетами **`1300`–`1450`**:

| C-модуль | Діапазон рядків CSS у C | Обсяг CSS у C | Пріоритет у GTK4 | Наслідок |
| :--- | :--- | :--- | :--- | :--- |
| `control-center/libmac_settings.c` | рядки 11079–13328 (+ 1743) | **2 249 рядків** | `APPLICATION + 800` (**1400**) / `+850` (**1450**) | Повністю перебиває глобальний `gtk.css` (800) |
| `src/mac_nautilus.c` | рядки 3597–4873 (+ 4890) | **1 276 рядків** | `USER + 500` (**1300**) / `+510` (**1310**) | Повністю перебиває глобальний `gtk.css` (800) |
| `src/mac_textedit.c` | рядки 960–1202 | **242 рядки** | `USER + 500` (**1300**) / `+510` (**1310**) | Локальний стиль лише для TextEdit |
| `src/mac_terminal.c` | рядки 346–467 | **121 рядок** | `APPLICATION + 800` (**1400**) | Локальний стиль лише для Ptyxis |
| `src/mac_diskutility.c` | рядки 1972–2017 (+ 2024) | **45 рядків** | `USER + 500` (**1300**) / `+510` (**1310**) | Кастомні класи замість стандартних GTK4 |

**Подвійний негативний ефект**:
1. Коли ми змінюємо глобальний стиль у `bin/mac-build-theme`, програми з C-ін'єкціями його ігнорують, бо їхній пріоритет `1300–1450` вищий за `800`.
2. Коли ШІ виправляв кнопки, пошук чи сайдбар у `libmac_settings.c` або `mac_nautilus.c`, ці правки залишалися замкненими всередині двох `.so`-файлів і ніколи не потрапляли в «Ресурси» чи інші програми ОС.

### Причина 1.6 — `libmacpopover.so` працює лише у 5 обгортках `/usr/local/bin/*` (відсутність глобальної доставки GTK4-хуків)
Бібліотека `src/mac_popover.c` (`libmacpopover.so`) відповідає одразу за **три глобальні фічі macOS Tahoe у GTK4**:
1. **Нові перемикачі Liquid Glass (`src/mac_tahoe_switch.h`)** з GLSL-шейдером заломлення `GskGLShader`, анімацією скла та перетягуванням курсором.
2. **Груповий ховер і пружинна фізика кнопок керування вікном (`windowcontrols`)** — додавання `.mac-controls-hover` / `.mac-group-hover`, щоб при наведенні на одну кнопку трафік-лайту іконки `×`, `–`, `+` з'являлися в усіх трьох одночасно.
3. **Пружинна scale-анімація відкриття/закриття `GtkPopover`** та прибирання стрілки (`gtk_popover_set_has_arrow(FALSE)`).

Зараз `libmacpopover.so` підключається через `LD_PRELOAD` **лише у 5 shell-обгортках**: `gnome-control-center`, `nautilus`, `gnome-disks`, `gnome-text-editor`, `ptyxis`.  
**Усі інші GTK4-програми системи** (`/usr/bin/resources`, `gnome-calculator`, `gnome-calendar`, `baobab`, `gnome-tweaks`, `extension-manager` тощо) **не завантажують `libmacpopover.so` взагалі**:
- У них рендериться старий CSS-перемикач із `mac-build-theme` (рядки 990–1135), де досі залишилися `box-shadow: 0 1px 3px rgba(0,0,0,0.25)` та суцільна акцентна заливка `:active` замість шейдера Liquid Glass.
- Трафік-лайти не показують усі 3 гліфи при ховері на одну кнопку.
- Поповери відкриваються без анімації масштабування.

### Причина 1.7 — Глобальне приховування `headerbar windowtitle` стирає заголовки вкладок у стандартних програмах Libadwaita
У `bin/mac-build-theme` (рядки 336–344) правило:
```css
headerbar label.title,
headerbar .title,
headerbar windowtitle {
  opacity: 0; min-width: 0; min-height: 0; font-size: 0px;
}
```
приховує заголовки **в усіх `headerbar`**, а не лише над сайдбаром (`.sidebar-pane headerbar`). У «Параметрах» і «Nautilus» C-код створює власні кастомні заголовки без класу `.title`, тому там назва розділу видна. А в «Ресурсах» права панель використовує стандартний `<AdwWindowTitle title="Apps / Processes / CPU / Memory"/>`, через що назва поточного розділу у шапці вікна повністю зникає.

### Причина 1.8 — Конфлікт кнопок Headerbar (`GtkToggleButton`) та нестилізований глобально `AdwSplitButton`
У «Ресурсах» кнопка пошуку у верхній панелі — це `<GtkToggleButton icon-name="search-symbolic"/>`, а кнопка завершення програми внизу — `<AdwSplitButton class="destructive-action"/>`:
- У `macw1y-components.css` правило для круглих скляних кнопок хедера (`:checked`, рядок 1605) нижче по файлу перебивається глобальним правилом `togglebutton:checked, button:checked:not(.flat)` (рядок 2131, суцільний `@accent_bg_color` із тінню).
- Капсульний стиль `splitbutton` у `mac-build-theme` (рядок 1859) прив'язаний виключно до `.nautilus-window headerbar splitbutton` замість глобального `splitbutton`, а `splitbutton.destructive-action` (рядок 2060) стилізує лише лівий `> button`, залишаючи правий `> menubutton > button` іншого вигляду.

---

## 2. Накладання стилів і війна пріоритетів CSS (6 рівнів перекриття)

Зараз один і той самий GTK4-віджет проходить через **6 шарів CSS**, які суперечать один одному:

```mermaid
flowchart TD
    L1["Шар 1: macw1y-tokens.css (токени кольорів та розмірів)"] --> L2["Шар 2: titlebuttons4.css + kiwi@kemma/css/fixes4.css"]
    L2 --> L3["Шар 3: Базовий gtk.css (~12 080 рядків спадкового CSS теми)"]
    L3 --> L4["Шар 4: macw1y-components.css (3 299 рядків з mac-build-theme)"]
    L4 --> L5["Шар 5: macw1y-leftbar.css (імпортований + вдруге вставлений inline + втретє через C load_from_path)"]
    L5 --> L6["Шар 6: C GtkCssProvider у .so (PRIORITY 1300..1450 — 3 933 рядки в C)"]
```

### Конкретні баги генераторів і синхронізаторів стилів:
1. **Баг `bin/mac-build-theme` (рядки 4458–4467 та 4502–4503)**:
   - Завжди записує **темні** `gtk4_tokens_dark` та `gtk4_components_dark` у `~/.config/gtk-4.0/`, навіть коли активна світла тема!
   - Не викликає `place_master_imports()` для `~/.config/gtk-4.0/gtk.css` (лише для `gtk-Light.css` та `gtk-Dark.css`).
   - У блоці `except PermissionError:` (рядки 4502–4503) копіює темний `REPO_DIR/gtk-4.0/macw1y-components.css` через `sudo cp` в **усі** системні теми `/usr/share/themes/macW1Y-*`, включно з `macW1Y-Light` та `macW1Y-Light-solid`!
2. **Баг регулярного виразу в `extensions/kiwi@kemma/apps/gtkThemeManager.js` (рядки 15–19)**:
   - `MARKER_BEGIN` має текст `/* Kiwi Component Suite - managed imports: begin */`, а `MANAGED_BLOCK_REGEX` шукає `/* Kiwi (is not macW1Y) - managed imports: begin */`. Через розбіжність маркерів старий блок не очищується коректно.
3. **Баг `bin/update-mac-styling-css` (рядки 38–43)**:
   - Масив `paths` двічі містить один і той самий шлях `~/.themes/macW1Y-Dark/gnome-shell/gnome-shell.css` і двічі `~/.themes/macW1Y-Light/gnome-shell/gnome-shell.css`, але **ніколи не оновлює** канонічний `gnome-shell-theme/gnome-shell.css`, варіанти в репозиторії та `/usr/share/themes/...`.
4. **Подвійне/потрійне завантаження `macw1y-leftbar.css`**:
   - Підключається через `@import url("macw1y-leftbar.css");` у кінці `gtk.css`, одночасно продубльований текстом усередині `~/.config/gtk-4.0/gtk.css`, і втретє завантажується через `gtk_css_provider_load_from_path` у `libmac_settings.c:1746`, `mac_nautilus.c:4899` та `mac_diskutility.c:2023`.
5. **Понад 1 290 inline-правил `!important` у JS-коді GNOME Shell**:
   - Замість єдиного `gnome-shell-theme/gnome-shell.css`, стилі зашиті через `actor.style = "... !important"` у `menubar_v29.js` (296 `!important`), `eval-helper/extension.js` (174), `tahoeControlCenter.js` (156), `notifications_v4.js` (149), `mac_menus_shared_v5.js` (134), `tahoeNotifications.js` (109), `tahoeNotificationCard.js` (90), `tahoeQuickSettings.js` (47).

---

## 3. Повний реєстр дубляжів і розбіжностей файлів у проєкті

Перевірка контрольними сумами MD5 виявила масштабне дублювання цілих каталогів, вихідного коду, скомпільованих `.so` та CSS-тем, які **вже розійшлися між собою**:

### 3.1. Дубльовані каталоги вихідного коду (вже мають розбіжності!)
1. **`control-center/` vs `gnome-control-center-overlay/`**:
   - Повний дублікат `libmac_settings.c` (~15 195 рядків), `mac_update_ui.c`, `mac_i18n.h`, `preview.css`, усіх `cc-*.ui` та `locales/*`.
   - **Факт розбіжності (`diff -rq`)**: `control-center/libmac_settings.c` та `gnome-control-center-overlay/libmac_settings.c` **вже відрізняються**, так само як і 8 файлів `cc-screenshot-panel.ui` (корінь + `locales/{de,en,es,fr,it,pl,uk}`)!
2. **`extensions/ding-patches/` vs `extensions/ding@rastersoft.com/app/`**:
   - **Факт розбіжності**: правки вносилися у `extensions/ding-patches/desktopManager.js` (103 653 Б) і копіювалися в живу систему `~/.local/share/gnome-shell/extensions/ding@rastersoft.com/app/`, але файл у репозиторії `extensions/ding@rastersoft.com/app/desktopManager.js` (102 191 Б) залишився старим! Те саме стосується дат/версій `stylesheet.css`, `desktopGrid.js`, `desktopIconItem.js`.
3. **`wack-system/` vs `extensions/wack-lockscreen-clock@rinzler69-wastaken.github.com/`**:
   - **Факт розбіжності**: `avatarManager.js`, `wackClock.js`, `wallpaperManager.js`, `src/pro/pro.js`, `stylesheet.css` відрізняються між двома папками.
   - Крім того, всередині `extensions/wack-lockscreen-clock@rinzler69-wastaken.github.com/src/cc/` лежить застаріла копія `tahoeControlCenter.js` (185 КБ) та `mac_i18n.js` (3.24 МБ)!
4. **`extensions/kiwi@kemma/apps/tahoeOSD.js` vs `tahoeOnScreenDisplay.js`**:
   - Два файли по 1 673 рядки для OSD в одній папці `kiwi@kemma/apps/`.
5. **Три повні форки Dock у репозиторії**:
   - `extensions/dash2dock-motion@unmade.space` (активний), `extensions/dash-to-dock@micxgx.gmail.com` та `extensions/ubuntu-dock@ubuntu.com` (~2.1 МБ майже ідентичного коду у 3 розбіжних версіях).

### 3.2. Розбіжності CSS-файлів між репозиторієм і живою системою (підтверджено MD5)
- **`gnome-shell.css` (4 різні MD5-хеші!)**:
  - `gnome-shell-theme/gnome-shell.css` = `~/.themes/macW1Y-Dark/gnome-shell/gnome-shell.css` (`7b9e0572...`)
  - `macW1Y-Dark/gnome-shell/gnome-shell.css` (`8b580504...` — **інший!**)
  - `/usr/share/themes/macW1Y-Dark/gnome-shell/gnome-shell.css` має MD5 **`f523944b...` — це хеш світлої теми `macW1Y-Light/gnome-shell/gnome-shell.css`**!
- **`gtk-4.0/gtk.css` (5 різних MD5-хешів!)**:
  - `~/.config/gtk-4.0/gtk.css` (`9c185592...`), `gtk-4.0/gtk.css` = `config/gtk-4.0/gtk.css` (`b1bf8a6c...`), `macW1Y-Dark/gtk-4.0/gtk.css` (`7923eef4...`), `~/.themes/macW1Y-Dark/gtk-4.0/gtk.css` (`487aa059...`).
- **`fixes4.css` та `titlebuttons4.css`**:
  - Дублюються у `extensions/kiwi@kemma/css/`, `gtk-4.0/`, `config/gtk-4.0/`, `macW1Y-Dark*/gtk-4.0/`, `macW1Y-Light*/gtk-4.0/`, `~/.themes/`, `/usr/share/themes/` — виявлено **3 різні версії `fixes4.css`** та застарілий `/usr/share/themes/macW1Y-Dark/gtk-4.0/titlebuttons4.css` (`03f09c52...` != `ab2e08f2...`).

### 3.3. Дублювання та розсинхрон скомпільованих `.so`-бібліотек і баз локалізації у репозиторії
- Скомпільовані `.so` зберігаються одночасно у `lib/`, `libmac_settings/`, `src/`, `touchpad/`, `control-center/`, `gnome-control-center-overlay/`:
  - `lib/libmac_terminal.so` (`00620d3d...`) **!=** `libmac_settings/libmac_terminal.so` (`db1a8307...`)
  - `lib/libmac_textedit.so` (`b6024fa7...`) **!=** `libmac_settings/libmac_textedit.so` (`b99df908...`)
  - `lib/libmac_3fg_drag.so` (`fcee5372...`) **!=** `touchpad/libmac_3fg_drag.so` (`cbecb737...`)
- Згенеровані моноліти локалізації `mac_i18n.js` (~3.25 МБ кожен) + `bin/mac_i18n.py` (3.28 МБ) + 3 копії `mac_i18n.h` займають **понад 25 МБ** дубльованого тексту в 10 місцях репозиторію.
- Сміттєві та застарілі артефакти в репозиторії:
  - 20 файлів `log_2026-12-*.txt` у корені проєкту;
  - `rust/*/target/` (десятки мегабайтів проміжних артефактів компіляції Rust);
  - застарілі кореневі `cpu-power-manager`, `cpu-power-manager.service`, `99-cpu-power.rules`, `99-zram.conf` (замінені на `mac-gamemode` та `macw1y-zram`).

---

## 4. Реєстр хардкодів (програми, розміри, кольори, світла тема, шляхи)

1. **Поламані кольори Світлої теми (`is_dark=False`) у `bin/mac-build-theme`**:
   - Навіть при генерації світлої теми (`macW1Y-Light`) у `generate_gtk4_components_css` та `generate_gtk3_components_css` захардкоджені **білі напівпрозорі треки для темного фону**, які стають невидимими на світлому фоні:
     - `switch` (рядок 1001, 3550): `background-color: rgba(255, 255, 255, 0.16);` (білий трек на білій картці!)
     - `scale > trough` (рядок 1152, 3571): `background-color: rgba(255, 255, 255, 0.16);`
     - `levelbar trough` (рядок 1277): `background-color: rgba(255, 255, 255, 0.16);`
     - `shortcutlabel / .keycap` (рядок 2170): `background-color: rgba(255, 255, 255, 0.08); color: rgba(255, 255, 255, 0.90);` (білий текст на світлому фоні!)
     - `checkbutton check` (рядок 2368, 4281): `border: 1px solid rgba(255, 255, 255, 0.25); background-color: rgba(255, 255, 255, 0.06);`
     - `scrollbar slider` (рядок 2483): `background-color: rgba(255, 255, 255, 0.25);`
2. **Захардкоджені акцентні кольори та темна тема в C-модулях**:
   - `src/mac_diskutility.c` (рядки 1974–2015): зашиті `#ff9500`, `#ff7a1a`, `rgba(24, 24, 28, 0.56)` — ігнорують системний `@accent_bg_color` і світлу тему.
   - `bin/mac-theme-sync` (рядки 198–201): fallback акценту захардкоджений на `#ff6a00` (помаранчевий) і підтримує лише 2 назви (`orange`, `blue`), ігноруючи стандартні акценти GNOME 47+ (`teal`, `green`, `yellow`, `red`, `pink`, `purple`, `slate`).
3. **Захардкоджені шляхи в `AI_INSTRUCTIONS.md` та `install.sh`**:
   - В `AI_INSTRUCTIONS.md` (рядки 3, 98, 102, 150) були захардкоджені неіснуючі шляхи `/home/vitaliy/macW1Y`, `/home/vitaliy/Desktop/done.txt`, `/home/vitaliy/MACTHEMEFILES/SECURITY.md`.
   - В `install.sh` (рядки 1410, 2191–2290, 3284, 3561) досі використовуються `sed -i "s|/home/vitaliy|$TARGET_HOME|g"` замість чистих шаблонів без імені розробника у вихідних `.desktop`/`.css` файлах.

---

## 5. Ізоляція Snap / Flatpak: чому пісочниці втрачають 100% `macw1y-*.css`

Перевірка `~/snap/*/current/.config/gtk-4.0/` (`chromium`, `firefox`, `deepseek-desktop` тощо) показала:
- `snapd-desktop-integration` створює симлінки лише на `gtk.css`, `colors.css`, `settings.ini` та `bookmarks`.
- Але `gtk.css` містить відносні імпорти:
  ```css
  @import url("macw1y-tokens.css");
  @import url("titlebuttons4.css");
  @import url("macw1y-components.css");
  @import url("macw1y-leftbar.css");
  ```
- Оскільки файлів `macw1y-tokens.css`, `macw1y-components.css`, `macw1y-leftbar.css`, `titlebuttons4.css` та папки `assets/` у `~/snap/<app>/current/.config/gtk-4.0/` **немає**, GTK4 всередині Snap-пісочниці тихо пропускає всі 4 `@import` і залишає лише старий базовий CSS!
- Аналогічно для Flatpak (`~/.var/app/*/config/gtk-4.0`), якщо не видано `flatpak override --user --filesystem=xdg-config/gtk-4.0:ro --filesystem=xdg-config/gtk-3.0:ro` або якщо `gtk.css` містить `file:///home/.../.local/share/gnome-shell/extensions/kiwi@kemma/css/...` (недоступний у пісочниці Flatpak!).

---

## 6. Сліпі зони `mac-audit-sync`

Поточний `bin/mac-audit-sync` перевіряє лише 5 вузьких пунктів (налаштування `dash2dock-motion` у dconf, MD5 одного `libmac_settings.so`, 9 скриптів у `/usr/local/bin`, `mac-extension-guard verify` і 1 рядок у `cc-power-panel.ui`).  
Він **не перевіряє** і пропускає зі статусом `100% PASS`:
- розсинхрон інших 7 C-бібліотек (`libmac_nautilus.so`, `libmacpopover.so`, `libmac_terminal.so`, `libmac_textedit.so`, `libmac_nautilus_menu.so`, `libmac_3fg_drag.so`, `libmac_memtrim.so`);
- розбіжності між `control-center/` та `gnome-control-center-overlay/`, `ding-patches/` та `ding@rastersoft.com/app/`, `wack-system/` та `wack-lockscreen-clock`;
- розсинхрон `gtk.css`, `macw1y-components.css`, `macw1y-leftbar.css`, `fixes4.css`, `titlebuttons4.css`, `gnome-shell.css` між репо, `~/.config/gtk-*`, `~/.themes/` та `/usr/share/themes/`;
- наявність сміттєвих `log_*.txt` і `rust/*/target/`.

---

## 7. Покроковий архітектурний план виправлення (Roadmap уніфікації)

### Етап 1 — Справжній глобальний GTK4/Libadwaita UI (Leftbar, Search, Headerbar, Buttons, Switches)
1. **Єдиний глобальний прозорий Leftbar для ВСІХ програм із сайдбаром (`bin/mac-build-theme` + `bin/mac-leftbar-wallpaper`)**:
   - Прибрати хардкод `window.mac-settings-window / window.nautilus-window / window.mac-du-window`.
   - Використати CSS `:has()` (підтримується в GTK 4.12+ / GNOME 46–51) або глобальну структуру спліт-контейнерів:
     - `window.csd:has(navigation-split-view:not(.collapsed))`, `window.csd:has(overlay-split-view:not(.collapsed))` -> `background-color: transparent;`
     - Контейнери-обгортки (`window > box`, `navigation-split-view`, `overlay-split-view`) -> `background-color: transparent;`
     - Лише права панель (`.content-pane`, `navigation-split-view > widget:last-child`, `overlay-split-view > widget:last-child`) отримує непрозорий `var(--mac-window-bg)`!
     - Ліва панель (`.sidebar-pane`) отримує єдиний напівпрозорий шар `var(--mac-sidebar-bg-translucent)` без жодного `#202020` під собою і з `undershoot { opacity: 0; background: none; }` глобально для всіх `.sidebar-pane`!
2. **Уніфікація актора розмиття Leftbar у GNOME Shell**:
   - Прибрати дублювання між `eval-helper@mactheme` і `blur-my-shell@aunetx/components/applications.js` (залишити один механізм).
   - Замість whitelist із 4 програм вимикати розмиття лише для браузерів/ігор/Electron, або передавати точні межі `.sidebar-pane` (включно зі станом `collapsed` при вузькому вікні!) через легкий X11/Wayland/D-Bus або GTK4-хук геометрії сайдбару.
3. **Єдиний глобальний стиль рядків сайдбару, Пошуку (`searchentry`), Headerbar і `AdwSplitButton`**:
   - Додати в `bin/mac-build-theme` повноцінну підтримку GTK4 **`searchentry`**, `searchentry > text`, `searchentry > image`, `searchbar > revealer > box` глобально для всіх програм.
   - Уніфікувати `list.navigation-sidebar > row` в один стандарт (однакові `border-radius`, відступи та колір виділення) і замінити руйнівний `.navigation-sidebar row:selected *` на точковий скид фону лише для `box`, `label`, `image`, щоб не ламати `progressbar` / `levelbar` / `graph` у програмах на кшталт «Ресурсів».
   - Приховувати `windowtitle` лише в `.sidebar-pane headerbar`, зберігаючи видимими заголовки контентної частини (`AdwWindowTitle` у правій панелі стандартних Libadwaita-програм).
   - Узгодити `headerbar togglebutton:checked` та глобальний `splitbutton` (включно з `.destructive-action` / `.suggested-action`).
   - Замінити всі захардкоджені `rgba(255, 255, 255, ...)` у `switch`, `scale`, `checkbutton`, `scrollbar`, `shortcutlabel` на адаптивні токени темної/світлої теми (`alpha(currentColor, ...)` або токени з `colors_light` / `colors_dark`).

### Етап 2 — Глобальна доставка `libmacpopover.so` (Liquid Glass Switch + Traffic Lights + Popovers) в УСІ GTK4-програми без `LD_PRELOAD`-помилок
- Створити легкий **GIO-модуль** (`libgiomacw1y.so` у `/usr/lib/*/gio/modules/` або через `GIO_EXTRA_MODULES`), який GLib автоматично підвантажує в кожен GTK/GIO-процес:
  - При ініціалізації модуль перевіряє `dlsym(RTLD_DEFAULT, "gtk_get_major_version")` — якщо в процесі вже завантажено GTK 4, він активує `install_mac_tahoe_switch_hooks()`, `install_mac_wc_hooks()` та `install_mac_popover_hooks()`.
  - Для CLI-утиліт (`bash`, `ls`, `sudo`, 32-бітних ігор, Snap) модуль або взагалі не завантажується, або миттєво виходить за `0.01 мс` без жодних помилок `ERROR: ld.so: object ... from LD_PRELOAD cannot be preloaded`!
  - Результат: **«Ресурси», Калькулятор, Календар і всі інші GTK4-програми автоматично отримують справжній шейдерний перемикач Liquid Glass, груповий ховер трафік-лайтів і macOS-анімацію поповерів!**

### Етап 3 — Ліквідація 3 933 рядків CSS із C-коду та очищення 12 000-рядкового базового `gtk.css`
- Перенести всі загальні стилі з `libmac_settings.c`, `mac_nautilus.c`, `mac_diskutility.c`, `mac_textedit.c`, `mac_terminal.c` до `bin/mac-build-theme`.
- У C-бібліотеках залишити **виключно логіку поведінки** (D-Bus, кастомні панелі, жести), а локальний `GtkCssProvider` (якщо неминуче потрібен для унікального кастомного віджета) реєструвати з пріоритетом `GTK_STYLE_PROVIDER_PRIORITY_THEME` / `USER`, не перекриваючи глобальні компоненти.
- Виправити `bin/mac-build-theme` (визначення поточного `color-scheme` перед записом у `~/.config/gtk-4.0/`, виклик `place_master_imports` для `gtk.css`, копіювання правильного Light/Dark варіанта в `/usr/share/themes/`), `gtkThemeManager.js` та `update-mac-styling-css`.
- Для Snap та Flatpak: компілювати для `~/.config/gtk-4.0/gtk.css` та `~/.config/gtk-3.0/gtk.css` самодостатній бандл (або синхронізувати `macw1y-*.css` + `assets/` у `~/snap/*/current/.config/gtk-{3,4}.0/` та `~/.var/app/*/config/gtk-{3,4}.0/`), без зовнішніх `file://`-імпортів із `~/.local/share/gnome-shell/extensions/`.

### Етап 4 — Дедуплікація репозиторію та посилення `mac-audit-sync`
1. Об'єднати дублікати в єдине канонічне джерело (SSOT):
   - `gnome-control-center-overlay/` та `control-center/` -> один каталог із автосинхронізацією в збірці;
   - `extensions/ding-patches/` -> безпосередньо `extensions/ding@rastersoft.com/app/`;
   - `wack-system/` -> синхронізувати з `extensions/wack-lockscreen-clock@rinzler69-wastaken.github.com/` і видалити мертву копію `src/cc/tahoeControlCenter.js`;
   - видалити дублікат `tahoeOSD.js` або `tahoeOnScreenDisplay.js` (залишити один підключений модуль);
   - зберігати скомпільовані `.so` у репозиторії лише в `lib/` (прибравши застарілі копії з `libmac_settings/`, `src/`, `touchpad/`), очистити `log_*.txt` і додати `log_*.txt` та `rust/*/target/` у `.gitignore`.
2. Розширити `bin/mac-audit-sync check`, щоб він перевіряв MD5 усіх 8 `.so`-бібліотек, усіх CSS-файлів теми (`gtk.css`, `macw1y-components.css`, `macw1y-leftbar.css`, `gnome-shell.css`), відсутність розбіжностей між каталогами та відсутність сміттєвих артефактів.
