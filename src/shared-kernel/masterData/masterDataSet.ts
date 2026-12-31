import type { ClientSession, Db, Document } from "mongodb";
import { COLLECTIONS } from "../collectionNames.js";
import type { AttendanceBookDef } from "../../contexts/attendance/domain/attendanceBookDef.js";
import type { AttendanceCatchupPrice } from "../../contexts/attendance/domain/attendanceCatchupPrice.js";
import type { AttendanceReward } from "../../contexts/attendance/domain/attendanceReward.js";
import type { CardDropRuleDoc } from "../../contexts/battleStage/domain/cardDrop.js";
import type { StageConfig } from "../../contexts/battleStage/domain/stageConfig.js";
import type { EnhancementRule } from "../../contexts/enhancement/domain/enhancementRule.js";
import type { RandomBoxCustomDef } from "../../contexts/randomBox/domain/randomBoxCustomDef.js";
import type { RandomBoxCustomPool } from "../../contexts/randomBox/domain/randomBoxCustomPool.js";
import type { RandomBoxGradeRate } from "../../contexts/randomBox/domain/randomBoxGradeRate.js";
import type { RandomBoxGradeRateDef } from "../../contexts/randomBox/domain/randomBoxGradeRateDef.js";
import type { SynthesisRule } from "../../contexts/synthesis/domain/synthesisRule.js";
import type { CardTemplate } from "./cardTemplate.js";
import type { GradeConfig } from "./gradeConfig.js";
import type { MasterDataContent } from "./masterDataContent.js";

/**
 * `master_data_meta` 컬렉션 문서 형태 — 컨텐츠(컬렉션)당 1개, 폴링 폴백이 이 DB 버전과
 * 캐시가 적재해둔 버전을 비교해 어긋나면 강제 리로드한다.
 * @author trisakion
 */
export interface MasterDataMetaDocument {
  /** 대상 마스터 데이터 컨텐츠(컬렉션 이름) */
  content: MasterDataContent;
  /** 쓰기 시 `$inc`로 증가하는 버전 — 캐시의 메모리 버전과 비교해 어긋남을 감지하는 용도 */
  version: number;
}

/** 같은 시점에 읽은 마스터 데이터 13종 + 버전 메타의 원본 행 — 항상 이 묶음 단위로 검사하고 교체한다.
 * @author trisakion
 */
export type MasterDataRows = Awaited<ReturnType<typeof readMasterData>>;

/**
 * 마스터 데이터 13종과 버전 메타를 전부 읽는다. 여러 컬렉션을 같은 시점으로 읽으려면 세션이
 * snapshot 세션이거나 트랜잭션 안이어야 한다. 한 세션에서는 명령을 병렬로 보낼 수 없어 하나씩 읽는다.
 * @param db 메인 앱 DB 핸들
 * @param session snapshot 세션(캐시 적재) 또는 트랜잭션 세션(저장 커밋 직전 검사)
 * @returns 컨텐츠별 원본 행
 * @author trisakion
 */
export async function readMasterData(db: Db, session: ClientSession) {
  const all = <T extends Document>(name: string) => db.collection<T>(name).find({}, { session }).toArray();
  return {
    cardTemplates: await all<CardTemplate>(COLLECTIONS.MASTER_CARD_TEMPLATES),
    gradeConfigs: await all<GradeConfig>(COLLECTIONS.MASTER_GRADE_CONFIGS),
    enhancementRules: await all<EnhancementRule>(COLLECTIONS.MASTER_ENHANCEMENT_RULES),
    synthesisRules: await all<SynthesisRule>(COLLECTIONS.MASTER_SYNTHESIS_RULES),
    stageConfigs: await all<StageConfig>(COLLECTIONS.MASTER_STAGE_CONFIGS),
    stageCardDrops: await all<CardDropRuleDoc>(COLLECTIONS.MASTER_STAGE_CARD_DROPS),
    attendanceBookDefs: await all<AttendanceBookDef>(COLLECTIONS.MASTER_ATTENDANCE_DEFS),
    attendanceRewards: await all<AttendanceReward>(COLLECTIONS.MASTER_ATTENDANCE_REWARDS),
    attendanceCatchupPrices: await all<AttendanceCatchupPrice>(COLLECTIONS.MASTER_ATTENDANCE_CATCHUP_PRICES),
    randomBoxGradeRateDefs: await all<RandomBoxGradeRateDef>(COLLECTIONS.MASTER_RANDOM_BOX_GRADE_RATE_DEF),
    randomBoxGradeRates: await all<RandomBoxGradeRate>(COLLECTIONS.MASTER_RANDOM_BOX_GRADE_RATE),
    randomBoxCustomDefs: await all<RandomBoxCustomDef>(COLLECTIONS.MASTER_RANDOM_BOX_CUSTOM_DEF),
    randomBoxCustomPools: await all<RandomBoxCustomPool>(COLLECTIONS.MASTER_RANDOM_BOX_CUSTOM_POOL),
    meta: await all<MasterDataMetaDocument>(COLLECTIONS.MASTER_DATA_META),
  };
}

/**
 * 컬렉션끼리 맞아야 하는 값을 검사한다. 저장(커밋 직전)과 캐시 교체가 같은 이 함수를 쓴다.
 * 비활성 상자는 비어 있어도 된다 — 새 상자를 "비활성 등록 → 확률/풀 저장 → 활성화" 순서로 만들기
 * 위해서다. 출석부는 여러 단계로 나눠 저장해 중간 상태가 정상이므로 검사하지 않는다.
 * @param rows 검사할 묶음
 * @returns 문제 설명 목록(정상이면 빈 배열)
 * @author trisakion
 */
export function findMasterDataProblems(rows: MasterDataRows): string[] {
  const problems: string[] = [];
  const templateIds = new Set(rows.cardTemplates.map(row => row.templateId));
  const grades = new Set<string>(rows.cardTemplates.map(row => row.grade));
  const stageIds = new Set(rows.stageConfigs.map(row => row.stageId));
  const gradeRateBoxIds = new Set(rows.randomBoxGradeRateDefs.map(row => row.boxId));
  const customBoxIds = new Set(rows.randomBoxCustomDefs.map(row => row.boxId));

  for (const { stageId, templateId } of rows.stageCardDrops) {
    if (!stageIds.has(stageId)) problems.push(`스테이지 카드 드랍(${stageId}, ${templateId}): 없는 스테이지`);
    if (!templateIds.has(templateId)) problems.push(`스테이지 카드 드랍(${stageId}, ${templateId}): 없는 카드 원형`);
  }
  for (const { boxId, grade } of rows.randomBoxGradeRates) {
    if (!gradeRateBoxIds.has(boxId)) problems.push(`등급비율 상자 확률(${boxId}, ${grade}): 없는 상자`);
  }
  for (const { boxId, templateId } of rows.randomBoxCustomPools) {
    if (!customBoxIds.has(boxId)) problems.push(`커스텀 상자 풀(${boxId}, ${templateId}): 없는 상자`);
    if (!templateIds.has(templateId)) problems.push(`커스텀 상자 풀(${boxId}, ${templateId}): 없는 카드 원형`);
  }

  for (const { boxId } of rows.randomBoxGradeRateDefs.filter(def => def.isActive)) {
    const rates = rows.randomBoxGradeRates.filter(row => row.boxId === boxId);
    const sum = rates.reduce((total, row) => total + row.rate, 0);
    if (rates.length === 0) problems.push(`활성 등급비율 상자 ${boxId}: 확률 행이 없음`);
    else if (sum !== 100) problems.push(`활성 등급비율 상자 ${boxId}: 확률 합이 100이 아님(${sum})`);
    for (const { grade } of rates.filter(row => row.rate > 0 && !grades.has(row.grade)))
      problems.push(`활성 등급비율 상자 ${boxId}: ${grade} 등급 카드 원형이 없음`);
  }
  for (const { boxId } of rows.randomBoxCustomDefs.filter(def => def.isActive)) {
    const pool = rows.randomBoxCustomPools.filter(row => row.boxId === boxId);
    if (pool.length === 0) problems.push(`활성 커스텀 상자 ${boxId}: 풀이 비어 있음`);
    else if (!(pool.reduce((total, row) => total + row.weight, 0) > 0)) problems.push(`활성 커스텀 상자 ${boxId}: 가중치 합이 0 이하`);
  }
  return problems;
}
