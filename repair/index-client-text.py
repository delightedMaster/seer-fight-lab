"""Index length-prefixed UTF-8 candidates; this is not a table decoder."""
import pathlib, json, struct, re
ROOT=pathlib.Path(__file__).resolve().parents[1]
OUT=ROOT/'data/client-extracted'
names=['monsters','moves','skill_effect','effectInfo','effectDes','battle_effects','typesRelation','skillTypes','nature','mintmark','resistance','effectbuff','effectag','petbook','hide_moves','sp_hide_moves','petEffectIcon','effectIcon','btl_condition']
summary=[]
for name in names:
    file=OUT/(name+'.bytes')
    data=file.read_bytes()
    entries=[]
    pos=0
    while pos<len(data)-2:
        size=struct.unpack_from('<H',data,pos)[0]
        if 3<=size<=8192 and pos+2+size<=len(data):
            try:
                value=data[pos+2:pos+2+size].decode('utf-8')
                if re.search(r'[\u4e00-\u9fff]',value) and all(c.isprintable() or c in '\n\r\t' for c in value):
                    entries.append({'offset':pos,'byte_length':size,'text':value})
                    pos+=2+size
                    continue
            except UnicodeDecodeError:
                pass
        pos+=1
    (OUT/(name+'.text-index.json')).write_text(json.dumps({'status':'heuristic_text_candidates_not_decoded_records','source':file.name,'entries':entries},ensure_ascii=False,indent=2),encoding='utf-8')
    summary.append({'name':name,'bytes':len(data),'text_candidates':len(entries),'examples':[e['text'] for e in entries[:3]]})
(OUT/'text-index-summary.json').write_text(json.dumps(summary,ensure_ascii=False,indent=2),encoding='utf-8')
print(json.dumps(summary,ensure_ascii=False,indent=2))
