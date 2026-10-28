/**
 * Goggles (目镜). Stat-only; no battle traits.
 * 漫游者-AH is a goggles item, not a suit.
 */

export const GOGGLES = {
  rover_ah: {
    id: 'rover_ah',
    name: '漫游者-AH',
    bonus: {hp: 40, atk: 30, spAtk: 30},
    description: '背包内所有精灵攻击+30点、特攻+30点、体力+40点',
    source: '手册截图：漫游者-AH（目镜）',
  },
};

export function gogglesById(id) {
  if (id == null || id === '') return null;
  const row = GOGGLES[id];
  if (!row) throw Error(`未知目镜 ${id}`);
  return row;
}

export function listGoggles() {
  return Object.values(GOGGLES);
}
