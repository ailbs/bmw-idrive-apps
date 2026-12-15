# SPDX-License-Identifier: GPL-3.0-or-later
"""Check target architecture, dynamic dependencies and glibc version requirements."""
import sys
from pathlib import Path

from elftools.elf.elffile import ELFFile

libraries = {
    "libmfxhw64.so": "libmfx",
    "libva.so.1": "libva",
    "libva-drm.so.1": "libva-drm",
    "libias-media_transport-avb_ufipc_bridge.so.1": "libias_avb",
}
system = {"libc.so.6", "libpthread.so.0", "libm.so.6", "libdl.so.2", "librt.so.1", "ld-linux-x86-64.so.2"}
with Path(sys.argv[1]).open("rb") as stream:
    elf = ELFFile(stream)
    if elf["e_machine"] != "EM_X86_64" or elf.get_section_by_name(".interp").data() != b"/lib64/ld-linux-x86-64.so.2\0":
        sys.exit("Expected a dynamically linked x86-64 Linux program")
    tags = list(elf.get_section_by_name(".dynamic").iter_tags())
    needed = {tag.needed for tag in tags if tag.entry.d_tag == "DT_NEEDED"}
    if any(tag.entry.d_tag in {"DT_RPATH", "DT_RUNPATH"} for tag in tags):
        sys.exit("Unexpected library search path")
    if not libraries.keys() <= needed <= system | libraries.keys():
        sys.exit(f"Unexpected dependencies: {sorted(needed)}")
    versions = [
        aux.name for _, items in elf.get_section_by_name(".gnu.version_r").iter_versions()
        for aux in items
    ]
    for version in versions:
        if not version.startswith("GLIBC_") or tuple(map(int, version[6:].split("."))) > (2, 27):
            sys.exit(f"Unsupported symbol version: {version}")
    symbol_versions = elf.get_section_by_name(".gnu.version")
    target = {
        sym.name for i, sym in enumerate(elf.get_section_by_name(".dynsym").iter_symbols())
        if sym["st_shndx"] == "SHN_UNDEF" and sym["st_info"]["bind"] == "STB_GLOBAL"
        and symbol_versions.get_symbol(i).entry.ndx == "VER_NDX_GLOBAL"
    }
    for lib in libraries.values():
        inventory = Path(__file__).parent / "upstream" / "abi" / (lib + ".symbols")
        exports = {line.split()[0] for line in inventory.read_text().splitlines() if " FUNC " in line}
        target -= exports
    if target:
        sys.exit(f"Unresolved MGU imports: {target}")
    print("x86-64 OK", sorted(needed), sorted(versions))
