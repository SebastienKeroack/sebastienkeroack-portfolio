import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
INFRA = Path("third_party/keroack/infra")


class GitHooks(unittest.TestCase):
    def setUp(self):
        scratch = ROOT / ".cache/git-hooks"
        scratch.mkdir(parents=True, exist_ok=True)
        fixture = tempfile.TemporaryDirectory(dir=scratch)
        self.addCleanup(fixture.cleanup)
        self.root = Path(fixture.name)
        platform = ("PATH", "HOME", "USERPROFILE", "SYSTEMROOT", "COMSPEC", "TMP", "TEMP")
        self.env = {
            **{key: os.environ[key] for key in platform if key in os.environ},
            "GIT_CONFIG_GLOBAL": os.devnull,
            "GIT_CONFIG_NOSYSTEM": "1",
            "UV_CACHE_DIR": str(scratch / "uv"),
            "PRE_COMMIT_HOME": str(scratch / "pre-commit"),
        }
        for path in (
            "setup.sh",
            ".pre-commit-config.yaml",
            "pyproject.toml",
            "uv.lock",
            INFRA / ".agents/hooks/pre-commit.sh",
            INFRA / "tools/cmd/project/install-git-hooks.py",
        ):
            source = ROOT / path
            if source.is_file():
                target = self.root / path
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(source, target)
        self.run_command("git", "init", "--quiet", "--template=").check_returncode()

    def run_command(self, *arguments):
        return subprocess.run(
            arguments,
            cwd=self.root,
            env=self.env,
            capture_output=True,
            text=True,
            timeout=180,
        )

    def test_install_migrates_husky_and_applies_conventional_subjects(self):
        self.run_command("git", "config", "core.hooksPath", ".husky/_").check_returncode()
        install = self.run_command("bash", "setup.sh", "hooks")
        self.assertEqual(install.returncode, 0, install.stdout + install.stderr)
        self.assertEqual(
            self.run_command("git", "config", "--get", "core.hooksPath").returncode, 1
        )
        self.assertTrue((self.root / ".git/hooks/pre-commit").is_file())
        message = self.root / "message"
        for subject, accepted in (
            ("feat: add a feature", True),
            ("fix(contact)!: change the request contract", True),
            ("Merge branch 'side'", True),
            ("fixup! feat: add a feature", True),
            ("Fix the contact form", False),
            ("feature: update a dependency", False),
            ("fix:missing a space", False),
            ("fix: ", False),
            ("\nfix: only the body is conventional", False),
        ):
            with self.subTest(subject=subject):
                message.write_text(subject + "\n", encoding="utf-8")
                result = self.run_command("git", "hook", "run", "commit-msg", "--", str(message))
                self.assertEqual(
                    result.returncode, 0 if accepted else 1, result.stdout + result.stderr
                )

    def test_install_preserves_existing_user_hook_on_refusal(self):
        hook = self.root / ".git/hooks/commit-msg"
        hook.parent.mkdir()
        hook.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
        self.run_command("git", "config", "core.hooksPath", ".husky/_").check_returncode()
        install = self.run_command("bash", "setup.sh", "hooks")
        self.assertIn("preserving unknown hook", install.stdout + install.stderr)
        self.assertNotEqual(install.returncode, 0)
        self.assertEqual(
            self.run_command("git", "config", "--get", "core.hooksPath").stdout.strip(),
            ".husky/_",
        )
        self.assertEqual(hook.read_text(encoding="utf-8"), "#!/bin/sh\nexit 0\n")


if __name__ == "__main__":
    unittest.main()
