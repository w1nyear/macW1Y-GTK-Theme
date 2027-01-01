"""Math Notes: answers, variables and curves. MAC_NOTES names another binary to test."""
import os
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TOOL = os.environ.get("MAC_NOTES", str(ROOT / "bin/mac-notes"))
CASES = {
    "1+2=": "3", "(27/3)^2=": "81", "47x96=": "4512", "100+15%=": "115", "0,1+0,2=": "0.3", "√16=": "4", "5!=": "120", "-3^2=": "−9", "2(3+4)=": "14", "1/0=": "—",
    "Lunch=25\nPasses=100\nKayaks = 40\nPasses+Kayaks+Lunch=": "165", "x=2\n3x²=": "12", "sin(π/2)=": "1",
    "x+10=\nx=5": "", "q+10=": "?", "5=": "", "hello = world": "", "https://a.b/?q=1": "",
    "y=5x+3": "y(x): 5x+3", "a=3\nvelocity = 0.5at^2": "velocity(t): 0.5at^2", "x=2\ny=x+1\ny*2=": "6",
}


class MathNotes(unittest.TestCase):
    def test_lines(self):
        for text, want in CASES.items():
            with self.subTest(text=text):
                out = subprocess.run([TOOL, "--solve", text], text=True, capture_output=True, timeout=10, check=True).stdout
                self.assertEqual(out.split("\n")[-2], want)

    def test_calculator_opens_a_math_note(self):
        entry = (ROOT / "applications/org.macw1y.Notes.desktop").read_text(encoding="utf-8")
        self.assertIn("Actions=math-note;", entry)
        self.assertIn("--math-note", entry)
        self.assertIn('"math-note"', (ROOT / "src/mac_calculator.c").read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
