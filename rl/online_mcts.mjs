/**
 * Root-Seeded Wave-Batched Neural-Guided IS-SM-MCTS (`rl/online_mcts.mjs`).
 *
 * Combines Simultaneous-Move Nash Equilibrium solving with AlphaZero-style deep MCTS:
 *   1. Wave 1 (Uniform 1-Ply Root Seeding): evaluates every `(candA, candB)` root cell
 *      across all `W` FOW worlds so no candidate move is starved and the search is strictly
 *      anchored above the proven 1-ply Nash baseline.
 *   2. Waves 2..M (Deep Tree Rollouts): 100% of MCTS simulations dive directly to Depth 2..6
 *      using Root Nash-EV + tempered-prior PUCT at the root and fast Decoupled PUCT at
 *      internal nodes (with Virtual Loss batching).
 *   3. Finalization: aggregates the deep-refined `Q_root(a, b)` payoff matrix across all `W`
 *      worlds and solves the simultaneous-move Nash equilibrium (`solveMatrix`) with light
 *      SimTrust-gated neural prior anchoring.
 */
import {isTeamBattle} from '../simulator/engine.mjs';
import {solveMatrix, solvePiKLMatrix} from '../simulator/strategy.mjs';
import {
  encodeObservation,
  encodeObservationInto,
  fillLegalActionMask,
  numActionsForTeamSize,
} from './encoder.mjs';
import {normalizeWorldWeights} from '../simulator/kernel/worldline.mjs';

function mulberry32(seed) {
  let a = (seed >>> 0) || 1;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp(x, lo, hi) {
  return x < lo ? lo : x > hi ? hi : x;
}

export function createMctsSearchSession(state, liveView, sideIdx, ctx, helpers, options = {}) {
  const {
    sampleDeterminizedWorlds,
    terminalWinProb,
    selectTopActions,
    stepWorld,
    describeActionBrief,
    hasPendingRootFoeForcedSwitch,
    prepareWorldsForRootFoeSwitch,
    applyRootFoeForcedSwitches,
    acquireObsWaveBuffer,
    releaseObsWaveBuffer,
    slicePackedObsFromWave,
  } = helpers;

  const startedMs = performance.now();
  const numWorlds = Math.max(1, Math.min(32, Number(options.numWorlds ?? 4)));
  const maxSims = Math.max(16, Math.min(16000, Number(options.simulations ?? 160)));
  const waveSize = Math.max(4, Math.min(128, Number(options.waveSize ?? 16)));
  const maxDepth = Math.max(2, Math.min(10, Number(options.maxDepth ?? 5)));
  const topA = Math.max(2, Math.min(13, Number(options.topA ?? 5)));
  const topB = Math.max(2, Math.min(13, Number(options.topB ?? 4)));
  const internalTopA = Math.max(2, Math.min(13, Number(options.internalTopA ?? 3)));
  const internalTopB = Math.max(2, Math.min(13, Number(options.internalTopB ?? 3)));
  const depth2TopA = Math.max(2, Math.min(internalTopA, Number(options.depth2TopA ?? 2)));
  const depth2TopB = Math.max(2, Math.min(internalTopB, Number(options.depth2TopB ?? 2)));
  const dirichletAlpha = Math.max(0.0, Number(options.dirichletAlpha ?? 0.0));
  const dirichletEps = clamp(Number(options.dirichletEps ?? 0.0), 0.0, 0.75);
  const cPuctRoot = Number(options.cPuctRoot ?? 0.65);
  const cPuct = Number(options.cPuct ?? 0.85);
  const fpuReduction = Number(options.fpuReduction ?? 0.04);
  const fpuDynamic = Boolean(options.fpuDynamic);
  const depthDiscount = clamp(Number(options.depthDiscount ?? 1.0), 0.90, 1.0);
  const piklLambda = Math.max(0.0, Number(options.piklLambda ?? 0.0));
  const piklOppLambda = Math.max(0.0, Number(options.piklOppLambda ?? piklLambda));
  const depth1Equilibrium = Boolean(options.depth1Equilibrium);
  const weightedWorldSched = Boolean(options.weightedWorldSched);
  const beliefWeighting = Boolean(options.beliefWeighting);
  const meanRoll = options.meanRoll !== false;
  const rootMeanRoll = options.rootMeanRoll !== undefined ? Boolean(options.rootMeanRoll) : meanRoll;
  const strictLiveFow = options.strictLiveFow !== false;
  const obsMode = options.obsMode || 'live';
  const binaryWave = Boolean(options.binaryWave);
  const packedObs = Boolean(options.packedObs);
  const useWaveBuf = Boolean((binaryWave || packedObs) && acquireObsWaveBuffer);
  const priorWeight = Number(options.priorWeight ?? 0.22);
  const priorTemp = Math.max(0.1, Number(options.priorTemp ?? 1.0));
  const oppPriorTemp = Math.max(0.1, Number(options.oppPriorTemp ?? priorTemp));
  const labelTemp = Number(options.labelTemp ?? 0.0);
  const labelPriorWeight = Math.max(0.0, Number(options.labelPriorWeight ?? 0.0));
  const temp = Math.max(0.01, Number(options.temp ?? 0.06));
  const nashWeight = clamp(Number(options.nashWeight ?? 0.50), 0, 1);
  const riskWeight = clamp(Number(options.riskWeight ?? 0.25), 0, 0.8);
  const simTrust = clamp(Number(options.simTrust ?? 1.0), 0, 1);
  const timeBudgetMs = Number(options.timeBudgetMs ?? 1500);
  const earlyStop = options.earlyStop !== false;
  const oracleValueWeight = clamp(Number(options.oracleValueWeight ?? 0), 0, 1);
  const useOracleLeaf = oracleValueWeight > 0;

  const foeIdx = 1 - sideIdx;
  const K = isTeamBattle(state) ? state.teams[sideIdx].length : 1;
  const numActions = numActionsForTeamSize(K);
  const encCtx = options.encCtx || {
    data: ctx.data,
    monsterVocab: ctx.monsterVocab,
    moveVocab: ctx.moveVocab,
    moveById: ctx.moveById,
    monsterById: ctx.monsterById,
    publicMoveIdsByMonster: ctx.publicMoveIdsByMonster,
    teamSize: K,
    obsMode,
  };
  const oracleEncCtx = useOracleLeaf ? {...encCtx, obsMode: 'oracle'} : null;

  const baseSeed = ((options.seed ?? ((state.round ?? 0) * 977 + 20261212)) >>> 0) || 1;
  const rng = mulberry32(baseSeed ^ 0xA5A5A5A5);
  let waveBuf = useWaveBuf ? acquireObsWaveBuffer(K) : null;
  function releaseWave() {
    if (waveBuf) {
      releaseObsWaveBuffer(K, waveBuf);
      waveBuf = null;
    }
  }
  const waveSims = [];
  const waveSides = [];
  const waveLvs = [];
  const waveIsOracle = [];
  let lastWaveMaskU8 = null;
  let lastWaveObs = null;
  const scratchMaskA = new Uint8Array(numActions);
  const scratchMaskB = new Uint8Array(numActions);

  function clearWaveQueues() {
    waveSims.length = 0;
    waveSides.length = 0;
    waveLvs.length = 0;
    waveIsOracle.length = 0;
  }

  function enqueueObs(sim, side, lv, isOracle = false) {
    const idx = waveSims.length;
    waveSims.push(sim);
    waveSides.push(side);
    waveLvs.push(lv);
    waveIsOracle.push(isOracle ? 1 : 0);
    return idx;
  }

  function flushWaveObs(stageName) {
    const n = waveSims.length;
    if (n === 0) return null;
    stats.nn_batches++;
    stats.nn_states += n;
    const oracleIndices = [];
    if (useWaveBuf && waveBuf) {
      const {views, buf} = waveBuf.prepare(n);
      for (let i = 0; i < n; i++) {
        const isOr = waveIsOracle[i] === 1 && oracleEncCtx != null;
        if (isOr) oracleIndices.push(i);
        encodeObservationInto(waveSims[i], waveSides[i], isOr ? oracleEncCtx : encCtx, views, i, isOr ? null : waveLvs[i]);
      }
      clearWaveQueues();
      lastWaveMaskU8 = views.mask;
      lastWaveObs = null;
      const extra = oracleIndices.length ? {oracleIndices} : {};
      if (binaryWave) {
        return {done: false, stage: stageName, obsBin: buf, obsCount: n, ...extra};
      }
      return {done: false, stage: stageName, obs: slicePackedObsFromWave(views, n, K), obsBin: buf, obsCount: n, ...extra};
    }
    const obsBatch = new Array(n);
    for (let i = 0; i < n; i++) {
      const isOr = waveIsOracle[i] === 1 && oracleEncCtx != null;
      if (isOr) oracleIndices.push(i);
      obsBatch[i] = encodeObservation(waveSims[i], waveSides[i], isOr ? oracleEncCtx : encCtx, isOr ? null : waveLvs[i]);
    }
    clearWaveQueues();
    lastWaveMaskU8 = null;
    lastWaveObs = obsBatch;
    return {done: false, stage: stageName, obs: obsBatch, ...(oracleIndices.length ? {oracleIndices} : {})};
  }

  function readWaveMaskInto(slotIdx, dst) {
    if (slotIdx < 0) return null;
    if (lastWaveMaskU8) {
      const base = slotIdx * numActions;
      for (let a = 0; a < numActions; a++) dst[a] = lastWaveMaskU8[base + a];
      return dst;
    }
    if (lastWaveObs && lastWaveObs[slotIdx]?.mask) {
      return lastWaveObs[slotIdx].mask;
    }
    return null;
  }

  const stats = {
    mode: 'mcts',
    depth: maxDepth,
    worlds: numWorlds,
    simulations: 0,
    deep_simulations: 0,
    waves: 0,
    tree_nodes: 0,
    max_depth_reached: 1,
    sim_steps: 0,
    nn_batches: 0,
    nn_states: 0,
    sim_ms: 0,
    sim_trust: simTrust,
    early_stopped: false,
  };

  const rootMaskSelf = new Uint8Array(numActions);
  fillLegalActionMask(state, sideIdx, K, rootMaskSelf, 0);
  const legalSelf = [];
  for (let a = 0; a < rootMaskSelf.length; a++) if (rootMaskSelf[a]) legalSelf.push(a);

  let stage = 'init';
  let rootProbsSelf = options.rootProbsSelf ? Array.from(options.rootProbsSelf) : null;
  let rootVal = options.rootVal != null ? Number(options.rootVal) : null;
  let rootOppProbsAvg = new Array(numActions).fill(0);
  let singleSideSwitch = false;
  let rootFoeForcedSwitch = false;
  let rootFoeForcedPets = [];
  let rootOppProbsByWorld = [];
  let rootOppMasksByWorld = [];
  let worlds = null;
  let roots = [];
  let rootCandA = [];
  let rootCandB = [];
  let seedRecords = [];
  let pendingLeaves = [];
  let pendingFoeInits = [];
  let nextWorldCursor = 0;
  let worldAllocCounts = [];
  let worldAllocTotal = 0;
  let cachedRootWeights = null;

  const PENDING_SENTINEL = Symbol('pending');

  function makeFallbackResult(probsArr, wp, skippedReason) {
    releaseWave();
    const legal = legalSelf.length ? legalSelf : [0];
    const order = [...legal].sort((a, b) => (probsArr[b] ?? 0) - (probsArr[a] ?? 0));
    return {
      applied: false,
      skipped_reason: skippedReason,
      action: order[0],
      probs: probsArr,
      win_prob: wp,
      raw_top1: order[0],
      changed_top1: false,
      cand_a: order,
      cand_b: [],
      q_values: {},
      principal_variation: [],
      stats: {
        ...stats,
        elapsed_ms: Number((performance.now() - startedMs).toFixed(2)),
      },
    };
  }

  function softenProbs(rawProbs, cands, tempOverride = priorTemp) {
    if (!rawProbs || tempOverride === 1.0) return null;
    const invT = 1 / tempOverride;
    const out = new Array(rawProbs.length).fill(0);
    let sum = 0;
    const list = cands || rawProbs.map((_, i) => i);
    for (const a of list) {
      if (a < 0) continue;
      const p = Math.max(0, Number(rawProbs[a] ?? 0));
      const v = p > 0 ? Math.pow(p, invT) : 0;
      out[a] = v;
      sum += v;
    }
    if (sum <= 0) return null;
    for (const a of list) {
      if (a >= 0) out[a] /= sum;
    }
    return out;
  }

  function sampleGamma(alpha) {
    if (alpha < 1) {
      const u = Math.max(1e-12, rng());
      return sampleGamma(alpha + 1) * Math.pow(u, 1 / alpha);
    }
    const d = alpha - 1 / 3;
    const c = 1 / Math.sqrt(9 * d);
    for (let it = 0; it < 32; it++) {
      const u1 = Math.max(1e-12, rng());
      const u2 = rng();
      const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
      const v = 1 + c * z;
      if (v <= 0) continue;
      const v3 = v * v * v;
      const u = rng();
      if (u < 1 - 0.0331 * z * z * z * z) return d * v3;
      if (Math.log(Math.max(1e-12, u)) < 0.5 * z * z + d * (1 - v3 + Math.log(v3))) return d * v3;
    }
    return d;
  }

  function normalizePriors(cands, rawProbs, isRoot, tempOverride = priorTemp) {
    const n = cands.length;
    if (n <= 1) return [1.0];
    const src = (tempOverride !== 1.0 && rawProbs) ? (softenProbs(rawProbs, cands, tempOverride) || rawProbs) : rawProbs;
    const floor = isRoot ? 0.04 / n : 0.01 / n;
    const out = new Array(n);
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const a = cands[i];
      const p = a >= 0 ? Math.max(0, Number(src?.[a] ?? 0)) : 1.0;
      const v = (isRoot && tempOverride === 1.0 ? Math.sqrt(p + 1e-4) : p) + floor;
      out[i] = v;
      sum += v;
    }
    if (sum <= 0) {
      for (let i = 0; i < n; i++) out[i] = 1 / n;
    } else {
      for (let i = 0; i < n; i++) out[i] /= sum;
    }
    if (isRoot && dirichletAlpha > 0 && dirichletEps > 0) {
      const noise = new Array(n);
      let nSum = 0;
      for (let i = 0; i < n; i++) {
        noise[i] = sampleGamma(dirichletAlpha);
        nSum += noise[i];
      }
      if (nSum > 0) {
        for (let i = 0; i < n; i++) {
          out[i] = (1 - dirichletEps) * out[i] + dirichletEps * (noise[i] / nSum);
        }
      }
    }
    return out;
  }

  function initNodeFoe(node, pOpp, cachedMaskB = null) {
    const sim = node.sim;
    const isRoot = node.isRoot;
    const depth = node.depth;
    const maxKB = isRoot ? topB : (depth >= 2 ? depth2TopB : internalTopB);
    let candB;
    if (sim.phase === 'switch') {
      const sSw = Boolean(sim.pendingSwitch?.[sideIdx]);
      const fSw = Boolean(sim.pendingSwitch?.[foeIdx]);
      if (sSw && !fSw) {
        candB = [-1];
      } else {
        const mB = cachedMaskB || (fillLegalActionMask(sim, foeIdx, K, scratchMaskB, 0), scratchMaskB);
        candB = selectTopActions(pOpp, mB, maxKB);
      }
    } else {
      const mB = cachedMaskB || (fillLegalActionMask(sim, foeIdx, K, scratchMaskB, 0), scratchMaskB);
      candB = selectTopActions(pOpp, mB, maxKB, {
        ensureDiversity: isRoot,
        sim,
        sideIdx: foeIdx,
        moveById: ctx.moveById,
      });
    }
    if (!candB.length) candB = [-1];
    const nA = node.candA.length;
    const nB = candB.length;
    node.candB = candB;
    node.priorB = normalizePriors(candB, pOpp, isRoot, oppPriorTemp);
    node.visitsB = new Float64Array(nB);
    node.valueSumB = new Float64Array(nB);
    node.inFlightB = new Float64Array(nB);
    if ((isRoot || (depth1Equilibrium && depth === 1)) && nA > 1 && nB > 1) {
      node.jointVisits = Array.from({length: nA}, () => new Float64Array(nB));
      node.jointValueSum = Array.from({length: nA}, () => new Float64Array(nB));
      node.sigmaA = node.priorA.slice();
      node.sigmaB = node.priorB.slice();
    }
    node.children = Array.from({length: nA}, () => new Array(nB).fill(null));
    node.foeReady = true;
    node.foePending = false;
  }

  function createNode(
    sim,
    mem,
    pSelf,
    pOpp,
    valueWp,
    depth,
    isRoot,
    forcedCandA = null,
    forcedCandB = null,
    cachedMaskA = null,
    cachedMaskB = null,
    lazyFoe = false,
  ) {
    stats.tree_nodes++;
    const term = terminalWinProb(sim.result, sideIdx);
    if (term != null) {
      return {sim, mem, depth, terminal: term, totalVisits: 0, foeReady: true, foePending: false};
    }
    // Depth >= maxDepth internal leaves are never expanded or entered by selectPair/extractPv;
    // only terminal/depth/valuePrior/totalVisits are ever read.
    if (!isRoot && depth >= maxDepth) {
      return {
        sim,
        mem,
        depth,
        isRoot: false,
        terminal: null,
        valuePrior: clamp(valueWp, 0.01, 0.99),
        totalVisits: 0,
        foeReady: true,
        foePending: false,
      };
    }

    // Progressive internal narrowing: full (topA x topB) at root, (internalTopA x internalTopB) at depth 1,
    // and (depth2TopA x depth2TopB) at depth >= 2.
    const maxKA = isRoot ? topA : (depth >= 2 ? depth2TopA : internalTopA);
    const maxKB = isRoot ? topB : (depth >= 2 ? depth2TopB : internalTopB);

    let candA = forcedCandA;
    let candB = forcedCandB;
    const deferFoe = Boolean(lazyFoe && !isRoot && !candB);
    if (!candA || (!deferFoe && !candB)) {
      if (sim.phase === 'switch') {
        const sSw = Boolean(sim.pendingSwitch?.[sideIdx]);
        const fSw = Boolean(sim.pendingSwitch?.[foeIdx]);
        if (sSw && !fSw) {
          if (!candA) {
            const mA = cachedMaskA || (fillLegalActionMask(sim, sideIdx, K, scratchMaskA, 0), scratchMaskA);
            candA = selectTopActions(pSelf, mA, maxKA);
          }
          candB = candB || [-1];
        } else if (!sSw && fSw) {
          candA = candA || [-1];
          if (!deferFoe && !candB) {
            const mB = cachedMaskB || (fillLegalActionMask(sim, foeIdx, K, scratchMaskB, 0), scratchMaskB);
            candB = selectTopActions(pOpp, mB, maxKB);
          }
        } else {
          if (!candA) {
            const mA = cachedMaskA || (fillLegalActionMask(sim, sideIdx, K, scratchMaskA, 0), scratchMaskA);
            candA = selectTopActions(pSelf, mA, maxKA);
          }
          if (!deferFoe && !candB) {
            const mB = cachedMaskB || (fillLegalActionMask(sim, foeIdx, K, scratchMaskB, 0), scratchMaskB);
            candB = selectTopActions(pOpp, mB, maxKB);
          }
        }
      } else {
        if (!candA) {
          const mA = cachedMaskA || (fillLegalActionMask(sim, sideIdx, K, scratchMaskA, 0), scratchMaskA);
          candA = selectTopActions(pSelf, mA, maxKA, {
            ensureDiversity: isRoot,
            sim,
            sideIdx,
            moveById: ctx.moveById,
          });
        }
        if (!deferFoe && !candB) {
          const mB = cachedMaskB || (fillLegalActionMask(sim, foeIdx, K, scratchMaskB, 0), scratchMaskB);
          candB = selectTopActions(pOpp, mB, maxKB, {
            ensureDiversity: isRoot,
            sim,
            sideIdx: foeIdx,
            moveById: ctx.moveById,
          });
        }
      }
    }
    if (!candA.length) candA = [-1];

    const nA = candA.length;
    if (deferFoe && !candB) {
      return {
        sim,
        mem,
        depth,
        isRoot: false,
        terminal: null,
        foeReady: false,
        foePending: false,
        candA,
        candB: null,
        priorA: normalizePriors(candA, pSelf, false),
        priorB: null,
        valuePrior: clamp(valueWp, 0.01, 0.99),
        visitsA: new Float64Array(nA),
        valueSumA: new Float64Array(nA),
        inFlightA: new Float64Array(nA),
        visitsB: null,
        valueSumB: null,
        inFlightB: null,
        jointVisits: null,
        jointValueSum: null,
        sigmaA: null,
        sigmaB: null,
        _qMat: null,
        _lastNashVisits: -1,
        children: null,
        totalVisits: 0,
        inFlightTot: 0,
      };
    }

    if (!candB.length) candB = [-1];
    const nB = candB.length;
    const priorA = normalizePriors(candA, pSelf, isRoot, priorTemp);
    const priorB = normalizePriors(candB, pOpp, isRoot, oppPriorTemp);
    const useJoint = Boolean(isRoot || (depth1Equilibrium && depth === 1 && nA > 1 && nB > 1));
    return {
      sim,
      mem,
      depth,
      isRoot,
      terminal: null,
      foeReady: true,
      foePending: false,
      candA,
      candB,
      priorA,
      priorB,
      valuePrior: clamp(valueWp, 0.01, 0.99),
      visitsA: new Float64Array(nA),
      valueSumA: new Float64Array(nA),
      inFlightA: new Float64Array(nA),
      visitsB: new Float64Array(nB),
      valueSumB: new Float64Array(nB),
      inFlightB: new Float64Array(nB),
      jointVisits: useJoint ? Array.from({length: nA}, () => new Float64Array(nB)) : null,
      jointValueSum: useJoint ? Array.from({length: nA}, () => new Float64Array(nB)) : null,
      sigmaA: useJoint ? priorA.slice() : null,
      sigmaB: useJoint ? priorB.slice() : null,
      _qMat: null,
      _lastNashVisits: -1,
      children: Array.from({length: nA}, () => new Array(nB).fill(null)),
      totalVisits: 0,
      inFlightTot: 0,
    };
  }

  function refreshNodeEquilibrium(node, solveIters = 120) {
    if (!node || !node.jointVisits || node.terminal != null) return;
    if (node.totalVisits === node._lastNashVisits) return;
    const nA = node.candA.length;
    const nB = node.candB.length;
    if (nA <= 1 || nB <= 1) return;
    let qMat = node._qMat;
    if (!qMat) {
      qMat = Array.from({length: nA}, () => new Float64Array(nB));
      node._qMat = qMat;
    }
    for (let i = 0; i < nA; i++) {
      const jvRow = node.jointVisits[i];
      const jsRow = node.jointValueSum[i];
      const qRow = qMat[i];
      for (let j = 0; j < nB; j++) {
        qRow[j] = jvRow[j] > 0 ? jsRow[j] / jvRow[j] : node.valuePrior;
      }
    }
    if (piklLambda > 0) {
      const sol = solvePiKLMatrix(qMat, node.priorA, node.priorB, piklLambda, piklOppLambda, solveIters);
      for (let i = 0; i < nA; i++) node.sigmaA[i] = sol.a[i];
      for (let j = 0; j < nB; j++) node.sigmaB[j] = sol.b[j];
    } else {
      const sol = solveMatrix(qMat, solveIters);
      for (let i = 0; i < nA; i++) {
        node.sigmaA[i] = 0.65 * sol.a[i] + 0.35 * node.priorA[i];
      }
      for (let j = 0; j < nB; j++) {
        node.sigmaB[j] = 0.65 * sol.b[j] + 0.35 * node.priorB[j];
      }
    }
    node._lastNashVisits = node.totalVisits;
  }

  function refreshRootNash(root) {
    refreshNodeEquilibrium(root, piklLambda > 0 ? 90 : 160);
  }

  function selectPair(node) {
    const nA = node.candA.length;
    const nB = node.candB.length;
    const sqrtN = Math.sqrt(1 + node.totalVisits + node.inFlightTot);

    const useJointSelect = Boolean(
      node.jointVisits && (
        node.isRoot || (depth1Equilibrium && node.totalVisits >= Math.max(4, nA + nB))
      ),
    );
    if (useJointSelect) {
      if (!node.isRoot && node.totalVisits - node._lastNashVisits >= 4) {
        refreshNodeEquilibrium(node, 60);
      }
      const cEff = node.isRoot ? cPuctRoot : cPuct;
      let bestI = 0;
      if (nA > 1) {
        let bestScA = -Infinity;
        for (let i = 0; i < nA; i++) {
          let ev = 0;
          for (let j = 0; j < nB; j++) {
            const jv = node.jointVisits[i][j];
            const qij = jv > 0 ? node.jointValueSum[i][j] / jv : node.valuePrior;
            ev += qij * node.sigmaB[j];
          }
          const denom = node.visitsA[i] + node.inFlightA[i];
          const vlossPen = node.inFlightA[i] > 0 ? (0.04 * node.inFlightA[i]) / Math.max(1, denom) : 0;
          const u = cEff * node.priorA[i] * (sqrtN / (1 + denom));
          const sc = ev - vlossPen + u + rng() * 1e-4;
          if (sc > bestScA) {
            bestScA = sc;
            bestI = i;
          }
        }
      }
      let bestJ = 0;
      if (nB > 1) {
        let bestScB = -Infinity;
        for (let j = 0; j < nB; j++) {
          let evB = 0;
          for (let i = 0; i < nA; i++) {
            const jv = node.jointVisits[i][j];
            const qij = jv > 0 ? node.jointValueSum[i][j] / jv : node.valuePrior;
            evB += (1 - qij) * node.sigmaA[i];
          }
          const denom = node.visitsB[j] + node.inFlightB[j];
          const vlossPen = node.inFlightB[j] > 0 ? (0.04 * node.inFlightB[j]) / Math.max(1, denom) : 0;
          const u = cEff * node.priorB[j] * (sqrtN / (1 + denom));
          const sc = evB - vlossPen + u + rng() * 1e-4;
          if (sc > bestScB) {
            bestScB = sc;
            bestJ = j;
          }
        }
      }
      return {i: bestI, j: bestJ};
    }

    let fpuRedA = fpuReduction;
    let fpuRedB = fpuReduction;
    if (fpuDynamic) {
      let visMassA = 0;
      for (let i = 0; i < nA; i++) if (node.visitsA[i] > 0) visMassA += node.priorA[i];
      let visMassB = 0;
      for (let j = 0; j < nB; j++) if (node.visitsB[j] > 0) visMassB += node.priorB[j];
      fpuRedA = fpuReduction * Math.sqrt(Math.max(0, visMassA));
      fpuRedB = fpuReduction * Math.sqrt(Math.max(0, visMassB));
    }
    const fpuA = clamp(node.valuePrior - fpuRedA, 0.02, 0.98);
    const fpuB = clamp((1 - node.valuePrior) - fpuRedB, 0.02, 0.98);

    let bestI = 0;
    if (nA > 1) {
      let bestScoreA = -Infinity;
      for (let i = 0; i < nA; i++) {
        const vA = node.visitsA[i];
        const infA = node.inFlightA[i];
        const denom = vA + infA;
        const qA = denom > 0
          ? (node.valueSumA[i] + infA * Math.max(0.0, fpuA - 0.20)) / denom
          : fpuA;
        const uA = cPuct * node.priorA[i] * (sqrtN / (1 + denom));
        const sc = qA + uA + rng() * 1e-4;
        if (sc > bestScoreA) {
          bestScoreA = sc;
          bestI = i;
        }
      }
    }

    let bestJ = 0;
    if (nB > 1) {
      let bestScoreB = -Infinity;
      for (let j = 0; j < nB; j++) {
        const vB = node.visitsB[j];
        const infB = node.inFlightB[j];
        const denom = vB + infB;
        const valSumB = vB - node.valueSumB[j];
        const qB = denom > 0
          ? (valSumB + infB * Math.max(0.0, fpuB - 0.20)) / denom
          : fpuB;
        const uB = cPuct * node.priorB[j] * (sqrtN / (1 + denom));
        const sc = qB + uB + rng() * 1e-4;
        if (sc > bestScoreB) {
          bestScoreB = sc;
          bestJ = j;
        }
      }
    }

    return {i: bestI, j: bestJ};
  }

  function backupPath(path, valueWp, isDeep = true) {
    let vCur = valueWp;
    for (let k = path.length - 1; k >= 0; k--) {
      if (depthDiscount < 0.999999 && k < path.length - 1) {
        vCur = 0.5 + depthDiscount * (vCur - 0.5);
      }
      const {node, i, j} = path[k];
      node.inFlightTot = Math.max(0, node.inFlightTot - 1);
      node.inFlightA[i] = Math.max(0, node.inFlightA[i] - 1);
      node.inFlightB[j] = Math.max(0, node.inFlightB[j] - 1);
      node.totalVisits += 1;
      node.visitsA[i] += 1;
      node.valueSumA[i] += vCur;
      node.visitsB[j] += 1;
      node.valueSumB[j] += vCur;
      if (node.jointVisits) {
        node.jointVisits[i][j] += 1;
        node.jointValueSum[i][j] += vCur;
      }
    }
    stats.simulations++;
    if (isDeep) stats.deep_simulations++;
  }

  function releaseVirtualLoss(path) {
    for (let k = path.length - 1; k >= 0; k--) {
      const {node, i, j} = path[k];
      node.inFlightTot = Math.max(0, node.inFlightTot - 1);
      node.inFlightA[i] = Math.max(0, node.inFlightA[i] - 1);
      node.inFlightB[j] = Math.max(0, node.inFlightB[j] - 1);
    }
  }

  function getRootWorldWeights() {
    const entries = roots.map((r, idx) => (r ? {weight: worlds?.[idx]?.weight ?? 1} : {weight: 0}));
    return normalizeWorldWeights(entries);
  }

  function computeAggregatedRootMatrix() {
    const nA = rootCandA.length;
    const nB = rootCandB.length;
    const baseWp = clamp(((rootVal ?? 0) + 1) * 0.5, 0, 1);
    const qMat = Array.from({length: nA}, () => new Array(nB).fill(baseWp));
    const nMat = Array.from({length: nA}, () => new Array(nB).fill(0));
    const rootWeights = getRootWorldWeights();
    for (let i = 0; i < nA; i++) {
      for (let j = 0; j < nB; j++) {
        let sumV = 0;
        let sumW = 0;
        for (let rIdx = 0; rIdx < roots.length; rIdx++) {
          const r = roots[rIdx];
          if (!r || !r.jointVisits) continue;
          const cnt = r.jointVisits[i][j];
          if (cnt > 0) {
            const wg = rootWeights[rIdx] ?? 0;
            sumV += (r.jointValueSum[i][j] / cnt) * wg;
            sumW += wg;
            nMat[i][j] += cnt;
          }
        }
        qMat[i][j] = sumW > 0 ? sumV / sumW : baseWp;
      }
    }
    return {qMat, nMat};
  }

  function evaluateSingleWorldRoot(root, pOppWorld, baseWp, solveIters) {
    const nA = rootCandA.length;
    if (!root || !root.jointVisits || root.terminal != null) {
      const fill = root?.terminal != null ? root.terminal : baseWp;
      return {
        qByIdx: new Array(nA).fill(fill),
        nashVal: fill,
        oppWeights: [1.0],
        qMat: Array.from({length: nA}, () => [fill]),
        visitsByIdx: new Array(nA).fill(0),
      };
    }
    const candB = root.candB || [-1];
    const nB = candB.length;
    const qMat = Array.from({length: nA}, (_, i) =>
      Array.from({length: nB}, (__, j) =>
        root.jointVisits[i][j] > 0 ? root.jointValueSum[i][j] / root.jointVisits[i][j] : baseWp,
      ),
    );
    const visitsByIdx = Array.from({length: nA}, (_, i) => {
      let s = 0;
      for (let j = 0; j < nB; j++) s += root.jointVisits[i][j];
      return s;
    });
    if (nB === 1) {
      const qByIdx = qMat.map(row => row[0]);
      return {qByIdx, nashVal: Math.max(...qByIdx), oppWeights: [1.0], qMat, visitsByIdx};
    }
    const pOppSub = candB.map(b => Math.max(1e-4, pOppWorld?.[b] ?? 0));
    const pOppSum = pOppSub.reduce((x, y) => x + y, 0) || 1;
    const pOppNorm = pOppSub.map(x => x / pOppSum);
    let sol;
    let oppWeights;
    if (piklLambda > 0) {
      const pSelfNorm = normalizePriors(rootCandA, rootProbsSelf, true, priorTemp);
      const pOppPikl = normalizePriors(candB, pOppWorld, true, oppPriorTemp);
      sol = solvePiKLMatrix(qMat, pSelfNorm, pOppPikl, piklLambda, piklOppLambda, Math.min(200, solveIters));
      oppWeights = sol.b;
    } else {
      sol = solveMatrix(qMat, solveIters);
      oppWeights = candB.map((_, j) => nashWeight * sol.b[j] + (1 - nashWeight) * pOppNorm[j]);
    }
    const qByIdx = new Array(nA).fill(baseWp);
    for (let i = 0; i < nA; i++) {
      let ev = 0;
      let worstPlausible = Infinity;
      for (let j = 0; j < nB; j++) {
        const v = qMat[i][j];
        ev += v * oppWeights[j];
        if (oppWeights[j] >= 0.12 || pOppNorm[j] >= 0.12) {
          if (v < worstPlausible) worstPlausible = v;
        }
      }
      if (!Number.isFinite(worstPlausible)) worstPlausible = Math.min(...qMat[i]);
      qByIdx[i] = (1 - riskWeight) * ev + riskWeight * worstPlausible;
    }
    return {qByIdx, nashVal: sol.value, oppWeights, qMat, visitsByIdx};
  }

  function shouldEarlyStop() {
    if (!earlyStop || stats.deep_simulations < Math.max(48, Math.floor(maxSims * 0.35))) return false;
    const nA = rootCandA.length;
    if (nA <= 1) return true;
    const evs = new Array(nA).fill(0);
    if (rootFoeForcedSwitch) {
      const baseWp = clamp(((rootVal ?? 0) + 1) * 0.5, 0, 1);
      if (!roots.some(Boolean)) return false;
      const rootWeights = getRootWorldWeights();
      for (let w = 0; w < roots.length; w++) {
        if (!roots[w]) continue;
        const wr = evaluateSingleWorldRoot(roots[w], rootOppProbsByWorld[w], baseWp, 200);
        const wg = rootWeights[w] ?? 0;
        for (let i = 0; i < nA; i++) evs[i] += wr.qByIdx[i] * wg;
      }
    } else {
      const {qMat} = computeAggregatedRootMatrix();
      const nB = rootCandB.length;
      if (singleSideSwitch || nB === 1) {
        for (let i = 0; i < nA; i++) evs[i] = qMat[i][0];
      } else {
        const sol = solveMatrix(qMat, 250);
        for (let i = 0; i < nA; i++) {
          let ev = 0;
          for (let j = 0; j < nB; j++) ev += qMat[i][j] * sol.b[j];
          evs[i] = ev;
        }
      }
    }
    const sorted = [...evs].sort((a, b) => b - a);
    return sorted.length >= 2 && (sorted[0] - sorted[1]) >= 0.14;
  }

  function extractPv(rootNode, chosenAction, oppWeights) {
    const pv = [];
    if (!rootNode || rootNode.terminal != null) return pv;
    let node = rootNode;
    for (let step = 0; step < Math.min(5, maxDepth); step++) {
      if (!node || node.terminal != null || !node.candA?.length || !node.foeReady || !node.candB?.length) break;
      let bi = 0;
      if (step === 0) {
        const idx = node.candA.indexOf(chosenAction);
        bi = idx >= 0 ? idx : 0;
      } else {
        for (let i = 1; i < node.candA.length; i++) {
          if (node.visitsA[i] > node.visitsA[bi]) bi = i;
        }
      }
      let bj = 0;
      if (step === 0 && oppWeights && oppWeights.length === node.candB.length) {
        for (let j = 1; j < oppWeights.length; j++) if (oppWeights[j] > oppWeights[bj]) bj = j;
      } else {
        for (let j = 1; j < node.candB.length; j++) {
          if (node.visitsB[j] > node.visitsB[bj]) bj = j;
        }
      }
      const a = node.candA[bi];
      const b = node.candB[bj];
      const aStr = describeActionBrief(node.sim, sideIdx, a, ctx.moveById);
      const bStr = describeActionBrief(node.sim, foeIdx, b, ctx.moveById);
      if (step === 0) {
        const foePrefix = rootFoeForcedSwitch && rootFoeForcedPets[0]
          ? `敌死切:${rootFoeForcedPets[0]} → `
          : '';
        pv.push(b < 0 ? `${foePrefix}我:${aStr}` : `${foePrefix}我:${aStr} vs 敌:${bStr}`);
      } else {
        const prefix = step === 1 ? '次' : `R+${step}`;
        pv.push(b < 0 ? `${prefix}:${aStr}` : (a < 0 ? `${prefix}:敌${bStr}` : `${prefix}:${aStr}/${bStr}`));
      }
      const nxt = node.children?.[bi]?.[bj];
      if (!nxt || nxt === PENDING_SENTINEL) break;
      if (nxt.terminal != null) {
        pv.push(nxt.terminal > 0.5 ? '斩杀胜' : (nxt.terminal < 0.5 ? '落败' : '平局'));
        break;
      }
      if (step > 0 && nxt.totalVisits <= 0) break;
      node = nxt;
    }
    return pv;
  }

  function finalizeMcts() {
    const nA = rootCandA.length;
    const baseWp = clamp(((rootVal ?? 0) + 1) * 0.5, 0, 1);

    const qByAction = {};
    const visitsMap = {};
    let oppWeights = [1.0];
    let nashVal = baseWp;
    let qMatForReport = [];
    let reportCandB = rootCandB;

    if (rootFoeForcedSwitch) {
      const worldResults = [];
      const sumQ = new Array(nA).fill(0);
      const sumV = new Array(nA).fill(0);
      let sumNash = 0;
      const rootWeights = getRootWorldWeights();
      for (let w = 0; w < roots.length; w++) {
        const wr = evaluateSingleWorldRoot(roots[w], rootOppProbsByWorld[w], baseWp, 600);
        worldResults.push(wr);
        const wg = rootWeights[w] ?? 0;
        sumNash += wr.nashVal * wg;
        for (let i = 0; i < nA; i++) {
          sumQ[i] += wr.qByIdx[i] * wg;
          // Visit counts stay raw totals across worlds (mirrors non-forced path & equal-weight legacy).
          sumV[i] += wr.visitsByIdx[i];
        }
      }
      for (let i = 0; i < nA; i++) {
        qByAction[rootCandA[i]] = sumQ[i];
        visitsMap[String(rootCandA[i])] = Math.round(sumV[i]);
      }
      nashVal = sumNash;
      oppWeights = worldResults[0]?.oppWeights || [1.0];
      qMatForReport = worldResults[0]?.qMat || [];
      reportCandB = roots[0]?.candB || rootCandB;
    } else {
      const nB = rootCandB.length;
      const {qMat, nMat} = computeAggregatedRootMatrix();
      qMatForReport = qMat;
      if (singleSideSwitch || nB === 1) {
        oppWeights = [1.0];
        for (let i = 0; i < nA; i++) qByAction[rootCandA[i]] = qMat[i][0];
        nashVal = Math.max(...rootCandA.map(a => qByAction[a]));
      } else {
        const pOppSub = rootCandB.map(b => Math.max(1e-4, rootOppProbsAvg[b] ?? 0));
        const pOppSum = pOppSub.reduce((x, y) => x + y, 0) || 1;
        const pOppNorm = pOppSub.map(x => x / pOppSum);
        if (piklLambda > 0) {
          const pSelfNorm = normalizePriors(rootCandA, rootProbsSelf, true, priorTemp);
          const pOppPikl = normalizePriors(rootCandB, rootOppProbsAvg, true, oppPriorTemp);
          const sol = solvePiKLMatrix(qMat, pSelfNorm, pOppPikl, piklLambda, piklOppLambda, 200);
          nashVal = sol.value;
          oppWeights = sol.b;
        } else {
          const sol = solveMatrix(qMat, 800);
          nashVal = sol.value;
          oppWeights = rootCandB.map((_, j) => nashWeight * sol.b[j] + (1 - nashWeight) * pOppNorm[j]);
        }
        for (let i = 0; i < nA; i++) {
          let ev = 0;
          let worstPlausible = Infinity;
          for (let j = 0; j < nB; j++) {
            const v = qMat[i][j];
            ev += v * oppWeights[j];
            if (oppWeights[j] >= 0.12 || pOppNorm[j] >= 0.12) {
              if (v < worstPlausible) worstPlausible = v;
            }
          }
          if (!Number.isFinite(worstPlausible)) worstPlausible = Math.min(...qMat[i]);
          qByAction[rootCandA[i]] = (1 - riskWeight) * ev + riskWeight * worstPlausible;
        }
      }
      for (let i = 0; i < nA; i++) {
        let s = 0;
        for (let j = 0; j < nB; j++) s += nMat[i][j];
        visitsMap[String(rootCandA[i])] = Math.round(s);
      }
    }

    const effTemp = temp / Math.max(0.15, simTrust);
    const effPriorW = priorWeight + (1 - simTrust) * 1.2;
    // When both active fighters are fully implemented in simulator (simTrust >= 0.9),
    // floor neural prior at 0.02 so spiky 99.5% vs 0.01% priors cap at ~5.2pp penalty
    // instead of ~12.1pp, letting strong MCTS Q advantages flip NN.
    // Under OOV (simTrust < 0.9), keep strict 1e-4 floor so NN guards against unimplemented pets.
    const priorFloor = simTrust >= 0.9 ? 0.02 : 1e-4;
    const rootPriorSrc = (priorTemp !== 1.0) ? (softenProbs(rootProbsSelf, legalSelf) || rootProbsSelf) : rootProbsSelf;
    const rawLogScores = rootCandA.map(a => {
      const q = qByAction[a] ?? baseWp;
      const p = Math.max(priorFloor, rootPriorSrc[a] ?? priorFloor);
      return (q / effTemp) + effPriorW * Math.log(p);
    });
    const maxS = Math.max(...rawLogScores);
    const exps = rawLogScores.map(s => Math.exp(s - maxS));
    const sumE = exps.reduce((x, y) => x + y, 0) || 1;
    const candProbs = exps.map(x => x / sumE);

    const fullProbs = new Array(numActions).fill(0);
    for (let i = 0; i < nA; i++) fullProbs[rootCandA[i]] = candProbs[i];

    // Decoupled KL-regularized policy improvement training label:
    //   pi_label(a) \propto p_prior(a)^w * exp(Q(a) / tau)
    // When labelPriorWeight == 0, reduces to pure-Q softmax(Q / tau).
    // When labelPriorWeight > 0 (e.g. tau=0.05, w=0.12), large Q gaps override the prior
    // while noisy near-tie FOW positions stay anchored to the prior instead of flipping randomly.
    let labelProbs = null;
    if (labelTemp > 0) {
      const effLabelT = Math.max(0.005, labelTemp);
      const lScores = rootCandA.map(a => {
        const q = qByAction[a] ?? baseWp;
        if (labelPriorWeight > 0) {
          const p = Math.max(priorFloor, rootPriorSrc[a] ?? priorFloor);
          return (q / effLabelT) + labelPriorWeight * Math.log(p);
        }
        return q / effLabelT;
      });
      const maxL = Math.max(...lScores);
      const lExps = lScores.map(s => Math.exp(s - maxL));
      const sumL = lExps.reduce((x, y) => x + y, 0) || 1;
      labelProbs = new Array(numActions).fill(0);
      for (let i = 0; i < nA; i++) labelProbs[rootCandA[i]] = lExps[i] / sumL;
    }

    let bestIdx = 0;
    for (let i = 1; i < nA; i++) if (candProbs[i] > candProbs[bestIdx]) bestIdx = i;
    const chosenAction = rootCandA[bestIdx];
    const rawTop1 = legalSelf.reduce((best, a) => ((rootProbsSelf[a] ?? 0) > (rootProbsSelf[best] ?? 0) ? a : best), legalSelf[0]);

    const bestQ = qByAction[chosenAction] ?? nashVal;
    const blendedWp = clamp((1 - 0.70 * simTrust) * baseWp + (0.70 * simTrust) * bestQ, 0, 1);
    const pv = extractPv(roots[0], chosenAction, oppWeights);

    stage = 'done';
    releaseWave();
    return {
      applied: true,
      action: chosenAction,
      probs: fullProbs,
      ...(labelProbs ? {label_probs: labelProbs} : {}),
      win_prob: blendedWp,
      raw_win_prob: baseWp,
      search_win_prob: bestQ,
      nash_win_prob: nashVal,
      raw_top1: rawTop1,
      changed_top1: chosenAction !== rawTop1,
      cand_a: rootCandA,
      cand_b: reportCandB,
      q_values: Object.fromEntries(rootCandA.map(a => [String(a), Number((qByAction[a] ?? baseWp).toFixed(4))])),
      q_matrix: qMatForReport.map(row => row.map(v => Number(v.toFixed(4)))),
      opp_weights: oppWeights.map(v => Number(v.toFixed(4))),
      root_visits: visitsMap,
      principal_variation: pv,
      ...(rootFoeForcedSwitch ? {foe_forced_switches: rootFoeForcedPets} : {}),
      stats: {
        ...stats,
        ...(rootFoeForcedSwitch ? {root_foe_forced_switch: true} : {}),
        elapsed_ms: Number((performance.now() - startedMs).toFixed(2)),
      },
    };
  }

  function buildRootSeedWave() {
    const tSim0 = performance.now();
    seedRecords = [];
    clearWaveQueues();

    for (let wIdx = 0; wIdx < roots.length; wIdx++) {
      const root = roots[wIdx];
      if (!root || root.terminal != null) continue;
      const candBW = root.candB || rootCandB;
      const pOppW = rootOppProbsByWorld[wIdx] || rootOppProbsAvg;
      const oppMaskW = rootOppMasksByWorld[wIdx] || (fillLegalActionMask(root.sim, foeIdx, K, scratchMaskB, 0), scratchMaskB);
      for (let i = 0; i < rootCandA.length; i++) {
        const a = rootCandA[i];
        for (let j = 0; j < candBW.length; j++) {
          let effB = candBW[j];
          if (effB >= 0 && !oppMaskW[effB]) {
            let bestAlt = -1;
            let bestP = -1;
            for (let k = 0; k < oppMaskW.length; k++) {
              if (oppMaskW[k] && (pOppW[k] ?? 0) > bestP) {
                bestP = pOppW[k] ?? 0;
                bestAlt = k;
              }
            }
            effB = bestAlt;
          }
          const stepSeed = (baseSeed + wIdx * 10007 + a * 131 + (effB + 2) * 17) >>> 0;
          try {
            stats.sim_steps++;
            const {sim: nextSim, mem: nextMem} = stepWorld(
              root.sim, root.mem, sideIdx, a, effB, ctx.data, ctx.moveById, stepSeed, rootMeanRoll, maxDepth > 1,
            );
            const termWp = terminalWinProb(nextSim.result, sideIdx);
            if (termWp != null) {
              root.children[i][j] = {sim: nextSim, mem: nextMem, depth: 1, terminal: termWp, totalVisits: 1};
              stats.tree_nodes++;
              root.totalVisits += 1;
              root.visitsA[i] += 1;
              root.valueSumA[i] += termWp;
              root.visitsB[j] += 1;
              root.valueSumB[j] += termWp;
              root.jointVisits[i][j] += 1;
              root.jointValueSum[i][j] += termWp;
              stats.simulations++;
            } else {
              const lvSelf = obsMode === 'live' ? nextMem?.[sideIdx] : null;
              const obsSelfIdx = enqueueObs(nextSim, sideIdx, lvSelf);
              const obsOracleIdx = useOracleLeaf ? enqueueObs(nextSim, sideIdx, null, true) : -1;
              // Lazy Foe Eval: defer encoding/evaluating `foeIdx` until PUCT actually descends into this node!
              const lazyFoe = maxDepth > 1
                && !(nextSim.phase === 'switch' && nextSim.pendingSwitch?.[sideIdx] && !nextSim.pendingSwitch?.[foeIdx]);
              seedRecords.push({wIdx, i, j, sim: nextSim, mem: nextMem, obsSelfIdx, obsOracleIdx, lazyFoe});
            }
          } catch {
            // Skip invalid transition cleanly
          }
        }
      }
    }

    const waveOut = flushWaveObs('mcts_seed');
    stats.sim_ms += performance.now() - tSim0;
    if (!waveOut) {
      return {done: true, result: finalizeMcts()};
    }
    stage = 'mcts_seed';
    stats.waves++;
    return waveOut;
  }

  function collectNextWave() {
    for (const r of roots) refreshRootNash(r);
    if (
      stats.deep_simulations >= maxSims
      || (performance.now() - startedMs) >= timeBudgetMs * 0.88
      || shouldEarlyStop()
    ) {
      if (stats.deep_simulations < maxSims && (performance.now() - startedMs) < timeBudgetMs * 0.88) {
        stats.early_stopped = true;
      }
      return {done: true, result: finalizeMcts()};
    }

    const tSim0 = performance.now();
    pendingLeaves = [];
    pendingFoeInits = [];
    const pendingKeyMap = new Map();
    const pendingFoeMap = new Map();
    clearWaveQueues();

    if (weightedWorldSched && (!cachedRootWeights || cachedRootWeights.length !== roots.length)) {
      cachedRootWeights = getRootWorldWeights();
      worldAllocCounts = new Array(roots.length).fill(0);
      worldAllocTotal = 0;
    }

    const maxAttempts = waveSize * 3;
    let attempts = 0;
    while (
      (pendingLeaves.length + pendingFoeInits.length) < waveSize
      && stats.deep_simulations + pendingLeaves.length < maxSims
      && attempts < maxAttempts
    ) {
      attempts++;
      let wIdx;
      if (weightedWorldSched && cachedRootWeights && roots.length > 1) {
        let bestW = 0;
        let bestDeficit = -Infinity;
        const targetTot = worldAllocTotal + 1;
        for (let wi = 0; wi < roots.length; wi++) {
          const r = roots[wi];
          if (!r || r.terminal != null) continue;
          const deficit = (cachedRootWeights[wi] ?? 0) * targetTot - (worldAllocCounts[wi] ?? 0);
          if (deficit > bestDeficit) {
            bestDeficit = deficit;
            bestW = wi;
          }
        }
        wIdx = bestW;
        worldAllocCounts[wIdx] = (worldAllocCounts[wIdx] ?? 0) + 1;
        worldAllocTotal++;
      } else {
        wIdx = nextWorldCursor % roots.length;
        nextWorldCursor++;
      }
      const root = roots[wIdx];
      if (!root || root.terminal != null) continue;

      let node = root;
      const path = [];
      let expandedOrFinished = false;

      while (node.depth < maxDepth) {
        if (!node.foeReady) {
          let foeEntry = pendingFoeMap.get(node);
          if (foeEntry) {
            foeEntry.paths.push(path);
          } else if (!node.foePending) {
            node.foePending = true;
            const lvFoe = obsMode === 'live' ? node.mem?.[foeIdx] : null;
            const obsFoeIdx = enqueueObs(node.sim, foeIdx, lvFoe);
            foeEntry = {node, obsFoeIdx, paths: [path]};
            pendingFoeInits.push(foeEntry);
            pendingFoeMap.set(node, foeEntry);
          } else {
            releaseVirtualLoss(path);
          }
          expandedOrFinished = true;
          break;
        }

        const {i, j} = selectPair(node);
        node.inFlightTot += 1;
        node.inFlightA[i] += 1;
        node.inFlightB[j] += 1;
        path.push({node, i, j});

        const child = node.children[i][j];
        if (child === PENDING_SENTINEL) {
          const leafList = pendingKeyMap.get(node);
          const existing = leafList?.get((i << 4) | j);
          if (existing) {
            existing.paths.push(path);
          } else {
            releaseVirtualLoss(path);
          }
          expandedOrFinished = true;
          break;
        }
        if (child == null) {
          const a = node.candA[i];
          const b = node.candB[j];
          const nextDepth = node.depth + 1;
          if (nextDepth > stats.max_depth_reached) stats.max_depth_reached = nextDepth;
          const stepSeed = (baseSeed + wIdx * 10007 + stats.sim_steps * 313 + (a + 2) * 37 + (b + 2) * 17) >>> 0;
          try {
            stats.sim_steps++;
            const needFoeMem = nextDepth < maxDepth;
            const {sim: nextSim, mem: nextMem} = stepWorld(
              node.sim, node.mem, sideIdx, a, b, ctx.data, ctx.moveById, stepSeed, meanRoll, needFoeMem,
            );
            const termWp = terminalWinProb(nextSim.result, sideIdx);
            if (termWp != null) {
              node.children[i][j] = {sim: nextSim, mem: nextMem, depth: nextDepth, terminal: termWp, totalVisits: 1, foeReady: true, foePending: false};
              stats.tree_nodes++;
              backupPath(path, termWp, true);
            } else {
              node.children[i][j] = PENDING_SENTINEL;
              const lvSelf = obsMode === 'live' ? nextMem?.[sideIdx] : null;
              const obsSelfIdx = enqueueObs(nextSim, sideIdx, lvSelf);
              const obsOracleIdx = useOracleLeaf ? enqueueObs(nextSim, sideIdx, null, true) : -1;
              const lazyFoe = nextDepth < maxDepth
                && !(nextSim.phase === 'switch' && nextSim.pendingSwitch?.[sideIdx] && !nextSim.pendingSwitch?.[foeIdx]);
              const leafEntry = {
                parent: node,
                i,
                j,
                wIdx,
                sim: nextSim,
                mem: nextMem,
                depth: nextDepth,
                paths: [path],
                obsSelfIdx,
                obsOracleIdx,
                lazyFoe,
              };
              pendingLeaves.push(leafEntry);
              let pMap = pendingKeyMap.get(node);
              if (!pMap) {
                pMap = new Map();
                pendingKeyMap.set(node, pMap);
              }
              pMap.set((i << 4) | j, leafEntry);
            }
          } catch {
            backupPath(path, node.valuePrior, true);
          }
          expandedOrFinished = true;
          break;
        }
        if (child.terminal != null) {
          backupPath(path, child.terminal, true);
          expandedOrFinished = true;
          break;
        }
        if (child.depth >= maxDepth) {
          backupPath(path, child.valuePrior, true);
          expandedOrFinished = true;
          break;
        }
        node = child;
      }

      if (!expandedOrFinished && path.length > 0) {
        backupPath(path, node.valuePrior ?? 0.5, true);
      }
    }

    const waveOut = flushWaveObs('mcts_wave');
    stats.sim_ms += performance.now() - tSim0;
    if (!waveOut) {
      return {done: true, result: finalizeMcts()};
    }
    stage = 'mcts_wave';
    stats.waves++;
    return waveOut;
  }

  function initRootsAndSeed(oppProbsList, rootFoeMaskBase = -1) {
    const baseWp = clamp(((rootVal ?? 0) + 1) * 0.5, 0, 1);
    rootOppProbsByWorld = oppProbsList.map(pr => Array.from(pr || []));
    rootOppMasksByWorld = new Array(worlds.length);
    for (let w = 0; w < worlds.length; w++) {
      const tmp = new Uint8Array(numActions);
      const wm = rootFoeMaskBase >= 0 ? readWaveMaskInto(rootFoeMaskBase + w, tmp) : null;
      if (!wm) fillLegalActionMask(worlds[w].sim, foeIdx, K, tmp, 0);
      rootOppMasksByWorld[w] = wm || tmp;
    }
    rootOppProbsAvg = new Array(numActions).fill(0);
    if (oppProbsList.length > 0) {
      const oppWorldWeights = normalizeWorldWeights(oppProbsList.map((_, idx) => ({
        weight: worlds?.[idx]?.weight ?? 1,
      })));
      for (let w = 0; w < oppProbsList.length; w++) {
        const pr = oppProbsList[w] || [];
        const wg = oppWorldWeights[w] ?? 0;
        for (let a = 0; a < Math.min(numActions, pr.length); a++) {
          rootOppProbsAvg[a] += Number(pr[a] ?? 0) * wg;
        }
      }
    }

    rootCandA = selectTopActions(rootProbsSelf, rootMaskSelf, topA, {
      ensureDiversity: state.phase === 'battle',
      sim: worlds[0].sim,
      sideIdx,
      moveById: ctx.moveById,
    });
    const needSelfSwitch = state.phase === 'switch' && Boolean(state.pendingSwitch?.[sideIdx]);
    const needFoeSwitch = state.phase === 'switch' && Boolean(state.pendingSwitch?.[foeIdx]);
    if (needSelfSwitch && !needFoeSwitch) {
      singleSideSwitch = true;
      rootCandB = [-1];
      roots = worlds.map((wd, w) => {
        const pOpp = oppProbsList[w] || rootOppProbsAvg;
        return createNode(wd.sim, wd.mem, rootProbsSelf, pOpp, baseWp, 0, true, rootCandA, rootCandB);
      });
    } else if (rootFoeForcedSwitch) {
      // Each world switched in a distinct opponent replacement pet, so each world selects its OWN
      // tailored opponent candidate list `candB` and solves its own Nash matrix before averaging Q(a).
      singleSideSwitch = false;
      roots = worlds.map((wd, w) => {
        const pOpp = oppProbsList[w] || rootOppProbsAvg;
        const wm = rootOppMasksByWorld[w];
        let candBW = selectTopActions(pOpp, wm, topB, {
          ensureDiversity: wd.sim.phase === 'battle',
          sim: wd.sim,
          sideIdx: foeIdx,
          moveById: ctx.moveById,
        });
        if (!candBW.length) candBW = [-1];
        return createNode(wd.sim, wd.mem, rootProbsSelf, pOpp, baseWp, 0, true, rootCandA, candBW);
      });
      rootCandB = roots[0]?.candB || [-1];
    } else {
      singleSideSwitch = false;
      const oppMask = new Uint8Array(numActions);
      for (let w = 0; w < worlds.length; w++) {
        const wm = rootOppMasksByWorld[w];
        for (let b = 0; b < wm.length; b++) if (wm[b]) oppMask[b] = 1;
      }
      rootCandB = selectTopActions(rootOppProbsAvg, oppMask, topB, {
        ensureDiversity: state.phase === 'battle',
        sim: worlds[0].sim,
        sideIdx: foeIdx,
        moveById: ctx.moveById,
      });
      if (!rootCandB.length) rootCandB = [-1];
      roots = worlds.map((wd, w) => {
        const pOpp = oppProbsList[w] || rootOppProbsAvg;
        return createNode(wd.sim, wd.mem, rootProbsSelf, pOpp, baseWp, 0, true, rootCandA, rootCandB);
      });
    }
    return buildRootSeedWave();
  }

  return {
    cancel() {
      releaseWave();
    },

    start() {
      if (state.result || legalSelf.length <= 1) {
        const fallback = rootProbsSelf || new Array(numActions).fill(0);
        if (!rootProbsSelf && legalSelf.length === 1) fallback[legalSelf[0]] = 1.0;
        return {
          done: true,
          result: makeFallbackResult(
            fallback,
            clamp(((rootVal ?? 0) + 1) * 0.5, 0, 1),
            legalSelf.length <= 1 ? 'single_legal' : 'terminal',
          ),
        };
      }

      const tSim0 = performance.now();
      worlds = sampleDeterminizedWorlds(state, liveView, sideIdx, ctx, {
        numWorlds,
        strictLiveFow,
        keepFoeAuras: Boolean(options.keepFoeAuras),
        stateIsHydrated: Boolean(options.stateIsHydrated),
        bpOppPool: options.bpOppPool || null,
        uncertainties: options.uncertainties,
        beliefWeighting,
        seed: baseSeed,
      });
      rootFoeForcedSwitch = Boolean(hasPendingRootFoeForcedSwitch?.(state, sideIdx));
      if (rootFoeForcedSwitch) {
        prepareWorldsForRootFoeSwitch(worlds, foeIdx);
      }

      clearWaveQueues();
      const needSelf = rootProbsSelf == null || rootVal == null;
      if (needSelf) {
        const lvSelf = obsMode === 'live' ? liveView : null;
        enqueueObs(state, sideIdx, lvSelf);
      }
      const needFoeEval = rootFoeForcedSwitch
        || !(state.phase === 'switch' && state.pendingSwitch?.[sideIdx] && !state.pendingSwitch?.[foeIdx]);
      if (needFoeEval) {
        for (let w = 0; w < worlds.length; w++) {
          const lvFoe = obsMode === 'live' ? worlds[w].mem?.[foeIdx] : null;
          enqueueObs(worlds[w].sim, foeIdx, lvFoe);
        }
      }
      const nextStage = rootFoeForcedSwitch
        ? (needSelf ? 'mcts_root_foe_switch_both' : 'mcts_root_foe_switch')
        : (needSelf ? 'mcts_root_both' : 'mcts_root_foe');
      const waveOut = flushWaveObs(nextStage);
      stats.sim_ms += performance.now() - tSim0;

      if (!waveOut) {
        return initRootsAndSeed([], -1);
      }

      stage = nextStage;
      return waveOut;
    },

    advance(evalBatch) {
      const probsList = evalBatch?.probs || [];
      const valuesList = evalBatch?.values || [];

      if (stage === 'mcts_root_foe_switch_both' || stage === 'mcts_root_foe_switch') {
        const tSim0 = performance.now();
        let off = 0;
        if (stage === 'mcts_root_foe_switch_both') {
          rootProbsSelf = Array.from(probsList[0] || []);
          rootVal = Number(valuesList[0] ?? 0);
          off = 1;
        }
        const foeSwitchProbs = [];
        for (let w = 0; w < worlds.length; w++) {
          foeSwitchProbs.push(probsList[off + w] ? Array.from(probsList[off + w]) : []);
        }
        rootFoeForcedPets = applyRootFoeForcedSwitches(worlds, foeSwitchProbs, sideIdx, ctx, baseSeed, meanRoll);
        stats.sim_steps += worlds.length;
        clearWaveQueues();
        for (let w = 0; w < worlds.length; w++) {
          const lvFoe = obsMode === 'live' ? worlds[w].mem?.[foeIdx] : null;
          enqueueObs(worlds[w].sim, foeIdx, lvFoe);
        }
        const waveOut = flushWaveObs('mcts_root_foe');
        stats.sim_ms += performance.now() - tSim0;
        stage = 'mcts_root_foe';
        return waveOut;
      }

      if (stage === 'mcts_root_both' || stage === 'mcts_root_foe') {
        let off = 0;
        if (stage === 'mcts_root_both') {
          rootProbsSelf = Array.from(probsList[0] || []);
          rootVal = Number(valuesList[0] ?? 0);
          off = 1;
        }
        const oppProbs = [];
        for (let i = off; i < probsList.length; i++) {
          oppProbs.push(Array.from(probsList[i] || []));
        }
        return initRootsAndSeed(oppProbs, oppProbs.length === worlds.length ? off : -1);
      }

      if (stage === 'mcts_seed') {
        for (const rec of seedRecords) {
          const root = roots[rec.wIdx];
          const liveWp = clamp((Number(valuesList[rec.obsSelfIdx] ?? 0) + 1) * 0.5, 0, 1);
          const vWp = (useOracleLeaf && rec.obsOracleIdx >= 0)
            ? ((1 - oracleValueWeight) * liveWp + oracleValueWeight * clamp((Number(valuesList[rec.obsOracleIdx] ?? 0) + 1) * 0.5, 0, 1))
            : liveWp;
          const pSelf = probsList[rec.obsSelfIdx] || [];
          const mA = readWaveMaskInto(rec.obsSelfIdx, scratchMaskA);
          root.children[rec.i][rec.j] = createNode(
            rec.sim, rec.mem, pSelf, [], vWp, 1, false, null, null, mA, null, rec.lazyFoe,
          );
          root.totalVisits += 1;
          root.visitsA[rec.i] += 1;
          root.valueSumA[rec.i] += vWp;
          root.visitsB[rec.j] += 1;
          root.valueSumB[rec.j] += vWp;
          root.jointVisits[rec.i][rec.j] += 1;
          root.jointValueSum[rec.i][rec.j] += vWp;
          stats.simulations++;
        }
        return collectNextWave();
      }

      if (stage === 'mcts_wave') {
        for (const fInit of pendingFoeInits) {
          const pOpp = probsList[fInit.obsFoeIdx] || [];
          const mB = readWaveMaskInto(fInit.obsFoeIdx, scratchMaskB);
          initNodeFoe(fInit.node, pOpp, mB);
          for (const p of fInit.paths) {
            releaseVirtualLoss(p);
          }
        }
        for (const leaf of pendingLeaves) {
          const liveWp = clamp((Number(valuesList[leaf.obsSelfIdx] ?? 0) + 1) * 0.5, 0, 1);
          const vWp = (useOracleLeaf && leaf.obsOracleIdx >= 0)
            ? ((1 - oracleValueWeight) * liveWp + oracleValueWeight * clamp((Number(valuesList[leaf.obsOracleIdx] ?? 0) + 1) * 0.5, 0, 1))
            : liveWp;
          const pSelf = probsList[leaf.obsSelfIdx] || [];
          const mA = leaf.depth < maxDepth ? readWaveMaskInto(leaf.obsSelfIdx, scratchMaskA) : null;
          const newNode = createNode(
            leaf.sim, leaf.mem, pSelf, [], vWp, leaf.depth, false, null, null, mA, null, leaf.lazyFoe,
          );
          leaf.parent.children[leaf.i][leaf.j] = newNode;
          for (const path of leaf.paths) {
            backupPath(path, vWp, true);
          }
        }
        return collectNextWave();
      }

      return {done: true, result: finalizeMcts()};
    },
  };
}
