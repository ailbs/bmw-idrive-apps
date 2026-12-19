# SPDX-License-Identifier: GPL-3.0-or-later
"""Check the MGU decoder's PIE format, loader, dependencies and glibc versions."""
import sys
from pathlib import Path

from elftools.elf.elffile import ELFFile
from elftools.elf.enums import ENUM_DT_FLAGS, ENUM_DT_FLAGS_1

MGU_LOADER = "/lib/ld-linux-x86-64.so.2"
libraries = {
    "libmfxhw64.so": "libmfx",
    "libva.so.1": "libva",
    "libva-drm.so.1": "libva-drm",
    "libias-media_transport-avb_ufipc_bridge.so.1": "libias_avb",
}
system = {"libc.so.6", "libpthread.so.0", "libm.so.6", "libdl.so.2", "librt.so.1", "ld-linux-x86-64.so.2"}
with Path(sys.argv[1]).open("rb") as stream:
    elf = ELFFile(stream)
    if elf.elfclass != 64 or elf["e_machine"] != "EM_X86_64":
        sys.exit("Expected an x86-64 ELF64 program")
    if elf["e_type"] != "ET_DYN":
        sys.exit(f"Expected a PIE executable (ET_DYN), got {elf['e_type']}")
    interpreters = [segment.data() for segment in elf.iter_segments(type="PT_INTERP")]
    if interpreters != [MGU_LOADER.encode("ascii") + b"\0"]:
        sys.exit(f"Expected MGU PT_INTERP {MGU_LOADER}, got {interpreters!r}")
    dynamic = list(elf.iter_segments(type="PT_DYNAMIC"))
    if len(dynamic) != 1:
        sys.exit("Expected one PT_DYNAMIC segment")
    tags = list(dynamic[0].iter_tags())
    # Shared libraries are ET_DYN too. Check the executable flag set by the linker.
    if not any(tag.entry.d_tag == "DT_FLAGS_1" and tag.entry.d_val & ENUM_DT_FLAGS_1["DF_1_PIE"]
               for tag in tags):
        sys.exit("Missing DF_1_PIE in DT_FLAGS_1")
    if any(tag.entry.d_tag == "DT_TEXTREL" or
           (tag.entry.d_tag == "DT_FLAGS" and tag.entry.d_val & ENUM_DT_FLAGS["DF_TEXTREL"])
           for tag in tags):
        sys.exit("Unexpected text relocations in PIE decoder")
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
    print("x86-64 PIE OK", MGU_LOADER, sorted(needed), sorted(versions))
