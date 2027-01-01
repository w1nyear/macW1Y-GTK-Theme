# Установка

Установщик экспериментальный: сборка и раскладка файлов проверены в пустой
домашней папке на Fedora 45, но **на другом компьютере его ещё не запускали**.

## Что нужно

- AirPods Pro 2 **USB-C** (другие модели не поддерживаются);
- Fedora с GNOME 51, PipeWire и WirePlumber;
- USB-адаптер Bluetooth (встроенные обычно тоже подключены по USB);
- наушники, уже сопряжённые с компьютером.

```bash
sudo dnf install git cargo gcc pkgconf-pkg-config dbus-devel python3-gobject pipewire-utils pulseaudio-utils libnotify
```

## Один раз: компьютер должен представляться устройством Apple

Без этого наушники не дают переключаться. В `/etc/bluetooth/main.conf`,
в разделе `[General]`, добавьте строку:

```
DeviceID = bluetooth:004C:0000:0000
```

Затем:

```bash
sudo systemctl restart bluetooth
```

Это системная настройка, она действует на все Bluetooth-устройства.
Установщик сам её не меняет.

## Установка

```bash
git clone https://github.com/Redm00use/airpods-native.git
```

```bash
cd airpods-native
```

```bash
./install.py --check
```

```bash
./install.py
```

Потом выйдите из сеанса, войдите снова и включите расширение:

```bash
gnome-extensions enable airpods-native@local.fedora
```

## Что меняется в системе

Всё ставится только для вашего пользователя, в `~/.local` и `~/.config`:
две службы, расширение GNOME и два правила WirePlumber.

**Важно:** одно правило отключает режим гарнитуры (hands-free) у всех
Bluetooth-наушников, чтобы звук не падал в низкое качество. Их обычный микрофон
в звонках при этом не работает.

## Удаление

```bash
./install.py --uninstall
```

Файлы, которые были на этих местах до установки, возвращаются обратно.
Строку `DeviceID` уберите вручную, если она больше не нужна.

## Тесты

```bash
python3 -B -m unittest discover -s session
```

```bash
cd core && cargo test
```

Модульные тесты `provider/` сейчас не запускаются: части тестовых файлов
исходного проекта в этой копии нет.
