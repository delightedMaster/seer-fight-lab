# Unity 客户端战斗数据调查

调查日期：2026-10-08。仅分析本地文件，未启动游戏、登录账号或请求游戏服务器。

**2026-10-09 更新：552 份配置已全部结构化解码，并在 CacheRawFiles 定位到热更新程序集。下文保留初次调查状态；最新结果、校验和缺口见 [配置解码结果](client-decoding.md)。**

## 结论

已经实际提取出客户端配置包内的 **552 份 TextAsset，共 31,245,224 字节**。其中存在精灵、技能、技能效果、精灵专有效果描述、系别克制、性格、抗性和刻印相关表，可以作为战斗模拟器的数据来源。

当前产物是原始二进制配置和可检索文本索引，**尚不是能够直接输入模拟器的完整结构化数据库，也未找到并验证完整离线战斗引擎**。

## 客户端与来源

- 客户端根目录：`D:/seerFight/Seer/Seer/SeerLauncher/Games/NewSeer`。
- 资源包头中的 Unity 版本：`2022.3.51f1c1`。
- `StreamingAssets/build_info`：`Build from NEWSEER-PUB at 2026/5/22 19:02:55`。这是基础构建标记，不代表热更新数据日期。
- 当前本地配置清单：`Seer_Data/yoo/ConfigPackage/ManifestFiles/PackageManifest_ConfigPackage_20260930183512.bytes`。
- 实际读取配置包：`Seer_Data/yoo/ConfigPackage/CacheBundleFiles/80/808b915e773503fada2c1840033834d8/__data`，9,881,712 字节，UnityFS 格式。
- 存在 `GameAssembly.dll`、`il2cpp_data/Metadata/global-metadata.dat`；元数据版本字段为 31。程序集清单还包含 `HybridCLR.Runtime.dll`、`Core.dll`、`GameLogic.dll`、`MetaHotFix.dll` 和 `WeeklyUpdate.dll`。说明不能只按普通 Mono 客户端寻找 `Managed/Assembly-CSharp.dll`。
- DefaultPackage 清单存在热更新 DLL 资源地址。本次按清单哈希和缓存 CRC 搜索，未定位到这些 DLL 的匹配缓存文件。此结果不足以说明代码不存在、下载不完整或战斗一定由服务器计算。

## 已提取的数据

原始数据位于 `D:/seerFight/data/client-extracted/`，`inventory.json` 保存每份资源的名称、字节数和 SHA-256。

| 文件 | 字节数 | 已观察到的内容与用途 |
|---|---:|---|
| `monsters.bytes` | 2,108,511 | 精灵名称及二进制字段，能读到布布种子、布布草、布布花；数值字段的含义与关联需解码确认 |
| `moves.bytes` | 3,431,646 | 技能名称、数字和列表字段；能读到撞击、吸取、疾风刃等，威力、PP、先制等字段尚未按代码验证 |
| `skill_effect.bytes` | 469,723 | 效果描述模板，例如“技能使用成功时，{1}%改变自身{0}等级{2}” |
| `effectInfo.bytes` | 592,766 | 带图标与富文本标记的效果说明 |
| `effectDes.bytes` | 94,945 | 状态名称及描述，例如中毒及触发时点 |
| `petEffectIcon.bytes` | 895,879 | 精灵专有效果说明，含登场、常驻、战阶结束、被击败等时点，是魂印规则整理的重要线索 |
| `battle_effects.bytes` | 2,981 | 麻痹、中毒、烧伤等状态名称及数字字段 |
| `typesRelation.bytes` | 8,078 | 系别英文键和浮点倍率；完整攻防方向及复合系规则待确认 |
| `skillTypes.bytes` | 6,074 | 草、水、火等系别名称与键 |
| `nature.bytes` | 1,966 | 性格名称、增减能力描述，例如攻击 +10%、防御 -10% |
| `mintmark.bytes` | 676,123 | 刻印名称与加成描述，例如微型攻击刻印、攻击 +5 |
| `resistance.bytes` | 755 | 抗性相关数字配置，字段语义待解码 |
| `hide_moves.bytes` / `sp_hide_moves.bytes` | 60,677 / 13,000 | 特殊技能相关名称及关联字段，具体用途待核对 |

此外存在 `effectIcon`、`btl_condition`、`petbook`、`new_monster_level`、`suit`、`PetFightSkinSkillReplace` 等配置。许多其他表属于活动和小游戏，不能混入常规精灵对战规则。

## 具体证据

`petEffectIcon.text-index.json` 的原始偏移 1104、2150 可以查到提及“重生之翼”的神耀能量描述，包含层数、减伤、免疫异常和能力下降、恢复体力、固定伤害反弹、先制加成及 PVP/PVE 区分。

同一表还存在“登场时”“回合开始效果”“战阶结束效果”“被击败效果”等明确时点。这些描述比单纯技能名称更适合整理事件结算规格，但仍需实战或代码核对交互顺序、取整、叠加及例外规则。

目前尚未将这些描述关联到精灵 ID、魂印 ID、技能 ID。文本中的精灵名称是线索，不应以字符串出现位置猜测完整关联关系。

## 输出格式与验证边界

- `*.bytes` 是从 Unity TextAsset 提取的原始数据；552 是资源文件数，不是精灵数量。
- `*.text-index.json` 是扫描两字节长度前缀、严格 UTF-8 解码后生成的中文候选文本索引。保存字节偏移和长度，便于回查原始配置。
- 文本索引是启发式产物，可能存在误匹配或遗漏；文本条数不能当作配置记录数。
- 二进制记录尚未完整解析，数值字段不能靠相邻字节猜测后直接用于计算。
- 技能模板和描述不是可执行效果代码。实际参数、触发概率、叠加规则、伤害取整、死亡与复活处理均需另行验证。
- 尚未证明战斗在本地还是服务器完整结算，也未进行离线调用或战斗结果一致性测试。

## 下一步

1. 定位配置反序列化代码或建立经过完整消费检查的二进制格式解析器，输出精灵、技能及效果参数的 JSON。
2. 关联精灵技能、第五技能、魂印及效果 ID，保留原始描述和配置版本。
3. 追踪行动请求、回合结果和客户端处理链路，确认完整结算逻辑的位置。
4. 选择首对精灵，只实现其涉及的效果与交互，以实际战斗记录验证；避免将未知效果静默忽略。

## 复现

解析依赖已安装到项目内 `repair/python-packages/`（UnityPy 1.25.4 等），没有修改客户端。

```powershell
& 'C:\Users\admin\.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe' repair/extract-client.py
& 'C:\Users\admin\.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe' repair/index-client-text.py
```

原始客户端、提取数据与项目内依赖已加入 Git 忽略规则；研究脚本和本文档可纳入源码管理。
