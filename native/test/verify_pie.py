# SPDX-License-Identifier: GPL-3.0-or-later
"""Exercise verify.py against invalid copies of the cross-compiled decoder."""
import io
import subprocess
import sys
import tempfile
from pathlib import Path

from elftools.elf.elffile import ELFFile
from elftools.elf.enums import ENUM_DT_FLAGS, ENUM_DT_FLAGS_1

binary = Path(sys.argv[1]).read_bytes()
elf = ELFFile(io.BytesIO(binary))
verifier = Path(__file__).resolve().parents[1] / "verify.py"


def reject(offset, replacement, expected):
    with tempfile.TemporaryDirectory() as directory:
        sample = Path(directory) / "decoder"
        sample.write_bytes(binary[:offset] + replacement + binary[offset + len(replacement):])
        result = subprocess.run([sys.executable, verifier, sample], capture_output=True, text=True)
        if result.returncode != 1 or expected not in result.stderr:
            sys.exit(f"Expected rejection for {expected}, got {result}")


dynamic, = elf.iter_segments(type="PT_DYNAMIC")
entry = elf.structs.Elf_Dyn
flags = {
    tag.entry.d_tag: (dynamic["p_offset"] + index * entry.sizeof(), tag.entry)
    for index, tag in enumerate(dynamic.iter_tags())
    if tag.entry.d_tag in ("DT_FLAGS_1", "DT_FLAGS")
}

# Each copy keeps the original interpreter and dependencies.
elf.header.e_type = "ET_EXEC"
reject(0, elf.structs.Elf_Ehdr.build(elf.header), "ET_DYN")

offset, tag = flags["DT_FLAGS_1"]
tag.d_val &= ~ENUM_DT_FLAGS_1["DF_1_PIE"]
reject(offset, entry.build(tag), "DF_1_PIE")

offset, tag = flags["DT_FLAGS"]
tag.d_val |= ENUM_DT_FLAGS["DF_TEXTREL"]
reject(offset, entry.build(tag), "text relocations")
tag.d_tag, tag.d_val = "DT_TEXTREL", 0
reject(offset, entry.build(tag), "text relocations")
print("OK: non-PIE type, missing PIE flag and text relocations rejected")
