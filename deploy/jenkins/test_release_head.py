"""Run the release guard against a disposable, local Git repository in Jenkins."""
import os
import subprocess
import tempfile
from pathlib import Path

GUARD = Path(__file__).resolve().with_name("check_release_head.sh")


def verify(directory):
    env = {key: value for key, value in os.environ.items()
           if not key.startswith("GIT_")}
    env.update(GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull,
               GIT_AUTHOR_NAME="Jenkins", GIT_AUTHOR_EMAIL="ci@example.test",
               GIT_COMMITTER_NAME="Jenkins", GIT_COMMITTER_EMAIL="ci@example.test")

    def git(*args):
        return subprocess.check_output(["git", *args], cwd=directory,
                                       env=env, text=True).strip()

    def expect(revision, reason=None):
        run = subprocess.run(["bash", str(GUARD)], cwd=directory,
                             env={**env, "GIT_COMMIT": revision}, timeout=60,
                             capture_output=True, text=True, check=False)
        if reason is None:
            if run.returncode or revision not in run.stdout:
                raise RuntimeError("Jenkins release check rejected the unchanged fixture")
        elif run.returncode == 0 or reason not in run.stderr:
            raise RuntimeError("Jenkins release guard missed " + reason)

    git("init", "--quiet", "--initial-branch=main")
    git("remote", "add", "origin", str(directory))
    file = directory / "VERSION"
    file.write_text("0.0.1\n", encoding="ascii")
    git("add", "VERSION")
    git("commit", "--quiet", "-m", "First build")
    first = git("rev-parse", "HEAD")
    expect(first)
    expect("", "missing or invalid")
    file.write_text("0.0.2\n", encoding="ascii")
    expect(first, "tracked files changed")
    git("add", "VERSION")
    expect(first, "tracked files changed")
    git("commit", "--quiet", "-m", "Concurrent push")
    second = git("rev-parse", "HEAD")
    expect(first, "checked-out revision changed")
    expect(second)
    git("switch", "--quiet", "--detach", first)
    expect(first, "origin/main advanced")
    print("Verified release guard rejects stale main, changed checkout, missing revision and tracked edits.")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="pcp-release-check-") as temp:
        verify(Path(temp))
