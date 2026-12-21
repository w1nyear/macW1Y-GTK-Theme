import json
import re
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
EXT = ROOT / "extensions/eval-helper@mactheme"


class AirPodsAssetsTests(unittest.TestCase):
    def test_referenced_icons_are_valid_svg(self):
        source = (EXT / "macAirPods.js").read_text()
        names = set(re.findall(r"'(airpods-[a-z-]+)'", source))
        self.assertTrue(names)
        for name in names:
            with self.subTest(name=name):
                root = ET.parse(EXT / "icons" / f"{name}.svg").getroot()
                self.assertEqual(root.tag, "{http://www.w3.org/2000/svg}svg")
                self.assertIn("viewBox", root.attrib)

    def test_airpods_labels_exist_in_every_dictionary(self):
        translations = json.loads((ROOT / "config/i18n/translations.json").read_text())
        for locale, labels in translations.items():
            with self.subTest(locale=locale):
                for key in ("airpods_listening", "airpods_spatial", "airpods_output",
                            "airpods_conversation", "airpods_adaptive_level"):
                    self.assertTrue(labels.get(key))

    def test_menu_has_a_scoped_background(self):
        css = (EXT / "stylesheet.css").read_text()
        self.assertIn(".mac-airpods-menu .mac-airpods-content.popup-menu-content", css)
        self.assertIn("background:", css)

    def test_airpods_section_rules_cannot_expand_into_empty_rows(self):
        css = (EXT / "stylesheet.css").read_text()
        self.assertRegex(css, r"\.mac-airpods-content \.mac-airpods-rule\s*\{[\s\S]*?height: 1px !important")
        self.assertRegex(css, r"\.mac-airpods-content \.mac-airpods-rule\s*\{[\s\S]*?max-height: 1px !important")
        self.assertIn("background-color: rgba(255, 255, 255, 0.14) !important", css)

    def test_spatial_audio_keeps_full_band_inside_symmetric_hrtf(self):
        source = (EXT / "airpods_spatial.py").read_text()
        self.assertIn("name = leftSpeaker", source)
        self.assertIn("name = rightSpeaker", source)
        self.assertIn('"leftSpeaker:In"', source)
        self.assertIn('"rightSpeaker:In"', source)
        self.assertNotIn("name = bassLow", source)
        self.assertNotIn("name = center", source)
        self.assertNotIn("name = sideLeft", source)
        self.assertIn('"tracking_step_deg": 10.0', source)
        self.assertIn('"elevation_step_deg": 2.0', source)
        self.assertIn('"leftSpeaker:Elevation"', source)
        self.assertIn('"rightSpeaker:Elevation"', source)
