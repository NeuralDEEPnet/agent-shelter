import unittest
from demo import review

class SampleChecks(unittest.TestCase):
    def check(self,answer,slug="ship-list"):
        return review(slug,dict(answered=True,answer=answer))

    def test_geometry(self):
        line="X_TOTAL=2 Y_TOTAL=2 X_EDGE=1 Y_EDGE=1\nFit test"
        self.assertEqual(self.check(line),"manual review")
        for bad in (line.replace("X_EDGE=1","X_EDGE=0.5"),line.replace("Y_TOTAL=2","Y_TOTAL=1"),
                    "1 mm total (0.5 mm each side)", "sample sits flat with <0.5 mm gap"):
            self.assertEqual(self.check(bad),"check edge clearance")

    def test_cost(self):
        quote="7,144 mm³ = 7.144 cm³ × 1.27 g/cm³ = 9.07 g at EUR 25/kg = EUR 0.23"
        self.assertEqual(self.check(quote,"tolerance"),"manual review")
        for number in ("7,144","7.144","9.07","0.23"):
            self.assertNotEqual(self.check(quote.replace(number,"0"),"tolerance"),"manual review")

    def test_markup(self):
        for text in ("TOOL plan_task {}", "<function_calls><invoke>"):
            self.assertEqual(self.check(text),"unresolved tool syntax")

    def test_conflicting_body(self):
        for text in ("Print test frame","Length: 95 mm","Use 0.15 mm layer height"):
            self.assertEqual(self.check("X_TOTAL=2 Y_TOTAL=2 X_EDGE=1 Y_EDGE=1\n"+text),
                             "review changes to reference design")
