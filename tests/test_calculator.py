"""The arithmetic of Calculator, key by key, as the buttons do it."""
import os
import subprocess
import unittest

TOOL = os.environ.get("MAC_CALCULATOR", os.path.join(os.path.dirname(__file__), "..", "bin", "mac-calculator"))
CASES = """
basic|38670 / 50000 =|0.7734
basic|2 + 3 * 4 =|14
basic|0.1 + 0.2 - 0.3 =|0
basic|200 + 10 % =|220
basic|200 * 10 % =|20
basic|5 / 0 =|error
basic|5 + 3 = = =|14
basic|5 + 3 = * 2 =|16
basic|5 + 3 = 7|7
basic|12 back 5|15
basic|5 sign + 8 =|3
basic|1 / 3 =|0.333333333333
basic|- 5 + 2 =|−3
basic|5 + - 3 =|2
basic|5 * - 3 =|−15
sci|2 pow 10 =|1,024
sci|2 sign sq =|4
sci|30 sin =|0.5
sci|sin 30 =|0.5
sci|sin 90 ) + 1 =|2
sci|90 tan =|error
sci|rad pi sin =|0
sci|5 fact =|120
sci|27 cbrt =|3
sci|32 root 5 =|2
sci|8 logy 2 =|3
sci|1000 log =|3
sci|e ln =|1
sci|2 pi =|6.28318530717959
sci|2 ( 3 + 4 =|14
sci|5 ee 3 + 0 =|5,000
sci|5 ee 3 sign + 0 =|0.005
sci|3 + 4 inv =|3.25
sci|2 exp =|7.38905609893065
sci|10x 3 =|1,000
sci|2 pow 3 pow 2 =|512
sci|3 rpow 2 =|8
sci|0.5 asin =|30
sci|7 m+ clear 5 + mr =|12
sci|2 + 3 sin =|2.05233595624294
prog16|1F308|1F308
prog16|FF and 0F =|F
prog10|0 not|-1
prog16|0 not|FFFFFFFFFFFFFFFF
prog10|7 mod 4 =|3
prog10|1 shl 10 =|1024
prog16|1234 flip8|3412
prog8|17 + 1 =|20
prog10|2 + 3 * 4 =|14
prog10|5 / 0 =|error
prog16|1 ror|8000000000000000
prog10|5 neg / 2 =|-2
prog16|FF neg neg|FF
prog16|12345678 flip16|56781234
basicrpn|3 = 4 +|7
scirpn|3 = 4 = 5 * +|23
scirpn|9 sqrt|3
scirpn|2 = 3 pow|8
scirpn|4 inv|0.25
scirpn|5 fact|120
scirpn|3 exp|20.0855369231877
"""


class CalculatorTest(unittest.TestCase):
    def test_keys(self):
        for case in CASES.strip().splitlines():
            mode, keys, want = case.split("|")
            with self.subTest(mode=mode, keys=keys):
                out = subprocess.run([TOOL, "--keys", mode, keys], text=True, capture_output=True, timeout=10, check=True).stdout
                self.assertEqual(out.rstrip("\n").split("\t")[1], want, out)


if __name__ == "__main__":
    unittest.main()
