"""Stage the application for the local emulator in its own build directory."""
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'kit' / 'tools'))
import build

if __name__ == '__main__':
    app_id, directory = sys.argv[1:]
    build.DIST = directory
    build.build(app_id, preview_only=True)
