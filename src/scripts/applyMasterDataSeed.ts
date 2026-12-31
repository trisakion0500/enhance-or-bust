import type { Db, Document } from "mongodb";
import { COLLECTIONS } from "../shared-kernel/collectionNames.js";
import type { MasterDataContent } from "../shared-kernel/masterData/masterDataContent.js";
import { bumpMasterDataVersion, upsertMasterDataRows, withMasterDataTransaction } from "../shared-kernel/masterData/masterDataVersion.js";
import { GRADE_CONFIGS, buildCardTemplates } from "../shared-kernel/masterData/seedData.js";
import { ENHANCEMENT_RULES } from "../contexts/enhancement/seedData.js";
import { SYNTHESIS_RULES } from "../contexts/synthesis/seedData.js";
import { buildCardDropRules, buildStageConfigs } from "../contexts/battleStage/seedData.js";
import { ATTENDANCE_BOOK_SEEDS, buildAttendanceCatchupPriceRows, buildAttendanceRewardRows } from "../contexts/attendance/seedData.js";
import { RANDOM_BOX_CUSTOM_DEF, RANDOM_BOX_CUSTOM_POOL, RANDOM_BOX_GRADE_RATES, RANDOM_BOX_GRADE_RATE_DEF } from "../contexts/randomBox/seedData.js";
import { replaceCatchupPriceRows, replaceRewardRows, upsertBookDef } from "../contexts/attendance/infrastructure/attendanceStore.js";

/**
 * GAME_DESIGN.md 기준 마스터 데이터를 각 컬렉션에 upsert하는 시드.
 * `npm run seed`(seedMasterData.ts)와 테스트 DB 준비(resetE2eDb.ts)가 같이 쓴다.
 * 자연키로 upsert하므로 재실행해도 중복 삽입되지 않는다(멱등). 실제 시드 데이터 값은 각
 * 컨텍스트의 `seedData.ts`(master_card_templates/master_grade_configs는 `shared-kernel/masterData/seedData.ts`)가
 * 갖고 있고, 이 파일은 그것들을 모아 upsert만 수행하는 오케스트레이터다.
 * @author trisakion
 * @modified trisakion 생성 이후 수정 이력 있음(상세 날짜/내용은 소급 정리 대상 밖 — git log 참고)
 */

/**
 * 각 마스터 데이터 컬렉션에 자연키 기준으로 upsert하고, 컨텐츠별 버전을 갱신한다. 전체가 트랜잭션
 * 하나라, 서버가 떠 있는 동안 실행해도 반만 반영된 상태가 보이지 않는다.
 * @param db 시드를 채울 메인 DB 핸들
 * @author trisakion
 * @modified 2026-12-31 trisakion 전체를 트랜잭션 하나로 실행하도록 변경
 */
export async function applyMasterDataSeed(db: Db): Promise<void> {
  await withMasterDataTransaction(db, async session => {
    const seed = async <T extends object>(content: MasterDataContent, rows: readonly T[], keyOf: (row: T) => Document) => {
      await upsertMasterDataRows(db, content, rows, keyOf, session);
      await bumpMasterDataVersion(db, content, session);
    };

    await seed(COLLECTIONS.MASTER_GRADE_CONFIGS, GRADE_CONFIGS, row => ({ grade: row.grade }));
    await seed(COLLECTIONS.MASTER_CARD_TEMPLATES, buildCardTemplates(), row => ({ templateId: row.templateId }));
    await seed(COLLECTIONS.MASTER_ENHANCEMENT_RULES, ENHANCEMENT_RULES, row => ({ minTargetEnhancementLevel: row.minTargetEnhancementLevel }));
    await seed(COLLECTIONS.MASTER_SYNTHESIS_RULES, SYNTHESIS_RULES, row =>
      row.type === "gradeUpgrade" ? { type: row.type, sourceGrade: row.sourceGrade } : { type: row.type },
    );
    await seed(COLLECTIONS.MASTER_STAGE_CONFIGS, buildStageConfigs(), row => ({ stageId: row.stageId }));
    // cardDropTable(구 필드)이 master_stage_card_drops 컬렉션으로 분리되며 남은 이전 문서를 정리한다.
    await db
      .collection(COLLECTIONS.MASTER_STAGE_CONFIGS)
      .updateMany({ cardDropTable: { $exists: true } }, { $unset: { cardDropTable: "" } }, { session });
    await seed(COLLECTIONS.MASTER_STAGE_CARD_DROPS, buildCardDropRules(), row => ({ stageId: row.stageId, templateId: row.templateId }));
    await seed(COLLECTIONS.MASTER_RANDOM_BOX_GRADE_RATE_DEF, [RANDOM_BOX_GRADE_RATE_DEF], row => ({ boxId: row.boxId }));
    await seed(COLLECTIONS.MASTER_RANDOM_BOX_GRADE_RATE, RANDOM_BOX_GRADE_RATES, row => ({ boxId: row.boxId, grade: row.grade }));
    await seed(COLLECTIONS.MASTER_RANDOM_BOX_CUSTOM_DEF, [RANDOM_BOX_CUSTOM_DEF], row => ({ boxId: row.boxId }));
    await seed(COLLECTIONS.MASTER_RANDOM_BOX_CUSTOM_POOL, RANDOM_BOX_CUSTOM_POOL, row => ({ boxId: row.boxId, templateId: row.templateId }));

    // 출석부 정의/보상/캐치업가격은 gm_platform이 운영 중 실시간으로 쓰는 컬렉션이라(
    // attendanceStore.ts 참고) 위 컬렉션들처럼 자연키로 직접 upsert하지 않고, 그 실시간
    // 쓰기 경로와 동일한 store 함수(버전 bump 포함)를 재사용한다.
    for (const spec of ATTENDANCE_BOOK_SEEDS) {
      await upsertBookDef(db, spec, session);
      await replaceRewardRows(db, spec.defId, buildAttendanceRewardRows(spec.durationDays), session);
      await replaceCatchupPriceRows(db, spec.defId, buildAttendanceCatchupPriceRows(spec.catchupMaxCount), session);
    }
  });
}
