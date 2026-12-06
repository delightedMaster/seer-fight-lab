"""Export managed type metadata and IL to JSON matching ManagedInspector.cs schema (fast O(log N) lookup)."""
import argparse
import bisect
import json
import pathlib
import sys
import time
import dnfile
from dncil.cil.body.reader import read_method_body_from_bytes
from dncil.clr.token import Token


def full_name(ns, name):
    return f"{ns or ''}.{name or ''}"


def export_il(assembly_path: pathlib.Path, filter_text: str, output_path: pathlib.Path, all_methods: bool = False):
    t0 = time.perf_counter()
    pe = dnfile.dnPE(str(assembly_path), clr_lazy_load=True)
    md = pe.net.mdtables
    typedefs = md.TypeDef.rows if md.TypeDef else []
    typerefs = md.TypeRef.rows if md.TypeRef else []
    fields_tbl = md.Field.rows if md.Field else []
    methods_tbl = md.MethodDef.rows if md.MethodDef else []
    memberrefs = md.MemberRef.rows if md.MemberRef else []
    methodspecs = md.MethodSpec.rows if md.MethodSpec else []

    # Build sorted start-index arrays from raw TypeDef structs (O(N_types), avoids instantiating Field/Method wrappers)
    field_starts = [int(td.struct.FieldList) for td in typedefs]
    method_starts = [int(td.struct.MethodList) for td in typedefs]
    type_names = [full_name(str(td.TypeNamespace), str(td.TypeName)) for td in typedefs]

    def owner_of(starts, rid: int) -> str:
        i = bisect.bisect_right(starts, rid) - 1
        return type_names[i] if 0 <= i < len(type_names) else ""

    def resolve_token(tok_val: int) -> str:
        tbl = tok_val >> 24
        rid = tok_val & 0xFFFFFF
        if tbl == 0x70:
            us = pe.net.user_strings.get(rid)
            return str(us) if us is not None else ""
        if tbl == 0x02 and 1 <= rid <= len(typedefs):
            return type_names[rid - 1]
        if tbl == 0x01 and 1 <= rid <= len(typerefs):
            t = typerefs[rid - 1]
            return full_name(str(t.TypeNamespace), str(t.TypeName))
        if tbl == 0x06 and 1 <= rid <= len(methods_tbl):
            m = methods_tbl[rid - 1]
            return f"{owner_of(method_starts, rid)}::{m.Name}"
        if tbl == 0x04 and 1 <= rid <= len(fields_tbl):
            f = fields_tbl[rid - 1]
            return f"{owner_of(field_starts, rid)}::{f.Name}"
        if tbl == 0x0A and 1 <= rid <= len(memberrefs):
            mr = memberrefs[rid - 1]
            parent_ref = mr.Class
            parent_name = ""
            if parent_ref and parent_ref.table:
                pt_name = parent_ref.table.name
                prid = parent_ref.row_index
                if pt_name == "TypeDef":
                    parent_name = resolve_token(0x02000000 | prid)
                elif pt_name == "TypeRef":
                    parent_name = resolve_token(0x01000000 | prid)
                elif pt_name == "MethodDef":
                    parent_name = resolve_token(0x06000000 | prid)
                else:
                    parent_name = f"token:{pt_name}:{prid}"
            return f"{parent_name}::{mr.Name}"
        if tbl == 0x2B and 1 <= rid <= len(methodspecs):
            ms = methodspecs[rid - 1]
            mref = ms.Method
            mtbl = 0x06000000 if mref.table.name == "MethodDef" else 0x0A000000
            sig_hex = ms.Instantiation.value.hex().upper() if ms.Instantiation else ""
            return f"{resolve_token(mtbl | mref.row_index)}<{sig_hex}>"
        return f"token:{tok_val:08X}"

    filter_lower = filter_text.lower()
    result = []
    n_types = len(typedefs)
    n_fields = len(fields_tbl)
    n_methods = len(methods_tbl)

    for idx in range(n_types):
        name = type_names[idx]
        if filter_lower not in name.lower():
            continue

        f_start = field_starts[idx]
        f_end = field_starts[idx + 1] if idx + 1 < n_types else n_fields + 1
        fields_out = []
        for frid in range(f_start, min(f_end, n_fields + 1)):
            fr = fields_tbl[frid - 1]
            sig_hex = fr.Signature.value.hex().upper() if fr.Signature else ""
            fields_out.append({
                "token": 0x04000000 | frid,
                "name": str(fr.Name),
                "signature": sig_hex,
            })

        m_start = method_starts[idx]
        m_end = method_starts[idx + 1] if idx + 1 < n_types else n_methods + 1
        methods_out = []
        for mrid in range(m_start, min(m_end, n_methods + 1)):
            mr = methods_tbl[mrid - 1]
            mname = str(mr.Name)
            sig_hex = mr.Signature.value.hex().upper() if mr.Signature else ""
            il_out = []
            want_il = all_methods or mname in ("Parse", "get_fileName")
            if want_il and mr.Rva:
                try:
                    raw = pe.get_data(mr.Rva, 65536)
                    body = read_method_body_from_bytes(raw)
                    for ins in body.instructions:
                        op_name = str(ins.opcode)
                        opnd = ins.operand
                        if opnd is None:
                            arg = None
                        elif isinstance(opnd, Token):
                            tok_val = int(opnd.value)
                            arg = {"token": tok_val, "name": resolve_token(tok_val)}
                        elif isinstance(opnd, list):
                            arg = [int(x) for x in opnd]
                        elif isinstance(opnd, (int, float, bool)):
                            arg = opnd
                        else:
                            arg = str(opnd)
                        il_out.append({
                            "offset": int(ins.offset),
                            "op": op_name,
                            "arg": arg,
                        })
                except Exception as exc:
                    print(f"Warning: failed reading IL for {name}::{mname}: {exc}", file=sys.stderr)
            methods_out.append({
                "token": 0x06000000 | mrid,
                "name": mname,
                "signature": sig_hex,
                "il": il_out,
            })

        result.append({
            "name": name,
            "token": 0x02000000 | (idx + 1),
            "fields": fields_out,
            "methods": methods_out,
        })

    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Exported {len(result)} types to {output_path} in {time.perf_counter() - t0:.2f}s")


def main():
    root = pathlib.Path(__file__).resolve().parents[1]
    parser = argparse.ArgumentParser()
    parser.add_argument("--assembly", default="gamelogic.dll")
    parser.add_argument("--filter", default="core.config")
    parser.add_argument("--output", default="data/client-code/config-il.json")
    parser.add_argument("--all-methods", action="store_true")
    args = parser.parse_args()
    export_il(root / "data/client-code" / args.assembly, args.filter, root / args.output, all_methods=args.all_methods)


if __name__ == "__main__":
    main()
