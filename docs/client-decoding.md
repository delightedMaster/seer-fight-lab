# 客户端配置解码结果

记录日期：2026-10-09。

后续更新：通过 MW APK 的加载代码找到 H5 技能文件的旧效果说明区段，补回五个非零效果 ID 的描述，覆盖 370 处原先缺失的引用；剩余一处 ID 0 疑似由连续空格转换产生。详见 [MW 数据调查](mw-data-findings.md)。下文缺失统计保留原始 Unity 表的结果。

## 结果

本地配置包中的 **552 份配置已全部解码成 JSON**，合计读取 31,245,224 字节。全部文件通过完整消费检查和二进制逐字节往返校验。

解码依据是实际缓存的 `GameLogic.dll` 中的配置 `Parse` 方法及字段签名，未执行游戏程序集。不是通过中文文本或固定字节位置猜测字段。

输出目录：`D:/seerFight/data/client-decoded/`。

| 表 | 顶层记录数 | 主要字段 |
|---|---:|---|
| `monsters.json` | 6,520 | ID、DefName、HP、Atk、Def、SpAtk、SpDef、Spd、Type、学习技能与额外技能 |
| `moves.json` | 27,307 | ID、Name、Power、MaxPP、Accuracy、Priority、MustHit、CritRate、Type、Category、SideEffect、SideEffectArg |
| `skill_effect.json` | 2,374 | 效果 ID、描述模板、argsNum、标签及 Boss 相关字段 |
| `effectInfo.json` | 2,380 | 效果 ID、info、analyze、参数相关定义 |
| `petEffectIcon.json` | 1,200 | petid、effecticonid、isAdv、affectedBoss、Desc；可与精灵 ID 关联 |
| `effectIcon.json` | 2,149 | 效果图标、精灵 ID 列表、提示文本及其他配置 |
| `typesRelation.json` | 26 | 系别键及对手系别倍率列表 |
| `skillTypes.json` | 138 | 系别 ID、中英文名称与复合系字段 |
| `nature.json` | 25 | 性格及能力变化配置 |
| `mintmark.json` | 3,837 | 刻印名称、加成及关联参数 |

其余表包含抗性、套装、特殊技能、皮肤、等级、活动和小游戏配置。表中记录数不等于可直接用于常规对战的独立精灵或技能数量；例如精灵表也包含六项数值为 0 的皮肤记录，需要结合 RealId 等字段和客户端使用方式处理。

## 已核对的例子

- 布布种子：ID 1，HP 55、攻击 69、防御 65、特攻 45、特防 55、速度 31；学习技能列表中的 ID 均能关联到技能表。
- 撞击：ID 10001，Power 35、MaxPP 35、Accuracy 95、Priority 0。
- 吸取：ID 10002，Power 20、MaxPP 25，SideEffect 为 `[1]`；效果 ID 1 的描述为“给予对方损伤的一半会恢复自己的体力”。
- 重生之翼：ID 2987，六项数值为 145、130、113、80、113、119；专有效果表中 petid 2987 对应两条记录，isAdv 分别为 0 和 1，effecticonid 分别为 372 和 574。
- 重生之翼的“银雾之翼”：ID 19100，Power 85、MaxPP 20、Priority 3；“正义天启歌”：ID 19103，Power 170、MaxPP 5。

以上是静态配置值，不是最终战斗面板或经魂印、装备、回合效果修改后的威力、命中和先制。

`examples.json` 保存布布种子与重生之翼的完整精灵记录、技能关联、系别定义和精灵专有效果。保留全部效果版本，未替用户选择配置。

## 解码方法

前次未定位到热更新 DLL 的原因是只搜索了 `CacheBundleFiles`。本次在 `CacheRawFiles` 找到真实的托管程序集，修正了该定位步骤。

`GameLogic.dll` 来自：

```
Seer/Seer/SeerLauncher/Games/NewSeer/Seer_Data/yoo/DefaultPackage/CacheRawFiles/45/459146f1297457e3245060a9c737bf62/__data
```

文件大小 28,422,656 字节，PE/.NET 格式。清单版本为 `20260930181402`；配置清单版本为 `20260930183512`。

使用 .NET 元数据读取器静态导出 `core.config` 类型、字段签名和方法 IL。解码器从各类型的 Parse 方法中提取字段赋值顺序，并从字段签名确定类型。根类型通过 `get_fileName` 中的字符串映射到配置文件。

已确认的编码格式包括：

- 数值按客户端读取函数的小端格式读取；包含有符号整型及浮点数等。
- 字符串：两字节无符号长度，后接对应字节数的 UTF-8 内容。
- 可选对象：一字节存在标记，存在时按该对象的 Parse 顺序读取字段。
- 数组：一字节存在标记，存在时跟四字节元素数和各元素数据。对象数组的元素本身没有额外存在标记。
- 根对象由调用者创建，不额外消费存在标记。

`schema.json` 保存字段顺序、类型、赋值 IL 偏移、类型及方法 token，并记录程序集 SHA-256。严格拒绝未知结构、越界、非法长度、非法存在标记、非法 UTF-8 和尾部未读字节。

JSON 保留原始命名和层级：例如精灵列表位于 `data.Monsters.Monster`，技能列表位于 `data.MovesTbl.Moves.Move`，专有效果列表位于 `data.data`。每个文件的外层 `source` 保存根类型、字节数、源文件 SHA-256 和校验状态。

## 验证与数据缺口

`validation.json` 保存检查结果：

1. 552 份文件全部读取到精确的文件末尾，没有丢弃尾部数据。
2. 解码后的结果按相同编码格式重新写回，全部与原始文件逐字节一致。
3. 原始文件 SHA-256 与输出来源记录一致。
4. 核心四张表的 ID 唯一；简单记录字段与已知样例核对通过。
5. 精灵学习/额外技能引用全部能关联到技能表；技能系别引用全部能关联到系别表；精灵专有效果的 petid 全部能关联到精灵表。

有 **371 处**技能效果引用未在 `skill_effect` 中找到定义，涉及 ID `0、21、31、41、42、174`，在 `effectInfo` 中也未找到同 ID 定义。其中 0 可能承担特殊标记作用，不能直接认定为数据错误；其他 ID 也需要追踪客户端分支或其他来源。完整列表保存在 `unresolved-references.json`。不能把这些效果默认为无效，也不能宣称现有描述表覆盖全部效果机制。

逐字节往返证明数据格式转换无损，不证明游戏机制已经重现。效果参数如何应用、魂印触发和叠加顺序、伤害取整、死亡与复活、战斗是否由服务器计算仍待分析。

## 复现

在项目目录依次执行：

```powershell
$pythonRuntime = 'C:\Users\admin\.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe'
& $pythonRuntime repair/extract-client.py
./repair/inspect-managed.ps1
node repair/decode-client.cjs --all
node repair/verify-client-decoded.cjs
```

`decode-client.cjs` 无参数时只处理 26 张优先战斗相关表，也支持直接指定配置名称。完整校验步骤对应 `--all` 的输出。

下一步可以直接基于 JSON 整理首对精灵的机制规格，而无需继续从文本索引猜测数据关联。
