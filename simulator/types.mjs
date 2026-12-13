/**
 * Canonical JSDoc type contracts for Seer Fight Lab battle engine (`simulator/`).
 *
 * Zero-dependency type specification: import via JSDoc `@typedef` / `@param` in any
 * new spirit module (`simulator/traits/meta-ops-b*.mjs`, `simulator/effects/meta-batch*.mjs`)
 * so IDEs and static checkers validate field names instead of silently reading `undefined`.
 */

/** @typedef {'atk' | 'def' | 'spAtk' | 'spDef' | 'spd' | 'accuracy'} StatKey */
/** @typedef {'red' | 'fixed' | 'percent' | 'trueDamage' | 'direct'} DamageChannel */
/** @typedef {'hit' | 'skill' | 'turn' | 'stay' | 'battle'} StateScope */

/**
 * @typedef {Object} StatBlock
 * @property {number} hp
 * @property {number} atk
 * @property {number} def
 * @property {number} spAtk
 * @property {number} spDef
 * @property {number} spd
 */

/**
 * @typedef {Object} StageBlock
 * @property {number} atk
 * @property {number} def
 * @property {number} spAtk
 * @property {number} spDef
 * @property {number} spd
 * @property {number} accuracy
 */

/**
 * @typedef {Object} MoveSlot
 * @property {number} id
 * @property {number} pp
 * @property {number} [maxPp]
 * @property {boolean} [fifth]
 * @property {number} [_cat] Cached official Move.Category (1=物理, 2=特殊, 4=属性)
 * @property {number} [gemId]
 */

/**
 * @typedef {Object} EffectSpec
 * @property {string} op Canonical spec operation id (must have a registered consumer)
 * @property {number} [left] Remaining charge count for count-based effects
 * @property {number} [pct]
 * @property {number} [amount]
 * @property {number} [value]
 * @property {number} [typeId]
 * @property {'self' | 'foe'} [actsOn]
 */

/**
 * @typedef {Object} EffectEntry
 * @property {number | null} id
 * @property {'round' | 'turn' | string} kind
 * @property {number | null} turns
 * @property {number | null} [hits]
 * @property {number | null} [shield]
 * @property {'self' | 'foe' | 'target' | string} [bind]
 * @property {boolean} [countBased]
 * @property {'soul' | 'skill' | 'equip' | string} [origin]
 * @property {EffectSpec} [spec]
 * @property {number} [delay]
 * @property {number} [born]
 * @property {boolean} [reflectStatus]
 * @property {boolean} [_serverAuth]
 */

/**
 * @typedef {Object} StatusEntry
 * @property {number} id Client status id (see `STATUS_DEFS` in `simulator/statuses.mjs`)
 * @property {number} turns Remaining turns
 * @property {number} [_skipTickRound]
 */

/**
 * @typedef {Object} TraitStateRecord
 * @property {'counter' | 'mark' | 'window' | string} [k]
 * @property {number} [a] Active flag (0/1) or numeric value
 * @property {number} [p] Pending flag
 * @property {number} [l] Remaining turns / charges
 * @property {number} [b] Born round
 * @property {number} [e] Expiry / last-trigger round
 * @property {number} [n] Counter value
 */

/**
 * @typedef {Object} Fighter
 * @property {number} monsterId
 * @property {string} name
 * @property {number} type
 * @property {number} [baseType]
 * @property {boolean} experimental
 * @property {number} level
 * @property {StatBlock} stats
 * @property {number} hp
 * @property {number} maxHp
 * @property {StageBlock} stages
 * @property {MoveSlot[]} moves
 * @property {EffectEntry[]} effects
 * @property {StatusEntry[]} statuses
 * @property {number} shield
 * @property {number} barrier
 * @property {number} [turnsOnField]
 * @property {number} [attackImmuneHits]
 * @property {number} [attackImmuneTurns]
 * @property {number} [attackDamageImmuneHits]
 * @property {number} [attackDamageImmuneTurns]
 * @property {number} [mustCritHits]
 * @property {number} [mustCritTurns]
 * @property {number} [resistImmuneTurns]
 * @property {Object | null} [soul]
 * @property {Array<Object>} [traits]
 * @property {Record<string, any>} traitState Single source of truth for per-fighter soul/trait state (never alias `.ts`)
 * @property {Object} [resistance]
 * @property {Object} [equipment]
 * @property {Object | null} [characteristic]
 */

/**
 * @typedef {Object} BattleState
 * @property {string} rules
 * @property {string} mode
 * @property {number} maxRounds
 * @property {number} round
 * @property {number} rng
 * @property {'A' | 'B' | 'draw' | null} result
 * @property {[Fighter, Fighter]} fighters Active fighters on field (`fighters[s] === teams[s][active[s]]`)
 * @property {[Fighter[], Fighter[]]} [teams]
 * @property {[number, number]} [active]
 * @property {'battle' | 'switch'} [phase]
 * @property {[boolean, boolean]} [pendingSwitch]
 * @property {[Record<string, any>, Record<string, any>]} [sideState]
 * @property {number} [boss] 0 = PVP, >0 = Boss/PVE
 * @property {0 | 1} [challenger]
 * @property {Array<Object>} events
 * @property {Object} [data] Non-enumerable reference to loaded game data
 */

/**
 * @typedef {number | {type: 'switch', slot: number, order?: number} | {type: 'item', item: 'hp' | 'pp'} | null} BattleAction
 */

/**
 * @typedef {Object} DamageMeta
 * @property {DamageChannel} [channel]
 * @property {Fighter | null} [source]
 * @property {boolean} [ignoreShield]
 * @property {boolean} [ignoreBarrier]
 * @property {boolean} [ignoreImmunity]
 * @property {boolean} [benchBypass]
 * @property {boolean} [_pinkAmped]
 * @property {boolean} [_shenhunRecoil]
 * @property {boolean} [_xinghuangFuryBypass]
 * @property {boolean} [_zhoubianApplied]
 */

/**
 * @typedef {Object} DamageResult
 * @property {DamageChannel | 'attribute'} channel
 * @property {number} rawDamage
 * @property {number} preShieldAmount
 * @property {number} dealtDamage
 * @property {number} hpLoss
 * @property {number} shieldAbsorbed
 * @property {number} barrierAbsorbed
 * @property {boolean} resisted
 * @property {boolean} prevented
 * @property {number} blockedAmount
 * @property {number} convertedToHeal
 * @property {boolean} survivedLethal
 * @property {boolean} crit
 * @property {boolean} isHpAdjustment
 * @property {string} reason
 */

/**
 * Canonical context passed to trait/soul hooks (`simulator/traits/`).
 * Prefer `ctx.self`, `ctx.foe`, `ctx.state`, `ctx.data`, `ctx.round`, `ctx.log`.
 * @typedef {Object} TraitHookContext
 * @property {Fighter} self
 * @property {Fighter} foe
 * @property {BattleState} state
 * @property {Object} [data]
 * @property {number} [round]
 * @property {number} [side]
 * @property {Object | null} [move]
 * @property {number} [dealt]
 * @property {number} [turnIndex]
 * @property {boolean} [movedFirst]
 * @property {boolean} [hasFirstPriority]
 * @property {() => number} [random]
 * @property {(text: string, detail?: Object) => void} log
 * @property {(target: Fighter, amount: number, meta?: DamageMeta) => number} [damage]
 * @property {(target: Fighter, amount: number, opts?: Object) => number} [heal]
 * @property {(target: Fighter, amount: number) => number} [addShield]
 * @property {(target: Fighter, amount: number) => number} [addBarrier]
 */

/**
 * Canonical context passed to skill SideEffect handlers (`simulator/effects/`).
 * @typedef {Object} SkillEffectContext
 * @property {Fighter} self
 * @property {Fighter} target
 * @property {BattleState} state
 * @property {Object} [data]
 * @property {number} [round]
 * @property {number} [side]
 * @property {Object | null} [move]
 * @property {number} [dealt]
 * @property {number} [turnIndex]
 * @property {boolean} [movedFirst]
 * @property {boolean} [hasFirstPriority]
 * @property {() => number} random
 * @property {(text: string, detail?: Object) => void} log
 * @property {(target: Fighter, amount: number, meta?: DamageMeta) => number} damage
 * @property {(target: Fighter, amount: number, opts?: Object) => number} heal
 */

export const ENGINE_CONTRACT_VERSION = 'contract-1';
