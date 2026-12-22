"""Exercise the real deployment shell script; only external commands are doubles."""
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "verify-deploy-ssh.sh"
WORKFLOW = ROOT / ".github" / "workflows" / "deploy.yml"

DEPENDENCY = """#!/usr/bin/env python3
import json, os, sys
from pathlib import Path
name = Path(sys.argv[0]).name
log = Path(os.environ["COMMAND_LOG"])
calls = json.loads(log.read_text()) if log.exists() else []
ordinal = sum(x[0] == name for x in calls)
calls.append([name, *sys.argv[1:]])
log.write_text(json.dumps(calls))
sequence = json.loads(os.environ.get(name.upper().replace("-", "_") + "_RESULTS", "[0]"))
status = sequence[min(ordinal, len(sequence) - 1)]
if name == "ssh-keyscan" and status == 0:
    print("example.test ssh-ed25519 AAAATEST")
sys.exit(status)
"""


class VerifyDeploySSH(unittest.TestCase):
    def run_script(self, ssh=(0,), keyscan=(0,), nc=(0,), missing=None):
        with tempfile.TemporaryDirectory() as directory:
            tmp = Path(directory)
            commands = tmp / "bin"
            commands.mkdir()
            for name in ("ssh", "ssh-keyscan", "nc", "sleep"):
                command = commands / name
                command.write_text(DEPENDENCY)
                command.chmod(0o755)
            env = dict(os.environ, HOME=str(tmp), PATH=f"{commands}:{os.environ['PATH']}",
                       SSH_HOST="example.test", SSH_PORT="2222", SSH_USER="deploy",
                       COMMAND_LOG=str(tmp / "calls.json"),
                       SSH_RESULTS=json.dumps(ssh), SSH_KEYSCAN_RESULTS=json.dumps(keyscan),
                       NC_RESULTS=json.dumps(nc))
            if missing:
                env.pop(missing)
            result = subprocess.run(["bash", str(SCRIPT)], cwd=ROOT, env=env,
                                    text=True, capture_output=True, timeout=10)
            log = tmp / "calls.json"
            calls = json.loads(log.read_text()) if log.exists() else []
            known = tmp / ".ssh" / "known_hosts"
            return result, calls, known.read_text() if known.exists() else ""

    def assert_ssh_safe(self, calls):
        ssh = [c for c in calls if c[0] == "ssh"]
        for invocation in ssh:
            for option in ("BatchMode=yes", "StrictHostKeyChecking=yes", "ConnectTimeout=20"):
                self.assertIn(option, invocation)
            self.assertEqual(invocation[-2:], ["deploy@example.test", "pwd"])

    def test_success_ignores_nc_failure(self):
        result, calls, known = self.run_script(nc=(1,))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual([c[0] for c in calls], ["ssh-keyscan", "ssh"])
        self.assertIn("example.test ssh-ed25519", known)
        self.assert_ssh_safe(calls)

    def test_transient_ssh_failure_retries_without_rescanning_keys(self):
        result, calls, known = self.run_script(ssh=(255, 255, 0), nc=(1,))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual([c[0] for c in calls],
                         ["ssh-keyscan", "ssh", "sleep", "ssh", "sleep", "ssh"])
        self.assertEqual(known.count("example.test"), 1)
        self.assert_ssh_safe(calls)

    def test_permanent_ssh_failure_runs_nc_only_for_diagnosis(self):
        result, calls, _ = self.run_script(ssh=(255,), nc=(0,))
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual([c[0] for c in calls],
                         ["ssh-keyscan", "ssh", "sleep", "ssh", "sleep", "ssh", "nc"])
        self.assert_ssh_safe(calls)

    def test_keyscan_transient_failure_uses_same_attempt_budget(self):
        result, calls, known = self.run_script(keyscan=(1, 0), ssh=(255, 0))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual([c[0] for c in calls],
                         ["ssh-keyscan", "sleep", "ssh-keyscan", "ssh", "sleep", "ssh"])
        self.assertEqual(known.count("example.test"), 1)
        self.assert_ssh_safe(calls)

    def test_keyscan_permanent_failure_does_not_bypass_host_checking(self):
        result, calls, known = self.run_script(keyscan=(1,), nc=(1,))
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual([c[0] for c in calls],
                         ["ssh-keyscan", "sleep", "ssh-keyscan", "sleep", "ssh-keyscan", "nc"])
        self.assertFalse(known)

    def test_missing_configuration_fails_without_network(self):
        for missing in ("SSH_HOST", "SSH_PORT", "SSH_USER"):
            with self.subTest(missing=missing):
                result, calls, _ = self.run_script(missing=missing)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(missing, result.stdout + result.stderr)
                self.assertEqual(calls, [])

    def test_real_local_connection_failure_is_bounded(self):
        # Keep the port reserved but not listening; no external host or credentials.
        with tempfile.TemporaryDirectory() as directory, socket.socket() as endpoint:
            endpoint.bind(("127.0.0.1", 0))
            tmp = Path(directory)
            env = dict(os.environ, HOME=str(tmp), SSH_HOST="127.0.0.1",
                       SSH_PORT=str(endpoint.getsockname()[1]), SSH_USER="test")
            result = subprocess.run(["bash", str(SCRIPT)], cwd=ROOT, env=env,
                                    text=True, capture_output=True, timeout=15)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(result.stdout.count("SSH verification attempt"), 3)
            self.assertIn("checking TCP connectivity", result.stderr)
            self.assertIn("Unable to verify SSH after 3 attempts", result.stderr)
            self.assertFalse((tmp / ".ssh" / "known_hosts").exists())

    def test_workflow_calls_real_script_without_running_unit_tests(self):
        workflow = WORKFLOW.read_text()
        self.assertNotIn("Debug SSH connection", workflow)
        self.assertNotIn("nc -vz", workflow)
        self.assertNotIn("name: Add known_hosts", workflow)
        self.assertIn("bash scripts/verify-deploy-ssh.sh", workflow)
        self.assertNotIn("test_deploy_ssh.py", workflow)
        self.assertNotIn("test:ssh", workflow)
        self.assertNotIn("npm test", workflow)
        self.assertLess(workflow.index("bash scripts/verify-deploy-ssh.sh"),
                        workflow.index("name: Download existing audio files"))
