// Coarse buckets for unsupported skill effects, keyed off the client effect text.
// Only the coverage audit uses this. It is a keyword heuristic for planning work in batches,
// not a battle rule: the first matching bucket wins, so the order below matters.
export const EFFECT_FAMILIES = [
  ['out-of-scope', '换宠/组队/场外（单挑不做）', /下一只|下只|下一个出战|出战的精灵|出场的精灵|己方|本方全体|选中对象|赛尔豆|组队|对方所有精灵|牺牲|神耀能量/],
  ['stage-vector', '能力向量（433/448/585 同类）', /^\{0\}回合内每回合\{1\}$|^\{0\}回合内每回合对手\{1\}$|^技能使用成功时，\{0\}$/],
  ['execute', '秒杀/换血', /秒杀|死亡|体力降为1|互换|对调|减到和自己相同/],
  ['endure', '濒死保护', /余下1|残留1/],
  ['pp', 'PP 操作', /PP/],
  ['crit', '致命一击', /致命一击|暴击|致命/],
  ['accuracy', '命中/闪避/MISS', /必定命中|闪避|躲避|miss|MISS|Miss|命中率/],
  ['priority', '先制/先手', /先制|先出手(?!时)|先手(?!攻击，)|较快出手/],
  ['reflect', '反弹/反馈伤害', /反弹|反馈伤害|伤害.*反馈|反击给对手|所受的伤害.*反馈|反馈给对手(?!能力)/],
  ['mitigation', '减伤/伤害上限/免疫伤害', /伤害减少|伤害不超过|伤害减半|免疫.*伤害|伤害降低|伤害限制|受到.*伤害减|不会受到对手攻击/],
  ['stage-ops', '能力强化：消除/反转/吸取/无视', /能力提升|能力强化|能力下降|能力上升|强化状态|弱化|反转|无视|吸收对手|吞噬|随机.*能力|项属性|种能力|相同/],
  ['ko', '击败/未击败条件', /击败/],
  ['order', '先/后出手条件', /后出手|先出手时|若先出手|若后出手/],
  ['triggered', '回合内触发（受击/对手出招）', /回合内.*(受到攻击|受攻击|若对手使用|若对方使用|对方使用属性|属性技能无效|受到物理|受到任何伤害|若受到|技能无效)|使用属性技能|攻击技能无效|技能失效/],
  ['heal', '恢复/吸血', /恢复|吸取|转化为自身体力/],
  ['conditional-damage', '条件增伤（威力/固定/百分比）', /威力|附加.*伤害|伤害翻倍|伤害为2倍|伤害提升|伤害.*翻倍|伤害增加|固定伤害|百分比伤害|造成伤害|降低对方|减少对手|降低对手最大体力|1\/4的hp/],
  ['status', '附加/解除异常', /状态|烧伤|冻伤|中毒|麻痹|害怕|疲惫|睡眠|令对手\d|令对方\d|使对手\d|使对方\d/],
];

export const OTHER_FAMILY = ['other', '其他', null];

export function classifyEffectText(text) {
  const found = EFFECT_FAMILIES.find(([, , re]) => re.test(text ?? ''));
  return (found ?? OTHER_FAMILY)[0];
}

export function familyLabel(key) {
  return (EFFECT_FAMILIES.find(([k]) => k === key) ?? OTHER_FAMILY)[1];
}
