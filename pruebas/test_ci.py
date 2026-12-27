"""El CI revisa secretos y privacidad en un trabajo propio, sobre todo el historial.

Hasta el 26-dic-2026 iban al final del trabajo de pruebas: si una prueba fallaba, no
corrían. Y la descarga superficial le dejaba a gitleaks 2 commits de más de 300.
"""
import re
import unittest
from pathlib import Path

CI = Path(__file__).resolve().parent.parent / ".github" / "workflows" / "ci.yml"


class CiRevisaSecretosAparte(unittest.TestCase):
    def setUp(self):
        partes = re.split(r"(?m)^  ([\w-]+):\n", CI.read_text(encoding="utf-8").split("\njobs:\n")[1])
        self.trabajos = dict(zip(partes[1::2], partes[2::2]))

    def test_secretos_no_depende_de_las_pruebas(self):
        con_gitleaks = [n for n, t in self.trabajos.items() if "./gitleaks detect" in t]
        self.assertEqual(con_gitleaks, ["secretos"])
        secretos = self.trabajos["secretos"]
        self.assertIn("revisar_privacidad.py", secretos)
        self.assertNotIn("needs:", secretos)
        self.assertNotIn("unittest", secretos)
        self.assertNotIn("claude plugin test", secretos)

    def test_gitleaks_recibe_el_historial_completo(self):
        self.assertIn("fetch-depth: 0", self.trabajos.get("secretos", ""))


if __name__ == "__main__":
    unittest.main()
