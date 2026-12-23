"""Offline deployment contract checks. Requires Python 3.11+, PyYAML and Node 22."""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import tomllib
import unittest

import yaml

ROOT = Path(__file__).resolve().parents[1]
BUILD = "scripts/build-frontend.mjs"
API = "https://api.example.org"


class DeploymentTests(unittest.TestCase):
    def test_render(self):
        service, = yaml.safe_load((ROOT / "render.yaml").read_text())["services"]
        self.assertEqual((service["type"], service["runtime"], service["rootDir"]),
                         ("web", "python", "backend"))
        self.assertEqual(service["plan"], "free")
        self.assertEqual(service["autoDeployTrigger"], "off")
        self.assertEqual(service["healthCheckPath"], "/health")
        self.assertIn("-r requirements.txt", service["buildCommand"])
        self.assertIn("uvicorn app.main:app --host 0.0.0.0 --port $PORT", service["startCommand"])
        self.assertIn({"key": "ALLOWED_ORIGINS", "sync": False}, service["envVars"])

    def test_netlify(self):
        config = tomllib.loads((ROOT / "netlify.toml").read_text())
        self.assertEqual(config["build"]["publish"], "dist")
        self.assertEqual(config["build"]["command"], f"node {BUILD}")
        self.assertIn({"for": "/config.js", "values": {"Cache-Control": "no-store"}},
                      config["headers"])

    def test_local_only(self):
        subprocess.run(["node", "--eval", """
            const code = require('node:fs').readFileSync('frontend/config.js', 'utf8');
            for (const hostname of ['localhost', '127.0.0.1', 'localhost.example.org']) {
                const window = {location: {hostname}};
                require('node:vm').runInNewContext(code, {window});
                require('node:assert/strict').equal(window.ASYNCIO_API_URL,
                    hostname.endsWith('.org') ? '' : 'http://localhost:8000');
            }
        """], cwd=ROOT, check=True)


class BuildTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(dir=ROOT)
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        (self.root / "scripts").mkdir()
        shutil.copy(ROOT / BUILD, self.root / BUILD)
        self.src = self.root / "frontend"
        self.src.mkdir()
        shutil.copy(ROOT / "frontend/config.js", self.src)
        (self.src / "index.html").write_text("<title>fixture</title>")
        (self.src / "sandbox.html").write_text('<title>Offline</title>')
        (self.src / "live.html").write_text('<script src="./config.js?v=1"></script>')
        self.dist = self.root / "dist"

    def build(self, api=API):
        env = os.environ.copy()
        env.pop("ASYNCIO_API_URL", None)
        if api is not None:
            env["ASYNCIO_API_URL"] = api
        return subprocess.run(["node", BUILD], cwd=self.root, env=env,
                              text=True, capture_output=True)

    def test_publish_scope(self):
        self.dist.mkdir()
        (self.dist / "stale").touch()
        (self.src / ".env").touch()
        (self.src / "js").mkdir()
        (self.src / "js/client.js").touch()
        result = self.build(API + "/")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual({p.name for p in self.dist.iterdir()},
                         {"index.html", "sandbox.html", "live.html", "config.js", "js"})
        self.assertTrue((self.dist / "js/client.js").is_file())
        self.assertEqual((self.dist / "config.js").read_text().strip(),
                         f'window.ASYNCIO_API_URL = "{API}";')
        self.assertEqual((self.src / "config.js").read_bytes(),
                         (ROOT / "frontend/config.js").read_bytes())

    def test_invalid_api(self):
        for api in [None, "", "http://api.example.org", "https://localhost:8000",
                    "https://127.0.0.1", "https://user@api.example.org", API + "/ws/run",
                    API + "?secret", API + "#fragment", 'https://api.example.org";']:
            with self.subTest(api=api):
                result = self.build(api)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("Set ASYNCIO_API_URL", result.stderr)
                self.assertFalse(self.dist.exists())

    def test_missing_config_script(self):
        (self.src / "live.html").write_text("<title>missing</title>")
        self.assertIn("must load config.js", self.build().stderr)

    def test_symlink(self):
        (self.src / "leak").symlink_to(self.root / BUILD)
        self.assertIn("Unexpected symlink", self.build().stderr)


if __name__ == "__main__":
    unittest.main()
