"""Read managed metadata and IL without loading/executing game assemblies."""
import sys,pathlib,json
ROOT=pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'repair/python-packages'))
import dnfile
from dncil.cil.body.reader import read_method_body_from_bytes
pe=dnfile.dnPE(str(ROOT/'data/client-code'/sys.argv[1]),clr_lazy_load=True)
filter_text=sys.argv[2] if len(sys.argv)>2 else 'core.config.moves'
il='--il' in sys.argv
def resolve(token):
    if not hasattr(token,'value'): return str(token)
    val=token.value
    if val>>24==0x70:
        return repr(str(pe.net.user_strings.get(val&0xffffff)))
    tables={1:'TypeRef',2:'TypeDef',4:'Field',6:'MethodDef',10:'MemberRef',27:'TypeSpec',43:'MethodSpec'}
    kind=tables.get(val>>24)
    if not kind: return str(token)
    row=getattr(pe.net.mdtables,kind).rows[(val&0xffffff)-1]
    if kind=='MemberRef':
        parent=row.Class.row
        return str(getattr(parent,'TypeNamespace',''))+'.'+str(getattr(parent,'TypeName',''))+'::'+str(row.Name)
    if kind in ['TypeDef','TypeRef']: return str(row.TypeNamespace)+'.'+str(row.TypeName)
    if kind=='MethodSpec': return resolve(type(token)(0x06000000+row.Method.row_index))+'<generic>'
    return str(getattr(row,'Name',row))
for t in pe.net.mdtables.TypeDef.rows:
    full=str(t.TypeNamespace)+'.'+str(t.TypeName)
    if filter_text.lower() not in full.lower(): continue
    print('\nTYPE',full)
    for f in t.FieldList:
        print(' FIELD',f.row_index,str(f.row.Name),f.row.Signature.value.hex())
    for m in t.MethodList:
        row=m.row
        print(' METHOD',m.row_index,str(row.Name),'rva',row.Rva,'signature',row.Signature.value.hex())
        if il and row.Rva and not str(row.Name).startswith(('get_','set_')):
            body=read_method_body_from_bytes(pe.get_data(row.Rva,100000))
            for ins in body.instructions:
                print(f'  {ins.offset:04x}',ins.opcode.name,resolve(ins.operand))
