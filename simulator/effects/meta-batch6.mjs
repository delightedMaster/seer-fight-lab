// Meta Top 30 Batch 6 shared skill SideEffects (3524/3586/3896/4000/4186 exclusive SEs migrated to spirits/).
import {
  clearFoeStatUps, hasStatUp,
} from './ops.mjs';
import {reverseStatUps} from '../kernel/stage-pipeline.mjs';
import {engineStatusFromClient} from '../statuses.mjs';
import {putStatus} from './conditional-status.mjs';

export const META_BATCH6_SHAPES = {
  // 共享 SE（原 4000/4186 批次）
  1347: 'D',
  1414: 'D',
};

const eng = idx => engineStatusFromClient(idx);

export function buildMetaBatch6() {
  const after = apply => ({hooks: ['afterAttack'], apply});

  return {
    // =================== 共享 SE（原 4000 批次；专属 2488/2492/2498 已迁至 spirits/4000-weiershi.mjs） ===================
    1347: after((c, a) => {
      if (!hasStatUp(c.target)) return;
      if (c.blocksClearStatUp?.(c.target)) {
        c.log(`${c.target.name} 的能力提升受到保护，无法被反转或消除`);
        return;
      }
      const rev = reverseStatUps(c, c.target, { respectLock: true });
      if (rev.changed) {
        c.log(`${c.self.name} 反转了 ${c.target.name} 的能力提升状态`);
        const sid = eng(a[0]);
        if (sid) putStatus(c, 'foe', sid, null);
        return;
      }
      if (clearFoeStatUps(c, c.target).changed) {
        c.log(`${c.self.name} 反转失败，改为消除 ${c.target.name} 的能力提升状态`);
      }
    }),

    // =================== 共享 SE（原 4186 批次；专属已迁至 spirits/4186-qiaotelude.mjs） ===================
    1414: {hooks: ['skillEffect'], apply(c, a) {
      const r1 = c.clearRound(c.self).cleared > 0;
      const r2 = c.clearRound(c.target).cleared > 0;
      if (r1 || r2) {
        const sid = eng(a[0]);
        if (sid) {
          putStatus(c, 'self', sid, null);
          putStatus(c, 'foe', sid, null);
        }
      }
    }},
  };
}
