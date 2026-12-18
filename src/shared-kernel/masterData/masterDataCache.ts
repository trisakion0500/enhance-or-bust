import type { Db } from "mongodb";
import { COLLECTIONS } from "../collectionNames.js";
import type { AttendanceBookDef } from "../../contexts/attendance/domain/attendanceBookDef.js";
import type { AttendanceCatchupPrice } from "../../contexts/attendance/domain/attendanceCatchupPrice.js";
import type { AttendanceReward } from "../../contexts/attendance/domain/attendanceReward.js";
import type { CardTemplate } from "./cardTemplate.js";
import type { EnhancementRule } from "../../contexts/enhancement/domain/enhancementRule.js";
import type { Grade } from "./grade.js";
import type { GradeConfig } from "./gradeConfig.js";
import { MASTER_DATA_CONTENTS } from "./masterDataContent.js";
import type { MasterDataContent } from "./masterDataContent.js";
import type { RandomBoxCustomDef } from "../../contexts/randomBox/domain/randomBoxCustomDef.js";
import type { RandomBoxCustomPool } from "../../contexts/randomBox/domain/randomBoxCustomPool.js";
import type { RandomBoxGradeRate } from "../../contexts/randomBox/domain/randomBoxGradeRate.js";
import type { RandomBoxGradeRateDef } from "../../contexts/randomBox/domain/randomBoxGradeRateDef.js";
import type { StageConfig } from "../../contexts/battleStage/domain/stageConfig.js";
import type { CardDropEntry, CardDropRuleDoc } from "../../contexts/battleStage/domain/cardDrop.js";
import type { SynthesisRule } from "../../contexts/synthesis/domain/synthesisRule.js";

/**
 * `master_data_meta` 컬렉션 문서 형태 — 컨텐츠(컬렉션)당 1개, 폴링 폴백이 이 DB 버전과
 * 캐시가 적재해둔 버전을 비교해 어긋나면 강제 리로드한다.
 * @author trisakion
 * @modified trisakion 생성 이후 수정 이력 있음(상세 날짜/내용은 소급 정리 대상 밖 — git log 참고)
 */
export interface MasterDataMetaDocument {
  /** 대상 마스터 데이터 컨텐츠(컬렉션 이름) */
  content: MasterDataContent;
  /** 쓰기 시 `$inc`로 증가하는 버전 — 캐시의 메모리 버전과 비교해 어긋남을 감지하는 용도 */
  version: number;
}

/**
 * 마스터 데이터 인메모리 캐시. 서버 기동 시 13개 마스터 데이터 컬렉션 전체를 적재해두고,
 * Change Stream/폴링이 변경분만 골라 {@link MasterDataCache.reload}로 갱신한다. 애플리케이션
 * 서비스 계층은 매 요청마다 DB를 조회하지 않고 이 싱글톤의 getter만 호출한다.
 * @author trisakion
 * @modified trisakion 생성 이후 수정 이력 있음(상세 날짜/내용은 소급 정리 대상 밖 — git log 참고)
 */
class MasterDataCache {
  private cardTemplates = new Map<string, CardTemplate>();
  private gradeConfigs = new Map<Grade, GradeConfig>();
  private enhancementRules: EnhancementRule[] = [];
  private synthesisRules: SynthesisRule[] = [];
  private stageConfigs = new Map<number, StageConfig>();
  private cardDropRules = new Map<number, CardDropEntry[]>();
  private attendanceBookDefs = new Map<string, AttendanceBookDef>();
  private attendanceRewards = new Map<string, AttendanceReward[]>();
  private attendanceCatchupPrices = new Map<string, AttendanceCatchupPrice[]>();
  private randomBoxGradeRateDefs = new Map<string, RandomBoxGradeRateDef>();
  private randomBoxGradeRates = new Map<string, RandomBoxGradeRate[]>();
  private randomBoxCustomDefs = new Map<string, RandomBoxCustomDef>();
  private randomBoxCustomPools = new Map<string, RandomBoxCustomPool[]>();
  private versions = new Map<MasterDataContent, number>();

  /**
   * 13개 마스터 데이터 컬렉션 + 버전 메타를 전부 읽어 캐시를 채운다. 서버 부트스트랩에서
   * 한 번 호출한다.
   * @param db 메인 앱 DB 핸들
   */
  async loadAll(db: Db): Promise<void> {
    await Promise.all(MASTER_DATA_CONTENTS.map(content => this.reload(db, content)));
  }

  /**
   * 컨텐츠(컬렉션) 하나만 다시 읽어 해당 부분만 교체한다. Change Stream 이벤트 핸들러와
   * 폴링 폴백이 공통으로 이 메서드를 재사용해, 캐시 갱신 로직이 두 곳에 중복되지 않게 한다.
   * @param db 메인 앱 DB 핸들
   * @param content 갱신할 컨텐츠 종류
   */
  async reload(db: Db, content: MasterDataContent): Promise<void> {
    switch (content) {
      case COLLECTIONS.MASTER_CARD_TEMPLATES: {
        const docs = await db.collection<CardTemplate>(content).find().toArray();
        this.cardTemplates = new Map(docs.map(doc => [doc.templateId, doc]));
        break;
      }
      case COLLECTIONS.MASTER_GRADE_CONFIGS: {
        const docs = await db.collection<GradeConfig>(content).find().toArray();
        this.gradeConfigs = new Map(docs.map(doc => [doc.grade, doc]));
        break;
      }
      case COLLECTIONS.MASTER_ENHANCEMENT_RULES: {
        this.enhancementRules = await db.collection<EnhancementRule>(content).find().toArray();
        break;
      }
      case COLLECTIONS.MASTER_SYNTHESIS_RULES: {
        this.synthesisRules = await db.collection<SynthesisRule>(content).find().toArray();
        break;
      }
      case COLLECTIONS.MASTER_STAGE_CONFIGS: {
        const docs = await db.collection<StageConfig>(content).find().toArray();
        this.stageConfigs = new Map(docs.map(doc => [doc.stageId, doc]));
        break;
      }
      case COLLECTIONS.MASTER_STAGE_CARD_DROPS: {
        const docs = await db.collection<CardDropRuleDoc>(content).find().toArray();
        const grouped = new Map<number, CardDropEntry[]>();
        for (const doc of docs) {
          const table = grouped.get(doc.stageId) ?? [];
          table.push({ templateId: doc.templateId, weight: doc.weight });
          grouped.set(doc.stageId, table);
        }
        this.cardDropRules = grouped;
        break;
      }
      case COLLECTIONS.MASTER_ATTENDANCE_DEFS: {
        const docs = await db.collection<AttendanceBookDef>(content).find().toArray();
        this.attendanceBookDefs = new Map(docs.map(doc => [doc.defId, doc]));
        break;
      }
      case COLLECTIONS.MASTER_ATTENDANCE_REWARDS: {
        const docs = await db.collection<AttendanceReward>(content).find().toArray();
        const grouped = new Map<string, AttendanceReward[]>();
        for (const doc of docs) {
          const rows = grouped.get(doc.defId) ?? [];
          rows.push(doc);
          grouped.set(doc.defId, rows);
        }
        this.attendanceRewards = grouped;
        break;
      }
      case COLLECTIONS.MASTER_ATTENDANCE_CATCHUP_PRICES: {
        const docs = await db.collection<AttendanceCatchupPrice>(content).find().toArray();
        const grouped = new Map<string, AttendanceCatchupPrice[]>();
        for (const doc of docs) {
          const rows = grouped.get(doc.defId) ?? [];
          rows.push(doc);
          grouped.set(doc.defId, rows);
        }
        this.attendanceCatchupPrices = grouped;
        break;
      }
      case COLLECTIONS.MASTER_RANDOM_BOX_GRADE_RATE_DEF: {
        const docs = await db.collection<RandomBoxGradeRateDef>(content).find().toArray();
        this.randomBoxGradeRateDefs = new Map(docs.map(doc => [doc.boxId, doc]));
        break;
      }
      case COLLECTIONS.MASTER_RANDOM_BOX_GRADE_RATE: {
        const docs = await db.collection<RandomBoxGradeRate>(content).find().toArray();
        const grouped = new Map<string, RandomBoxGradeRate[]>();
        for (const doc of docs) {
          const rows = grouped.get(doc.boxId) ?? [];
          rows.push(doc);
          grouped.set(doc.boxId, rows);
        }
        this.randomBoxGradeRates = grouped;
        break;
      }
      case COLLECTIONS.MASTER_RANDOM_BOX_CUSTOM_DEF: {
        const docs = await db.collection<RandomBoxCustomDef>(content).find().toArray();
        this.randomBoxCustomDefs = new Map(docs.map(doc => [doc.boxId, doc]));
        break;
      }
      case COLLECTIONS.MASTER_RANDOM_BOX_CUSTOM_POOL: {
        const docs = await db.collection<RandomBoxCustomPool>(content).find().toArray();
        const grouped = new Map<string, RandomBoxCustomPool[]>();
        for (const doc of docs) {
          const rows = grouped.get(doc.boxId) ?? [];
          rows.push(doc);
          grouped.set(doc.boxId, rows);
        }
        this.randomBoxCustomPools = grouped;
        break;
      }
      default: {
        // MasterDataContent에 새 컨텐츠가 추가됐는데 case를 안 늘리면 여기서 컴파일 에러가 난다.
        const exhaustiveCheck: never = content;
        throw new Error(`처리하지 않은 마스터 데이터 컨텐츠: ${exhaustiveCheck as string}`);
      }
    }

    const meta = await db.collection<MasterDataMetaDocument>(COLLECTIONS.MASTER_DATA_META).findOne({ content });
    this.versions.set(content, meta?.version ?? 0);
  }

  /** @returns 현재 캐시가 적재해둔, 폴링 비교용 컨텐츠별 버전 스냅샷 */
  getVersions(): ReadonlyMap<MasterDataContent, number> {
    return this.versions;
  }

  /**
   * @param templateId 조회할 카드 원형 ID
   * @returns 해당 카드 템플릿, 없으면 undefined
   */
  getCardTemplate(templateId: string): CardTemplate | undefined {
    return this.cardTemplates.get(templateId);
  }

  /**
   * @param grade 조회할 카드 등급
   * @returns 해당 등급의 성장 상한 설정, 없으면 undefined
   */
  getGradeConfig(grade: Grade): GradeConfig | undefined {
    return this.gradeConfigs.get(grade);
  }

  /**
   * 목표 강화 단계가 속한 구간 규칙을 찾는다.
   * @param targetLevel 시도 대상 목표 강화 단계({@link Card.enhancementLevel}+1)
   * @returns 해당 구간의 강화 규칙, 없으면 undefined
   */
  getEnhancementRuleFor(targetLevel: number): EnhancementRule | undefined {
    return this.enhancementRules.find(
      rule => targetLevel >= rule.minTargetEnhancementLevel && targetLevel <= rule.maxTargetEnhancementLevel,
    );
  }

  /** @returns 전체 합성 규칙 목록 */
  getSynthesisRules(): readonly SynthesisRule[] {
    return this.synthesisRules;
  }

  /**
   * @param grade 조회할 카드 등급
   * @returns 해당 등급에 속한 카드 원형 전체(등급 승급 합성 성공 시 결과 원형을 이 중에서 무작위로 고른다)
   */
  getCardTemplatesByGrade(grade: Grade): CardTemplate[] {
    return [...this.cardTemplates.values()].filter(template => template.grade === grade);
  }

  /**
   * @param stageId 조회할 스테이지 번호
   * @returns 해당 스테이지 설정, 없으면 undefined
   */
  getStageConfig(stageId: number): StageConfig | undefined {
    return this.stageConfigs.get(stageId);
  }

  /**
   * @param stageId 조회할 스테이지 번호
   * @returns 해당 스테이지의 카드 드랍 테이블(없으면 빈 배열)
   */
  getCardDropTable(stageId: number): CardDropEntry[] {
    return this.cardDropRules.get(stageId) ?? [];
  }

  /** @returns 전체 카드 원형 목록(GM 마스터데이터 조회용) */
  getAllCardTemplates(): CardTemplate[] {
    return [...this.cardTemplates.values()];
  }

  /** @returns 전체 등급 설정 목록(GM 마스터데이터 조회용) */
  getAllGradeConfigs(): GradeConfig[] {
    return [...this.gradeConfigs.values()];
  }

  /** @returns 전체 강화 규칙 목록(GM 마스터데이터 조회용) */
  getAllEnhancementRules(): EnhancementRule[] {
    return this.enhancementRules;
  }

  /** @returns 전체 스테이지 설정 목록(GM 마스터데이터 조회용) */
  getAllStageConfigs(): StageConfig[] {
    return [...this.stageConfigs.values()];
  }

  /**
   * `Map<stageId, CardDropEntry[]>`로 그룹핑된 캐시를 DB 원본 문서 형태((stageId, templateId,
   * weight) 행 단위)로 다시 평탄화한다 — GM 조회는 캐시의 조회 최적화 구조가 아니라 원본
   * 컬렉션 행 그대로를 보여줘야 하기 때문.
   * @returns 전체 스테이지 카드 드랍 규칙 목록(GM 마스터데이터 조회용)
   */
  getAllCardDropRules(): CardDropRuleDoc[] {
    return [...this.cardDropRules.entries()].flatMap(([stageId, entries]) =>
      entries.map(entry => ({ stageId, ...entry })),
    );
  }

  /**
   * @param defId 조회할 출석부 정의 ID
   * @returns 해당 출석부 정의, 없으면 undefined
   */
  getAttendanceBookDef(defId: string): AttendanceBookDef | undefined {
    return this.attendanceBookDefs.get(defId);
  }

  /**
   * 현재 발급 가능한(enrollable 기간 내) 활성 GENERAL def를 찾는다 — 시스템 전체에서 항상
   * 최대 1개(23_GAME_DESIGN_ATTENDANCE.md "개요" 절).
   * @param now 기준 시각(테스트 용도로만 주입, 기본값은 현재 시각)
   */
  getActiveGeneralDef(now: Date = new Date()): AttendanceBookDef | undefined {
    return [...this.attendanceBookDefs.values()].find(
      def => def.type === "GENERAL" && def.enrollableStart <= now && now <= def.enrollableEnd,
    );
  }

  /**
   * 현재 발급 가능한 활성 EVENT def 전체를 찾는다 — 여러 개 동시 활성 가능(GENERAL과 달리
   * 1개 제약 없음).
   * @param now 기준 시각(테스트 용도로만 주입, 기본값은 현재 시각)
   */
  getActiveEventDefs(now: Date = new Date()): AttendanceBookDef[] {
    return [...this.attendanceBookDefs.values()].filter(
      def => def.type === "EVENT" && def.enrollableStart <= now && now <= def.enrollableEnd,
    );
  }

  /**
   * @param defId 조회할 출석부 정의 ID
   * @returns 해당 defId의 날짜별 보상 행 전체(없으면 빈 배열)
   */
  getAttendanceRewards(defId: string): AttendanceReward[] {
    return this.attendanceRewards.get(defId) ?? [];
  }

  /**
   * @param defId 조회할 출석부 정의 ID
   * @returns 해당 defId의 캐치업 회차별 가격 행 전체(없으면 빈 배열)
   */
  getAttendanceCatchupPrices(defId: string): AttendanceCatchupPrice[] {
    return this.attendanceCatchupPrices.get(defId) ?? [];
  }

  /** @returns 전체 출석부 정의 목록(GM 마스터데이터 조회용) */
  getAllAttendanceBookDefs(): AttendanceBookDef[] {
    return [...this.attendanceBookDefs.values()];
  }

  /** @returns 전체 출석부 날짜별 보상 행 목록(GM 마스터데이터 조회용) */
  getAllAttendanceRewards(): AttendanceReward[] {
    return [...this.attendanceRewards.values()].flat();
  }

  /** @returns 전체 캐치업 회차별 가격 행 목록(GM 마스터데이터 조회용) */
  getAllAttendanceCatchupPrices(): AttendanceCatchupPrice[] {
    return [...this.attendanceCatchupPrices.values()].flat();
  }

  /**
   * @param boxId 조회할 등급비율 상자 인스턴스 ID
   * @returns 해당 상자 정의, 없으면 undefined
   */
  getRandomBoxGradeRateDef(boxId: string): RandomBoxGradeRateDef | undefined {
    return this.randomBoxGradeRateDefs.get(boxId);
  }

  /**
   * @param boxId 조회할 등급비율 상자 인스턴스 ID
   * @returns 해당 상자의 등급별 확률 행 전체(없으면 빈 배열)
   */
  getRandomBoxGradeRates(boxId: string): RandomBoxGradeRate[] {
    return this.randomBoxGradeRates.get(boxId) ?? [];
  }

  /**
   * @param boxId 조회할 커스텀 상자 인스턴스 ID
   * @returns 해당 상자 정의, 없으면 undefined
   */
  getRandomBoxCustomDef(boxId: string): RandomBoxCustomDef | undefined {
    return this.randomBoxCustomDefs.get(boxId);
  }

  /**
   * @param boxId 조회할 커스텀 상자 인스턴스 ID
   * @returns 해당 상자의 원형별 가중치 행 전체(없으면 빈 배열)
   */
  getRandomBoxCustomPool(boxId: string): RandomBoxCustomPool[] {
    return this.randomBoxCustomPools.get(boxId) ?? [];
  }

  /** @returns 전체 등급비율 상자 정의 목록(GM 마스터데이터 조회용) */
  getAllRandomBoxGradeRateDefs(): RandomBoxGradeRateDef[] {
    return [...this.randomBoxGradeRateDefs.values()];
  }

  /** @returns 전체 등급비율 상자 확률 행 목록(GM 마스터데이터 조회용) */
  getAllRandomBoxGradeRates(): RandomBoxGradeRate[] {
    return [...this.randomBoxGradeRates.values()].flat();
  }

  /** @returns 전체 커스텀 상자 정의 목록(GM 마스터데이터 조회용) */
  getAllRandomBoxCustomDefs(): RandomBoxCustomDef[] {
    return [...this.randomBoxCustomDefs.values()];
  }

  /** @returns 전체 커스텀 상자 가중치 행 목록(GM 마스터데이터 조회용) */
  getAllRandomBoxCustomPools(): RandomBoxCustomPool[] {
    return [...this.randomBoxCustomPools.values()].flat();
  }
}

/** 프로젝트 전역에서 공유하는 마스터 데이터 캐시 싱글톤.
 * @author trisakion
 */
export const masterDataCache = new MasterDataCache();
