# macW1Y — macW1Y Experience on GNOME

thank you for supporting my project by starring on my repo.
this project has been canceled. Google canceled jio plans on all my accounts, i lost macW1Y 0.9 in day before release by installing windows and forgiving to backup version. 
i was dumb, I’m dumbass, i was depressed.
I don’t want to try again to develop macW1Y modpack. I need some time probably. 
if there’s nice people reading this text, please, fork this project and complete. there’s a lot of problems with animations. 
I’m tired, I’m exhausted, I’m stupid.
I added everything in 0.9, update notifications, and optimization that I was creating by weeks. every Gemini chat. I lost it
I’m sorry, forgive me, Im gone.
thank you for using, I need some time.

[![Ubuntu](https://img.shields.io/badge/Ubuntu-E95420?style=flat&logo=ubuntu&logoColor=white)](https://ubuntu.com/) [![Debian](https://img.shields.io/badge/Debian-A81D33?style=flat&logo=debian&logoColor=white)](https://debian.org/) [![Fedora](https://img.shields.io/badge/Fedora-51A2DA?style=flat&logo=fedora&logoColor=white)](https://fedoraproject.org/) [![Arch Linux](https://img.shields.io/badge/Arch%20Linux-1793D1?style=flat&logo=archlinux&logoColor=white)](https://archlinux.org/) [![CachyOS](https://img.shields.io/badge/CachyOS-008080?style=flat)](https://cachyos.org/) [![GNOME](https://img.shields.io/badge/GNOME-4a86cf?style=flat&logo=gnome&logoColor=white)](https://www.gnome.org/) [![w1nyear](https://img.shields.io/badge/w1nyear-blue?style=flat)](https://github.com/w1nyear)

---

**macW1Y** is a complete, pixel-perfect transformation suite and performance modpack for Linux distributions running **GNOME Shell on Wayland or X11** (Ubuntu, Debian, Fedora, Arch Linux, and CachyOS). It delivers authentic styling, GTK3/GTK4 themes, Liquid Glass shaders, Default typography, animated GRUB/Plymouth boot screens, hardware multitouch gestures, desktop widgets, hybrid GPU optimization, and an overhauled Control Center and Settings experience.

---

## Screenshots

### Desktop

![Desktop](lookatme/desktop.png)

### Spotlight

![Spotlight](lookatme/spotlight.png)

### Launchpad

![Launchpad](lookatme/laucnhpad.png)

### Control Center

![Control Center](lookatme/control.png)

### Full desktop with apps

![Full desktop with apps](lookatme/full.png)

---

## Compatibility

| Component | Specification |
|---|---|
| Distributions | Ubuntu (24.04–26.10), Debian, Fedora, Arch Linux, CachyOS |
| Desktop | GNOME Shell 46–51 |
| Display server | Wayland, X11 |
| Bootloader | GRUB 2, systemd-boot |
| Package manager | APT, DNF, Pacman |
| Architecture | x86_64 |

## System Requirements

| Component | Minimum | Recommended |
|---|---|---|
| RAM | 4 GB | 8–16 GB |
| CPU | 2 cores, 64-bit (e.g., Intel Celeron / AMD Athlon) | 2+ cores / 4+ threads, 64-bit (e.g., Intel Core i3 10th Gen @ 1.2 GHz / AMD Ryzen 3+) |
| GPU | OpenGL 3.3+ (Intel HD Graphics / AMD Radeon R5 / NVIDIA GT 710+) | Intel UHD / Iris Xe Graphics, AMD Radeon Graphics, NVIDIA GTX 1050+ |
| Storage | 4 GB | 10 GB SSD |
| Display | 1366 × 768 @ 60 Hz | 1920 × 1080 @ 60–120+ Hz |
| Liquid Glass Benchmark | 30+ FPS (**53.7 FPS / 50 elements** on Intel Celeron & Intel HD Graphics) | 120+ FPS (**203.8 FPS / 50 elements** on Intel Core i3 10th Gen @ 1.2 GHz) |

> **Note on Liquid Glass Performance:** Thanks to baked bevel map caching and multithreaded strip rendering (scaling up to 8 worker threads), **30+ FPS** in the 50-element benchmark is already enough for smooth Liquid Glass rendering. Verified hardware results: **53.7 FPS / 50 elements** on an older **Intel Celeron & Intel HD Graphics** laptop, **203.8 FPS / 50 elements** on an **Intel Core i3 10th Gen (1.2 GHz)** laptop, and **1,000+ FPS** on modern multi-core processors.

---

## Installation

```bash
git clone https://github.com/w1nyear/macW1Y-GTK-Theme.git macW1Y
cd macW1Y
chmod +x install.sh
./install.sh
```

## Uninstallation

Run `./install.sh` and select **Uninstall** in the installer menu.

---

## Multitouch Gestures

- **3-Finger Circle Drag:** Move active/topmost window across screens; unmaximizes upon drag.
- **3-Finger Horizontal Swipe Up/Down:** Toggle Mission Control (Overview).
- **3-Finger Vertical Swipe Left/Right:** Window switching (Alt+Tab).
- **3-Finger Pinch In / Out:** Copy (`Ctrl+C`) / Paste (`Ctrl+V`).
- **4-Finger Single Tap:** Toggle Overview.
- **4-Finger Double Tap:** Open Launchpad / App Grid.
- **4-Finger Horizontal Swipe:** Switch virtual workspaces.

---

## Thanksgiving

- **Gemini 4 Hydrogen** — for developing the project.
- **Teemo** — for sending macOS screenshots.
- **Lilithium** — for minor improvement suggestions.

---

## Integrated Projects & License

- **Widgets:** Integrated desktop widgets by [r3nhick](https://github.com/r3nhick/desktop-widgets) (GPLv3).
- **Author:** Vitaliy ([w1nyear](https://github.com/w1nyear))
- **License:** GNU General Public License v3.0 (GPLv3).
- **Version:** 0.8
