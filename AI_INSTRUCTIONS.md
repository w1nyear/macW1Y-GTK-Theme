# macW1Y — AI Instructions & Developer Manifesto

Цей документ є обов'язковим технічним маніфестом та єдиним джерелом істини (Single Source of Truth) для будь-якого ШІ-асистента, що працює з проектом `macW1Y` (корінь активного воркспейсу репозиторію `macW1Y`, визначається динамічно відносно цього файлу — ніколи не хардкодити шлях).

---

## 1. Головні непорушні правила

1. **СУВОРО ЗАБОРОНЕНО `git push`**: Усі git-коміти мають бути виключно локальними (`git commit -am "..."`). Жодних віддалених пушів.
2. **ЗАБОРОНА ПЕРЕЗАВАНТАЖЕННЯ ХОСТА**: Категорично заборонено виконувати `reboot`, `poweroff`, `shutdown`, `loginctl terminate-session` чи переривати графічну сесію користувача.
3. **НЕ ЧІПАТИ GRUB PNG-ІКОНКИ**: Каталоги `grub/apple-mac/icons/`, `grub/apple-mac-usb/icons/` не чіпати і не додавати в коміти.
4. **МОВА СПІЛКУВАННЯ ТА ЗВІТІВ**: Усі відповіді, описи комітів та записи у `done.txt` ведуться виключно українською мовою.
5. **КЛІКАБЕЛЬНІ ПОСИЛАННЯ `file://`**: Усі згадані файли обов'язково оформлюються як посилання `file:///шлях/до/файлу`.
6. **БЕЗ КИРИЛИЦІ В СКРИПТАХ**: Файл `install.sh` не повинен містити кириличних символів.
7. **СУВОРА СИСТЕМНА БЕЗПЕКА ТА ЗАБОРОНА БЕКДОРІВ (SECURITY HARDENING)**: Категорично заборонено створювати або додавати файли в `etc/sudoers.d/`, які надають необмежені права `NOPASSWD: ALL` (як `99-mactheme`), хардкодити облікові записи користувачів (`vitaliy`) у правила sudoers, залишати права звичайного користувача на системні бінарники в `/usr/local/bin`, запускати скрипти з домашніх каталогів через systemd або використовувати небезпечні статичні шляхи в `/tmp` (детальніше у Розділі 7).
8. **ОБОВ'ЯЗКОВА КРОС-СИСТЕМНІСТЬ, МУЛЬТИВЕРСІЙНІСТЬ ТА ЛОКАЛІЗАЦІЯ ПІД ЧАС КОЖНОЇ ЗМІНИ**: Завжди під час внесення змін або одразу після завершення роботи над будь-якою правкою файлів, додаванням нових елементів, UI чи функціоналу обов'язково:
   - Забезпечувати сумісність і підтримку всіх цільових систем: **Debian, Ubuntu, Fedora, Arch Linux, CachyOS** (без припущень під один дистрибутив).
   - Додавати або оновлювати **локалізацію під інші мови** для всіх нових або змінених текстів (`config/i18n/translations.json`, оновлення згенерованих модулів `mac_i18n.*`, перевірка `python3 bin/mac-i18n-verify`).
   - **Не хардкодити проект під один конкретний випуск ОС чи одну версію GNOME/GTK/пакунків** — код, сервіси, обгортки, UI-шаблони та скрипти мають адаптивно працювати на різних випусках (наприклад, GNOME 46–51+, різні релізи Debian/Ubuntu/Fedora/Arch/CachyOS), щоб не витрачати час на повторну міграцію в майбутньому.
9. **ФОРМАТ СПИСКУ ЗМІН ДЛЯ РЕЛІЗУ (`What's new?`)**: Коли користувач просить сформувати список того, що нового зроблено (changelog / release notes), надсилати його **виключно** у наступному форматі — заголовок `What's new?`, порожній рядок, і далі короткі однорядкові пункти англійською без маркерів списку (у такому стилі, як приклад нижче):
   ```text
   What's new?

   added Fedora, Arch Linux, CachyOS, Debian support (GNOME 46–51)
   updated macW1Y installer UI (frosted capsule menubar, no scrollbar)
   added real-time installation speed & accurate ETA calculation (apt, dnf, pacman)
   updated GDM lockscreen (removed extra arrow overlap, cross-distro sync)
   updated Nautilus Finder UI (D-Bus service & full styling across all distros)
   updated Settings UI (GNOME 51 compatibility & full sidebar panels)
   updated Print Screen UI (GNOME 51 Clutter.Orientation & frosted glass toolbar)
   updated Liquid Glass & Mac Styling defaults (chroma, rim light, specular, blur)
   updated GRUB macw1y-boot theme & multi-distro bootloader/SELinux support
   updated Desktop Widgets (synthetic AC/Desktop battery fallback)
   updated terminal font (Default Mono / SF Mono alias across distros)
   updated 209-language localization (i18n/l10n) & extension integrity lock
   updated lookatme screenshots
   Fixed 15+ cross-distro bugs and stability issues
   ```
10. **ЗАБОРОНА ХАРДКОДУ, ОБОВ'ЯЗКОВІ ТЕМИ, АКЦЕНТИ ТА ЛОКАЛІЗАЦІЯ**:
   - **Світла і темна теми + акцентні кольори**: будь-які зміни UI, стилів чи компонентів обов'язково повинні коректно працювати і у **світлій**, і в **темній** темі системи (`color-scheme`, `mac-theme-light` / `mac-theme-dark`), а також використовувати системний акцентний колір (`@accent_bg_color`, `-st-accent-color`, `org.gnome.desktop.interface accent-color`) замість зашитих кольорів.
   - **Ніколи не хардкодити**: заборонено зашивати в коді фіксовані кольори, розміри/відступи в обхід токенів, імена користувачів, персональні фото/іконки, локальні шляхи або параметри, що повинні читатися з `macw1y-tokens.json`, `styling.json` чи `GSettings`.
   - **Переклад усіх текстових елементів**: кожен елемент інтерфейсу, де є видимий користувачу текст, обов'язково має бути перекладеним під усі підтримувані мови через систему локалізації (`config/i18n/translations.json`, `mac_i18n.*`) і перевірений через `python3 bin/mac-i18n-verify`.
11. **ЄДИНИЙ ФАЙЛ ВИГЛЯДУ ТА СПРАВЖНЯ ГЛОБАЛЬНІСТЬ UI (БЕЗ НАШАРУВАННЯ, C-CSS ОВЕРРАЙДІВ, WHITELIST-ХАРДКОДІВ І ДУБЛІКАТІВ)**:
   - **Справжня глобальність для ВСІХ програм ОС (тест «Ресурсів» / будь-якої GTK4/Libadwaita програми)**:
     * Будь-яка зміна вигляду (Leftbar, поле пошуку, кнопки хедера, сегментовані кнопки, `AdwSplitButton`, перемикачі, картки, поповери, трафік-лайти) **зобов'язана працювати автоматично в кожній програмі системи** (наприклад, `Resources`, `Calculator`, `Calendar`, `Logs`, `Tweaks`, `Baobab`), а не лише у 5 обгорнутих програмах (`Settings`, `Nautilus`, `Disks`, `TextEdit`, `Ptyxis`).
     * **СУВОРО ЗАБОРОНЕНО** робити вигляд через whitelist класів вікон (`window.mac-settings-window`, `window.nautilus-window`, `window.mac-du-window`) або whitelist `WM_CLASS` на 3–4 програми, коли елемент є стандартним компонентом GTK4/Libadwaita (`navigation-split-view`, `overlay-split-view`, `.sidebar-pane`, `list.navigation-sidebar`, `searchentry`, `searchbar`, `headerbar`, `splitbutton`, `switch`, `popover`, `windowcontrols`).
   - **КАТЕГОРИЧНА ЗАБОРОНА ЗАШИВАТИ ЗАГАЛЬНИЙ CSS У C-БІБЛІОТЕКИ (`.c` / `.h`)**:
     * Заборонено додавати CSS для стандартних віджетів (сайдбарів, пошуку, кнопок, карток, списків, перемикачів, скролбарів) у `gtk_css_provider_load_from_string()` всередині `libmac_settings.c`, `mac_nautilus.c`, `mac_diskutility.c`, `mac_textedit.c`, `mac_terminal.c` із пріоритетами `PRIORITY_USER + 500` чи `PRIORITY_APPLICATION + 800`. Це ламає глобальний каскад `gtk.css` і робить решту програм системи візуально чужими.
     * C-бібліотеки відповідають виключно за поведінку/інтеграцію. Будь-який глобальний GTK4-хук рендерингу чи анімації (Liquid Glass `GtkSwitch`, груповий ховер `windowcontrols`, анімація `GtkPopover`) має доставлятися глобально в усі GTK4-процеси (через GIO-модуль / глобальний безпечний механізм), а не лише через 5 локальних `LD_PRELOAD`-обгорток.
   - **Обов'язкове покриття справжніх CSS-вузлів GTK4/Libadwaita**:
     * Завжди стилізувати обидва варіанти вузлів GTK3/GTK4: наприклад, у GTK4 `<GtkSearchEntry>` має вузол **`searchentry`** (і `searchbar > revealer > box`), а не лише `entry` чи `entry.search`; `<AdwSplitButton>` має вузол **`splitbutton`** глобально, а не лише в `.nautilus-window`.
     * Заборонено використовувати руйнівні wildcard-селектори на кшталт `.navigation-sidebar row:selected * { background: transparent; }`, які знищують дочірні `progressbar`, `levelbar`, `scale` чи графіки всередині рядків сайдбару (як у `Resources`).
     * Заборонено глобально ховати `headerbar windowtitle` у контентних панелях (`.content-pane`) стандартних програм — приховування заголовка дозволене лише над лівою панеллю (`.sidebar-pane headerbar windowtitle`).
   - **Ніколи не накладати непрозорий фон під напівпрозорі елементи**:
     * Заборонено малювати непрозорий `#202020` / `@window_bg_color` на `window.background`, `window > box`, `overlay-split-view` або `navigation-split-view` під напівпрозорим `.sidebar-pane` (це повністю блокує розмиття `leftbar` у програмах без кастомного класу вікна), а також заборонено залишати непрозорий градієнт `undershoot.top`/`undershoot.bottom` поверх прозорого `.sidebar-pane`. Непрозорий фон `@window_bg_color` задається лише правій контентній панелі (`.content-pane`) та вікнам без сайдбару.
   - **Світла тема без «білого на білому»**:
     * Заборонено хардкодити `rgba(255, 255, 255, ...)` для треків `switch`, `scale`, `levelbar`, `checkbutton`, `scrollbar`, `shortcutlabel` у генераторі теми — завжди розгалужувати `is_dark` (`colors_dark` vs `colors_light`) або використовувати `alpha(currentColor, ...)`. Генератор `bin/mac-build-theme` зобов'язаний враховувати активний `color-scheme` користувача і ніколи не перезаписувати `macW1Y-Light` темними стилями.
   - **Один канонічний файл вигляду (SSOT) та сумісність із пісочницями Snap/Flatpak**:
     * Єдине джерело стилів: для GTK3/GTK4 — `config/macw1y-tokens.json` -> `bin/mac-build-theme` (`macw1y-components.css`) та `bin/mac-leftbar-wallpaper` (`macw1y-leftbar.css`); для GNOME Shell — `gnome-shell-theme/gnome-shell.css` (синхронізований з усіма варіантами тем без розмноження сотень inline `!important` у JS).
     * Не використовувати у `~/.config/gtk-{3,4}.0/gtk.css` абсолютні `file:///home/...`-імпорти з каталогів розширень, які недоступні всередині пісочниць Snap/Flatpak; усі залежні `macw1y-*.css` та `assets/` мають синхронізуватися також для активних Snap/Flatpak профілів.
   - **СУВОРА ЗАБОРОНА ДУБЛЮВАННЯ КАТАЛОГІВ І БІНАРНИКІВ У РЕПОЗИТОРІЇ**:
     * Заборонено тримати в репозиторії розбіжні копії тих самих модулів (`control-center/` vs `gnome-control-center-overlay/`, `ding-patches/` vs `ding@rastersoft.com/app/`, `wack-system/` vs `extensions/wack-lockscreen-clock...`, дублікати `.so` у `libmac_settings/` чи `src/` поза канонічним `lib/`). Якщо в проєкті ще існують дзеркальні шляхи до моменту їх дедуплікації — кожна правка зобов'язана атомарно синхронізувати всі дзеркальні копії і перевірятися за MD5.
     * Заборонено залишати в репозиторії тимчасові лог-файли (`log_*.txt`) та проміжні каталоги компіляції (`rust/*/target/`).

---

## 2. Синхронізація системи та проекту

**ОБОВ’ЯЗКОВЕ ПРАВИЛО ПІД ЧАС БУДЬ-ЯКОЇ ЗМІНИ ФАЙЛУ**: завжди, коли ти змінюєш або створюєш будь-який файл, ти зобов’язаний **синхронно й одночасно оновлювати і поточну живу систему (користувацькі та `root`-файли через `sudo`), і файли проекту в репозиторії, а також одразу адаптувати та перевіряти ці зміни під інші підтримувані дистрибутиви (`Ubuntu, Debian, Linux Mint, Fedora, Arch Linux, CachyOS`)**.
- **Утиліти та скрипти**: файли з `bin/` синхронізуються до `/usr/local/bin/` з правами `755` (та `root:root`).
- **Системні оверлеї та розширення**: `gnome-shell-overlay/ui/layout.js` синхронізується до `/usr/share/mactheme/gnome-shell-overlay/ui/layout.js`; `config/extensions.lock.json` — до `/usr/share/mactheme/config/extensions.lock.json` і `~/.config/macw1y/extensions.lock.json`; системні розширення GDM та Ubuntu (`wack-lockscreen-clock@rinzler69-wastaken.github.com`, `ding@rastersoft.com`) — до `/usr/share/gnome-shell/extensions/`, а користувацькі — до `~/.local/share/gnome-shell/extensions/`.
- **Спільні C-бібліотеки**: після редагування компілюються локально через `dependencies/build-native.sh` і розгортаються на всі системні шляхи (`/usr/lib/x86_64-linux-gnu`, `/usr/lib64`, `/usr/lib`, `/usr/local/lib`, `~/.local/lib`, `/usr/share/mactheme/...`).
- **Теми та ресурси**: синхронізуються між репозиторієм та каталогами `~/.themes/`, `~/.icons/`, `/usr/share/themes/`, `/usr/share/icons/`, `/usr/share/backgrounds/`.
- **Контроль розбіжностей**: команда `python3 bin/mac-audit-sync check` обов'язково повинна повертати **100% PASS** (0 розбіжностей).

---

## 3. Кросплатформна синхронізація (Ubuntu, Debian, Linux Mint, Fedora, Arch Linux, CachyOS)

**Кожен змінений або новий файл** (`install.sh`, скрипти та утиліти з `bin/`, C-бібліотеки, JS-розширення, GDM/GSettings-конфіги, systemd/autostart-сервіси, списки залежностей) під час будь-якого редагування має обов’язково адаптуватися та перевірятися на сумісність з **усіма підтримуваними дистрибутивами**: **Ubuntu, Debian, Linux Mint, Fedora, Arch Linux та CachyOS**:
- **Обов’язкова перевірка при кожній правці файлу**: не припускати поведінку лише Ubuntu — при зміні будь-якого компонента одразу враховувати відмінності дистрибутивів (GNOME 46–51, Nautilus/GTK версії, SELinux Enforcing у Fedora, GDM-профілі, `systemd`/D-Bus середовище, локалізацію) і синхронно оновлювати відповідні гілки коду та тести.
- **Пакетні менеджери та встановлення**: оновлення залежностей синхронно вноситься до `apt-packages.txt` (Debian/Ubuntu/Linux Mint), `dnf-packages.txt` (Fedora) та `pacman-packages.txt` (Arch/CachyOS).
- **Бібліотечні шляхи**: враховувати відмінності `SYS_LIB_DIR` — multiarch (`/usr/lib/x86_64-linux-gnu` у Debian/Ubuntu/Linux Mint), `/usr/lib64` (Fedora), `/usr/lib` (Arch/CachyOS).
- **Безпечні обгортки (Wrappers)**: обгортки Nautilus, GNOME Control Center та Ptyxis встановлюються виключно в `/usr/local/bin`, використовують динамічне визначення системного оригінального бінарника (`orig`) із захистом від рекурсії і не модифікують файли пакунків (`dpkg`, `rpm`, `pacman`).
- **GDM, теми та автозапуск**: формування `/etc/dconf/profile/gdm` має зберігати дистрибутивний `greeter-dconf-defaults` (`/var/lib/gdm3/greeter-dconf-defaults` у Debian/Ubuntu/Mint або `/usr/share/gdm/greeter-dconf-defaults` у Fedora/Arch), перевіряти `update-alternatives --query gdm-theme.gresource` перед симлінком `/usr/share/gnome-shell/gnome-shell-theme.gresource`, а також забезпечувати `dbus-run-session` fallback та `/etc/xdg/autostart/mac-ensure-extensions.desktop`.
- **Локалізація та SELinux**: генерація локалей має підтримувати `/etc/locale.gen` + `locale-gen` (Arch/CachyOS, Debian/Mint), `update-locale` і `localectl`; системні сервіси, бібліотеки та файли конфігурацій мають коректно працювати за увімкненого SELinux (`Enforcing` у Fedora).
- **Завантажувачі**: автоматичне розпізнавання GRUB 2 (`update-grub`, `grub2-mkconfig -o /boot/grub2/grub.cfg`, `grub-mkconfig -o /boot/grub/grub.cfg`) та безпечний пропуск без помилок для `systemd-boot` (CachyOS/Arch).
- **Initramfs**: підтримка генераторів через `macw1y_rebuild_initramfs` (`initramfs-tools`, `dracut`, `mkinitcpio`).
- **Схеми GSettings**: ізоляція специфічних для Ubuntu схем (`org.gnome.shell.ubuntu`) у `macw1y-gdm/99_ubuntu.gschema.override`. Усі виклики `gsettings set` захищаються суфіксом `2>/dev/null || true`.
- **Матриця версій GNOME (46–51) та захист розширень**: суворе дотримання діапазону GNOME 46–51 у `metadata.json` і коді всіх 21 керованих розширень (включно з `Clutter.Orientation`, fallback на `Clutter.OffscreenEffect` + `Cogl.Pipeline` + `Clutter.PipelineNode` замість видаленого у GNOME 51 `ShaderEffect.set_shader_source`, без `Clutter.get_default_backend()`, безпечним розблокуванням екрана та захистом від автооновлень із EGO) і синхронізація хешів у `config/extensions.lock.json`.

---

## 4. Правила ведення журналу done.txt

Кожен новий запис у `done.txt` у корені проєкту оформлюється за чіткою структурою:
1. **Номер запису та дата**: наприклад, `828. 2026-11-19 — Назва виконаного завдання:`.
2. **Змінені файли та рядки**: точний список змінених файлів із зазначенням конкретних рядків або діапазонів змін (наприклад, `- install.sh (рядки 30-36, 772-780)`).
3. **Опис змін**: конкретний технічний опис внесених правок, виправлених помилок та результатів тестів.
4. **Синхронізація**: обов'язкове копіювання актуального `done.txt` на Робочий стіл користувача (`$(xdg-user-dir DESKTOP)/done.txt`, наприклад `~/Десктоп/done.txt` або `~/Desktop/done.txt`).

---

## 5. Локальні коміти (Git Commits)

- Кожен завершений етап або виправлення фіксується окремим локальним комітом: `git commit -am "тип: опис змін українською мовою"`.
- Заборонено залишати незафіксовані робочі зміни перед завершенням завдання.
- Заборонено виконувати `git push`.

---

## 6. Обов'язковий чек-лист валідації перед здачею

### Дизайн і доступність

Скіл `apple-design` не використовувати. Для GTK/GNOME зберігати доступність,
ієрархію та узгодженість, системні клавіатурні скорочення і поведінку Linux.
Спільні стилі змінювати через `bin/mac-build-theme`, потім
оновлювати всі варіанти тем. Перевіряти видимий фокус, локалізовані доступні
назви кнопок, масштабування тексту, контраст і системне вимкнення анімацій.
За поточним обмеженням користувача файли шейдерів скла `.frag` не змінювати.
Статична перевірка не підтверджує візуальну якість або продуктивність у GNOME.

Перед наданням фінальної відповіді користувачу обов'язково виконати перевірки:
```bash
python3 -m unittest discover -s tests -p 'test_*.py' # 100% PASS
python3 bin/mac-extension-guard verify               # 21/21 LOCKED OK
python3 bin/mac-i18n-verify                          # i18n/l10n PASS
python3 bin/mac-audit-sync check                     # 100% PASS
perl -ne 'print if /[\x{0400}-\x{04FF}]/' install.sh # 0 збігів
python3 bin/test-macw1y-animations.py                # 12/12 PASS (на хості)
```
Завдання вважається завершеним лише за 100% проходження всіх тестів.

### Жорстка перевірка продуктивності системи (`mac-stress-test`)

- У проєкті збережено утиліту жорсткої перевірки продуктивності `bin/mac-stress-test` (`/usr/local/bin/mac-stress-test`) разом із вбудованим композиторним профайлером `extensions/kiwi@kemma/apps/stressProfiler.js` (`org.macw1y.StressProfiler`).
- Вона одночасно запускає **всі встановлені неігрові графічні програми системи**, вимірює час запуску кожної програми, пропущені кадри анімації відкриття вікон, стрибання іконок на доці, а потім під повним навантаженням перевіряє пропуски кадрів у Центрі керування, всіх його підменю, сповіщеннях (Message Stack), Центрі сповіщень, `MenuDialog` / `ModalDialog` (із заміром затримки появи скла), доці (`magnify`, контекстне меню + `hover`), Launchpad, Spotlight, QuickLook та Огляді (`Overview`), формуючи звіт `HARD_SYSTEM_STRESS_REPORT.md`.
- **ВАЖЛИВО**: `mac-stress-test` НЕ входить до звичайного автоматичного чек-листа після кожної дрібної правки — вона **запускається ВИКЛЮЧНО за прямим запитом користувача за промптом `"запусти жорстку перевірку системи"`**.

---

## 7. Стандарти системної безпеки та ізоляції привілеїв (Security Hardening)

Будь-який ШІ-асистент зобов'язаний неухильно дотримуватися наступних стандартів безпеки, щоб унеможливити виникнення вразливостей ескалації привілеїв (Privilege Escalation):

1. **Заборона бекдорів у `sudoers.d`**:
   - Категорично заборонено створювати правила на кшталт `<user> ALL=(ALL) NOPASSWD: ALL` або додавати персональні файли у `/etc/sudoers.d/` (файл `99-mactheme` повністю ліквідовано та заборонено до повторного створення).
   - Будь-які допоміжні правила sudoers (як-от для `mac-boot-config`) повинні:
     * Обмежуватися виключно системними адміністративними групами: `%sudo` (Debian/Ubuntu) та `%wheel` (Fedora/Arch).
     * Надавати дозвіл лише на конкретний системний бінарник (`/usr/local/bin/mac-boot-config`), без дозволу на інтерпретатори (`/usr/bin/python3`) чи підміну виконуваних файлів.
     * Обов'язково проходити перевірку синтаксису через `visudo -cf`.

2. **Суворий контроль прав володіння системними файлами (Root Ownership)**:
   - Усі системні бінарники (`/usr/local/bin/*`), спільні бібліотеки (`/usr/local/lib/*`, `/usr/lib/*`), конфігураційні файли (`/etc/*`) та системні ресурси (`/usr/share/mactheme/*`) повинні належати виключно `root:root`.
   - Заборонено використовувати `cp -a` або `rsync -a` під `sudo` без скидання прав володіння (`--no-owner --no-group --chown=root:root`), оскільки це переносить права звичайного користувача на системні файли і створює критичний вектор локальної рут-ескалації.
   - Бінарні файли повинні мати права `755`, системні конфігураційні файли та бібліотеки — `644`, файли sudoers — `440`.

3. **Заборона запуску скриптів з домашнього каталогу через `systemd`**:
   - Системні служби `systemd` (наприклад, `mac-grub-status.service`) ніколи не повинні містити `ExecStart=` на файли в `/home/*`.
   - Усі скрипти, які виконуються системними демонами або службами від імені root, повинні розміщуватися у системних каталогах (`/usr/share/mactheme/...` або `/usr/local/bin/...`) із правами володіння `root:root (0755)`.

4. **Безпечні тимчасові каталоги (Захист від Symlink / Race Attack)**:
   - Заборонено використовувати фіксовані передбачувані шляхи у `/tmp/` (наприклад, `/tmp/gnome-rounded-blur`, `/tmp/macW1Y-build-installer`).
   - Будь-які тимчасові файли або директорії під час складання чи встановлення мають створюватися виключно через `mktemp -d /tmp/назва.XXXXXX` із гарантованим очищенням за допомогою `trap` або блоків очищення.

5. **Динамічний контекст користувача (Без хардкоду `vitaliy` чи `/home/vitaliy`)**:
   - Утиліти та скрипти не повинні містити зашитих імен користувачів чи абсолютних шляхів `/home/vitaliy/`.
   - Завжди використовувати динамічне визначення: `$SUDO_USER` / `$USER`, `pwd.getpwuid(1000).pw_name`, `GLib.get_home_dir()`, `os.path.expanduser("~")`.

6. **Політика повідомлення про вразливості**:
   - Дотримуватися стандартів, зафіксованих у `SECURITY.md` у корені репозиторію. Про всі потенційні ризики безпеки звітувати у приватному порядку або документувати згідно з протоколом.
