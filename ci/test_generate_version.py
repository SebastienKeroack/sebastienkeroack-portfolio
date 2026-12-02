import json
import tempfile
import unittest
from pathlib import Path

from ci import generate_version


class GenerateVersionTest(unittest.TestCase):
    def test_accepts_strict_semver_with_leading_v(self):
        for raw, canonical, bare in [
            ("v0.4.1\n", "v0.4.1", "0.4.1"),
            ("v1.0.0\r\n", "v1.0.0", "1.0.0"),
            ("v0.4.2-alpha.0", "v0.4.2-alpha.0", "0.4.2-alpha.0"),
            ("v1.2.3-beta.1\n", "v1.2.3-beta.1", "1.2.3-beta.1"),
            ("v2.0.0-rc.10\n", "v2.0.0-rc.10", "2.0.0-rc.10"),
        ]:
            self.assertEqual(generate_version.parse_semver(raw), canonical)
            self.assertEqual(generate_version.bare_semver(raw), bare)

    def test_rejects_invalid_or_multiline_versions(self):
        for bad in [
            "",
            "   \n",
            "0.4.1\n",
            "v01.2.3\n",
            "v1.02.3\n",
            "v1.2.03\n",
            "v1.2.3-dev.1\n",
            "v1.2.3-rc.01\n",
            "v1.2.3+git1234567\n",
            "v0.4.1\n\n## Also at:\n",
            "v0.4.1\x00",
        ]:
            with self.subTest(bad=bad):
                with self.assertRaises(ValueError):
                    generate_version.parse_semver(bad)

    def test_get_project_version_reads_strict_version_and_appends_sha(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "version.txt").write_text("v0.4.1\n", encoding="utf-8")
            self.assertEqual(
                generate_version.get_project_version(project_root=root),
                "v0.4.1",
            )
            self.assertEqual(
                generate_version.get_project_version(
                    sha="abcdef1234567890", project_root=root
                ),
                "v0.4.1+gitabcdef1",
            )

    def test_sync_version_files_writes_leading_v_and_bare_package_json(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "version.txt").write_text("0.3.0\n\n## Also at:\n", encoding="utf-8")
            pkg = {
                "name": "sebastienkeroack-portfolio",
                "version": "0.3.0",
                "author": "Sébastien Kéroack",
            }
            (root / "package.json").write_text(
                json.dumps(pkg, indent=2, ensure_ascii=False) + "\n",
                encoding="utf-8",
            )

            synced = generate_version.sync_version_files(root, "v0.4.1-rc.2")
            self.assertEqual(synced, "v0.4.1-rc.2")
            self.assertEqual(
                (root / "version.txt").read_text(encoding="utf-8"),
                "v0.4.1-rc.2\n",
            )
            pkg_text = (root / "package.json").read_text(encoding="utf-8")
            self.assertIn("Sébastien Kéroack", pkg_text)
            self.assertEqual(json.loads(pkg_text)["version"], "0.4.1-rc.2")

    def test_sync_version_files_refuses_invalid_package_json(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "version.txt").write_text("v0.4.1\n", encoding="utf-8")
            (root / "package.json").write_text('{"name": "no-version"}\n', encoding="utf-8")
            with self.assertRaises(ValueError):
                generate_version.sync_version_files(root, "v0.4.2")
            self.assertEqual(
                (root / "version.txt").read_text(encoding="utf-8"),
                "v0.4.1\n",
            )


if __name__ == "__main__":
    unittest.main()
