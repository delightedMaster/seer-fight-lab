"""Disassemble selected MW application methods without executing the APK."""
import sys,pathlib,json,re
ROOT=pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'repair/python-packages'))
sys.stdout.reconfigure(encoding='utf-8')
from loguru import logger
logger.remove()
from androguard.core.dex import DEX
from androguard.core.apk import APK
apk=APK(str(ROOT/'Seer/MW/MW-manual-24.02.25.2007.apk'))
info={'package':apk.get_package(),'versionName':apk.get_androidversion_name(),'versionCode':apk.get_androidversion_code()}
(ROOT/'Seer/MW/package-info.json').write_text(json.dumps(info,ensure_ascii=False,indent=2),encoding='utf-8')
print(info)
classes=[]
methods=[]
for file in (ROOT/'Seer/MW/unpacked').glob('classes*.dex'):
    dex=DEX(file.read_bytes())
    for cls in dex.get_classes():
        name=cls.get_name()
        if not name.startswith('Lcom/peekay/'):continue
        if '/databinding/' in name:continue
        classes.append({'dex':file.name,'class':name,'methods':[m.get_name() for m in cls.get_methods()]})
        selected=bool(re.search(r'MoveDataBase|MoveEffect|MovesInfo|SkillEffect|EffectDesDataBase|Util|InfoData|Splash|MWApplication|TypeRelationActivity|TypeRelationTool|FightActivity|TypeData',name))
        for method in cls.get_methods():
            code=method.get_code()
            if code is None:continue
            instructions=[]
            pos=0
            for instruction in code.get_bc().get_instructions():
                entry={'offset':pos,'op':instruction.get_name(),'text':instruction.get_output()}
                if instruction.get_name() in ['packed-switch-payload','sparse-switch-payload']:
                    entry['keys']=instruction.get_keys()
                    entry['targets']=instruction.get_targets()
                instructions.append(entry)
                pos+=instruction.get_length()
            if selected or any('insertMoveSideEffect' in i['text'] for i in instructions):
                methods.append({'dex':file.name,'class':name,'method':method.get_name(),'descriptor':method.get_descriptor(),'instructions':instructions})
(ROOT/'Seer/MW/app-class-index.json').write_text(json.dumps(classes,ensure_ascii=False,indent=2),encoding='utf-8')
(ROOT/'Seer/MW/app-methods.json').write_text(json.dumps(methods,ensure_ascii=False,indent=2),encoding='utf-8')
print('Application classes',len(classes),'disassembled methods',len(methods))
for c in classes:
    if re.search('MoveDataBase|MoveEffect|MovesInfo|SkillEffect',c['class']):print(c)
