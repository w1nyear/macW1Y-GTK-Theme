# SPDX-License-Identifier: GPL-3.0-or-later
"""AirPods labels. Untranslated locales use the English fallback."""

LABELS = {
    "en": ("Listening Mode", "Transparency", "Adaptive", "Noise Cancellation", "Conversation Awareness"),
    "uk": ("Режим прослуховування", "Прозорість", "Адаптивний", "Шумозаглушення", "Розпізнавання розмови"),
    "de": ("Hörmodus", "Transparenz", "Adaptiv", "Geräuschunterdrückung", "Konversationserkennung"),
    "fr": ("Mode d’écoute", "Transparence", "Adaptatif", "Réduction du bruit", "Détection des conversations"),
    "es": ("Modo de escucha", "Transparencia", "Adaptativo", "Cancelación de ruido", "Detección de conversación"),
    "it": ("Modalità di ascolto", "Trasparenza", "Adattivo", "Cancellazione rumore", "Rilevamento conversazione"),
    "pl": ("Tryb słuchania", "Kontakt z otoczeniem", "Adaptacyjny", "Redukcja hałasu", "Wykrywanie rozmowy"),
    "pt": ("Modo de audição", "Transparência", "Adaptativo", "Cancelamento de ruído", "Detecção de conversa"),
    "ja": ("リスニングモード", "外部音取り込み", "適応型", "ノイズキャンセリング", "会話感知"),
    "ko": ("청취 모드", "주변음 허용", "적응형", "노이즈 캔슬링", "대화 인지"),
    "zh": ("聆听模式", "通透模式", "自适应", "降噪", "对话感知"),
    "zh_tw": ("聆聽模式", "通透模式", "適應性", "主動降噪", "對話感知"),
    "ru": ("Режим прослушивания", "Прозрачность", "Адаптивный", "Шумоподавление", "Распознавание разговора"),
    "ar": ("نمط الاستماع", "الشفافية", "تكيفي", "إلغاء الضوضاء", "اكتشاف المحادثة"),
    "hi": ("सुनने का मोड", "पारदर्शिता", "अनुकूली", "शोर रद्द करना", "बातचीत का पता लगाना"),
    "tr": ("Dinleme Modu", "Şeffaflık", "Uyarlanabilir", "Gürültü Engelleme", "Sohbet Algılama"),
    "nl": ("Luistermodus", "Transparantie", "Adaptief", "Ruisonderdrukking", "Gespreksdetectie"),
    "sv": ("Lyssningsläge", "Transparens", "Adaptiv", "Brusreducering", "Samtalsavkänning"),
    "cs": ("Režim poslechu", "Propustnost", "Adaptivní", "Potlačení hluku", "Rozpoznání konverzace"),
    "ro": ("Mod de ascultare", "Transparență", "Adaptiv", "Anulare a zgomotului", "Detectarea conversației"),
    "he": ("מצב האזנה", "שקיפות", "מסתגל", "ביטול רעשים", "זיהוי שיחה"),
    "vi": ("Chế độ nghe", "Xuyên âm", "Thích ứng", "Khử tiếng ồn", "Nhận biết hội thoại"),
    "id": ("Mode Mendengarkan", "Transparansi", "Adaptif", "Peredam Kebisingan", "Deteksi Percakapan"),
}
KEYS = ("airpods_listening", "airpods_transparency", "airpods_adaptive",
        "airpods_noise_cancellation", "airpods_conversation")
EXTRA_KEYS = ("airpods_spatial", "airpods_fixed", "airpods_head_tracked",
              "airpods_stereo", "airpods_settings", "airpods_adaptive_level", "airpods_output")
EXTRA_LABELS = {
    "en": ("Spatialise Stereo", "Fixed", "Head Tracked", "Stereo", "AirPods Settings…", "Adaptive noise level"),
    "uk": ("Просторове стерео", "Фіксоване", "Відстеження голови", "Стерео", "Параметри AirPods…", "Рівень адаптивного шумозаглушення"),
    "de": ("Räumliches Stereo", "Fest", "Kopfverfolgung", "Stereo", "AirPods-Einstellungen…", "Adaptiver Geräuschpegel"),
    "fr": ("Stéréo spatialisée", "Fixe", "Suivi de la tête", "Stéréo", "Réglages AirPods…", "Niveau de bruit adaptatif"),
    "es": ("Estéreo espacial", "Fijo", "Seguimiento de cabeza", "Estéreo", "Ajustes de AirPods…", "Nivel de ruido adaptativo"),
    "ru": ("Пространственное стерео", "Фиксированное", "Отслеживание головы", "Стерео", "Настройки AirPods…", "Уровень адаптивного шума"),
}


def add_airpods_translations(translations):
    for locale, dictionary in translations.items():
        dictionary.update(zip(KEYS, LABELS.get(locale, LABELS["en"])))
        dictionary.update(zip(EXTRA_KEYS, (*EXTRA_LABELS.get(locale, EXTRA_LABELS["en"]), {
            "uk": "Вивід", "de": "Ausgabe", "fr": "Sortie", "es": "Salida", "ru": "Вывод",
        }.get(locale, "Output"))))
