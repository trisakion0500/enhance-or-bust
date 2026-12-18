import { randomUUID } from "node:crypto";
import { BusinessException } from "../../../shared-kernel/businessException.js";
import { ERROR_MAP } from "../../../shared-kernel/errorMap.js";
import type { Player } from "../../player/domain/player.js";
import type { PlayerRepository } from "../../player/domain/playerRepository.js";
import { masterDataCache } from "../../../shared-kernel/masterData/masterDataCache.js";
import { withOptimisticRetry } from "../../../shared-kernel/optimisticPlayerWrite.js";
import { addExp } from "../../player/domain/progression.js";
import { computeCombatStats } from "../domain/combatStats.js";
import { simulateBattle } from "../domain/battleSimulator.js";
import { pickWeightedCardTemplate } from "../domain/cardDrop.js";
import type { RoundLog } from "../domain/battleSimulator.js";
import type { MailboxRepository } from "../../mailbox/domain/mailboxRepository.js";
import { sendMail } from "../../mailbox/application/mailboxService.js";
import { MAIL_CONTENTS } from "../../mailbox/domain/mailContent.js";
import { config } from "../../../config/env.js";
import { playerActor, writeAuditLog } from "../../../shared-kernel/auditLog.js";
import { COLLECTIONS } from "../../../shared-kernel/collectionNames.js";

/** 출전 카드 1장이 이번 전투로 얻은 EXP 결과.
 * @author trisakion
 */
export interface ExpGainResult {
  /** EXP를 얻은 카드 ID */
  cardId: string;
  /** 이번에 지급된 EXP(파밍이면 farmRewardRate만큼 축소된 값) */
  exp: number;
  /** 이 카드가 이번 EXP 획득으로 레벨업했는지 */
  leveledUp: boolean;
  /** 이 카드가 이번에 오른 레벨 수(0이면 레벨업 없음) */
  levelsGained: number;
}

/** 스테이지 클리어 시도 결과.
 * @author trisakion
 */
export interface ClearStageResult {
  /** 승리 여부 */
  won: boolean;
  /** 라운드별 진행 로그 */
  rounds: RoundLog[];
  /** 이번에 우편으로 발송된 골드(패배 시 0) */
  rewardGold: number;
  /** 이번에 우편으로 발송된 강화석(드랍 실패 또는 패배 시 0) */
  rewardEnhancementStone: number;
  /** 이번에 우편으로 발송된 드랍 카드 원형 ID(드랍 실패 또는 패배 시 null) */
  rewardCardTemplateId: string | null;
  /** 출전 카드별 EXP 획득 결과(패배 시 빈 배열) — EXP는 우편 경유 없이 즉시 카드에 반영된다 */
  expGained: ExpGainResult[];
  /** 이 시도 이후 플레이어의 최종 clearedStage(최초 클리어가 아니면 변화 없음) */
  clearedStage: number;
  /** 출전 스쿼드의 카드 원형 ID 목록(squadCardIds와 같은 순서) — 승패 무관 통계용 */
  squadTemplateIds: string[];
  /** 이 시도 시점 플레이어의 지갑 잔액 — rewardGold는 우편 수령 전이라 아직 반영 안 됨 */
  gold: number;
  /** 이 시도 시점 플레이어의 지갑 잔액 — rewardEnhancementStone은 우편 수령 전이라 아직 반영 안 됨 */
  enhancementStone: number;
}

/**
 * 스테이지에 출전 스쿼드로 도전한다(GAME_DESIGN.md 6절 개정안). 서버가 카드 스탯으로 직접
 * 전투를 시뮬레이션해 판정하며, 패배 시에는 상태 변경이 없어 저장을 생략한다.
 * @param playerId 도전하는 플레이어
 * @param stageId 도전할 스테이지 번호
 * @param squadCardIds 출전시킬 카드 ID 목록(1~config.squadMaxSize장, 보유 카드 중에서)
 * @param playerRepository Player 영속성 포트
 * @param mailboxRepository Mailbox 영속성 포트 — 승리 시 골드/강화석/드랍 카드 보상을 우편으로 발송
 * @returns 전투 결과(승패, 라운드 로그, 보상)
 * @throws {BusinessException} 검증 실패, 아직 도전 불가능한 스테이지(STAGE_LOCKED), 카드/스테이지
 *   Not Found, 재시도 초과 시 낙관적 락 충돌(COMMON.CONFLICT), 또는 같은 플레이어의 동시
 *   요청으로 Redis 락을 못 잡으면 COMMON.LOCKED(연타 방지)
 * @author trisakion
 * @modified trisakion 생성 이후 수정 이력 있음(상세 날짜/내용은 소급 정리 대상 밖 — git log 참고)
 */
export async function clearStage(
  playerId: string,
  stageId: number,
  squadCardIds: string[],
  playerRepository: PlayerRepository,
  mailboxRepository: MailboxRepository,
): Promise<ClearStageResult> {
  // 재시도 루프 밖에서 1회 생성한다. 중복 방지 1차는 저장 성공 후 onSaved 1회 발송이고,
  // (sourceType, sourceId) 유니크 인덱스는 같은 sourceId 재발송에 대비한 안전망이다.
  const sourceId = randomUUID();

  const { result } = await withOptimisticRetry(
    playerId,
    playerRepository,
    player => applyClearStage(player, stageId, squadCardIds),
    {
      shouldSave: ({ mutated }) => mutated, // 패배(상태 변경 없음)는 저장 자체를 생략
      onSaved: async ({ result }) => {
        if (!result.won) return;
        const content = MAIL_CONTENTS.STAGE_CLEAR;
        await sendMail(
          playerId,
          content.title,
          {
            gold: result.rewardGold,
            enhancementStone: result.rewardEnhancementStone,
            ...(result.rewardCardTemplateId ? { cardTemplateIds: [result.rewardCardTemplateId] } : {}),
          },
          content.contentType,
          sourceId,
          playerActor(playerId),
          mailboxRepository,
          content.expiryMs,
        );
        await writeAuditLog(COLLECTIONS.LOG_BATTLE_STAGE, {
          ...playerActor(playerId),
          targetPlayerId: playerId,
          action: "clear",
          changes: {
            stageId,
            clearedStage: result.clearedStage,
            rewardGold: result.rewardGold,
            rewardEnhancementStone: result.rewardEnhancementStone,
            rewardCardTemplateId: result.rewardCardTemplateId,
            mailSourceId: sourceId,
          },
        });
      },
    },
  );

  // 감사 로그(승리 시에만)와 별개로, 스테이지별 승률/카드 조합 통계는 승패 무관 매 시도마다 남긴다.
  await writeAuditLog(COLLECTIONS.ATTEMPTS_BATTLE_STAGE, {
    ...playerActor(playerId),
    targetPlayerId: playerId,
    action: "attempt",
    changes: { stageId, squadCardIds, squadTemplateIds: result.squadTemplateIds, won: result.won, clearedStage: result.clearedStage },
  });

  return result;
}

/**
 * 스테이지 클리어 시도 한 번을 `player`에 적용한다 — 순수 계산 + 애그리게잇 상태 변경까지만
 * 하고, 영속화(재시도 포함)는 호출부({@link clearStage})가 책임진다.
 * @param player 도전할 플레이어(승리 시 이 인스턴스를 직접 변경한다)
 * @param stageId 도전할 스테이지 번호
 * @param squadCardIds 출전시킬 카드 ID 목록
 * @returns 응답으로 돌려줄 결과와, 실제로 `player`가 변경돼 저장이 필요한지 여부(패배 시 false)
 */
function applyClearStage(player: Player, stageId: number, squadCardIds: string[]): { result: ClearStageResult; mutated: boolean } {
  if (squadCardIds.length === 0 || squadCardIds.length > config.squadMaxSize || new Set(squadCardIds).size !== squadCardIds.length)
    throw new BusinessException(ERROR_MAP.BATTLE_STAGE.VALIDATION_FAILED, { squadCardIds });

  if (stageId > player.clearedStage + 1)
    throw new BusinessException(ERROR_MAP.BATTLE_STAGE.STAGE_LOCKED, { stageId, clearedStage: player.clearedStage });

  const stage = masterDataCache.getStageConfig(stageId);
  if (!stage) throw new BusinessException(ERROR_MAP.BATTLE_STAGE.NOT_FOUND, { stageId });

  const squad = squadCardIds.map(cardId => {
    const card = player.inventory.findCard(cardId);
    if (!card) throw new BusinessException(ERROR_MAP.BATTLE_STAGE.NOT_FOUND, { cardId });
    const template = masterDataCache.getCardTemplate(card.templateId);
    if (!template) throw new BusinessException(ERROR_MAP.BATTLE_STAGE.INTERNAL_ERROR, { templateId: card.templateId });
    return { card, template, ...computeCombatStats(card, template) };
  });

  const battle = simulateBattle(
    squad.map(member => ({ cardId: member.card.cardId, attack: member.attack, hp: member.hp, element: member.template.element })),
    { hp: stage.monsterHp, attack: stage.monsterAttack, defense: stage.monsterDefense, element: stage.monsterElement },
  );

  const squadTemplateIds = squad.map(member => member.template.templateId);

  if (!battle.won) {
    return {
      mutated: false,
      result: {
        won: false,
        rounds: battle.rounds,
        rewardGold: 0,
        rewardEnhancementStone: 0,
        rewardCardTemplateId: null,
        expGained: [],
        clearedStage: player.clearedStage,
        gold: player.economy.gold,
        enhancementStone: player.economy.enhancementStone,
        squadTemplateIds,
      },
    };
  }

  const isFirstClear = stageId === player.clearedStage + 1;
  const rate = isFirstClear ? 1 : stage.farmRewardRate;

  // 골드/강화석은 여기서 player.economy에 직접 지급하지 않는다 — 계산만 하고, 실제 지급은
  // save() 성공 후 호출부(clearStage)가 우편으로 발송한다.
  const rewardGold = Math.round(stage.rewardGold * rate);

  let rewardEnhancementStone = 0;
  if (Math.random() < stage.enhancementStoneDropRate) {
    const amount = stage.enhancementStoneMin + Math.floor(Math.random() * (stage.enhancementStoneMax - stage.enhancementStoneMin + 1));
    rewardEnhancementStone = Math.round(amount * rate);
  }

  const cardDropRate = isFirstClear ? stage.cardDropRateFirstClear : stage.cardDropRateFarm;
  const cardDropTable = masterDataCache.getCardDropTable(stageId);
  const rewardCardTemplateId =
    cardDropTable.length > 0 && Math.random() < cardDropRate ? pickWeightedCardTemplate(cardDropTable) : null;

  const expPerCard = Math.round(stage.rewardExp * rate);
  const expGained = squad.map(({ card, template }) => {
    const gradeConfig = masterDataCache.getGradeConfig(template.grade);
    if (!gradeConfig) throw new BusinessException(ERROR_MAP.BATTLE_STAGE.INTERNAL_ERROR, { grade: template.grade });
    const { leveledUp, levelsGained } = addExp(card, expPerCard, gradeConfig.maxLevel);
    return { cardId: card.cardId, exp: expPerCard, leveledUp, levelsGained };
  });

  if (isFirstClear) player.clearedStage = stageId;

  return {
    mutated: true,
    result: {
      won: true,
      rounds: battle.rounds,
      rewardGold,
      rewardEnhancementStone,
      rewardCardTemplateId,
      expGained,
      clearedStage: player.clearedStage,
      gold: player.economy.gold,
      enhancementStone: player.economy.enhancementStone,
      squadTemplateIds,
    },
  };
}
