import json
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DIST_DIR = ROOT / "dist"
MANIFEST_PATH = ROOT / "manifest.json"
UPDATE_JSON_PATH = ROOT / "update.json"

REPO_URL = "https://github.com/ztwwtz/zotero-plugin"

INCLUDE_FILES = [
    "manifest.json",
    "bootstrap.js",
]

INCLUDE_DIRS = [
    "content",
    "locale",
]


def build():
    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    version = manifest["version"]
    zotero_cfg = manifest["applications"]["zotero"]
    addon_id = zotero_cfg["id"]
    min_ver = zotero_cfg.get("strict_min_version", "7.0")
    max_ver = zotero_cfg.get("strict_max_version", "10.*")

    DIST_DIR.mkdir(parents=True, exist_ok=True)
    output_xpi = DIST_DIR / f"zotero-storage-meter-{version}.xpi"
    if output_xpi.exists():
        output_xpi.unlink()

    added = []
    with zipfile.ZipFile(output_xpi, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for rel in INCLUDE_FILES:
            fp = ROOT / rel
            if not fp.is_file():
                raise FileNotFoundError(f"Missing required file: {fp}")
            zf.write(fp, rel)
            added.append(rel)

        for d in INCLUDE_DIRS:
            base = ROOT / d
            if not base.is_dir():
                raise FileNotFoundError(f"Missing required directory: {base}")
            for path in sorted(base.rglob("*")):
                if path.is_file():
                    arcname = path.relative_to(ROOT).as_posix()
                    zf.write(path, arcname)
                    added.append(arcname)

    update_manifest = {
        "addons": {
            addon_id: {
                "updates": [
                    {
                        "version": version,
                        "update_link": f"{REPO_URL}/releases/download/storage-meter-v{version}/zotero-storage-meter-{version}.xpi",
                        "applications": {
                            "zotero": {
                                "strict_min_version": min_ver,
                                "strict_max_version": max_ver,
                            }
                        },
                    }
                ]
            }
        }
    }
    UPDATE_JSON_PATH.write_text(
        json.dumps(update_manifest, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )

    print(f"Built {output_xpi} ({output_xpi.stat().st_size} bytes)")
    print(f"Updated {UPDATE_JSON_PATH}")
    for name in added:
        print(f"  + {name}")


if __name__ == "__main__":
    build()
