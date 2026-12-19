// Meta Top 30 Batch 4B shared skill SideEffects (all Batch 4 spirits migrated to simulator/spirits/).
import {STAT_KEYS, addStage, devilCurseLayers, addDevilCurse} from './ops.mjs';
export {devilCurseLayers, addDevilCurse};
import {reverseSelfDown} from './conditional-stage.mjs';

export const META_BATCH4B_SHAPES = {
  // 共享 SE (1208/1304/1056/1674/1856/2105)
  1208: 'n',
  1304: 'tp',
  1056: 't',
  1674: 'tfn',
  1856: 'd',
  2105: '',
};

export function buildMetaBatch4B(h) {
  const after = apply => ({hooks: ['afterAttack'], apply});

  return {
    1208: after((c, a) => {
      const flipped = reverseSelfDown({...c, h});
      if (Object.keys(flipped).length > 0) {
        h.grantTurn(c.self, 1208, null, {hits: a[0], spec: {op: 'blockAttack', actsOn: 'foe'}});
      }
    }),
    1304: after((c, a) => {
      h.delayedAura(c, 1304, a[0], {op: 'ignoreDefPct', pct: a[1]});
    }),
    1056: {hooks: ['skillEffect'], apply(c, a) {
      const flipped = reverseSelfDown({...c, h});
      if (Object.keys(flipped).length > 0) {
        h.grantTurn(c.target, 1056, a[0], {bind: 'foe', spec: {op: 'blockStatus', chance: 100}});
      }
    }},
    1674: after((c, a) => {
      h.grantTurn(c.self, 1674, a[0], {
        spec: {op: 'customSkillAura', kind: 'drainOrTrue', frac: a[1], thresh: 1, trueDmg: a[2]},
      });
    }),
    1856: after((c, a) => {
      const hadDown = STAT_KEYS.some(k => (c.self.stages?.[k] ?? 0) < 0);
      if (hadDown) {
        for (const k of STAT_KEYS) {
          const v = c.self.stages[k] ?? 0;
          if (v < 0) addStage(c.self, k, -v);
        }
      }
      h.buffAll(c, a[0], c.self);
    }),
    2105: {
      hooks: ['afterAttack', 'unbeatenEnd'],
      apply(c, a) {
        if (c.hook === 'afterAttack') return h.scheduleUnbeaten(c, 2105, a, 'noko');
        // 未击败对手则令对方场下阵亡的首位精灵消逝（含阵亡的衍生龙）
        if (c.target.hp > 0 && c.state) {
          const foeSide = c.state.fighters.indexOf(c.target);
          if (foeSide >= 0) {
            const deadMate = c.state.teams?.[foeSide]?.find(m => m.hp <= 0 && !m.vanished);
            if (deadMate) {
              deadMate.vanished = true;
            } else {
              const ss = c.state.sideState?.[foeSide];
              const foeQiao = c.state.teams?.[foeSide]?.find(m => m.monsterId === 4186) || (c.target.monsterId === 4186 ? c.target : null);
              if (ss?.jinzuAlive === false && !ss.jinzuVanished) {
                ss.jinzuVanished = true;
                if (foeQiao?.traitState?.['qiao:jinzu']) foeQiao.traitState['qiao:jinzu'].v = 1;
              } else if (ss?.xuanyuanAlive === false && !ss.xuanyuanVanished) {
                ss.xuanyuanVanished = true;
                if (foeQiao?.traitState?.['qiao:xuanyuan']) foeQiao.traitState['qiao:xuanyuan'].v = 1;
              }
            }
          }
        }
      },
    },
  };
}
