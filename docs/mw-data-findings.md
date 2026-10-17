# MW 手册 APK 与效果说明补全

调查日期：2026-10-09。

## 结果

已按用户要求下载 MW 手册 APK 到 `Seer/MW/`，解包并静态读取资源与 DEX 代码。没有安装或运行 APK，也没有登录 MW 或游戏账号。

通过 MW 的数据加载代码定位到官方 H5 技能文件中额外的 `MovesTbl.SideEffects.SideEffect` 区段，提取出 **1,939 条旧效果说明**。其中找到 Unity 描述表缺失的五个非零效果 ID，覆盖原先 **371 处缺失引用中的 370 处**。

剩余的一处是技能 26822 的 ID 0。官方原始字符串中的连续空格与 Unity 数组中的额外零对应，疑似空项转换造成；保留原数据，尚未确定实际战斗的处理方式。

## APK 来源与文件

- 下载页面：[腾飞网 MW 手册页面](https://www.qqtf.com/azrj/135082.html)。这是第三方下载站，本次未找到能够独立确认的作者官方下载页。
- 实际链接：`https://qz.697539.com/q5/com.peekay.mw_manual.apk`。
- 文件：`D:/seerFight/Seer/MW/MW-manual-24.02.25.2007.apk`。
- 大小：12,069,875 字节。
- Manifest 包名：`com.peekay.mw_manual`。
- 实际版本名：`24.02.25.2007`；版本号：`54`。
- MD5：`c8dd0ca0b016afbcbad6cb79171f09c4`，与下载页面一致。匹配哈希仅确认下载文件与页面标注相同，不代表作者来源得到独立验证。
- SHA-256：`a072cb401b15b52a47a407bc15a31048fdec404cc03be5fad0737d038bc0fba0`。

解包文件位于 `Seer/MW/unpacked/`，共 1,461 份文件、19,989,570 字节。包内没有发现预置的完整技能/效果 SQLite 数据库；代码定义数据库结构，并在获取数据后写入本地数据库。

## 数据加载证据

`classes.dex` 中 `com.peekay.mw_manual.fragments.MineFragment.lambda$loadMoves$47`：

1. 读取官方 `version/version.json`，获取带哈希的资源文件名。
2. 下载 `resource/config/xml/moves_*.json` 等配置。
3. 读取 `MovesTbl.Moves.Move` 技能记录。
4. 另外读取 `MovesTbl.SideEffects.SideEffect`，使用 `ID`、`des`、`help` 创建 `MovesInfoSideEffect`。
5. 调用 `MoveDataBase.insertMoveSideEffect` 写入 `MOVEDES` 表。

静态指令证据保存于 `Seer/MW/app-methods.json` 和 `effect-initializer.disassembly.txt`。读取 SideEffects 的关键位置从方法字节偏移 2742 开始；写入数据库的位置为 11370。

`MoveDataBase.getDes` 对效果 ID 字符串补前缀并查询 `MOVEDES`。本次所涉及的 ID 对应关系为 `源记录 ID = 1,000,000 + 效果 ID`，例如 31 对应 1000031。此映射来自实际代码，不能对所有其他配置表的 ID 一概套用。

本次获取的公开官方资源：

- [版本清单](https://seerh5.61.com/version/version.json)，返回版本值 `1757008039424`；另按 MW 的时间参数方式再次请求，资源名与版本值相同。只记录本次响应，不宣称覆盖最新 Unity 热更新。
- [技能与旧效果说明](https://seerh5.61.com/resource/config/xml/moves_f98a6ab9.json)。
- [H5 效果定义](https://seerh5.61.com/resource/config/xml/effectInfo_c020c45a.json)。
- [H5 状态描述](https://seerh5.61.com/resource/config/xml/effectDes_8fd7eb62.json)。

文件及来源、哈希位于 `Seer/MW/h5-data/`。H5 effectInfo 中也缺少同样的六个 ID，因此只读取该表不足以补全；关键是技能文件的 SideEffects 区段。

## 补全的五个 ID

以下保留来源的描述，不代表机制已实现或实战验证。

| 效果 ID | H5 源记录 ID | 原始描述 | 缺失引用数 |
|---:|---:|---|---:|
| 21 | 1000021 | m~n回合每回合反弹对手1/k的伤害 | 48 |
| 31 | 1000031 | 1回合做m~n次攻击 | 303 |
| 41 | 1000041 | m~n回合对本方的火系攻击伤害减半 | 7 |
| 42 | 1000042 | m~n回合自己使用电招式伤害×2 | 9 |
| 174 | 1000174 | n回合内，若对手使用属性攻击则m%自身XX等级k | 3 |

例如“乱突”携带效果 31、参数 `2 5`，可明确追踪到多段攻击说明。次数的概率分布、每段触发效果及暴击的处理还需要战斗规则验证。

MW 为效果 174 提供了额外模板：

```
n回合内，若对手使用属性攻击则自身XX等级(b占位) m%+k；
```

证据来自 `MoveDataBase.getDes`：偏移 5950 识别字符串 `174`，5968 设置分支编号 7；packed-switch 分支指向 7864 的模板常量。这个占位提示表明不能仅按 H5 简短描述统计参数数量后直接切分参数池。

## ID 0 的证据

唯一一处来自技能 26822“干涸之漠”：

```text
官方 H5 SideEffect: "48 47  427"
Unity SideEffect:   [48, 47, 0, 427]
SideEffectArg:      [3, 3, 3, -1]
```

官方字符串中 47 和 427 之间有两个空格。按非空白项整理为 `[48, 47, 427]` 后，额外的 0 消失；这支持“空项转换”的推断，但还未追踪 Unity 构建工具或战斗端代码，因此不能直接将游戏中所有 ID 0 视为无效果。

`zero-token-evidence.json` 保留原技能、原始引用、建议的非空项序列与尚未验证的说明。原始 Unity 配置没有被改写。

## 可复用产物

- `data/mw-effects/supplemental-effects.json`：五个效果的说明、来源记录、引用数量、174 的代码证据及剩余 ID 0 的诊断。
- `data/mw-effects/legacy-side-effects.json`：完整 1,939 条旧效果说明及来源。
- `data/mw-effects/zero-token-evidence.json`：额外零值的证据。
- `data/client-decoded/validation.json`：增加补充说明覆盖情况；原始 Unity 描述表的缺失统计继续保留。

这些产物作为独立补充来源，不替换 2026 年 Unity 客户端中的较新数据。描述补全之后仍需实现并验证效果参数、触发时点、叠加与伤害结算。

复现本地分析：

```powershell
$pythonRuntime = 'C:\Users\admin\.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe'
& $pythonRuntime repair/inspect-mw-apk.py
& $pythonRuntime repair/inspect-mw-dex.py
node repair/collect-mw-effects.cjs
node repair/verify-client-decoded.cjs
```

APK 静态分析依赖 Androguard 4.1.4，已安装在项目内的 `repair/python-packages/`。下载文件、解包内容和派生数据已被 Git 忽略，研究脚本和本文档可以纳入源码管理。
