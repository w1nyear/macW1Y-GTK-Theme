import importlib.util
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('runtime_i18n', ROOT / 'bin/mac_i18n.py')
i18n = importlib.util.module_from_spec(spec)
spec.loader.exec_module(i18n)


class LocaleRuntimeTests(unittest.TestCase):
    def test_locale_spellings(self):
        for value, expected in [('UK-ua.UTF-8', 'uk'), ('zh-TW.UTF-8', 'zh_tw'),
                                ('sr_RS@latin', 'sr'), ('pt-BR', 'pt'),
                                ('POSIX', 'en'), ('C.UTF-8', 'en'), ('unknown', None)]:
            with self.subTest(value=value):
                self.assertEqual(i18n.normalize_locale(value), expected)

    def test_saved_locale_uses_same_normalization(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'locale'
            path.write_text('zh-TW.UTF-8\n', encoding='utf-8')
            with patch.object(i18n.os.path, 'expanduser', return_value=str(path)):
                self.assertEqual(i18n.get_locale(), 'zh_tw')

    def test_explicit_override_and_literal_parameters(self):
        self.assertEqual(i18n.t('settings', override_locale='uk-UA.UTF-8'),
                         i18n.TRANSLATIONS['uk']['settings'])
        self.assertEqual(i18n.tf('missing', {'value': '$& $(cmd)'}, '{value}', 'en'),
                         '$& $(cmd)')

    def test_rtl_regional_locale(self):
        self.assertTrue(i18n.is_rtl('AR-eg.UTF-8'))
        self.assertFalse(i18n.is_rtl('uk-UA'))

    def test_unknown_locale_falls_back(self):
        self.assertEqual(i18n.t('settings', override_locale='unknown'),
                         i18n.TRANSLATIONS['en']['settings'])
