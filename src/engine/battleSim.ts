import {
  BULK_GOAL,
  cleanSpeciesName,
  LEAGUE_NAMES,
  SHADOW_ATK_MULT,
  SHADOW_DEF_DIV,
  STAB,
} from './defaultConfig';
import { bestPvpLevel, computeCp, CPM } from './cpmTable';
import {
  Dex,
  estimatedRaidDps,
  moveLabel,
  typeEff,
} from './pveModel';
import { ivStr } from './pgsParser';
import type {
  BreakpointHit,
  MatchupBand,
  MonModel,
  PvpBattleSummary,
  PvPokeMove,
  PvPokeSpecies,
  SavedPartyAudit,
  TeamAnswerRow,
  TeamMovePlan,
  TeamSharedWeakness,
  ThreatWeightInfo,
} from './types';

export interface SimMoveSpec {
  moveId: string;
  name: string;
  type: string;
  power: number;
  energy: number; // positive gain for fast, positive cost for charged
  turns: number;
  buffs?: number[];
  buffTarget?: string;
  buffApplyChance?: number;
}

export interface Combatant {
  uid: string;
  sid: string;
  name: string;
  types: string[];
  atk: number;
  def: number;
  maxHp: number;
  fast: SimMoveSpec;
  charged1: SimMoveSpec;
  charged2?: SimMoveSpec;
  usedCurrentMoves: boolean;
}

const DEFAULT_FAST: SimMoveSpec = {
  moveId: 'QUICK_ATTACK',
  name: 'Quick Attack',
  type: 'normal',
  power: 5,
  energy: 7,
  turns: 2,
};

const DEFAULT_CHARGED: SimMoveSpec = {
  moveId: 'BODY_SLAM',
  name: 'Body Slam',
  type: 'normal',
  power: 50,
  energy: 35,
  turns: 1,
};

function toFastSpec(m: PvPokeMove | undefined): SimMoveSpec | null {
  if (!m || !m.moveId) return null;
  const eng = Number(m.energyGain ?? 0);
  if (eng <= 0) return null;
  return {
    moveId: m.moveId,
    name: m.name || moveLabel(m.moveId),
    type: (m.type || 'normal').toLowerCase(),
    power: Number(m.power ?? 3),
    energy: eng,
    turns: Math.max(1, Number(m.turns ?? 2)),
  };
}

function toChargedSpec(m: PvPokeMove | undefined): SimMoveSpec | null {
  if (!m || !m.moveId) return null;
  const eng = Math.abs(Number(m.energy ?? 50)) || 50;
  return {
    moveId: m.moveId,
    name: m.name || moveLabel(m.moveId),
    type: (m.type || 'normal').toLowerCase(),
    power: Number(m.power ?? 50),
    energy: eng,
    turns: 1,
    buffs: m.buffs,
    buffTarget: m.buffTarget,
    buffApplyChance: Number(m.buffApplyChance ?? 0),
  };
}

export function effectiveStats(
  sp: PvPokeSpecies,
  a: number,
  d: number,
  s: number,
  level: number,
  isShadow = false,
): { atk: number; def: number; hp: number } {
  const cpm = CPM[level] ?? CPM[Math.round(level * 2) / 2] ?? 0.7903;
  const baseAtk = (sp.baseStats.atk + a) * cpm;
  const baseDef = (sp.baseStats.def + d) * cpm;
  const atk = isShadow ? baseAtk * SHADOW_ATK_MULT : baseAtk;
  const def = isShadow ? baseDef / SHADOW_DEF_DIV : baseDef;
  const hp = Math.max(10, Math.floor((sp.baseStats.hp + s) * cpm));
  return { atk, def, hp };
}

function resolveMovesetForSpecies(
  sp: PvPokeSpecies,
  dex: Dex,
  capOrCup: number | string,
  mon?: MonModel | null,
  overrideIds?: { fastMoveId?: string; charged1Id?: string; charged2Id?: string },
  strictOverride = false,
): { fast: SimMoveSpec; charged1: SimMoveSpec; charged2?: SimMoveSpec; usedCurrent: boolean } {
  let fast: SimMoveSpec | null = null;
  let charged1: SimMoveSpec | null = null;
  let charged2: SimMoveSpec | null = null;
  let usedCurrent = false;

  if (overrideIds?.fastMoveId) {
    fast = toFastSpec(dex.moves.get(overrideIds.fastMoveId));
    usedCurrent = true;
  }
  if (overrideIds?.charged1Id) {
    charged1 = toChargedSpec(dex.moves.get(overrideIds.charged1Id));
  }
  if (overrideIds?.charged2Id) {
    charged2 = toChargedSpec(dex.moves.get(overrideIds.charged2Id));
  }

  // A team move plan is strict: never fill a missing slot with a move the Pokémon does not own.
  if (overrideIds && strictOverride) {
    return {
      fast: fast || DEFAULT_FAST,
      charged1: charged1 || DEFAULT_CHARGED,
      charged2: charged2 || undefined,
      usedCurrent,
    };
  }

  // Try specimen's actual current moves when species matches (not un-evolved pre-evo)
  const sameForm =
    mon &&
    mon.species &&
    (sp.speciesId === mon.species.speciesId ||
      sp.speciesId === `${mon.species.speciesId}_shadow`);

  if (mon && sameForm && dex.pve.ok && !overrideIds) {
    const rawFastKey = mon.raw.move1 ? dex.pve.byId.get(Number(mon.raw.move1)) : undefined;
    const rawC1Key = mon.raw.move2 ? dex.pve.byId.get(Number(mon.raw.move2)) : undefined;
    const rawC2Key = mon.raw.move3 ? dex.pve.byId.get(Number(mon.raw.move3)) : undefined;

    if (!fast && rawFastKey) {
      const fBase = rawFastKey.endsWith('_FAST') ? rawFastKey.slice(0, -5) : rawFastKey;
      fast = toFastSpec(dex.moves.get(fBase));
    }
    if (!charged1 && rawC1Key) {
      charged1 = toChargedSpec(dex.moves.get(rawC1Key));
    }
    if (!charged2 && rawC2Key) {
      charged2 = toChargedSpec(dex.moves.get(rawC2Key));
    }
    if (fast || charged1) usedCurrent = true;
  }

  // Fallback to PvPoke recommended moveset for league/cup
  const metaMap = typeof capOrCup === 'number' ? dex.pvpMeta.get(capOrCup) : dex.cupMeta.get(capOrCup);
  const rec =
    metaMap?.get(sp.speciesId)?.moveset ||
    metaMap?.get(`${sp.speciesId}_shadow`)?.moveset ||
    [];

  if (!fast && rec[0]) {
    fast = toFastSpec(dex.moves.get(rec[0]));
  }
  if (!charged1 && rec[1]) {
    charged1 = toChargedSpec(dex.moves.get(rec[1]));
  }
  if (!charged2 && rec[2]) {
    charged2 = toChargedSpec(dex.moves.get(rec[2]));
  }

  // Final species movepool fallback
  if (!fast) {
    for (const mid of sp.fastMoves || []) {
      const cand = toFastSpec(dex.moves.get(mid));
      if (cand) {
        if (!fast || cand.energy / cand.turns > fast.energy / fast.turns) fast = cand;
      }
    }
  }
  if (!charged1) {
    for (const mid of sp.chargedMoves || []) {
      if (mid === 'FRUSTRATION') continue;
      const cand = toChargedSpec(dex.moves.get(mid));
      if (cand) {
        if (!charged1 || cand.power / cand.energy > charged1.power / charged1.energy) {
          charged1 = cand;
        }
      }
    }
  }

  return {
    fast: fast || DEFAULT_FAST,
    charged1: charged1 || DEFAULT_CHARGED,
    charged2: charged2 || undefined,
    usedCurrent,
  };
}

export function buildCombatant(
  sp: PvPokeSpecies,
  a: number,
  d: number,
  s: number,
  level: number,
  isShadow: boolean,
  dex: Dex,
  capOrCup: number | string,
  mon?: MonModel | null,
  overrideIds?: { fastMoveId?: string; charged1Id?: string; charged2Id?: string },
  strictOverride = false,
): Combatant {
  const st = effectiveStats(sp, a, d, s, level, isShadow);
  const mv = resolveMovesetForSpecies(sp, dex, capOrCup, mon, overrideIds, strictOverride);
  return {
    uid: mon?.uid || sp.speciesId,
    sid: isShadow && !sp.speciesId.endsWith('_shadow') ? `${sp.speciesId}_shadow` : sp.speciesId,
    name: cleanSpeciesName(sp.speciesName),
    types: (sp.types || ['normal']).map((t) => t.toLowerCase()),
    atk: st.atk,
    def: st.def,
    maxHp: st.hp,
    fast: mv.fast,
    charged1: mv.charged1,
    charged2: mv.charged2,
    usedCurrentMoves: mv.usedCurrent,
  };
}

function stageMult(stage: number): number {
  const cl = Math.max(-4, Math.min(4, stage));
  return cl >= 0 ? (4 + cl) / 4 : 4 / (4 - cl);
}

function calcMoveDmg(
  move: SimMoveSpec,
  att: Combatant,
  def: Combatant,
  attStageAtk: number,
  defStageDef: number,
): number {
  const effAtk = att.atk * stageMult(attStageAtk);
  const effDef = def.def * stageMult(defStageDef);
  const stab = att.types.includes(move.type) ? STAB : 1.0;
  const eff = typeEff(move.type, def.types);
  return Math.floor(0.5 * move.power * (effAtk / Math.max(1, effDef)) * stab * eff * 1.3) + 1;
}

interface DuelSide {
  c: Combatant;
  isA: boolean;
  hp: number;
  energy: number;
  shields: number;
  atkStage: number;
  defStage: number;
  cooldown: number; // milliseconds
  hasActed: boolean;
  faintSource: 'fast' | 'charged' | null;
  pendingFast: { move: SimMoveSpec; startTurn: number; readyTurn: number } | null;
  turnsToKO: number;
  charged: SimMoveSpec[]; // sorted by energy, like PvPoke activeChargedMoves
}

function moveSelfBuffing(m: SimMoveSpec): boolean {
  if (!m.buffs || Number(m.buffApplyChance ?? 0) !== 1) return false;
  // PvPoke treats guaranteed opponent debuffs and positive self buffs as
  // "self buffing" moves, including defense boosts such as Drain Punch.
  if (m.buffTarget === 'opponent') return true;
  if (m.buffTarget === 'self' || m.buffTarget === 'both') {
    return Boolean(m.buffs[0] > 0 || m.buffs[1] > 0);
  }
  return false;
}

function moveSelfDebuffing(m: SimMoveSpec): boolean {
  return (
    m.buffTarget === 'self' &&
    Number(m.buffApplyChance ?? 0) >= 0.5 &&
    Boolean(m.buffs && (m.buffs[0] < 0 || m.buffs[1] < 0))
  );
}

function moveSelfAttackDebuffing(m: SimMoveSpec): boolean {
  return moveSelfDebuffing(m) && Boolean(m.buffs?.[0] && m.buffs[0] < 0);
}

function moveSelfDefenseDebuffing(m: SimMoveSpec): boolean {
  return moveSelfDebuffing(m) && Boolean(m.buffs?.[1] && m.buffs[1] < 0);
}

function damageWith(
  att: Combatant,
  def: Combatant,
  mv: SimMoveSpec,
  attAtkStage: number,
  defDefStage: number,
): number {
  const effAtk = att.atk * stageMult(attAtkStage);
  const effDef = def.def * stageMult(defDefStage);
  const stab = att.types.includes(mv.type) ? STAB : 1.0;
  const eff = typeEff(mv.type, def.types);
  return Math.floor(0.5 * mv.power * (effAtk / Math.max(1, effDef)) * stab * eff * 1.3) + 1;
}

function orderedCharged(att: Combatant, def: Combatant): SimMoveSpec[] {
  const list = [att.charged1, att.charged2].filter((m): m is SimMoveSpec => Boolean(m));
  const baseDmg = new Map<SimMoveSpec, number>();
  for (const m of list) baseDmg.set(m, damageWith(att, def, m, 0, 0));
  list.sort((a, b) => a.energy - b.energy);
  // PvPoke-like equal-energy ordering: a non-self-debuffing second move moves
  // ahead when it has a buff or does more damage.
  if (list.length > 1 && list[0].energy === list[1].energy) {
    const second = list[1];
    if (!moveSelfDebuffing(second) && ((second.buffs && second.buffs.some((b) => b !== 0)) || (baseDmg.get(second) ?? 0) > (baseDmg.get(list[0]) ?? 0))) {
      list.reverse();
    }
  }
  return list;
}

function dpeOf(me: DuelSide, opp: DuelSide, m: SimMoveSpec): number {
  return damageWith(me.c, opp.c, m, me.atkStage, opp.defStage) / Math.max(1, m.energy);
}

function bestChargedFor(me: DuelSide, opp: DuelSide): SimMoveSpec | null {
  if (me.charged.length === 0) return null;
  let best = me.charged[0];
  let bestDpe = dpeOf(me, opp, best);
  for (let i = 1; i < me.charged.length; i++) {
    const m = me.charged[i];
    const dpe = dpeOf(me, opp, m);
    if (
      ((dpe - bestDpe > 0.03 && m.moveId !== 'SUPER_POWER') || dpe - bestDpe > 0.3) &&
      (!moveSelfBuffing(best) || dpe - bestDpe > 0.3)
    ) {
      best = m;
      bestDpe = dpe;
    }
  }
  return best;
}

/**
 * Deterministic shield decision, based on PvPoke's ActionLogic.wouldShield.
 * It asks whether losing this charged move, followed by fast-move pressure,
 * would put the defender into a losing cycle. It also protects against
 * high pressure attacks and large self-debuffing nukes.
 */
function shieldUsesDecision(move: SimMoveSpec): boolean {
  if (!move.buffs || Number(move.buffApplyChance ?? 0) !== 1) return false;
  // PvPoke asks wouldShield for attack-raising self moves and
  // defense-lowering opponent moves. Other moves default to shielding.
  if (move.buffTarget === 'opponent') return Boolean(move.buffs[1] < 0);
  if (move.buffTarget === 'self') return Boolean(move.buffs[0] > 0);
  return false;
}

function wouldShield(me: DuelSide, opp: DuelSide, move: SimMoveSpec): boolean {
  let useShield = false;
  const damage = damageWith(me.c, opp.c, move, me.atkStage, opp.defStage);
  const postMoveHP = opp.hp - damage;
  // PvPoke temporarily applies the move's stat change before checking the
  // next fast-move cycle, so a self-boosting bait raises its own cycle damage.
  let attStageForFast = me.atkStage;
  let defStageForFast = opp.defStage;
  if (move.buffs && move.buffApplyChance === 1) {
    if (move.buffs[0] > 0) attStageForFast = Math.max(-4, Math.min(4, attStageForFast + move.buffs[0]));
    else defStageForFast = Math.max(-4, Math.min(4, defStageForFast + move.buffs[1]));
  }
  const fastDamage = damageWith(me.c, opp.c, me.c.fast, attStageForFast, defStageForFast);

  const fastAttacks =
    Math.ceil((move.energy - Math.max(me.energy - move.energy, 0)) / Math.max(1, me.c.fast.energy)) + 1;
  const fastAttackDamage = fastAttacks * fastDamage;
  const cycleDamage = (fastAttackDamage + 1) * Math.max(1, opp.shields);
  if (postMoveHP <= cycleDamage) useShield = true;

  const fastDPT = fastDamage / Math.max(1, me.c.fast.turns);
  for (const chargedMove of me.charged) {
    // Keep PvPoke's pressure checks on all available charged moves.
    const chargedDamage = damageWith(me.c, opp.c, chargedMove, me.atkStage, opp.defStage);
    if (chargedDamage >= opp.hp / 1.4 && fastDPT > 1.5) useShield = true;
    if (chargedDamage >= opp.hp - cycleDamage) useShield = true;
  }
  if (moveSelfAttackDebuffing(move) && damage / Math.max(1, opp.hp) > 0.55) useShield = true;
  return useShield;
}

function applyBuffsOnFire(me: DuelSide, opp: DuelSide, move: SimMoveSpec): void {
  if (!move.buffs || move.buffs.length < 2) return;
  const chance = Number(move.buffApplyChance ?? 1);
  if (chance < 0.49) return;
  const b0 = Math.round(Number(move.buffs[0] || 0));
  const b1 = Math.round(Number(move.buffs[1] || 0));
  const clamp = (n: number) => Math.max(-4, Math.min(4, n));
  if (move.buffTarget === 'opponent') {
    opp.atkStage = clamp(opp.atkStage + b0);
    opp.defStage = clamp(opp.defStage + b1);
  } else if (move.buffTarget === 'both') {
    me.atkStage = clamp(me.atkStage + b0);
    me.defStage = clamp(me.defStage + b1);
    opp.atkStage = clamp(opp.atkStage + b0);
    opp.defStage = clamp(opp.defStage + b1);
  } else {
    me.atkStage = clamp(me.atkStage + b0);
    me.defStage = clamp(me.defStage + b1);
  }
}

interface DpState {
  energy: number;
  oppHealth: number;
  turn: number;
  oppShields: number;
  moves: SimMoveSpec[];
  attackBuff: number;
}

function insertDpState(queue: DpState[], state: DpState): void {
  let i = 0;
  while (i < queue.length && queue[i].turn <= state.turn) i++;
  queue.splice(i, 0, state);
}

/**
 * Deterministic move selection. Returns null when a fast move is best, or the
 * charged move to fire now. This follows the structure of PvPoke's default
 * ActionLogic: KO horizon, timing denial, farming, lethal checks, baiting and
 * an earliest-KO plan search.
 */
function decideAction(me: DuelSide, opp: DuelSide, turn: number): SimMoveSpec | null {
  if (me.charged.length === 0) return null;
  const fastest = me.charged[0];
  if (me.energy < fastest.energy) return null;
  const baitShields = 1;
  const winsCMP = me.c.atk >= opp.c.atk;
  const fastDamage = damageWith(me.c, opp.c, me.c.fast, me.atkStage, opp.defStage);
  const oppFastDamage = damageWith(opp.c, me.c, opp.c.fast, opp.atkStage, me.defStage);
  const fastTurns = me.c.fast.turns;
  const oppFastTurns = opp.c.fast.turns;
  const oppCooldownMs = opp.cooldown;

  const chargedMoveReady: number[] = [];
  for (const m of me.charged) {
    if (me.energy >= m.energy) chargedMoveReady.push(0);
    else {
      chargedMoveReady.push(Math.ceil((m.energy - me.energy) / Math.max(1, me.c.fast.energy)) * fastTurns);
    }
  }

  let turnsToLive = Infinity;
  const queue: { hp: number; opEnergy: number; turn: number; shields: number }[] = [];
  if (oppCooldownMs > 0) {
    queue.unshift({
      hp: me.hp - oppFastDamage,
      opEnergy: opp.energy + opp.c.fast.energy,
      turn: oppCooldownMs / 500,
      shields: me.shields,
    });
  } else {
    queue.unshift({ hp: me.hp, opEnergy: opp.energy, turn: 0, shields: me.shields });
  }

  let guard = 0;
  while (queue.length > 0 && guard++ < 200) {
    const curr = queue.shift()!;
    if (curr.hp > oppFastDamage) {
      if (winsCMP) {
        if (curr.turn > fastTurns) continue;
      } else if (curr.turn > fastTurns + 1) continue;
    }

    if (curr.shields !== 0) {
      if (curr.opEnergy >= fastest.energy) {
        queue.unshift({
          hp: curr.hp - 1,
          opEnergy: curr.opEnergy - fastest.energy,
          turn: curr.turn + 1,
          shields: curr.shields - 1,
        });
      }
    } else {
      for (const om of opp.charged) {
        if (curr.opEnergy >= om.energy) {
          const moveDamage = damageWith(opp.c, me.c, om, opp.atkStage, me.defStage);
          if (moveDamage >= curr.hp) {
            turnsToLive = Math.min(curr.turn, turnsToLive);
            if (me.c.atk > opp.c.atk && oppFastTurns % fastTurns === 0) turnsToLive++;
            break;
          }
          queue.unshift({
            hp: curr.hp - moveDamage,
            opEnergy: curr.opEnergy - om.energy,
            turn: curr.turn + 1,
            shields: curr.shields,
          });
        }
      }
    }

    if (curr.hp - oppFastDamage <= 0) {
      turnsToLive = Math.min(curr.turn + oppFastTurns, turnsToLive);
      break;
    }
    queue.unshift({
      hp: curr.hp - oppFastDamage,
      opEnergy: curr.opEnergy + opp.c.fast.energy,
      turn: curr.turn + oppFastTurns,
      shields: curr.shields,
    });
  }

  // If the user cannot live long enough to complete a fast move, use the best
  // available charged move instead of starting a fast move that will not land.
  if (me.hp <= oppFastDamage * 2 && oppFastTurns === 1) turnsToLive--;
  if (me.hp <= oppFastDamage && oppCooldownMs > 0 && oppFastTurns > 1) {
    turnsToLive = oppCooldownMs / 500;
    if (opp.hp > fastDamage) turnsToLive--;
  }
  if (me.hp <= oppFastDamage && oppCooldownMs === 0 && opp.c.fast.turns * 500 <= fastTurns * 500 + 500) {
    if (opp.hp > fastDamage) turnsToLive--;
  }
  if (
    turnsToLive * 500 < fastTurns * 500 ||
    (turnsToLive * 500 === fastTurns * 500 && !winsCMP) ||
    (turnsToLive * 500 === fastTurns * 500 && me.hp <= oppFastDamage)
  ) {
    let bestIndex = -1;
    let bestDamage = -1;
    for (let n = me.charged.length - 1; n >= 0; n--) {
      if (chargedMoveReady[n] !== 0 || !me.charged[n]) continue;
      const dmg = damageWith(me.c, opp.c, me.charged[n], me.atkStage, opp.defStage);
      if (dmg > bestDamage && me.energy >= me.charged[n].energy) {
        bestDamage = dmg;
        bestIndex = n;
      }
      if (
        me.energy >= me.charged[n].energy * 2 &&
        me.c.atk > opp.c.atk &&
        dmg * 2 > bestDamage &&
        bestIndex >= 0
      ) {
        // Keep the highest damage move; double-cast value is used only when
        // it beats the current best.
      }
    }
    if (bestIndex < 0) return null;
    return me.charged[bestIndex];
  }

  // Throw a lethal charged move when the opponent has no shields.
  if (opp.shields === 0) {
    for (let n = 0; n < me.charged.length; n++) {
      const m = me.charged[n];
      if (me.energy < m.energy) continue;
      const dmg = damageWith(me.c, opp.c, m, me.atkStage, opp.defStage);
      if (dmg >= opp.hp && !moveSelfDebuffing(m) && (n === 0 || (n === 1 && !baitShields)) && opp.hp > fastDamage) {
        return m;
      }
    }
  }

  // Optimize move timing to deny free turns to the opponent.
  let targetCooldown = 500;
  if (fastTurns >= 4) targetCooldown = 1000;
  if (fastTurns >= 3 && oppFastTurns === 5) targetCooldown = 1000;
  if (fastTurns === 2 && oppFastTurns === 4) targetCooldown = 1000;
  if (fastTurns === oppFastTurns) targetCooldown = 0;
  if (fastTurns > oppFastTurns && fastTurns % oppFastTurns === 0) targetCooldown = 0;

  if ((oppCooldownMs === 0 || oppCooldownMs > targetCooldown) && targetCooldown > 0) {
    let optimizeTiming = true;
    if (me.hp <= oppFastDamage) optimizeTiming = false;
    const queuedFastMoves = (me.pendingFast ? 1 : 0) + 1;
    if (me.energy + me.c.fast.energy * queuedFastMoves > 100) optimizeTiming = false;
    let turnsPlanned = fastTurns + Math.floor(me.energy / fastest.energy);
    if (me.c.atk < opp.c.atk) turnsPlanned++;
    if (turnsPlanned > turnsToLive) optimizeTiming = false;

    if (opp.shields === 0) {
      for (const m of me.charged) {
        if (me.energy >= m.energy && damageWith(me.c, opp.c, m, me.atkStage, opp.defStage) >= opp.hp) {
          optimizeTiming = false;
          break;
        }
      }
    }
    for (const om of opp.charged) {
      const fastMovesFromCharged = Math.ceil((om.energy - opp.energy) / Math.max(1, opp.c.fast.energy));
      const fastMovesInFast = Math.floor((fastTurns * 500) / (oppFastTurns * 500));
      const turnsFromMove = fastMovesFromCharged * oppFastTurns + 1;
      const omDamage = damageWith(opp.c, me.c, om, opp.atkStage, me.defStage);
      let moveDamage = omDamage + oppFastDamage * fastMovesInFast;
      if (me.shields > 0) moveDamage = 1 + oppFastDamage * fastMovesInFast;
      if (turnsFromMove <= fastTurns && moveDamage >= me.hp) {
        optimizeTiming = false;
        break;
      }
    }
    const fastMovesInFastMove = Math.floor((fastTurns * 500 + 500) / (oppFastTurns * 500));
    if (me.hp <= oppFastDamage * fastMovesInFastMove) optimizeTiming = false;
    if (optimizeTiming) return null;
  }

  const best = bestChargedFor(me, opp)!;
  let bestDamage = damageWith(me.c, opp.c, best, me.atkStage, opp.defStage);
  const bestDpe = bestDamage / Math.max(1, best.energy);
  let bestCycleDamage = bestDamage + fastDamage * Math.ceil(best.energy / Math.max(1, me.c.fast.energy));
  let minimumCycleThreshold = 2;

  if (me.charged.length > 1 && !moveSelfBuffing(best) && opp.hp / Math.max(1, bestDamage) > 1 && opp.hp / Math.max(1, bestCycleDamage) > 0.8) {
    const selfBuff = me.charged.find((m) => m !== best && moveSelfBuffing(m) && m.energy <= me.energy);
    if (selfBuff && dpeOf(me, opp, selfBuff) / Math.max(0.001, bestDpe) > 0.6 && selfBuff.energy - best.energy <= 10) {
      return selfBuff;
    }
  }

  const fastestDpe = dpeOf(me, opp, fastest);
  if (moveSelfDebuffing(best) && best.energy > fastest.energy && bestDpe / Math.max(0.001, fastestDpe) < 2) {
    minimumCycleThreshold = 1.1;
  }

  if (opp.hp / Math.max(1, bestCycleDamage) > minimumCycleThreshold) {
    let selected = best;
    if (me.charged.length > 1) {
      for (const m of me.charged) {
        if (moveSelfDebuffing(best) && !moveSelfDebuffing(m) && bestDpe / Math.max(0.001, dpeOf(me, opp, m)) < 2) {
          selected = m;
        }
        if (baitShields && opp.shields > 0 && !moveSelfDebuffing(me.charged[0]) && wouldShield(me, opp, m)) {
          selected = me.charged[0];
        }
      }
    }
    if (me.energy < selected.energy) return null;
    if (moveSelfDebuffing(selected)) {
      const energyToReach = me.energy + Math.floor((100 - me.energy) / Math.max(1, me.c.fast.energy)) * me.c.fast.energy;
      if (me.energy < energyToReach) return null;
    }
    return selected;
  }

  // Earliest-KO plan search. Opponent shields are assumed to block the first
  // charged hits; the plan orders charged moves, fast moves, and farm-down.
  const dpQueue: DpState[] = [
    {
      energy: me.energy,
      oppHealth: opp.hp,
      turn: 0,
      oppShields: opp.shields,
      moves: [],
      attackBuff: 0,
    },
  ];
  const finished: DpState[] = [];
  let stateCount = 0;
  while (dpQueue.length > 0 && stateCount++ < 350) {
    const curr = dpQueue.shift()!;
    curr.attackBuff = Math.max(-4, Math.min(4, curr.attackBuff));
    if (curr.oppHealth <= 0) {
      finished.push(curr);
      break;
    }

    const ready: number[] = [];
    for (const m of me.charged) {
      if (curr.energy >= m.energy) ready.push(0);
      else ready.push(Math.ceil((m.energy - curr.energy) / Math.max(1, me.c.fast.energy)) * fastTurns);
    }

    for (let n = 0; n < me.charged.length; n++) {
      const m = me.charged[n];
      const moveDamage = damageWith(me.c, opp.c, m, me.atkStage + curr.attackBuff, opp.defStage);
      const fastSimDamage = damageWith(me.c, opp.c, me.c.fast, me.atkStage + curr.attackBuff, opp.defStage);
      const movesToFarmDown = Math.ceil(curr.oppHealth / Math.max(1, fastSimDamage));
      insertDpState(dpQueue, {
        energy: curr.energy + me.c.fast.energy * movesToFarmDown,
        oppHealth: 0,
        turn: curr.turn + movesToFarmDown * fastTurns,
        oppShields: curr.oppShields,
        moves: curr.moves,
        attackBuff: curr.attackBuff,
      });

      let attackMult = curr.attackBuff;
      if (m.buffApplyChance === 1 && m.buffTarget === 'self' && m.buffs) {
        attackMult += m.buffs[0];
      }
      if (m.buffApplyChance === 1 && m.buffTarget === 'opponent' && m.buffs) {
        attackMult -= m.buffs[1];
      }
      attackMult = Math.max(-4, Math.min(4, attackMult));

      if (ready[n] === 0) {
        const newOppHealth = curr.oppShields > 0 ? curr.oppHealth - 1 : curr.oppHealth - moveDamage;
        const newShields = curr.oppShields > 0 ? curr.oppShields - 1 : 0;
        insertDpState(dpQueue, {
          energy: curr.energy - m.energy,
          oppHealth: newOppHealth,
          turn: curr.turn + 1,
          oppShields: newShields,
          moves: [...curr.moves, m],
          attackBuff: attackMult,
        });

        if (moveSelfAttackDebuffing(m) && m.buffs && m.buffs[0] < 0 && m.energy * 2 <= 100) {
          const stackedTurns = Math.ceil((m.energy * 2 - curr.energy) / Math.max(1, me.c.fast.energy)) * fastTurns;
          if (stackedTurns > 0) {
            const stackedEnergy = Math.floor(stackedTurns / fastTurns) * me.c.fast.energy + curr.energy - m.energy;
            const stackedHealth =
              curr.oppHealth -
              fastSimDamage * (stackedTurns / fastTurns) -
              (curr.oppShields > 0 ? 1 : moveDamage);
            insertDpState(dpQueue, {
              energy: stackedEnergy,
              oppHealth: stackedHealth,
              turn: curr.turn + stackedTurns + 1,
              oppShields: newShields,
              moves: [...curr.moves, m],
              attackBuff: attackMult,
            });
          }
        }
      } else {
        const fastMovesCount = ready[n] / fastTurns;
        const newEnergy = curr.energy - m.energy + me.c.fast.energy * fastMovesCount;
        const newOppHealth =
          curr.oppHealth - fastSimDamage * fastMovesCount - (curr.oppShields > 0 ? 1 : moveDamage);
        insertDpState(dpQueue, {
          energy: newEnergy,
          oppHealth: newOppHealth,
          turn: curr.turn + ready[n] + 1,
          oppShields: curr.oppShields > 0 ? curr.oppShields - 1 : 0,
          moves: [...curr.moves, m],
          attackBuff: attackMult,
        });
      }
    }
  }

  if (finished.length === 0) return null;
  const finalMoves = finished[0].moves;
  if (finalMoves.length === 0) return null;
  let firstMove = finalMoves[0];

  // Build toward the expensive move in the plan when bait is valuable.
  if (baitShields && opp.shields > 0 && me.charged.length > 1) {
    for (let i = 1; i < me.charged.length; i++) {
      const m = me.charged[i];
      if (me.energy < m.energy && dpeOf(me, opp, m) > dpeOf(me, opp, firstMove)) {
        let bait = true;
        if (dpeOf(me, opp, m) / Math.max(0.001, dpeOf(me, opp, me.charged[0])) <= 1.5 && moveSelfBuffing(me.charged[0])) {
          bait = false;
        }
        if (bait) return null;
      }
    }
  }

  // If the opponent will not shield the larger move, do not waste the bait.
  if (baitShields && opp.shields > 0 && me.charged.length > 1) {
    for (let i = 1; i < me.charged.length; i++) {
      const m = me.charged[i];
      const ratio = dpeOf(me, opp, m) / Math.max(0.001, dpeOf(me, opp, firstMove));
      if (me.energy >= m.energy && ratio > 1.5 && !wouldShield(me, opp, m)) firstMove = m;
    }
  }

  const debuffingMove = finalMoves.some((m) => moveSelfDebuffing(m));
  if (!baitShields || (opp.shields === 0 && !debuffingMove)) {
    finalMoves.sort(
      (a, b) =>
        damageWith(me.c, opp.c, b, me.atkStage, opp.defStage) -
        damageWith(me.c, opp.c, a, me.atkStage, opp.defStage),
    );
    firstMove = finalMoves[0];
  } else if (opp.shields === 0 && debuffingMove) {
    firstMove = finalMoves[0];
  }

  if (opp.shields > 0 && me.charged.length > 1) {
    const c0 = me.charged[0];
    if (c0.energy <= firstMove.energy && dpeOf(me, opp, c0) > dpeOf(me, opp, firstMove) && !moveSelfDebuffing(c0)) {
      firstMove = c0;
    }
  }
  if (
    opp.shields === 0 &&
    me.charged.length > 1 &&
    moveSelfDebuffing(firstMove) &&
    firstMove.energy > 50 &&
    me.hp / me.c.maxHp > 0.5 &&
    damageWith(me.c, opp.c, firstMove, me.atkStage, opp.defStage) / Math.max(1, opp.hp) < 0.8
  ) {
    firstMove = me.charged[0];
  }
  if (
    me.charged.length > 1 &&
    me.charged[0].energy === firstMove.energy &&
    dpeOf(me, opp, me.charged[0]) > dpeOf(me, opp, firstMove) &&
    !moveSelfDebuffing(me.charged[0])
  ) {
    firstMove = me.charged[0];
  }
  if (
    me.charged.length > 1 &&
    me.charged[0].energy - 10 <= firstMove.energy &&
    dpeOf(me, opp, me.charged[0]) > dpeOf(me, opp, firstMove) &&
    moveSelfDebuffing(firstMove) &&
    !moveSelfDebuffing(me.charged[0])
  ) {
    firstMove = me.charged[0];
  }
  if (
    me.charged.length > 1 &&
    me.charged[0].energy - firstMove.energy <= 5 &&
    dpeOf(me, opp, me.charged[0]) > dpeOf(me, opp, firstMove) &&
    moveSelfBuffing(me.charged[0])
  ) {
    firstMove = me.charged[0];
  }
  if (baitShields && opp.shields > 0 && me.charged.length > 1) {
    for (let i = 1; i < me.charged.length; i++) {
      const m = me.charged[i];
      if (me.energy >= m.energy && dpeOf(me, opp, m) > dpeOf(me, opp, firstMove)) {
        if (moveSelfDebuffing(firstMove) && !moveSelfDebuffing(m)) firstMove = m;
      }
    }
  }
  if (opp.shields === 0 && me.charged.length > 1 && moveSelfDebuffing(firstMove)) {
    for (let i = 1; i < me.charged.length; i++) {
      const m = me.charged[i];
      if (dpeOf(me, opp, m) > dpeOf(me, opp, firstMove) && !moveSelfDebuffing(m)) firstMove = m;
    }
  }
  if (opp.shields > 0 && me.charged.length > 1) {
    for (let i = 1; i < me.charged.length; i++) {
      const m = me.charged[i];
      if (moveSelfDebuffing(me.charged[0]) && !moveSelfDebuffing(m)) {
        if (baitShields || opp.hp - damageWith(me.c, opp.c, me.charged[0], me.atkStage, opp.defStage) > 10) {
          if (
            m.energy - me.charged[0].energy <= 10 &&
            dpeOf(me, opp, m) / Math.max(0.001, dpeOf(me, opp, me.charged[0])) > 0.7
          ) {
            firstMove = m;
          }
        }
      }
    }
  }

  // Defer self-debuffing moves until after a survivable opponent charged move.
  if (moveSelfDebuffing(firstMove) && me.shields === 0 && me.energy < 100) {
    const oppBest = bestChargedFor(opp, me);
    if (oppBest && opp.energy >= oppBest.energy && !wouldShield(opp, me, oppBest) && !moveSelfBuffing(me.charged[0])) {
      return null;
    }
  }

  // Stack self-debuffing moves instead of firing them early.
  if (moveSelfDebuffing(firstMove)) {
    const targetEnergy = Math.floor(100 / Math.max(1, firstMove.energy)) * firstMove.energy;
    if (me.energy < targetEnergy) {
      const moveDamage = damageWith(me.c, opp.c, firstMove, me.atkStage, opp.defStage);
      if (
        (opp.hp > moveDamage || opp.shields !== 0) &&
        (me.hp > oppFastDamage * 2 || oppFastTurns - fastTurns > 1)
      ) {
        return null;
      }
    } else if (
      baitShields &&
      opp.shields > 0 &&
      me.charged[0].energy - firstMove.energy <= 10 &&
      !moveSelfDebuffing(me.charged[0])
    ) {
      if (moveSelfBuffing(me.charged[0]) || wouldShield(me, opp, firstMove)) firstMove = me.charged[0];
    }
  }

  if (me.energy < firstMove.energy) return null;
  return firstMove;
}

function applyMoveBuffs(
  mv: SimMoveSpec,
  selfAtk: number,
  selfDef: number,
  oppAtk: number,
  oppDef: number,
): [number, number, number, number] {
  if (!mv.buffs || mv.buffs.length < 2) return [selfAtk, selfDef, oppAtk, oppDef];
  const chance = Number(mv.buffApplyChance ?? 1);
  if (chance < 0.49) return [selfAtk, selfDef, oppAtk, oppDef]; // deterministic: skip low-chance procs in matrix
  const b0 = Number(mv.buffs[0] || 0);
  const b1 = Number(mv.buffs[1] || 0);
  if (mv.buffTarget === 'opponent') {
    return [selfAtk, selfDef, Math.max(-4, Math.min(4, oppAtk + b0)), Math.max(-4, Math.min(4, oppDef + b1))];
  }
  if (mv.buffTarget === 'both') {
    return [
      Math.max(-4, Math.min(4, selfAtk + b0)),
      Math.max(-4, Math.min(4, selfDef + b1)),
      Math.max(-4, Math.min(4, oppAtk + b0)),
      Math.max(-4, Math.min(4, oppDef + b1)),
    ];
  }
  return [Math.max(-4, Math.min(4, selfAtk + b0)), Math.max(-4, Math.min(4, selfDef + b1)), oppAtk, oppDef];
}

export interface SimEvent {
  turn: number;
  side: 'A' | 'B';
  kind: 'fast' | 'charged';
  moveId: string;
  damage: number;
  shielded: boolean;
  hpA: number;
  hpB: number;
  energyA: number;
  energyB: number;
}

export interface MatchupResult {
  winner: 'A' | 'B' | 'tie';
  ratingA: number;
  hpLeftPctA: number;
  hpLeftPctB: number;
  hpLeftA: number;
  hpLeftB: number;
  energyLeftA: number;
  energyLeftB: number;
  turns: number;
  trace?: SimEvent[];
}

export function simulateMatchup(
  a: Combatant,
  b: Combatant,
  opts: {
    shieldsA?: number;
    shieldsB?: number;
    startEnergyA?: number;
    startEnergyB?: number;
    trace?: boolean;
  } = {},
): MatchupResult {
  const makeSide = (c: Combatant, isA: boolean, energy: number, shields: number, opp: Combatant): DuelSide => ({
    c,
    isA,
    hp: c.maxHp,
    energy,
    shields,
    atkStage: 0,
    defStage: 0,
    cooldown: 0,
    hasActed: false,
    faintSource: null,
    pendingFast: null,
    turnsToKO: -1,
    charged: orderedCharged(c, opp),
  });

  const sideA = makeSide(a, true, opts.startEnergyA ?? 0, opts.shieldsA ?? 1, b);
  const sideB = makeSide(b, false, opts.startEnergyB ?? 0, opts.shieldsB ?? 1, a);
  const sides: [DuelSide, DuelSide] = [sideA, sideB];
  const trace: SimEvent[] | undefined = opts.trace ? [] : undefined;
  const usePriority = a.atk !== b.atk;
  const MAX_TURNS = 480; // 240 seconds, matching PvPoke's battle timeout
  let turn = 0;
  let chargedLastTurn = false;

  while (sideA.hp > 0 && sideB.hp > 0 && turn < MAX_TURNS) {
    turn++;
    for (const side of sides) {
      side.cooldown = Math.max(0, side.cooldown - 500);
      side.hasActed = false;
    }

    interface TurnAction {
      side: DuelSide;
      kind: 'fast' | 'charged';
      move: SimMoveSpec;
      priority: number;
      startTurn: number;
    }
    const actions: TurnAction[] = [];

    // PvPoke allows only zero-turn switches on the step after a charged move,
    // so no new attack decision is made on that step. Cooldowns are applied
    // only after both Pokemon decide, so each decision sees the same start-of-
    // step cooldown state.
    const nextCooldowns: [number, number] = [sideA.cooldown, sideB.cooldown];
    if (!chargedLastTurn) {
      for (const side of sides) {
        const opp = side === sideA ? sideB : sideA;
        if (side.hp <= 0 || side.cooldown > 0 || side.hasActed) continue;
        side.hasActed = true;
        const chosen = decideAction(side, opp, turn);
        const idx = side.isA ? 0 : 1;
        if (chosen) {
          nextCooldowns[idx] = side.cooldown + 500;
          actions.push({
            side,
            kind: 'charged',
            move: chosen,
            priority: 10 + (side.c.atk > opp.c.atk ? 1 : 0),
            startTurn: turn,
          });
        } else {
          const fast = side.c.fast;
          nextCooldowns[idx] = side.cooldown + fast.turns * 500;
          side.pendingFast = {
            move: fast,
            startTurn: turn,
            readyTurn: turn + fast.turns - 1,
          };
        }
      }
    }
    sideA.cooldown = nextCooldowns[0];
    sideB.cooldown = nextCooldowns[1];

    // Fast moves land when their cooldown reaches the final turn. A fast move
    // started before a charged move also floats out on the next step.
    for (const side of sides) {
      const pf = side.pendingFast;
      if (!pf || side.hp <= 0) continue;
      if (pf.readyTurn <= turn || (chargedLastTurn && pf.startTurn < turn)) {
        actions.push({ side, kind: 'fast', move: pf.move, priority: 0, startTurn: pf.startTurn });
      }
    }

    actions.sort(
      (x, y) =>
        y.priority - x.priority ||
        x.startTurn - y.startTurn ||
        (x.side === y.side ? 0 : x.side.isA ? -1 : 1),
    );
    let chargedUsed = false;

    for (const action of actions) {
      const me = action.side;
      const opp = me === sideA ? sideB : sideA;
      const move = action.move;

      if (action.kind === 'fast') {
        if (opp.hp < 1) continue;
        if (me.hp < 1 && me.faintSource === 'charged') continue;
        const dmg = damageWith(me.c, opp.c, move, me.atkStage, opp.defStage);
        opp.hp = Math.max(0, opp.hp - dmg);
        if (opp.hp <= 0) opp.faintSource = 'fast';
        me.energy = Math.min(100, me.energy + move.energy);
        me.pendingFast = null;
        if (trace) {
          trace.push({
            turn,
            side: me.isA ? 'A' : 'B',
            kind: 'fast',
            moveId: move.moveId,
            damage: dmg,
            shielded: false,
            hpA: sideA.hp,
            hpB: sideB.hp,
            energyA: sideA.energy,
            energyB: sideB.energy,
          });
        }
        continue;
      }

      if (usePriority && me.hp <= 0 && me.faintSource === 'charged') continue;
      if (me.energy < move.energy) continue;
      me.energy -= move.energy;
      chargedUsed = true;
      let dmg = damageWith(me.c, opp.c, move, me.atkStage, opp.defStage);
      let shielded = false;
      // PvPoke's default shield rule always shields non-buffing charged moves,
      // and asks wouldShield for buff/debuff moves that pass the decision gate.
      const shouldShield = shieldUsesDecision(move) ? wouldShield(me, opp, move) : true;
      if (opp.shields > 0 && shouldShield) {
        opp.shields--;
        dmg = 1;
        shielded = true;
      }
      opp.hp = Math.max(0, opp.hp - dmg);
      if (opp.hp <= 0) opp.faintSource = 'charged';
      if (trace) {
        trace.push({
          turn,
          side: me.isA ? 'A' : 'B',
          kind: 'charged',
          moveId: move.moveId,
          damage: dmg,
          shielded,
          hpA: sideA.hp,
          hpB: sideB.hp,
          energyA: sideA.energy,
          energyB: sideB.energy,
        });
      }
      applyBuffsOnFire(me, opp, move);
    }

    if (chargedUsed) {
      for (const side of sides) side.cooldown = 500;
    }
    chargedLastTurn = chargedUsed;
  }

  const hpA = Math.max(0, sideA.hp);
  const hpB = Math.max(0, sideB.hp);
  const engA = sideA.energy;
  const engB = sideB.energy;
  const pctA = Math.max(0, hpA / a.maxHp);
  const pctB = Math.max(0, hpB / b.maxHp);
  const ratingA = Math.floor(500 * ((b.maxHp - hpB) / b.maxHp) + 500 * (hpA / a.maxHp));
  const ratingB = Math.floor(500 * ((a.maxHp - hpA) / a.maxHp) + 500 * (hpB / b.maxHp));
  const winner = ratingA > ratingB ? 'A' : ratingB > ratingA ? 'B' : 'tie';
  return {
    winner,
    ratingA,
    hpLeftPctA: pctA,
    hpLeftPctB: pctB,
    hpLeftA: hpA,
    hpLeftB: hpB,
    energyLeftA: engA,
    energyLeftB: engB,
    turns: turn,
    trace,
  };
}

// Per-Dex meta pool cache so we only build opponent combatants once per league
const metaCache = new WeakMap<Dex, Map<number | string, Combatant[]>>();

function buildMetaPool(
  dex: Dex,
  capOrCup: number | string,
  limit: number,
  uniqueBase: boolean,
): Combatant[] {
  let byLeague = metaCache.get(dex);
  if (!byLeague) {
    byLeague = new Map();
    metaCache.set(dex, byLeague);
  }
  const cacheKey = `${capOrCup}|${uniqueBase ? 'unique-base' : 'raw'}|${limit}`;
  const cached = byLeague.get(cacheKey);
  if (cached) return cached;

  const list: Combatant[] = [];
  const seen = new Set<string>();
  const seenBase = new Set<string>();
  const rawThreats = (dex.threats.get(capOrCup) || []).map(([sid]) => sid);
  const numCap = typeof capOrCup === 'number' ? capOrCup : 1500;
  const fallbackRows =
    typeof capOrCup === 'number'
      ? (dex.pvpRows.get(capOrCup) || []).map(([sid]) => sid)
      : Array.from(dex.cupPos.get(capOrCup)?.keys() || []);

  // Unique base-species pools may need rows beyond the first raw block to reach the limit.
  const candidates = uniqueBase
    ? [...rawThreats, ...fallbackRows]
    : rawThreats.length >= limit
    ? rawThreats
    : [...rawThreats, ...fallbackRows];

  for (const sid of candidates) {
    if (list.length >= limit) break;
    if (seen.has(sid)) continue;
    const baseSid = sid.replace(/_shadow$/, '');
    if (uniqueBase && seenBase.has(baseSid)) continue;
    seen.add(sid);
    if (uniqueBase) seenBase.add(baseSid);
    const isSh = sid.endsWith('_shadow');
    const sp = dex.byId.get(baseSid) || dex.byId.get(sid);
    if (!sp) continue;

    // Standard PvPoke meta IVs: balanced competitive 5/13/13 for GL/UL/Little or 15/15/15 L50 for ML
    const capVal = typeof capOrCup === 'number' ? capOrCup : numCap;
    let ma = 5;
    let md = 13;
    let ms = 13;
    let mlvl = 50;
    if (capVal >= 10000) {
      ma = 15;
      md = 15;
      ms = 15;
      mlvl = 50;
    } else {
      const b = bestPvpLevel(sp.baseStats, capVal, ma, md, ms);
      mlvl = b ? b[0] : 40;
    }

    list.push(buildCombatant(sp, ma, md, ms, mlvl, isSh, dex, capOrCup));
  }

  byLeague.set(cacheKey, list);
  return list;
}

export function getMetaPool(dex: Dex, capOrCup: number | string, limit = 25): Combatant[] {
  return buildMetaPool(dex, capOrCup, limit, false);
}

/** One deduplicated base-species meta pool. Use this for all team-building evaluations. */
export function getUniqueBaseMetaPool(dex: Dex, capOrCup: number | string, limit = 40): Combatant[] {
  return buildMetaPool(dex, capOrCup, limit, true);
}

function rankOneIvs(sp: PvPokeSpecies, cap: number, dex: Dex): { a: number; d: number; s: number; lvl: number } {
  if (cap >= 10000) return { a: 15, d: 15, s: 15, lvl: 50 };
  const key = `${sp.speciesId}|${cap}`;
  // Trigger spread table cache if missing
  dex.ivRank(sp.speciesId, cap, 0, 15, 15);
  const tbl = dex.spreadCache.get(key);
  let bestKey = '0,15,15';
  let bestVal = -1;
  if (tbl) {
    for (const [k, v] of tbl.prods.entries()) {
      if (v > bestVal) {
        bestVal = v;
        bestKey = k;
      }
    }
  }
  const [ra, rd, rs] = bestKey.split(',').map(Number);
  const lvl = bestPvpLevel(sp.baseStats, cap, ra, rd, rs)?.[0] ?? 40;
  return { a: ra, d: rd, s: rs, lvl };
}

export function analyzeBreakpointsAndCmp(
  combatant: Combatant,
  sp: PvPokeSpecies,
  capOrCup: number | string,
  cap: number,
  dex: Dex,
  metaPool: Combatant[],
): { breakpoints: BreakpointHit[]; cmp_wins: number; cmp_total: number } {
  const r1Iv = rankOneIvs(sp, cap, dex);
  const r1 = buildCombatant(
    sp,
    r1Iv.a,
    r1Iv.d,
    r1Iv.s,
    r1Iv.lvl,
    combatant.sid.endsWith('_shadow'),
    dex,
    capOrCup,
    null,
    {
      fastMoveId: combatant.fast.moveId,
      charged1Id: combatant.charged1.moveId,
      charged2Id: combatant.charged2?.moveId,
    },
  );

  const breakpoints: BreakpointHit[] = [];
  let cmpWins = 0;

  for (const opp of metaPool) {
    if (combatant.atk > opp.atk) cmpWins++;

    // CMP Flip vs Rank 1
    const r1Cmp = r1.atk > opp.atk;
    const youCmp = combatant.atk > opp.atk;
    if (youCmp !== r1Cmp && breakpoints.length < 14) {
      breakpoints.push({
        opponent: opp.name,
        type: 'cmp_flip',
        move: 'Charged Priority',
        yours: Math.round(combatant.atk * 10) / 10,
        rank1: Math.round(r1.atk * 10) / 10,
        delta_pct: Math.round(((combatant.atk - r1.atk) / Math.max(1, r1.atk)) * 1000) / 10,
        note: youCmp ? `Wins CMP tie vs ${opp.name}` : `Loses CMP tie vs Rank 1`,
      });
    }

    // Attack Breakpoint on fast move
    const dYou = calcMoveDmg(combatant.fast, combatant, opp, 0, 0);
    const dR1 = calcMoveDmg(r1.fast, r1, opp, 0, 0);
    if (dYou !== dR1 && breakpoints.length < 14) {
      const diffPct = Math.round(((dYou - dR1) / Math.max(1, dR1)) * 1000) / 10;
      breakpoints.push({
        opponent: opp.name,
        type: 'atk_breakpoint',
        move: combatant.fast.name,
        yours: dYou,
        rank1: dR1,
        delta_pct: diffPct,
        note:
          dYou > dR1
            ? `+${dYou - dR1} fast dmg/hit vs Rank 1 (+${diffPct}%)`
            : `${dYou - dR1} fast dmg/hit vs Rank 1 (${diffPct}%)`,
      });
    }

    // Defense Bulkpoint against opponent's fast move
    const inYou = calcMoveDmg(opp.fast, opp, combatant, 0, 0);
    const inR1 = calcMoveDmg(opp.fast, opp, r1, 0, 0);
    if (inYou !== inR1 && breakpoints.length < 14) {
      const diffPct = Math.round(((inR1 - inYou) / Math.max(1, inR1)) * 1000) / 10;
      breakpoints.push({
        opponent: opp.name,
        type: 'def_bulkpoint',
        move: opp.fast.name,
        yours: inYou,
        rank1: inR1,
        delta_pct: diffPct,
        note:
          inYou < inR1
            ? `Takes ${inR1 - inYou} less dmg/hit from ${opp.fast.name}`
            : `Takes ${inYou - inR1} more dmg/hit than Rank 1`,
      });
    }
  }

  // Sort beneficial gains first
  breakpoints.sort((a, b) => Math.abs(b.delta_pct) - Math.abs(a.delta_pct));
  return {
    breakpoints: breakpoints.slice(0, 8),
    cmp_wins: cmpWins,
    cmp_total: metaPool.length,
  };
}

export function evaluatePvpBattleMatrix(
  sp: PvPokeSpecies,
  a: number,
  d: number,
  s: number,
  level: number,
  isShadow: boolean,
  capOrCup: number | string,
  cap: number,
  leagueName: string,
  dex: Dex,
  mon?: MonModel | null,
  overrideIds?: { fastMoveId?: string; charged1Id?: string; charged2Id?: string },
): PvpBattleSummary {
  const combatant = buildCombatant(sp, a, d, s, level, isShadow, dex, capOrCup, mon, overrideIds);
  const metaPool = getMetaPool(dex, capOrCup, 25);

  if (metaPool.length === 0) {
    return {
      cap,
      league: leagueName,
      win_rate_0v0: 50,
      win_rate_1v1: 50,
      win_rate_2v2: 50,
      avg_rating_1v1: 500,
      key_wins: [],
      key_losses: [],
      moves_used: [combatant.fast.name, combatant.charged1.name, combatant.charged2?.name || ''].filter(Boolean),
      used_current_moves: combatant.usedCurrentMoves,
      breakpoints: [],
      cmp_wins: 0,
      cmp_total: 0,
    };
  }

  let wins0 = 0;
  let wins1 = 0;
  let wins2 = 0;
  let ratingSum1 = 0;
  const oppRatings: { name: string; rating: number }[] = [];

  for (const opp of metaPool) {
    const r0 = simulateMatchup(combatant, opp, { shieldsA: 0, shieldsB: 0 });
    const r1 = simulateMatchup(combatant, opp, { shieldsA: 1, shieldsB: 1 });
    const r2 = simulateMatchup(combatant, opp, { shieldsA: 2, shieldsB: 2 });
    if (r0.winner === 'A') wins0++;
    if (r1.winner === 'A') wins1++;
    if (r2.winner === 'A') wins2++;
    ratingSum1 += r1.ratingA;
    oppRatings.push({ name: opp.name, rating: r1.ratingA });
  }

  oppRatings.sort((x, y) => y.rating - x.rating);
  const key_wins = oppRatings.filter((x) => x.rating > 510).slice(0, 4).map((x) => x.name);
  const key_losses = oppRatings
    .filter((x) => x.rating < 490)
    .reverse()
    .slice(0, 4)
    .map((x) => x.name);

  const bp = analyzeBreakpointsAndCmp(combatant, sp, capOrCup, cap, dex, metaPool);

  return {
    cap,
    league: leagueName,
    win_rate_0v0: Math.round((wins0 * 1000) / metaPool.length) / 10,
    win_rate_1v1: Math.round((wins1 * 1000) / metaPool.length) / 10,
    win_rate_2v2: Math.round((wins2 * 1000) / metaPool.length) / 10,
    avg_rating_1v1: Math.round(ratingSum1 / metaPool.length),
    key_wins,
    key_losses,
    moves_used: [combatant.fast.name, combatant.charged1.name, combatant.charged2?.name || ''].filter(Boolean),
    used_current_moves: combatant.usedCurrentMoves,
    breakpoints: bp.breakpoints,
    cmp_wins: bp.cmp_wins,
    cmp_total: bp.cmp_total,
  };
}

// ============================================================
// A:4 — LEAD / SAFE SWAP / CLOSER + ARCHETYPE TEAM BATTLE SIM
// ============================================================
export function scoreTeamBattleCoverage(
  members: { m: MonModel; targetSid: string; targetLvl: number; movePlan?: TeamMovePlan }[],
  capOrCup: number | string,
  dex: Dex,
  poolOverride?: Combatant[],
): {
  win0v0: number;
  win1v1: number;
  win2v2: number;
  archetype: string;
  rolesByUid: Map<string, { battle_role: 'lead' | 'safe_swap' | 'closer'; switch_win_rate: number }>;
  memberMetrics: Map<string, { win0: number; win1: number; winSwitch: number }>;
  holes: string[];
  poolSize: number;
} {
  // Team building passes the exact same unique base-species pool used for scoring.
  const pool = poolOverride ?? getUniqueBaseMetaPool(dex, capOrCup, 25);
  const combatants: { m: MonModel; c: Combatant; win0: number; win1: number; winSwitch: number }[] = [];

  for (const mem of members) {
    const baseSid = mem.targetSid.replace(/_shadow$/, '');
    const sp = dex.byId.get(baseSid) || mem.m.species;
    if (!sp) continue;
    const override = mem.movePlan?.move_ids;
    const useStrictPlan = Boolean(override && override.fastMoveId && override.charged1Id);
    const c = buildCombatant(
      sp,
      mem.m.a,
      mem.m.d,
      mem.m.s,
      mem.targetLvl,
      mem.m.is_shadow,
      dex,
      capOrCup,
      mem.m,
      useStrictPlan ? override : undefined,
      useStrictPlan,
    );
    let w0 = 0;
    let w1 = 0;
    let wSw = 0;
    const fastEnergyLead = c.fast.energy;
    for (const opp of pool) {
      if (simulateMatchup(c, opp, { shieldsA: 0, shieldsB: 0 }).winner === 'A') w0++;
      if (simulateMatchup(c, opp, { shieldsA: 1, shieldsB: 1 }).winner === 'A') w1++;
      if (
        simulateMatchup(c, opp, {
          shieldsA: 1,
          shieldsB: 1,
          startEnergyA: fastEnergyLead,
          startEnergyB: 0,
        }).winner === 'A'
      ) {
        wSw++;
      }
    }
    combatants.push({
      m: mem.m,
      c,
      win0: pool.length ? (100 * w0) / pool.length : 50,
      win1: pool.length ? (100 * w1) / pool.length : 50,
      winSwitch: pool.length ? (100 * wSw) / pool.length : 50,
    });
  }

  let teamW0 = 0;
  let teamW1 = 0;
  let teamW2 = 0;
  const holes: string[] = [];

  for (const opp of pool) {
    let any0 = false;
    let any1 = false;
    let any2 = false;
    for (const item of combatants) {
      if (!any0 && simulateMatchup(item.c, opp, { shieldsA: 0, shieldsB: 0 }).winner === 'A') any0 = true;
      if (!any1 && simulateMatchup(item.c, opp, { shieldsA: 1, shieldsB: 1 }).winner === 'A') any1 = true;
      if (!any2 && simulateMatchup(item.c, opp, { shieldsA: 2, shieldsB: 2 }).winner === 'A') any2 = true;
    }
    if (any0) teamW0++;
    if (any1) teamW1++;
    else holes.push(opp.name);
    if (any2) teamW2++;
  }

  // Assign fallback roles. Team recommendations use assignTeamRoles() with all six orders instead.
  const rolesByUid = new Map<string, { battle_role: 'lead' | 'safe_swap' | 'closer'; switch_win_rate: number }>();
  const memberMetrics = new Map<string, { win0: number; win1: number; winSwitch: number }>();
  for (const x of combatants) {
    memberMetrics.set(x.m.uid, {
      win0: Math.round(x.win0 * 10) / 10,
      win1: Math.round(x.win1 * 10) / 10,
      winSwitch: Math.round(x.winSwitch * 10) / 10,
    });
  }
  if (combatants.length === 3) {
    const sortedBySwitch = [...combatants].sort((a, b) => b.winSwitch - a.winSwitch);
    const swapPick = sortedBySwitch[0];
    const remaining = combatants.filter((x) => x.m.uid !== swapPick.m.uid);
    remaining.sort((a, b) => b.win0 - a.win0);
    const closerPick = remaining[0];
    const leadPick = remaining[1];

    rolesByUid.set(leadPick.m.uid, {
      battle_role: 'lead',
      switch_win_rate: Math.round(leadPick.winSwitch * 10) / 10,
    });
    rolesByUid.set(swapPick.m.uid, {
      battle_role: 'safe_swap',
      switch_win_rate: Math.round(swapPick.winSwitch * 10) / 10,
    });
    rolesByUid.set(closerPick.m.uid, {
      battle_role: 'closer',
      switch_win_rate: Math.round(closerPick.winSwitch * 10) / 10,
    });
  } else {
    combatants.forEach((x, idx) => {
      rolesByUid.set(x.m.uid, {
        battle_role: idx === 0 ? 'lead' : idx === 1 ? 'safe_swap' : 'closer',
        switch_win_rate: Math.round(x.winSwitch * 10) / 10,
      });
    });
  }

  // Archetype classification (ABC vs ABB)
  const typeCounts = new Map<string, number>();
  for (const item of combatants) {
    for (const t of new Set(item.c.types)) {
      if (t && t !== 'none') typeCounts.set(t, (typeCounts.get(t) || 0) + 1);
    }
  }
  const sharedType = Array.from(typeCounts.entries()).find(([, cnt]) => cnt >= 2);
  let archetype = 'ABC Balanced';
  if (sharedType) {
    const [shT, cnt] = sharedType;
    if (cnt >= 3) archetype = `AAA (${shT.toUpperCase()})`;
    else archetype = `ABB (Dual ${shT.charAt(0).toUpperCase() + shT.slice(1)})`;
  }

  return {
    win0v0: pool.length ? Math.round((teamW0 * 1000) / pool.length) / 10 : 0,
    win1v1: pool.length ? Math.round((teamW1 * 1000) / pool.length) / 10 : 0,
    win2v2: pool.length ? Math.round((teamW2 * 1000) / pool.length) / 10 : 0,
    archetype,
    rolesByUid,
    memberMetrics,
    holes: holes.slice(0, 6),
    poolSize: pool.length,
  };
}

// ============================================================
// PVPOKE TEAM BUILDER GRADING FORMULA
// (TeamInterface.js + TeamRanker.js + Pokemon.js)
// ============================================================
export function pvpokeLetterGrade(value: number, goal: number): string {
  const pct = goal > 0 ? value / goal : 0;
  if (pct >= 0.9) return 'A';
  if (pct >= 0.8) return 'B';
  if (pct >= 0.7) return 'C';
  if (pct >= 0.6) return 'D';
  return 'F';
}

export function calculatePvPokeConsistency(combatant: Combatant): number {
  const fast = combatant.fast;
  const charged = [combatant.charged1, combatant.charged2].filter((c): c is SimMoveSpec => Boolean(c));
  if (charged.length <= 1) return 100;

  const fastStab = combatant.types.includes(fast.type) ? STAB : 1.0;
  const fastDmg = fast.power * fastStab;
  const cMeta = charged.map((c) => {
    const cStab = combatant.types.includes(c.type) ? STAB : 1.0;
    const isSelfDebuff = Boolean(
      c.buffs &&
        c.buffTarget === 'self' &&
        Number(c.buffApplyChance ?? 1) >= 0.5 &&
        ((c.buffs[0] || 0) < 0 || (c.buffs[1] || 0) < 0),
    );
    const isSelfAtkDebuff = Boolean(
      c.buffs &&
        c.buffTarget === 'self' &&
        Number(c.buffApplyChance ?? 1) >= 0.5 &&
        (c.buffs[0] || 0) < 0,
    );
    const isSelfBuff = Boolean(
      c.buffs &&
        c.buffTarget === 'self' &&
        Number(c.buffApplyChance ?? 1) >= 0.5 &&
        ((c.buffs[0] || 0) > 0 || (c.buffs[1] || 0) > 0),
    );
    return {
      move: c,
      damage: c.power * cStab,
      isSelfDebuff,
      isSelfAtkDebuff,
      isSelfBuff,
    };
  });

  const scenarios: [number, number][] = [[1, 1]];
  if (cMeta[0].move.type !== cMeta[1].move.type) {
    scenarios.push([0.625, 1], [1, 0.625]);
  }

  let consistencyScore = 1;
  for (const eff of scenarios) {
    const scored = [...cMeta]
      .sort((a, b) => (a.move.name > b.move.name ? -1 : b.move.name > a.move.name ? 1 : 0))
      .map((item, idx) => {
        const mult =
          idx < 2
            ? eff[idx]
            : item.move.type === cMeta[0].move.type
            ? eff[0]
            : item.move.type === cMeta[1].move.type
            ? eff[1]
            : 1;
        return {
          ...item,
          dpe: (item.damage / Math.max(1, item.move.energy)) * mult,
        };
      });

    scored.sort((a, b) => b.dpe - a.dpe);
    if (scored[scored.length - 1].move.moveId === 'POWER_UP_PUNCH') {
      scored[scored.length - 1].dpe *= 2;
      scored.sort((a, b) => b.dpe - a.dpe);
    }

    const top = scored[0];
    const sec = scored[1];
    const cycleFastMoves = Math.ceil(top.move.energy / Math.max(1, fast.energy));
    let cycleFastDamage = fastDmg * cycleFastMoves;
    const cycleDamage = cycleFastDamage + top.damage;

    if (fast.type === top.move.type) cycleFastDamage *= eff[0];
    else if (fast.type === sec.move.type) cycleFastDamage *= eff[1];

    let factor = 1;
    const baitDependent =
      top.move.energy > sec.move.energy ||
      (top.move.energy === sec.move.energy && sec.move.moveId === 'ACID_SPRAY') ||
      (top.isSelfAtkDebuff && !sec.isSelfDebuff && sec.move.energy - top.move.energy <= 10) ||
      (top.isSelfDebuff && top.move.energy > 50 && !sec.isSelfDebuff && sec.move.energy - top.move.energy <= 10);

    if (baitDependent && cycleDamage > 0 && top.dpe > 0) {
      factor = cycleFastDamage / cycleDamage + (top.damage / cycleDamage) * (sec.dpe / top.dpe);
      if (sec.move.energy < top.move.energy && top.move.energy > 30 && !top.isSelfBuff) {
        factor += (1 - factor) * ((sec.move.energy - 30) / (top.move.energy - 30)) * 0.5;
      } else if (sec.move.energy < top.move.energy && top.move.energy > 20 && top.isSelfBuff) {
        factor += (1 - factor) * ((sec.move.energy - 20) / (top.move.energy - 20));
      }
    }

    let buffChanceFactor = 0;
    for (const item of scored) {
      const m = item.move;
      const chance = Number(m.buffApplyChance ?? 0);
      if (m.buffs && m.buffs.length >= 2 && chance < 1 && chance > 0.15) {
        const buffStages = Math.abs(m.buffs[0] || 0) + Math.abs(m.buffs[1] || 0);
        const buffCons = 0.5 + Math.abs(0.5 - chance);
        const buffsAsDamage = item.damage + buffStages * 25 * (1 - buffCons);
        buffChanceFactor += buffsAsDamage > 0 ? item.damage / buffsAsDamage : 1;
      } else {
        buffChanceFactor += 1;
      }
    }
    buffChanceFactor /= scored.length;
    consistencyScore *= Math.max(0, Math.min(1, factor)) * buffChanceFactor;
  }

  consistencyScore = Math.pow(Math.max(0, consistencyScore), 1 / scenarios.length);
  const moveIds = new Set(charged.map((c) => c.moveId));
  if (moveIds.has('POWER_UP_PUNCH')) consistencyScore *= 0.85;
  if (moveIds.has('LUNGE')) consistencyScore *= 0.85;
  if (moveIds.has('FEATHER_DANCE')) consistencyScore *= 0.75;
  if (moveIds.has('BUBBLE_BEAM')) consistencyScore *= 0.75;

  return Math.round(consistencyScore * 1000) / 10;
}

export interface PvPokeTeamOverview {
  score: number;
  grade: string;
  threatScore: number;
  /** Legacy name; same value as weightedMatchupQualityGrade. */
  coverageGrade: string;
  bulkGrade: string;
  safetyGrade: string;
  consistencyGrade: string;
  /** Legacy name; same value as weightedMatchupQualityPct. */
  coveragePct: number;
  /** Weighted win-margin quality from 1-shield member matchups. Formula unchanged. */
  weightedMatchupQualityPct: number;
  weightedMatchupQualityGrade: string;
  /** Unweighted percentage of unique-base opponents where at least one member wins a 1-shield matchup. */
  metaCoveragePct: number;
  /** Same meta coverage, weighted by the existing rank-decayed meta weights. */
  weightedMetaCoveragePct: number;
  metaCoverageAnswered: number;
  metaCoverageTotal: number;
  metaCoverageUnanswered: number;
  metaCoverageByAnswerCount: { one: number; two: number; three: number };
  bulkPct: number;
  safetyScore: number;
  consistencyScore: number;
  avgBulk: number;
  bulkGoal: number;
  topThreats: { name: string; sid: string; rating: number; rank: number; beatenBy: string[]; beats: string[]; answers?: number; weight?: number }[];
  answerRows: TeamAnswerRow[];
  answerCounts: { excellent: number; good: number; fragile: number; uncovered: number; tie_matchups: number; tie_rows: number };
  sharedWeaknesses: TeamSharedWeakness[];
  matchupBands: Record<MatchupBand, number>;
  sharedWeaknessPenalty: number;
  /** Legacy alias of weightedMatchupQualityPct. */
  weightedCoveragePct: number;
  metaWeightSource: string;
  metaWeightNote: string;
  metaWeightActualUsage: boolean;
  poolSize: number;
}

export interface PvPokeTeamPrecomputed {
  metaPool: Combatant[];
  metaBaseSids: string[];
  metaRanks: number[];
  isMetaFlags: boolean[];
  metaWeights: number[];
  metaWeightSource: string;
  metaWeightNote: string;
  metaWeightActualUsage: boolean;
  // oppRatings[candIdx][oppIdx], oppScores[candIdx][oppIdx]
  oppRatings: Float64Array[];
  oppScores: Float64Array[];
  bulks: number[];
  safeties: number[];
  consistencies: number[];
  /** Per-candidate 0-shield win percentage against the same meta pool (role scoring input). */
  roleWin0?: number[];
  /** Per-candidate safe-switch win percentage against the same meta pool (role scoring input). */
  roleWinSwitch?: number[];
}

export function precomputePvPokeCandidateMatrix(
  candidates: Combatant[],
  capOrCup: number | string,
  dex: Dex,
  limit = 40,
  weightInfo?: ThreatWeightInfo,
): PvPokeTeamPrecomputed {
  const metaPool = getUniqueBaseMetaPool(dex, capOrCup, limit);
  const rawThreats = dex.threats.get(capOrCup) || [];
  const metaSet = new Set<string>();
  const rankBySid = new Map<string, number>();
  for (const [sid, rk] of rawThreats) {
    metaSet.add(sid);
    metaSet.add(sid.replace(/_shadow$/, ''));
    if (!rankBySid.has(sid)) rankBySid.set(sid, rk);
  }

  const metaBaseSids = metaPool.map((opp) => opp.sid.replace(/_shadow$/, ''));
  const metaRanks = metaPool.map((opp, idx) => rankBySid.get(opp.sid) ?? idx + 1);
  const isMetaFlags = metaPool.map(
    (opp) => metaSet.size === 0 || metaSet.has(opp.sid) || metaSet.has(opp.sid.replace(/_shadow$/, '')),
  );
  const winfo = weightInfo || dex.getThreatWeights(capOrCup);
  const rawMetaWeights = metaPool.map((opp) => {
    const exact = winfo.weightsBySid.get(opp.sid);
    const base = winfo.weightsBySid.get(opp.sid.replace(/_shadow$/, ''));
    const w = exact ?? base ?? 1;
    return Number.isFinite(w) && w > 0 ? w : 0;
  });
  const weightSum = rawMetaWeights.reduce((s, w) => s + w, 0);
  const metaWeights = weightSum > 0 ? rawMetaWeights.map((w) => w / weightSum) : metaPool.map(() => 1 / Math.max(1, metaPool.length));

  const oppRatings: Float64Array[] = [];
  const oppScores: Float64Array[] = [];
  const bulks: number[] = [];
  const safeties: number[] = [];
  const consistencies: number[] = [];
  const roleWin0: number[] = [];
  const roleWinSwitch: number[] = [];

  for (const mem of candidates) {
    const rArr = new Float64Array(metaPool.length);
    const sArr = new Float64Array(metaPool.length);
    let w0 = 0;
    let wSwitch = 0;
    const fastEnergyLead = mem.fast.energy;

    for (let o = 0; o < metaPool.length; o++) {
      const opp = metaPool[o];
      const res = simulateMatchup(opp, mem, { shieldsA: 1, shieldsB: 1 });
      const oppRating = Math.floor((res.hpLeftPctA + (1 - res.hpLeftPctB)) * 500);
      let sc = oppRating > 500 ? 500 + Math.pow(oppRating - 500, 0.75) : oppRating / 2;
      if (sc > 500) {
        sc += isMetaFlags[o] ? (1000 - sc) * 0.85 : -(sc - 500) * 0.15;
      }
      rArr[o] = oppRating;
      sArr[o] = sc;
      if (simulateMatchup(mem, opp, { shieldsA: 0, shieldsB: 0 }).winner === 'A') w0++;
      if (
        simulateMatchup(mem, opp, {
          shieldsA: 1,
          shieldsB: 1,
          startEnergyA: fastEnergyLead,
          startEnergyB: 0,
        }).winner === 'A'
      ) {
        wSwitch++;
      }
    }

    oppRatings.push(rArr);
    oppScores.push(sArr);
    bulks.push(mem.def * mem.maxHp);
    const roles = dex.roleScores(capOrCup, mem.sid);
    safeties.push(roles.switches ?? 60);
    consistencies.push(calculatePvPokeConsistency(mem));
    roleWin0.push(metaPool.length > 0 ? (100 * w0) / metaPool.length : 50);
    roleWinSwitch.push(metaPool.length > 0 ? (100 * wSwitch) / metaPool.length : 50);
  }

  return {
    metaPool,
    metaBaseSids,
    metaRanks,
    isMetaFlags,
    metaWeights,
    metaWeightSource: winfo.source,
    metaWeightNote: winfo.note,
    metaWeightActualUsage: winfo.actualUsage,
    oppRatings,
    oppScores,
    bulks,
    safeties,
    consistencies,
    roleWin0,
    roleWinSwitch,
  };
}

export function scorePrecomputedTriplePvPoke(
  indices: number[],
  members: Combatant[],
  pre: PvPokeTeamPrecomputed,
  cap: number,
  cupKey?: string,
): PvPokeTeamOverview {
  const nMem = indices.length;
  const nOpp = pre.metaPool.length;

  let bulkGoal = BULK_GOAL[cap] ?? 22000;
  if (cap === 2500 && cupKey === 'premier') bulkGoal = 33000;

  let avgBulk = 0;
  let avgSafety = 0;
  let avgConsistency = 0;
  for (const idx of indices) {
    avgBulk += pre.bulks[idx];
    avgSafety += pre.safeties[idx];
    avgConsistency += pre.consistencies[idx];
  }
  avgBulk = nMem > 0 ? avgBulk / nMem : 0;
  avgSafety = nMem > 0 ? avgSafety / nMem : 60;
  avgConsistency = nMem > 0 ? avgConsistency / nMem : 60;

  const bulkGrade = pvpokeLetterGrade(avgBulk, bulkGoal);
  const safetyGrade = pvpokeLetterGrade(avgSafety, 98);
  const consistencyGrade = pvpokeLetterGrade(avgConsistency, 98);

  if (nOpp === 0 || nMem === 0) {
    return {
      score: 65,
      grade: pvpokeLetterGrade(65, 100),
      threatScore: 650,
      coverageGrade: 'C',
      bulkGrade,
      safetyGrade,
      consistencyGrade,
      coveragePct: 65,
      weightedMatchupQualityPct: 65,
      weightedMatchupQualityGrade: 'C',
      metaCoveragePct: 0,
      weightedMetaCoveragePct: 0,
      metaCoverageAnswered: 0,
      metaCoverageTotal: 0,
      metaCoverageUnanswered: 0,
      metaCoverageByAnswerCount: { one: 0, two: 0, three: 0 },
      bulkPct: Math.min(100, Math.round((avgBulk / bulkGoal) * 100)),
      safetyScore: Math.round(avgSafety * 10) / 10,
      consistencyScore: Math.round(avgConsistency * 10) / 10,
      avgBulk: Math.round(avgBulk),
      bulkGoal,
      topThreats: [],
      answerRows: [],
      answerCounts: { excellent: 0, good: 0, fragile: 0, uncovered: 0, tie_matchups: 0, tie_rows: 0 },
      sharedWeaknesses: [],
      matchupBands: { comfortable_win: 0, close_win: 0, tie: 0, close_loss: 0, heavy_loss: 0 },
      sharedWeaknessPenalty: 0,
      weightedCoveragePct: 65,
      metaWeightSource: pre.metaWeightSource,
      metaWeightNote: pre.metaWeightNote,
      metaWeightActualUsage: pre.metaWeightActualUsage,
      poolSize: 0,
    };
  }

  const oppSummaries: { o: number; rating: number; score: number; weight: number }[] = [];
  for (let o = 0; o < nOpp; o++) {
    let rSum = 0;
    let sSum = 0;
    for (const idx of indices) {
      rSum += pre.oppRatings[idx][o];
      sSum += pre.oppScores[idx][o];
    }
    oppSummaries.push({
      o,
      rating: Math.floor(rSum / nMem),
      score: sSum / nMem,
      weight: pre.metaWeights[o] ?? 1 / Math.max(1, nOpp),
    });
  }
  oppSummaries.sort((a, b) => b.score - a.score);

  const bandOf = (oppRating: number): MatchupBand =>
    oppRating <= 350
      ? 'comfortable_win'
      : oppRating < 500
      ? 'close_win'
      : oppRating === 500
      ? 'tie'
      : oppRating <= 650
      ? 'close_loss'
      : 'heavy_loss';

  const pickedBaseSids = new Set<string>();
  let threatSum = 0;
  let threatCount = 0;
  const topThreats: PvPokeTeamOverview['topThreats'] = [];
  const answerRows: TeamAnswerRow[] = [];
  const sharedWeaknesses: TeamSharedWeakness[] = [];
  const answerCounts = { excellent: 0, good: 0, fragile: 0, uncovered: 0, tie_matchups: 0, tie_rows: 0 };
  const matchupBands: Record<MatchupBand, number> = { comfortable_win: 0, close_win: 0, tie: 0, close_loss: 0, heavy_loss: 0 };
  let weightedQuality = 0;
  let weightSum = 0;
  let sharedWeightedSeverity = 0;
  let metaCoverageAnswered = 0;
  let metaCoverageTotal = 0;
  let metaAnsweredWeight = 0;
  const metaCoverageByAnswerCount = { one: 0, two: 0, three: 0 };

  for (const item of oppSummaries) {
    const opp = pre.metaPool[item.o];
    const baseSid = pre.metaBaseSids[item.o];
    const alreadyUsed = pickedBaseSids.has(baseSid);
    const memberResults = indices.map((idx, pos) => {
      const r = pre.oppRatings[idx][item.o];
      const winner: 'member' | 'opponent' | 'tie' = r < 500 ? 'member' : r > 500 ? 'opponent' : 'tie';
      return {
        uid: members[pos]?.uid || String(pos),
        name: members[pos]?.name || `Member ${pos + 1}`,
        opponent_rating: r,
        winner,
        band: bandOf(r),
      };
    });
    const answers = memberResults.filter((m) => m.winner === 'member').length;
    const ties = memberResults.filter((m) => m.winner === 'tie').length;
    const losses = memberResults.filter((m) => m.winner === 'opponent').length;
    const coverage: TeamAnswerRow['coverage'] =
      answers >= 3 ? 'excellent' : answers === 2 ? 'good' : answers === 1 ? 'fragile' : 'uncovered';

    if (!alreadyUsed) {
      pickedBaseSids.add(baseSid);
      const row: TeamAnswerRow = {
        name: opp.name,
        sid: baseSid,
        rank: pre.metaRanks[item.o],
        weight: item.weight,
        answers,
        ties,
        losses,
        coverage,
        members: memberResults,
      };
      answerRows.push(row);
      answerCounts[coverage]++;
      answerCounts.tie_rows += ties > 0 ? 1 : 0;
      answerCounts.tie_matchups += ties;
      for (const mr of memberResults) matchupBands[mr.band]++;

      // Meta Coverage: a team answer needs at least one 1-shield win. Ties are not wins.
      metaCoverageTotal++;
      if (answers >= 1) {
        metaCoverageAnswered++;
        metaAnsweredWeight += item.weight;
        if (answers === 1) metaCoverageByAnswerCount.one++;
        else if (answers === 2) metaCoverageByAnswerCount.two++;
        else metaCoverageByAnswerCount.three++;
      }

      const qualities = memberResults
        .map((mr) => Math.max(0, Math.min(1, (500 - mr.opponent_rating) / 500)))
        .sort((a, b) => b - a);
      const teamQuality = Math.min(1, (qualities[0] || 0) + 0.2 * (qualities[1] || 0) + 0.1 * (qualities[2] || 0));
      weightedQuality += item.weight * teamQuality;
      weightSum += item.weight;

      // A shared weakness means all three members lose. A tie is not a loss.
      if (answers === 0 && ties === 0) {
        sharedWeaknesses.push({
          name: opp.name,
          sid: baseSid,
          rank: pre.metaRanks[item.o],
          weight: item.weight,
          members: memberResults,
        });
        const avgOpp = memberResults.reduce((s, mr) => s + mr.opponent_rating, 0) / Math.max(1, memberResults.length);
        const severity = Math.max(0.25, Math.min(1, (avgOpp - 400) / 500));
        sharedWeightedSeverity += item.weight * severity;
      }
    }

    if (threatCount < 6 && !alreadyUsed) {
      threatSum += item.rating;
      threatCount++;
    }
    if (item.rating > 500 && topThreats.length < 8 && !alreadyUsed) {
      const beats: string[] = [];
      const beatenBy: string[] = [];
      for (let mPos = 0; mPos < indices.length; mPos++) {
        const r = pre.oppRatings[indices[mPos]][item.o];
        if (r < 485) beats.push(members[mPos].name);
        else if (r > 515) beatenBy.push(members[mPos].name);
      }
      topThreats.push({
        name: opp.name,
        sid: opp.sid,
        rating: item.rating,
        rank: pre.metaRanks[item.o],
        beats,
        beatenBy,
        answers,
        weight: item.weight,
      });
    }
    if (pickedBaseSids.size >= nOpp) break;
  }

  const threatScore = threatCount > 0 ? Math.round(threatSum / Math.max(1, threatCount)) : 700;
  const weightedCoverage = weightSum > 0 ? weightedQuality / weightSum : 0;
  const coveragePct = Math.round(Math.max(0, Math.min(100, weightedCoverage * 100)) * 10) / 10;
  const coverageVal = (coveragePct / 100) * 680;
  const coverageGrade = pvpokeLetterGrade(coveragePct, 100);
  const metaCoveragePct = metaCoverageTotal > 0 ? Math.round((metaCoverageAnswered / metaCoverageTotal) * 1000) / 10 : 0;
  const weightedMetaCoveragePct = weightSum > 0 ? Math.round((metaAnsweredWeight / weightSum) * 1000) / 10 : 0;
  sharedWeaknesses.sort(
    (a, b) => b.weight * (1 + (300 - Math.min(300, b.rank)) / 300) - a.weight * (1 + (300 - Math.min(300, a.rank)) / 300),
  );
  const sharedWeaknessPenalty = weightSum > 0 ? Math.min(25, Math.round((sharedWeightedSeverity / weightSum) * 30 * 10) / 10) : 0;

  const bulkPct = Math.min(100, Math.round((avgBulk / bulkGoal) * 100));
  const covRatio = Math.max(0, Math.min(1.05, coveragePct / 100));
  const bulkRatio = Math.max(0, Math.min(1.05, avgBulk / bulkGoal));
  const safetyRatio = Math.max(0, Math.min(1.05, avgSafety / 98));
  const consRatio = Math.max(0, Math.min(1.05, avgConsistency / 98));

  const baseScore = Math.min(100, (covRatio * 0.4 + bulkRatio * 0.2 + safetyRatio * 0.2 + consRatio * 0.2) * 100);
  const score = Math.max(0, Math.round((baseScore - sharedWeaknessPenalty) * 10) / 10);

  return {
    score,
    grade: pvpokeLetterGrade(score, 100),
    threatScore,
    coverageGrade,
    bulkGrade,
    safetyGrade,
    consistencyGrade,
    coveragePct,
    weightedMatchupQualityPct: coveragePct,
    weightedMatchupQualityGrade: coverageGrade,
    metaCoveragePct,
    weightedMetaCoveragePct,
    metaCoverageAnswered,
    metaCoverageTotal,
    metaCoverageUnanswered: metaCoverageTotal - metaCoverageAnswered,
    metaCoverageByAnswerCount,
    bulkPct,
    safetyScore: Math.round(avgSafety * 10) / 10,
    consistencyScore: Math.round(avgConsistency * 10) / 10,
    avgBulk: Math.round(avgBulk),
    bulkGoal,
    topThreats,
    answerRows,
    answerCounts,
    sharedWeaknesses,
    matchupBands,
    sharedWeaknessPenalty,
    weightedCoveragePct: coveragePct,
    metaWeightSource: pre.metaWeightSource,
    metaWeightNote: pre.metaWeightNote,
    metaWeightActualUsage: pre.metaWeightActualUsage,
    poolSize: pickedBaseSids.size,
  };
}

export interface EvaluatedTeamTriple {
  i: number;
  j: number;
  k: number;
  score: number;
  coveragePct: number;
  roleTotal: number;
  bestRolePerm: [number, number, number];
}

export interface TeamTripleSearchStats {
  eligible_specimens: number;
  combinations_considered: number;
  combinations_evaluated: number;
  combinations_skipped: number;
  skipped_reasons: { reason: string; count: number }[];
  role_arrangements_evaluated: number;
  combinations_quality_passed: number;
  combinations_quality_failed: number;
  combinations_failed_coverage: number;
  combinations_failed_score: number;
  combinations_failed_both: number;
  score_bands: { band: string; count: number }[];
  quality_score_bands: { band: string; count: number }[];
  top_performance_retained: number;
  top_quality_retained: number;
}

export interface TeamTripleSearchResult {
  top: EvaluatedTeamTriple[];
  topQuality: EvaluatedTeamTriple[];
  /** Every team across the complete evaluated search that passes the quality threshold. */
  quality: EvaluatedTeamTriple[];
  stats: TeamTripleSearchStats;
}

interface FastRoleData {
  topMeta: number[];
  leadOpps: number[];
  leadScore: Float64Array;
  countersMask: Uint32Array;
  countersCount: Uint8Array;
  beatMask: Uint32Array;
  switchBase: Float64Array;
  win0: Float64Array;
  topPerf: Float64Array;
  swapVsCounters: Float64Array;
}

function popcount32(x: number): number {
  x = x - ((x >>> 1) & 0x55555555);
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return ((((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24) & 0x3f;
}

function buildFastRoleData(pre: PvPokeTeamPrecomputed): FastRoleData {
  const n = pre.oppRatings.length;
  const allOpps = pre.metaPool.map((_, o) => o);
  const topMeta = [...allOpps]
    .sort((a, b) => {
      const ra = pre.metaRanks[a] ?? 999;
      const rb = pre.metaRanks[b] ?? 999;
      return ra - rb || (pre.metaWeights[b] ?? 0) - (pre.metaWeights[a] ?? 0) || a - b;
    })
    .slice(0, 15);
  const rankedLeads = allOpps
    .filter((o) => (pre.metaRanks[o] ?? 999) <= 10)
    .sort((a, b) => (pre.metaRanks[a] ?? 999) - (pre.metaRanks[b] ?? 999))
    .slice(0, 10);
  const leadOpps = rankedLeads.length > 0 ? rankedLeads : topMeta.slice(0, 10);
  const leadScore = new Float64Array(n);
  const countersMask = new Uint32Array(n);
  const countersCount = new Uint8Array(n);
  const beatMask = new Uint32Array(n);
  const switchBase = new Float64Array(n);
  const win0 = new Float64Array(n);
  const topPerf = new Float64Array(n);
  const swapVsCounters = new Float64Array(n * n);

  const perf = (cand: number, o: number) => Math.max(-1, Math.min(1, (500 - (pre.oppRatings[cand][o] ?? 500)) / 500));
  for (let i = 0; i < n; i++) {
    let leadSum = 0;
    for (const o of leadOpps) leadSum += perf(i, o);
    leadScore[i] = 50 + 50 * (leadOpps.length > 0 ? leadSum / leadOpps.length : 0);
    let mask = 0;
    let beat = 0;
    let topSum = 0;
    for (let t = 0; t < topMeta.length; t++) {
      const o = topMeta[t];
      const r = pre.oppRatings[i][o] ?? 500;
      if (r > 500) mask |= 1 << t;
      if (r < 500) beat |= 1 << t;
      topSum += perf(i, o);
    }
    countersMask[i] = mask;
    countersCount[i] = popcount32(mask);
    beatMask[i] = beat;
    topPerf[i] = topMeta.length > 0 ? topSum / topMeta.length : 0;
    switchBase[i] = pre.roleWinSwitch ? pre.roleWinSwitch[i] : 50 + 50 * topPerf[i];
    win0[i] = pre.roleWin0 ? pre.roleWin0[i] : 50 + 50 * topPerf[i];
  }

  for (let l = 0; l < n; l++) {
    const mask = countersMask[l];
    if (mask === 0) continue;
    const count = countersCount[l];
    const oppIdx: number[] = [];
    for (let t = 0; t < topMeta.length; t++) if (mask & (1 << t)) oppIdx.push(topMeta[t]);
    const rowBase = l * n;
    for (let s = 0; s < n; s++) {
      let sum = 0;
      for (const o of oppIdx) sum += perf(s, o);
      swapVsCounters[rowBase + s] = sum / count;
    }
  }
  return { topMeta, leadOpps, leadScore, countersMask, countersCount, beatMask, switchBase, win0, topPerf, swapVsCounters };
}

const SCORE_BAND_DEFS: { label: string; min: number }[] = [
  { label: '0-39.9', min: 0 },
  { label: '40-49.9', min: 40 },
  { label: '50-59.9', min: 50 },
  { label: '60-64.9', min: 60 },
  { label: '65-69.9', min: 65 },
  { label: '70-74.9', min: 70 },
  { label: '75-79.9', min: 75 },
  { label: '80-84.9', min: 80 },
  { label: '85-100', min: 85 },
];

function emptyScoreBands(): { band: string; count: number }[] {
  return SCORE_BAND_DEFS.map((d) => ({ band: d.label, count: 0 }));
}

function scoreBandIndex(score: number): number {
  let idx = 0;
  for (let i = 0; i < SCORE_BAND_DEFS.length; i++) {
    if (score >= SCORE_BAND_DEFS[i].min) idx = i;
  }
  return idx;
}

export function compareTripleResults(a: EvaluatedTeamTriple, b: EvaluatedTeamTriple): number {
  return (
    b.score - a.score ||
    b.coveragePct - a.coveragePct ||
    b.roleTotal - a.roleTotal ||
    a.i - b.i ||
    a.j - b.j ||
    a.k - b.k
  );
}

function insertTopTriple(list: EvaluatedTeamTriple[], item: EvaluatedTeamTriple, limit: number): void {
  if (limit <= 0) return;
  if (list.length >= limit && compareTripleResults(item, list[list.length - 1]) >= 0) return;
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (compareTripleResults(item, list[mid]) < 0) hi = mid;
    else lo = mid + 1;
  }
  list.splice(lo, 0, item);
  if (list.length > limit) list.pop();
}

/**
 * Evaluate every viable three-Pokémon combination with precomputed matchup data.
 * No viable combination is pruned: all distinct-species triples are evaluated and all six
 * role arrangements are scored for each triple. The only skipped triples are non-viable
 * triples that contain two or three specimens of the same species/dex.
 */
export function evaluateAllTeamTriples(
  pre: PvPokeTeamPrecomputed,
  memberDex: number[],
  cap: number,
  cupKey?: string,
  options: { keepTop?: number; qualityMinCoveragePct?: number; qualityMinScore?: number } = {},
): TeamTripleSearchResult {
  const n = pre.oppRatings.length;
  const nOpp = pre.metaPool.length;
  const keepTop = options.keepTop ?? 150;
  const qualityMinCoveragePct = options.qualityMinCoveragePct ?? 60;
  const qualityMinScore = options.qualityMinScore ?? 60;

  let bulkGoal = BULK_GOAL[cap] ?? 22000;
  if (cap === 2500 && cupKey === 'premier') bulkGoal = 33000;

  const totalCombos = n >= 3 ? (n * (n - 1) * (n - 2)) / 6 : 0;
  const top: EvaluatedTeamTriple[] = [];
  const topQuality: EvaluatedTeamTriple[] = [];
  const qualityResults: EvaluatedTeamTriple[] = [];
  const scoreBands = emptyScoreBands();
  const qualityScoreBands = emptyScoreBands();
  if (n < 3 || nOpp === 0) {
    return {
      top,
      topQuality,
      quality: qualityResults,
      stats: {
        eligible_specimens: n,
        combinations_considered: totalCombos,
        combinations_evaluated: 0,
        combinations_skipped: 0,
        skipped_reasons: [],
        role_arrangements_evaluated: 0,
        combinations_quality_passed: 0,
        combinations_quality_failed: 0,
        combinations_failed_coverage: 0,
        combinations_failed_score: 0,
        combinations_failed_both: 0,
        score_bands: scoreBands,
        quality_score_bands: qualityScoreBands,
        top_performance_retained: 0,
        top_quality_retained: 0,
      },
    };
  }

  const weights = Float64Array.from(pre.metaWeights);
  let weightSum = 0;
  for (let o = 0; o < nOpp; o++) weightSum += weights[o];
  if (!(weightSum > 0)) weightSum = 1;
  const qRows = pre.oppRatings.map((row) =>
    Float64Array.from(row, (r) => Math.max(0, Math.min(1, (500 - r) / 500))),
  );
  const rd = buildFastRoleData(pre);
  const perms: [number, number, number][] = [
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
  ];
  const idx3: [number, number, number] = [0, 0, 0];

  let skippedSameSpecies = 0;
  let evaluated = 0;
  let qualityPassed = 0;
  let qualityFailed = 0;
  let failedCoverage = 0;
  let failedScore = 0;
  let failedBoth = 0;
  for (let i = 0; i < n - 2; i++) {
    const dexI = memberDex[i];
    const ri = pre.oppRatings[i];
    const qi = qRows[i];
    const bi = pre.bulks[i];
    const si = pre.safeties[i];
    const ci = pre.consistencies[i];
    for (let j = i + 1; j < n - 1; j++) {
      if (memberDex[j] === dexI) {
        skippedSameSpecies += n - j - 1;
        continue;
      }
      const dexJ = memberDex[j];
      const rj = pre.oppRatings[j];
      const qj = qRows[j];
      const bj = pre.bulks[j];
      const sj = pre.safeties[j];
      const cj = pre.consistencies[j];
      for (let k = j + 1; k < n; k++) {
        if (memberDex[k] === dexI || memberDex[k] === dexJ) {
          skippedSameSpecies++;
          continue;
        }
        const rk = pre.oppRatings[k];
        const qk = qRows[k];

        let weightedQuality = 0;
        let sharedWeightedSeverity = 0;
        for (let o = 0; o < nOpp; o++) {
          let q1 = qi[o];
          let q2 = qj[o];
          let q3 = qk[o];
          if (q2 > q1) {
            const tmp = q1;
            q1 = q2;
            q2 = tmp;
          }
          if (q3 > q2) {
            const tmp = q2;
            q2 = q3;
            q3 = tmp;
          }
          if (q2 > q1) {
            const tmp = q1;
            q1 = q2;
            q2 = tmp;
          }
          let teamQuality = q1 + 0.2 * q2 + 0.1 * q3;
          if (teamQuality > 1) teamQuality = 1;
          const w = weights[o];
          weightedQuality += w * teamQuality;
          const a = ri[o];
          const b = rj[o];
          const c = rk[o];
          if (a > 500 && b > 500 && c > 500) {
            const avgOpp = (a + b + c) / 3;
            let severity = (avgOpp - 400) / 500;
            if (severity < 0.25) severity = 0.25;
            if (severity > 1) severity = 1;
            sharedWeightedSeverity += w * severity;
          }
        }

        const coveragePct = Math.round(Math.max(0, Math.min(100, (weightedQuality / weightSum) * 100)) * 10) / 10;
        const sharedWeaknessPenalty = Math.min(
          25,
          Math.round((sharedWeightedSeverity / weightSum) * 30 * 10) / 10,
        );
        const avgBulk = (bi + bj + pre.bulks[k]) / 3;
        const avgSafety = (si + sj + pre.safeties[k]) / 3;
        const avgConsistency = (ci + cj + pre.consistencies[k]) / 3;
        const covRatio = Math.max(0, Math.min(1.05, coveragePct / 100));
        const bulkRatio = Math.max(0, Math.min(1.05, avgBulk / bulkGoal));
        const safetyRatio = Math.max(0, Math.min(1.05, avgSafety / 98));
        const consRatio = Math.max(0, Math.min(1.05, avgConsistency / 98));
        const baseScore = Math.min(100, (covRatio * 0.4 + bulkRatio * 0.2 + safetyRatio * 0.2 + consRatio * 0.2) * 100);
        const score = Math.max(0, Math.round((baseScore - sharedWeaknessPenalty) * 10) / 10);

        idx3[0] = i;
        idx3[1] = j;
        idx3[2] = k;
        let bestRoleTotal = -1e18;
        let bestPerm: [number, number, number] = [0, 1, 2];
        for (const perm of perms) {
          const l = idx3[perm[0]];
          const s = idx3[perm[1]];
          const c = idx3[perm[2]];
          const leadScore = rd.leadScore[l];
          const count = rd.countersCount[l];
          const swapScore = 0.65 * rd.switchBase[s] + 0.35 * (50 + 50 * rd.swapVsCounters[l * n + s]);
          const closerScore = 0.55 * rd.win0[c] + 0.45 * (50 + 50 * rd.topPerf[c]);
          const covered = popcount32(rd.countersMask[l] & (rd.beatMask[s] | rd.beatMask[c]));
          const protection = count > 0 ? covered / count : 1;
          const total = 0.32 * leadScore + 0.34 * swapScore + 0.24 * closerScore + 0.1 * protection * 100;
          if (total > bestRoleTotal + 1e-9) {
            bestRoleTotal = total;
            bestPerm = perm;
          }
        }

        evaluated++;
        const quality = coveragePct >= qualityMinCoveragePct && score >= qualityMinScore;
        const bandIdx = scoreBandIndex(score);
        scoreBands[bandIdx].count++;
        if (quality) {
          qualityPassed++;
          qualityScoreBands[bandIdx].count++;
        } else {
          qualityFailed++;
          const covFail = coveragePct < qualityMinCoveragePct;
          const scoreFail = score < qualityMinScore;
          if (covFail && scoreFail) failedBoth++;
          else if (covFail) failedCoverage++;
          else if (scoreFail) failedScore++;
        }
        const mightEnterTop = top.length < keepTop || score > top[top.length - 1].score;
        const mightEnterQuality = quality && (topQuality.length < keepTop || score > topQuality[topQuality.length - 1].score);
        if (quality || mightEnterTop || mightEnterQuality) {
          const item: EvaluatedTeamTriple = {
            i,
            j,
            k,
            score,
            coveragePct,
            roleTotal: Math.round(bestRoleTotal * 100) / 100,
            bestRolePerm: bestPerm,
          };
          // Every quality-passing team stays in the full candidate set for recommendation selection.
          if (quality) qualityResults.push(item);
          if (mightEnterTop) insertTopTriple(top, item, keepTop);
          if (mightEnterQuality) insertTopTriple(topQuality, item, keepTop);
        }
      }
    }
  }

  return {
    top,
    topQuality,
    quality: qualityResults,
    stats: {
      eligible_specimens: n,
      combinations_considered: totalCombos,
      combinations_evaluated: evaluated,
      combinations_skipped: skippedSameSpecies,
      skipped_reasons:
        skippedSameSpecies > 0
          ? [{ reason: 'not viable: two or three Pokémon share the same species/dex', count: skippedSameSpecies }]
          : [],
      role_arrangements_evaluated: evaluated * 6,
      combinations_quality_passed: qualityPassed,
      combinations_quality_failed: qualityFailed,
      combinations_failed_coverage: failedCoverage,
      combinations_failed_score: failedScore,
      combinations_failed_both: failedBoth,
      score_bands: scoreBands,
      quality_score_bands: qualityScoreBands,
      top_performance_retained: top.length,
      top_quality_retained: topQuality.length,
    },
  };
}

export function evaluatePvPokeTeamOverview(
  teamCombatants: Combatant[],
  capOrCup: number | string,
  cap: number,
  dex: Dex,
): PvPokeTeamOverview {
  const pre = precomputePvPokeCandidateMatrix(teamCombatants, capOrCup, dex, 40);
  const indices = teamCombatants.map((_, i) => i);
  return scorePrecomputedTriplePvPoke(
    indices,
    teamCombatants,
    pre,
    cap,
    typeof capOrCup === 'string' ? capOrCup : undefined,
  );
}

export interface TeamRoleAssignment {
  uid: string;
  name: string;
  role: 'lead' | 'safe_swap' | 'closer';
  switch_win_rate: number;
  role_reason: string;
  score: number;
}

/** Evaluate all six role orders for the selected team using top-ranked meta leads, safe-switch results and closing results. */
export function assignTeamRoles(
  indices: number[],
  members: Combatant[],
  pre: PvPokeTeamPrecomputed,
  memberMetrics?: Map<string, { win0: number; win1: number; winSwitch: number }>,
): { orderedPositions: number[]; assignments: TeamRoleAssignment[] } {
  if (indices.length !== 3) {
    return {
      orderedPositions: indices.map((_, i) => i),
      assignments: members.map((m, i) => ({
        uid: m.uid,
        name: m.name,
        role: i === 0 ? 'lead' : i === 1 ? 'safe_swap' : 'closer',
        switch_win_rate: memberMetrics?.get(m.uid)?.winSwitch ?? 0,
        role_reason: 'Not enough members for six-order role evaluation.',
        score: 0,
      })),
    };
  }
  const allOpps = pre.metaPool.map((_, o) => o);
  const topMeta = [...allOpps]
    .sort((a, b) => {
      const ra = pre.metaRanks[a] ?? 999;
      const rb = pre.metaRanks[b] ?? 999;
      return ra - rb || (pre.metaWeights[b] ?? 0) - (pre.metaWeights[a] ?? 0) || a - b;
    })
    .slice(0, 15);
  const rankedLeads = allOpps
    .filter((o) => (pre.metaRanks[o] ?? 999) <= 10)
    .sort((a, b) => (pre.metaRanks[a] ?? 999) - (pre.metaRanks[b] ?? 999))
    .slice(0, 10);
  const leadOpps = rankedLeads.length > 0 ? rankedLeads : topMeta.slice(0, 10);
  const oppRating = (memberPos: number, o: number) => pre.oppRatings[indices[memberPos]][o] ?? 500;
  const perf = (memberPos: number, o: number) => Math.max(-1, Math.min(1, (500 - oppRating(memberPos, o)) / 500));
  const avgPerf = (memberPos: number, list: number[]) =>
    list.length > 0 ? list.reduce((s, o) => s + perf(memberPos, o), 0) / list.length : 0;

  const perms: [number, number, number][] = [
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
  ];
  let best: {
    perm: [number, number, number];
    total: number;
    leadScore: number;
    swapScore: number;
    closerScore: number;
    switchBase: number;
    win0: number;
    counters: number[];
    covered: number;
  } | null = null;

  for (const perm of perms) {
    const [leadPos, swapPos, closerPos] = perm;
    const leadScore = 50 + 50 * avgPerf(leadPos, leadOpps);
    const counters = topMeta.filter((o) => oppRating(leadPos, o) > 500);
    const swapVsCounters = avgPerf(swapPos, counters);
    const covered = counters.filter(
      (o) => oppRating(swapPos, o) < 500 || oppRating(closerPos, o) < 500,
    ).length;
    const protection = counters.length > 0 ? covered / counters.length : 1;
    const metrics = memberMetrics?.get(members[swapPos].uid);
    const switchBase = metrics?.winSwitch ?? 50 + 50 * avgPerf(swapPos, topMeta);
    const swapScore = 0.65 * switchBase + 0.35 * (50 + 50 * swapVsCounters);
    const closerMetrics = memberMetrics?.get(members[closerPos].uid);
    const win0 = closerMetrics?.win0 ?? 50 + 50 * avgPerf(closerPos, topMeta);
    const closerScore = 0.55 * win0 + 0.45 * (50 + 50 * avgPerf(closerPos, topMeta));
    const total = 0.32 * leadScore + 0.34 * swapScore + 0.24 * closerScore + 0.1 * protection * 100;
    if (!best || total > best.total + 1e-9) {
      best = { perm, total, leadScore, swapScore, closerScore, switchBase, win0, counters, covered };
    }
  }

  const b = best!;
  const [leadPos, swapPos, closerPos] = b.perm;
  const mk = (pos: number, role: TeamRoleAssignment['role'], score: number, reason: string): TeamRoleAssignment => ({
    uid: members[pos].uid,
    name: members[pos].name,
    role,
    switch_win_rate: Math.round((memberMetrics?.get(members[pos].uid)?.winSwitch ?? b.switchBase) * 10) / 10,
    role_reason: reason,
    score: Math.round(score * 10) / 10,
  });
  const assignments = [
    mk(leadPos, 'lead', b.leadScore, `Lead: ${Math.round(b.leadScore)}/100 vs top ${leadOpps.length} ranked meta threats`),
    mk(
      swapPos,
      'safe_swap',
      b.swapScore,
      `Safe switch: ${Math.round(b.switchBase)}% switch score${b.counters.length ? `, covers ${b.covered}/${b.counters.length} lead counters` : ', no top lead counters found'}`,
    ),
    mk(
      closerPos,
      'closer',
      b.closerScore,
      `Closer: ${Math.round(b.win0)}% 0-shield score across the ${pre.metaPool.length}-opponent unique base-species coverage pool`,
    ),
  ];
  return { orderedPositions: [leadPos, swapPos, closerPos], assignments };
}

// ============================================================
// A:3 — SAVED IN-GAME BATTLE PARTIES AUDIT
// ============================================================
const LEAGUE_ENUM_TO_CAP: Record<string, { label: string; cap: number | null; kind: 'pvp' | 'raid' }> = {
  BATTLE_LEAGUE_GREAT: { label: 'Great League', cap: 1500, kind: 'pvp' },
  COMBAT_LEAGUE_DEFAULT_GREAT: { label: 'Great League', cap: 1500, kind: 'pvp' },
  BATTLE_LEAGUE_ULTRA: { label: 'Ultra League', cap: 2500, kind: 'pvp' },
  COMBAT_LEAGUE_DEFAULT_ULTRA: { label: 'Ultra League', cap: 2500, kind: 'pvp' },
  BATTLE_LEAGUE_MASTER: { label: 'Master League', cap: 10000, kind: 'pvp' },
  COMBAT_LEAGUE_DEFAULT_MASTER: { label: 'Master League', cap: 10000, kind: 'pvp' },
  BATTLE_LEAGUE_LITTLE: { label: 'Little Cup', cap: 500, kind: 'pvp' },
  COMBAT_LEAGUE_DEFAULT_LITTLE: { label: 'Little Cup', cap: 500, kind: 'pvp' },
  BATTLE_LEAGUE_GYM_RAID: { label: 'Raid / Gym', cap: null, kind: 'raid' },
  BREAD_LEAGUE_DEFAULT_MASTER: { label: 'Max Battles (Power Spot)', cap: null, kind: 'raid' },
};

export function auditSavedBattleParties(
  rawData: Record<string, unknown>,
  mons: MonModel[],
  dex: Dex,
): SavedPartyAudit[] {
  const acc = (rawData.account || {}) as Record<string, unknown>;
  const prefs = (acc.playerPreferences ?? rawData.playerPreferences ?? {}) as Record<string, unknown>;
  const bpWrap = prefs.battleParties ?? rawData.battleParties;
  const rawParties = Array.isArray(bpWrap)
    ? bpWrap
    : bpWrap && typeof bpWrap === 'object' && Array.isArray((bpWrap as Record<string, unknown>).battleParties)
    ? ((bpWrap as Record<string, unknown>).battleParties as unknown[])
    : [];

  if (rawParties.length === 0) return [];

  const byRawId = new Map<string, MonModel>();
  for (const m of mons) {
    const rid = m.raw.id ?? m.raw.uid;
    if (rid !== undefined && rid !== null) byRawId.set(String(rid), m);
  }

  const audits: SavedPartyAudit[] = [];

  for (const rawP of rawParties) {
    if (!rawP || typeof rawP !== 'object') continue;
    const pObj = rawP as { name?: string; combatLeagueId?: string; ids?: (string | number)[] };
    const clId = String(pObj.combatLeagueId || 'BATTLE_LEAGUE_GYM_RAID');
    const clUp = clId.toUpperCase();
    const info = LEAGUE_ENUM_TO_CAP[clUp] || (
      clUp.includes('GREAT')
        ? { label: 'Great League', cap: 1500, kind: 'pvp' as const }
        : clUp.includes('ULTRA')
        ? { label: 'Ultra League', cap: 2500, kind: 'pvp' as const }
        : clUp.includes('LITTLE')
        ? { label: 'Little Cup', cap: 500, kind: 'pvp' as const }
        : clUp.includes('MASTER') && !clUp.includes('BREAD')
        ? { label: 'Master League', cap: 10000, kind: 'pvp' as const }
        : {
            label: clId.replace(/^(BATTLE|COMBAT|BREAD)_LEAGUE_(DEFAULT_)?/, '').replace(/_/g, ' '),
            cap: null,
            kind: 'raid' as const,
          }
    );

    const ids = Array.isArray(pObj.ids) ? pObj.ids.map(String) : [];
    const issues: string[] = [];
    const matchedMons: MonModel[] = [];
    const members: SavedPartyAudit['members'] = ids.map((rid) => {
      const m = byRawId.get(rid);
      if (!m) {
        issues.push(`Missing/transferred Pokémon ID ${rid}`);
        return {
          id: '',
          raw_id: rid,
          found: false,
          name: `Missing #${rid.slice(-6)}`,
          cp: 0,
          iv: '—',
          warning: 'Not in box (transferred or unfused)',
        };
      }
      matchedMons.push(m);
      let warn = '';
      if (m.verdict === 'TRANSFER' || m.verdict === 'REVIEW' || m.verdict === 'TRADE') {
        warn = `Tagged as ${m.verdict}`;
        issues.push(`${m.species?.speciesName || m.dex} is marked ${m.verdict}`);
      } else if (info.kind === 'pvp' && info.cap && info.cap < 10000 && m.cp > info.cap) {
        warn = `CP ${m.cp} exceeds ${info.cap}`;
        issues.push(`${m.species?.speciesName || m.dex} CP ${m.cp} exceeds ${info.cap} cap`);
      } else if (m.raw.move2 && Number(m.raw.move2) === 322) {
        warn = 'Knows Frustration';
        issues.push(`${m.species?.speciesName || m.dex} still knows Frustration`);
      }
      return {
        id: m.uid,
        raw_id: rid,
        found: true,
        name: cleanSpeciesName(m.species?.speciesName || `Dex ${m.dex}`),
        cp: m.cp,
        iv: ivStr(m),
        verdict: m.verdict,
        warning: warn || undefined,
        dex: m.dex,
      };
    });

    let battleWinRate: number | undefined;
    let battleGrade: string | undefined;
    let battleScore: number | undefined;
    let threatScore: number | undefined;
    let weightedQualityPct: number | undefined;
    let weightedQualityGrade: string | undefined;
    let metaCoveragePct: number | undefined;
    let weightedMetaCoveragePct: number | undefined;
    let pvpokeGrades: SavedPartyAudit['pvpoke_grades'] | undefined;
    let holes: string[] | undefined;
    let benchUpgrade: SavedPartyAudit['bench_upgrade'] = null;

    if (info.kind === 'pvp' && info.cap && matchedMons.length > 0) {
      const cap = info.cap;
      const teamSpec = matchedMons.map((m) => ({
        m,
        targetSid: m.species?.speciesId || String(m.dex),
        targetLvl: m.level,
      }));
      const cov = scoreTeamBattleCoverage(teamSpec, cap, dex);
      const combatants = matchedMons
        .filter((m) => Boolean(m.species))
        .map((m) => buildCombatant(m.species!, m.a, m.d, m.s, m.level, m.is_shadow, dex, cap, m));
      const pvOverview = evaluatePvPokeTeamOverview(combatants, cap, cap, dex);
      battleWinRate = cov.win1v1;
      holes = pvOverview.topThreats.length > 0 ? pvOverview.topThreats.slice(0, 6).map((t) => t.name) : cov.holes;
      threatScore = pvOverview.threatScore;
      weightedQualityPct = pvOverview.weightedMatchupQualityPct;
      weightedQualityGrade = pvOverview.weightedMatchupQualityGrade;
      metaCoveragePct = pvOverview.metaCoveragePct;
      weightedMetaCoveragePct = pvOverview.weightedMetaCoveragePct;
      battleScore = Math.round(pvOverview.score * 10) / 10;
      pvpokeGrades = {
        coverage: pvOverview.coverageGrade,
        weighted_matchup_quality: pvOverview.weightedMatchupQualityGrade,
        bulk: pvOverview.bulkGrade,
        safety: pvOverview.safetyGrade,
        consistency: pvOverview.consistencyGrade,
      };
      battleGrade = pvOverview.grade;

      // Suggest 1 single-slot bench upgrade from built/eligible box mons with full PvPoke grade comparison
      const inPartyIds = new Set(matchedMons.map((m) => m.uid));
      const inPartyDex = new Set(matchedMons.map((m) => m.dex));
      const benchPool = mons
        .filter(
          (m) =>
            !inPartyIds.has(m.uid) &&
            !inPartyDex.has(m.dex) &&
            m.verdict !== 'TRANSFER' &&
            m.species &&
            m.pvp.some((p) => p.cap === cap && p.eligible && p.species_rank <= 100),
        )
        .sort((a, b) => {
          const ap = a.pvp.find((p) => p.cap === cap)?.composite ?? 999;
          const bp = b.pvp.find((p) => p.cap === cap)?.composite ?? 999;
          return ap - bp;
        })
        .slice(0, 10);

      if (teamSpec.length === 3 && benchPool.length > 0 && combatants.length === 3) {
        let bestCombinedDelta = 0;
        for (let slot = 0; slot < 3; slot++) {
          for (const cand of benchPool) {
            if (teamSpec.some((s, idx) => idx !== slot && s.m.dex === cand.dex)) continue;
            const cEntry = cand.pvp.find((p) => p.cap === cap);
            if (!cEntry || !cand.species) continue;
            const candLvl = Math.min(cand.level >= 15 ? cand.level : cEntry.target_level, cEntry.target_level);
            const modded = [...teamSpec];
            modded[slot] = {
              m: cand,
              targetSid: cand.species.speciesId,
              targetLvl: candLvl,
            };
            const sim = scoreTeamBattleCoverage(modded, cap, dex);
            const simCombatants = [...combatants];
            simCombatants[slot] = buildCombatant(
              cand.species,
              cand.a,
              cand.d,
              cand.s,
              candLvl,
              cand.is_shadow,
              dex,
              cap,
              cand,
            );
            const simOverview = evaluatePvPokeTeamOverview(simCombatants, cap, cap, dex);
            const winGain = Math.round((sim.win1v1 - cov.win1v1) * 10) / 10;
            const scoreGain = Math.round((simOverview.score - pvOverview.score) * 10) / 10;
            const threatDrop = Math.round((pvOverview.threatScore - simOverview.threatScore) * 10) / 10;
            const gradeImproved = simOverview.grade !== pvOverview.grade && simOverview.score > pvOverview.score;
            const meaningful = scoreGain >= 2.0 || winGain >= 2.5 || gradeImproved;
            const combined = scoreGain + winGain * 0.6;
            if (meaningful && combined > bestCombinedDelta) {
              bestCombinedDelta = combined;
              benchUpgrade = {
                replace_name: cleanSpeciesName(teamSpec[slot].m.species?.speciesName || String(teamSpec[slot].m.dex)),
                with_id: cand.uid,
                with_name: cleanSpeciesName(cand.species.speciesName),
                with_iv: ivStr(cand),
                gain_pct: winGain,
                grade_before: pvOverview.grade,
                grade_after: simOverview.grade,
                score_before: Math.round(pvOverview.score * 10) / 10,
                score_after: Math.round(simOverview.score * 10) / 10,
                threat_before: pvOverview.threatScore,
                threat_after: simOverview.threatScore,
                reason:
                  scoreGain >= 2.0 || gradeImproved
                    ? `PvPoke grade ${pvOverview.grade} → ${simOverview.grade} (${Math.round(pvOverview.score)} → ${Math.round(simOverview.score)} score${threatDrop > 0 ? `, -${threatDrop} threat` : ''}, ${cov.win1v1}% → ${sim.win1v1}% 1v1)`
                    : `Boosts individual 1v1 win rate against the meta pool from ${cov.win1v1}% → ${sim.win1v1}%`,
              };
            }
          }
        }
      }
    } else if (info.kind === 'raid' && matchedMons.length > 0) {
      // Compare average raid eDPS vs top non-party attackers
      const totalDps = matchedMons.reduce((s, m) => s + (m.raid_dps || estimatedRaidDps(m, dex) || 0), 0);
      const avgDps = matchedMons.length ? totalDps / matchedMons.length : 0;
      const weakest = [...matchedMons]
        .map((m) => ({ m, dps: m.raid_dps || estimatedRaidDps(m, dex) || 0 }))
        .sort((a, b) => a.dps - b.dps)[0];
      const inIds = new Set(matchedMons.map((m) => m.uid));
      const sameTypeBench = weakest
        ? mons
            .filter(
              (m) =>
                !inIds.has(m.uid) &&
                m.verdict !== 'TRANSFER' &&
                (m.raid_dps || estimatedRaidDps(m, dex) || 0) > weakest.dps * 1.1 &&
                (weakest.m.raid_type ? m.raid_type === weakest.m.raid_type : true),
            )
            .sort((a, b) => (b.raid_dps || 0) - (a.raid_dps || 0))[0]
        : undefined;
      if (weakest && sameTypeBench) {
        const candDps = sameTypeBench.raid_dps || estimatedRaidDps(sameTypeBench, dex) || 0;
        const afterAvg = (totalDps - weakest.dps + candDps) / matchedMons.length;
        const gain =
          weakest.dps > 0
            ? Math.round(((candDps - weakest.dps) / weakest.dps) * 100)
            : 20;
        benchUpgrade = {
          replace_name: cleanSpeciesName(weakest.m.species?.speciesName || String(weakest.m.dex)),
          with_id: sameTypeBench.uid,
          with_name: cleanSpeciesName(sameTypeBench.species?.speciesName || String(sameTypeBench.dex)),
          with_iv: ivStr(sameTypeBench),
          gain_pct: gain,
          edps_before: Math.round(avgDps * 10) / 10,
          edps_after: Math.round(afterAvg * 10) / 10,
          reason: `+${gain}% slot eDPS (${candDps.toFixed(1)} vs ${weakest.dps.toFixed(1)}; squad avg ${avgDps.toFixed(1)} → ${afterAvg.toFixed(1)} eDPS).`,
        };
      }
      battleWinRate = Math.round(avgDps * 10) / 10;
    }

    audits.push({
      name: String(pObj.name || info.label),
      combatLeagueId: clId,
      league_label: info.label,
      cap: info.cap,
      kind: info.kind,
      members,
      battle_win_rate: battleWinRate,
      battle_grade: battleGrade,
      battle_score: battleScore,
      threat_score: threatScore,
      weighted_matchup_quality_pct: weightedQualityPct,
      weighted_matchup_quality_grade: weightedQualityGrade,
      meta_coverage_pct: metaCoveragePct,
      weighted_meta_coverage_pct: weightedMetaCoveragePct,
      pvpoke_grades: pvpokeGrades,
      holes,
      bench_upgrade: benchUpgrade,
      issues: Array.from(new Set(issues)),
    });
  }

  return audits;
}

// ============================================================
// D:4 — INTERACTIVE WHAT-IF SANDBOX FOR INSPECTOR DRAWER
// ============================================================
export interface WhatIfParams {
  targetSid: string;
  a: number;
  d: number;
  s: number;
  level: number;
  isShadow: boolean;
  bestBuddy: boolean;
  cap: number;
  fastMoveId?: string;
  charged1Id?: string;
  charged2Id?: string;
}

export interface WhatIfResult {
  cp: number;
  eff_level: number;
  iv_pct: number;
  iv_rank: number | null;
  iv_rank_pct: number | null;
  stat_prod: number;
  atk: number;
  def: number;
  hp: number;
  pvp_summary: PvpBattleSummary | null;
  raid_edps: number | null;
  dust_needed?: number;
}

export function runWhatIfSandbox(
  params: WhatIfParams,
  dex: Dex,
): WhatIfResult | null {
  const sp = dex.byId.get(params.targetSid.replace(/_shadow$/, '')) || dex.byId.get(params.targetSid);
  if (!sp) return null;

  const effLvl = Math.min(51, params.level + (params.bestBuddy ? 1 : 0));
  const cp = computeCp(sp.baseStats, params.a, params.d, params.s, effLvl) ?? 10;
  const st = effectiveStats(sp, params.a, params.d, params.s, effLvl, params.isShadow);
  const iv_pct = Math.round(((params.a + params.d + params.s) / 45) * 1000) / 10;
  const ivR = dex.ivRank(sp.speciesId, params.cap, params.a, params.d, params.s);
  const leagueName = LEAGUE_NAMES[params.cap] || `${params.cap}`;

  const pvp_summary = evaluatePvpBattleMatrix(
    sp,
    params.a,
    params.d,
    params.s,
    effLvl,
    params.isShadow,
    params.cap,
    params.cap,
    leagueName,
    dex,
    null,
    {
      fastMoveId: params.fastMoveId,
      charged1Id: params.charged1Id,
      charged2Id: params.charged2Id,
    },
  );

  // Estimate Raid eDPS at simulated level
  let bestRaidDps: number | null = null;
  for (const t of sp.types || []) {
    const coeff = dex.raidCoeff(sp.speciesId, t.toLowerCase());
    if (coeff !== null) {
      const cpm = CPM[Math.min(50, Math.round(effLvl * 2) / 2)] ?? CPM[40];
      const shMult = params.isShadow ? 1.2 : 1.0;
      const val = (sp.baseStats.atk + params.a) * cpm * shMult * coeff;
      if (bestRaidDps === null || val > bestRaidDps) bestRaidDps = Math.round(val * 10) / 10;
    }
  }

  return {
    cp,
    eff_level: effLvl,
    iv_pct,
    iv_rank: ivR ? ivR[0] : null,
    iv_rank_pct: ivR ? ivR[1] : null,
    stat_prod: Math.round((st.atk * st.def * st.hp) / 1000),
    atk: Math.round(st.atk * 10) / 10,
    def: Math.round(st.def * 10) / 10,
    hp: st.hp,
    pvp_summary,
    raid_edps: bestRaidDps,
  };
}
