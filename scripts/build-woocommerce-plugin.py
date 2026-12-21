"""Build the public WooCommerce plugin without credentials or environment files."""
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

root = Path(__file__).resolve().parents[1]
source = root / "integrations/woocommerce/postal-servicos"
target = root / "public/downloads/postal-servicos-woocommerce.zip"
target.parent.mkdir(parents=True, exist_ok=True)
with ZipFile(target, "w", compression=ZIP_DEFLATED) as archive:
    for name in ("postal-servicos.php", "readme.txt"):
        info = ZipInfo("postal-servicos/" + name, date_time=(2026, 1, 1, 0, 0, 0))
        info.compress_type = ZIP_DEFLATED
        info.external_attr = 0o100644 << 16
        archive.writestr(info, (source / name).read_bytes())
print(target.relative_to(root))
