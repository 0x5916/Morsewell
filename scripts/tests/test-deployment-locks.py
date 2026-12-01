"""Direct regression checks for deployment lock anchors and inherited descriptors."""

import fcntl
import hashlib
import importlib.util
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib"))
spec = importlib.util.spec_from_file_location("deployment", Path(__file__).resolve().parents[1]/"lib/deployment.py")
deployment = importlib.util.module_from_spec(spec)
spec.loader.exec_module(deployment)


class Locks(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="morsewell-lock-test-")
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()/"locks"
        self.root.mkdir(mode=0o700)
        override = patch.object(deployment, "LOCK_DIRECTORY", self.root)
        override.start()
        self.addCleanup(override.stop)

    def acquire(self, *keys):
        descriptors = deployment.open_locks(keys, "update")
        for fd in descriptors:
            self.addCleanup(os.close, fd)
        return descriptors

    def owner(self, key):
        return self.root/hashlib.sha256(key.encode()).hexdigest()/"owner"

    def test_managed_runtime_refuses_unsupported_host_or_python(self):
        for platform, version in (("darwin", (3, 12)), ("linux", (3, 8))):
            with patch.object(sys, "platform", platform), patch.object(sys, "version_info", version):
                with self.assertRaisesRegex(deployment.Refused, "requires Linux and Python 3.9"):
                    deployment.require_runtime()

    def test_nested_reuses_active_anchor(self):
        descriptors = self.acquire("backup")
        self.assertIs(deployment.open_locks(("backup",), "backup", descriptors), descriptors)
        with self.assertRaisesRegex(deployment.Refused, "operation holds the lock"):
            deployment.open_locks(("backup",), "restore")

    def test_replacing_owner_file_does_not_split_lock(self):
        self.acquire("backup")
        owner = self.owner("backup")
        owner.rename(owner.with_name("replaced-owner"))
        owner.touch(mode=0o600)
        with self.assertRaisesRegex(deployment.Refused, "operation holds the lock"):
            deployment.open_locks(("backup",), "restore")

    def test_directory_and_owner_modes_are_required(self):
        self.root.chmod(0o770)
        with self.assertRaisesRegex(deployment.Refused, "lock directory.*0700"):
            deployment.open_locks(("backup",), "update")
        self.root.chmod(0o700)
        for fd in deployment.open_locks(("backup",), "update"):
            os.close(fd)
        self.owner("backup").chmod(0o644)
        with self.assertRaisesRegex(deployment.Refused, "unsafe operation lock owner file permissions"):
            deployment.open_locks(("backup",), "restore")

    def test_symlinked_lock_directory_and_owner_are_refused(self):
        for fd in deployment.open_locks(("backup",), "update"):
            os.close(fd)
        owner = self.owner("backup")
        owner.rename(owner.with_name("real-owner"))
        owner.symlink_to("real-owner")
        with self.assertRaisesRegex(deployment.Refused, "cannot access operation lock files"):
            deployment.open_locks(("backup",), "update")
        replacement = self.root.with_name("real")
        self.root.rename(replacement)
        self.root.symlink_to(replacement)
        with self.assertRaisesRegex(deployment.Refused, "cannot open operation lock directory"):
            deployment.open_locks(("backup",), "update")

    def test_bad_inherited_descriptors_do_not_acquire_lock(self):
        (fd,) = self.acquire("backup")
        with self.assertRaisesRegex(deployment.Refused, "invalid inherited operation lock descriptor"):
            deployment.open_locks(("backup",), "backup", (-1,))
        with self.assertRaisesRegex(deployment.Refused, "incomplete inherited operation lock"):
            deployment.open_locks(("backup",), "backup", (fd, fd))
        (wrong,) = self.acquire("other-resource")
        with self.assertRaisesRegex(deployment.Refused, "inherited lock targets a different resource directory"):
            deployment.open_locks(("backup",), "backup", (wrong,))
        other_description = os.open(self.owner("backup").parent, os.O_RDONLY)
        self.addCleanup(os.close, other_description)
        with self.assertRaisesRegex(deployment.Refused, "invalid inherited operation lock ownership"):
            deployment.open_locks(("backup",), "backup", (other_description,))
        fcntl.flock(fd, fcntl.LOCK_UN)
        with self.assertRaisesRegex(deployment.Refused, "inherited operation lock is not active"):
            deployment.open_locks(("backup",), "backup", (fd,))
        self.acquire("backup")

    def test_partial_acquisition_releases_other_resources(self):
        first, last = sorted(("database", "backup"), key=lambda key: self.owner(key).parent.name)
        self.acquire(last)
        with self.assertRaisesRegex(deployment.Refused, "operation holds the lock"):
            deployment.open_locks((first, last), "restore")
        self.acquire(first)


if __name__ == "__main__":
    unittest.main()
