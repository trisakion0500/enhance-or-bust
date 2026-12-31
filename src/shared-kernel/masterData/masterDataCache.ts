import type { Db, Timestamp } from "mongodb";
import type { AttendanceBookDef } from "../../contexts/attendance/domain/attendanceBookDef.js";
import type { AttendanceCatchupPrice } from "../../contexts/attendance/domain/attendanceCatchupPrice.js";
import type { AttendanceReward } from "../../contexts/attendance/domain/attendanceReward.js";
import type { CardTemplate } from "./cardTemplate.js";
import type { EnhancementRule } from "../../contexts/enhancement/domain/enhancementRule.js";
import type { Grade } from "./grade.js";
import type { GradeConfig } from "./gradeConfig.js";
import type { MasterDataContent } from "./masterDataContent.js";
import { findMasterDataProblems, readMasterData } from "./masterDataSet.js";
import type { MasterDataRows } from "./masterDataSet.js";
import type { RandomBoxCustomDef } from "../../contexts/randomBox/domain/randomBoxCustomDef.js";
import type { RandomBoxCustomPool } from "../../contexts/randomBox/domain/randomBoxCustomPool.js";
import type { RandomBoxGradeRate } from "../../contexts/randomBox/domain/randomBoxGradeRate.js";
import type { RandomBoxGradeRateDef } from "../../contexts/randomBox/domain/randomBoxGradeRateDef.js";
import type { StageConfig } from "../../contexts/battleStage/domain/stageConfig.js";
import type { CardDropEntry, CardDropRuleDoc } from "../../contexts/battleStage/domain/cardDrop.js";
import type { SynthesisRule } from "../../contexts/synthesis/domain/synthesisRule.js";

/** 원본 행을 부모 키(상자/출석부/스테이지 ID)별로 묶는다. */
function groupBy<K, T>(rows: T[], keyOf: (row: T) => K): Map<K, T[]> {
  const grouped = new Map<K, T[]>();
  for (const row of rows) {
    const group = grouped.get(keyOf(row));
    if (group) group.push(row);
    else grouped.set(keyOf(row), [row]);
  }
  return grouped;
}

/** 원본 행을 조회하기 좋은 형태로 바꾼 묶음. 만든 뒤에는 고치지 않고 통째로 교체만 한다. */
function buildBundle(rows: MasterDataRows) {
  return {
    cardTemplates: new Map(rows.cardTemplates.map(row => [row.templateId, row])),
    gradeConfigs: new Map(rows.gradeConfigs.map(row => [row.grade, row])),
    enhancementRules: rows.enhancementRules as EnhancementRule[],
    synthesisRules: rows.synthesisRules as SynthesisRule[],
    stageConfigs: new Map(rows.stageConfigs.map(row => [row.stageId, row])),
    cardDropRules: groupBy(rows.stageCardDrops.map(({ stageId, templateId, weight }) => ({ stageId, templateId, weight })), row => row.stageId),
    attendanceBookDefs: new Map(rows.attendanceBookDefs.map(row => [row.defId, row])),
    attendanceRewards: groupBy(rows.attendanceRewards, row => row.defId),
    attendanceCatchupPrices: groupBy(rows.attendanceCatchupPrices, row => row.defId),
    randomBoxGradeRateDefs: new Map(rows.randomBoxGradeRateDefs.map(row => [row.boxId, row])),
    randomBoxGradeRates: groupBy(rows.randomBoxGradeRates, row => row.boxId),
    randomBoxCustomDefs: new Map(rows.randomBoxCustomDefs.map(row => [row.boxId, row])),
    randomBoxCustomPools: groupBy(rows.randomBoxCustomPools, row => row.boxId),
    versions: new Map(rows.meta.map(row => [row.content, row.version])),
  };
}

const EMPTY_ROWS: MasterDataRows = {
  cardTemplates: [], gradeConfigs: [], enhancementRules: [], synthesisRules: [], stageConfigs: [], stageCardDrops: [],
  attendanceBookDefs: [], attendanceRewards: [], attendanceCatchupPrices: [],
  randomBoxGradeRateDefs: [], randomBoxGradeRates: [], randomBoxCustomDefs: [], randomBoxCustomPools: [], meta: [],
};

/**
 * 마스터 데이터 묶음 하나를 읽는 getter 모음. {@link MasterDataCache.pin}이 돌려주는 값은 그 뒤 캐시가
 * 교체돼도 바뀌지 않는다.
 * @author trisakion
 */
export class MasterDataView {
  constructor(protected data: ReturnType<typeof buildBundle>) {}

  /** @returns 현재 캐시가 적재해둔, 폴링 비교용 컨텐츠별 버전 스냅샷 */
  getVersions(): ReadonlyMap<MasterDataContent, number> {
    return this.data.versions;
  }

  /**
   * @param templateId 조회할 카드 원형 ID
   * @returns 해당 카드 템플릿, 없으면 undefined
   */
  getCardTemplate(templateId: string): CardTemplate | undefined {
    return this.data.cardTemplates.get(templateId);
  }

  /**
   * @param grade 조회할 카드 등급
   * @returns 해당 등급의 성장 상한 설정, 없으면 undefined
   */
  getGradeConfig(grade: Grade): GradeConfig | undefined {
    return this.data.gradeConfigs.get(grade);
  }

  /**
   * 목표 강화 단계가 속한 구간 규칙을 찾는다.
   * @param targetLevel 시도 대상 목표 강화 단계({@link Card.enhancementLevel}+1)
   * @returns 해당 구간의 강화 규칙, 없으면 undefined
   */
  getEnhancementRuleFor(targetLevel: number): EnhancementRule | undefined {
    return this.data.enhancementRules.find(
      rule => targetLevel >= rule.minTargetEnhancementLevel && targetLevel <= rule.maxTargetEnhancementLevel,
    );
  }

  /** @returns 전체 합성 규칙 목록 */
  getSynthesisRules(): readonly SynthesisRule[] {
    return this.data.synthesisRules;
  }

  /**
   * @param grade 조회할 카드 등급
   * @returns 해당 등급에 속한 카드 원형 전체(등급 승급 합성 성공 시 결과 원형을 이 중에서 무작위로 고른다)
   */
  getCardTemplatesByGrade(grade: Grade): CardTemplate[] {
    return [...this.data.cardTemplates.values()].filter(template => template.grade === grade);
  }

  /**
   * @param stageId 조회할 스테이지 번호
   * @returns 해당 스테이지 설정, 없으면 undefined
   */
  getStageConfig(stageId: number): StageConfig | undefined {
    return this.data.stageConfigs.get(stageId);
  }

  /**
   * @param stageId 조회할 스테이지 번호
   * @returns 해당 스테이지의 카드 드랍 테이블(없으면 빈 배열)
   */
  getCardDropTable(stageId: number): CardDropEntry[] {
    return this.data.cardDropRules.get(stageId) ?? [];
  }

  /** @returns 전체 카드 원형 목록(GM 마스터데이터 조회용) */
  getAllCardTemplates(): CardTemplate[] {
    return [...this.data.cardTemplates.values()];
  }

  /** @returns 전체 등급 설정 목록(GM 마스터데이터 조회용) */
  getAllGradeConfigs(): GradeConfig[] {
    return [...this.data.gradeConfigs.values()];
  }

  /** @returns 전체 강화 규칙 목록(GM 마스터데이터 조회용) */
  getAllEnhancementRules(): EnhancementRule[] {
    return this.data.enhancementRules;
  }

  /** @returns 전체 스테이지 설정 목록(GM 마스터데이터 조회용) */
  getAllStageConfigs(): StageConfig[] {
    return [...this.data.stageConfigs.values()];
  }

  /**
   * 스테이지별로 묶인 캐시를 DB 원본 문서 형태((stageId, templateId, weight) 행 단위)로 다시
   * 평탄화한다 — GM 조회는 캐시의 조회 최적화 구조가 아니라 원본 컬렉션 행 그대로를 보여줘야 하기 때문.
   * @returns 전체 스테이지 카드 드랍 규칙 목록(GM 마스터데이터 조회용)
   */
  getAllCardDropRules(): CardDropRuleDoc[] {
    return [...this.data.cardDropRules.values()].flat();
  }

  /**
   * @param defId 조회할 출석부 정의 ID
   * @returns 해당 출석부 정의, 없으면 undefined
   */
  getAttendanceBookDef(defId: string): AttendanceBookDef | undefined {
    return this.data.attendanceBookDefs.get(defId);
  }

  /**
   * 현재 발급 가능한(enrollable 기간 내) 활성 GENERAL def를 찾는다 — 시스템 전체에서 항상
   * 최대 1개(23_GAME_DESIGN_ATTENDANCE.md "개요" 절).
   * @param now 기준 시각(테스트 용도로만 주입, 기본값은 현재 시각)
   */
  getActiveGeneralDef(now: Date = new Date()): AttendanceBookDef | undefined {
    return [...this.data.attendanceBookDefs.values()].find(
      def => def.type === "GENERAL" && def.enrollableStart <= now && now <= def.enrollableEnd,
    );
  }

  /**
   * 현재 발급 가능한 활성 EVENT def 전체를 찾는다 — 여러 개 동시 활성 가능(GENERAL과 달리
   * 1개 제약 없음).
   * @param now 기준 시각(테스트 용도로만 주입, 기본값은 현재 시각)
   */
  getActiveEventDefs(now: Date = new Date()): AttendanceBookDef[] {
    return [...this.data.attendanceBookDefs.values()].filter(
      def => def.type === "EVENT" && def.enrollableStart <= now && now <= def.enrollableEnd,
    );
  }

  /**
   * @param defId 조회할 출석부 정의 ID
   * @returns 해당 defId의 날짜별 보상 행 전체(없으면 빈 배열)
   */
  getAttendanceRewards(defId: string): AttendanceReward[] {
    return this.data.attendanceRewards.get(defId) ?? [];
  }

  /**
   * @param defId 조회할 출석부 정의 ID
   * @returns 해당 defId의 캐치업 회차별 가격 행 전체(없으면 빈 배열)
   */
  getAttendanceCatchupPrices(defId: string): AttendanceCatchupPrice[] {
    return this.data.attendanceCatchupPrices.get(defId) ?? [];
  }

  /** @returns 전체 출석부 정의 목록(GM 마스터데이터 조회용) */
  getAllAttendanceBookDefs(): AttendanceBookDef[] {
    return [...this.data.attendanceBookDefs.values()];
  }

  /** @returns 전체 출석부 날짜별 보상 행 목록(GM 마스터데이터 조회용) */
  getAllAttendanceRewards(): AttendanceReward[] {
    return [...this.data.attendanceRewards.values()].flat();
  }

  /** @returns 전체 캐치업 회차별 가격 행 목록(GM 마스터데이터 조회용) */
  getAllAttendanceCatchupPrices(): AttendanceCatchupPrice[] {
    return [...this.data.attendanceCatchupPrices.values()].flat();
  }

  /**
   * @param boxId 조회할 등급비율 상자 인스턴스 ID
   * @returns 해당 상자 정의, 없으면 undefined
   */
  getRandomBoxGradeRateDef(boxId: string): RandomBoxGradeRateDef | undefined {
    return this.data.randomBoxGradeRateDefs.get(boxId);
  }

  /**
   * @param boxId 조회할 등급비율 상자 인스턴스 ID
   * @returns 해당 상자의 등급별 확률 행 전체(없으면 빈 배열)
   */
  getRandomBoxGradeRates(boxId: string): RandomBoxGradeRate[] {
    return this.data.randomBoxGradeRates.get(boxId) ?? [];
  }

  /**
   * @param boxId 조회할 커스텀 상자 인스턴스 ID
   * @returns 해당 상자 정의, 없으면 undefined
   */
  getRandomBoxCustomDef(boxId: string): RandomBoxCustomDef | undefined {
    return this.data.randomBoxCustomDefs.get(boxId);
  }

  /**
   * @param boxId 조회할 커스텀 상자 인스턴스 ID
   * @returns 해당 상자의 원형별 가중치 행 전체(없으면 빈 배열)
   */
  getRandomBoxCustomPool(boxId: string): RandomBoxCustomPool[] {
    return this.data.randomBoxCustomPools.get(boxId) ?? [];
  }

  /** @returns 전체 등급비율 상자 정의 목록(GM 마스터데이터 조회용) */
  getAllRandomBoxGradeRateDefs(): RandomBoxGradeRateDef[] {
    return [...this.data.randomBoxGradeRateDefs.values()];
  }

  /** @returns 전체 등급비율 상자 확률 행 목록(GM 마스터데이터 조회용) */
  getAllRandomBoxGradeRates(): RandomBoxGradeRate[] {
    return [...this.data.randomBoxGradeRates.values()].flat();
  }

  /** @returns 전체 커스텀 상자 정의 목록(GM 마스터데이터 조회용) */
  getAllRandomBoxCustomDefs(): RandomBoxCustomDef[] {
    return [...this.data.randomBoxCustomDefs.values()];
  }

  /** @returns 전체 커스텀 상자 가중치 행 목록(GM 마스터데이터 조회용) */
  getAllRandomBoxCustomPools(): RandomBoxCustomPool[] {
    return [...this.data.randomBoxCustomPools.values()].flat();
  }
}

/**
 * 마스터 데이터 인메모리 캐시. 애플리케이션 서비스 계층은 매 요청마다 DB를 조회하지 않고 이
 * 싱글톤의 getter만 호출한다. 기동/Change Stream/폴링이 모두 {@link MasterDataCache.loadAll} 하나로
 * 13개 컬렉션을 통째로 갱신한다.
 *
 * getter를 여러 번 불러 함께 맞아야 하는 값을 꺼내는데 그 사이에 `await`가 있으면, 작업을 시작할 때
 * {@link MasterDataCache.pin}으로 묶음을 한 번만 꺼내 끝까지 써야 한다. `await`가 없으면 그 사이에
 * 교체될 수 없어 그냥 써도 된다.
 * @author trisakion
 * @modified trisakion 생성 이후 수정 이력 있음(상세 날짜/내용은 소급 정리 대상 밖 — git log 참고)
 * @modified 2026-12-31 trisakion 컬렉션별 교체를 없애고, 같은 시점으로 읽어 검사한 묶음을 한 번에 교체하도록 변경
 */
class MasterDataCache extends MasterDataView {
  private running: Promise<void> | undefined;
  private queued: Promise<void> | undefined;
  private checkedAt: Timestamp | undefined;

  /** @returns 지금 묶음에 고정된 getter 모음 — 이후 캐시가 교체돼도 같은 묶음을 읽는다 */
  pin(): MasterDataView {
    return new MasterDataView(this.data);
  }

  /**
   * 전체를 다시 읽어 검사한 뒤 한 번에 교체한다. 동시에 1개만 실행한다 — 겹치면 늦게 끝난 옛
   * 데이터가 새 데이터를 덮을 수 있다. 실행 중에 들어온 호출은 전부 다음 1회를 함께 기다린다. 그
   * 1회는 호출보다 나중에 읽기 시작하므로 호출 전의 변경을 빠뜨리지 않는다.
   * @param db 메인 앱 DB 핸들
   * @throws 읽기나 검사가 실패하면 던진다 — 기존 묶음은 그대로다
   */
  loadAll(db: Db): Promise<void> {
    if (!this.running) {
      this.running = this.load(db).finally(() => {
        this.running = undefined;
      });
      return this.running;
    }
    const next = () => {
      this.queued = undefined;
      return this.loadAll(db);
    };
    this.queued ??= this.running.then(next, next);
    return this.queued;
  }

  /**
   * 이 시각까지의 변경을 이미 읽어서 처리했는지. 트랜잭션 저장 하나는 같은 clusterTime의 이벤트를
   * 바뀐 문서 수만큼 만들므로, 워처가 이걸로 한 번만 리로드한다. 검사에 걸려 교체하지 않은 읽기도
   * 포함한다 — 같은 데이터를 다시 읽어도 결과가 같고, 데이터를 고치면 더 늦은 이벤트가 온다.
   * @param clusterTime change stream 이벤트의 시각
   */
  hasChecked(clusterTime: Timestamp | undefined): boolean {
    return !!clusterTime && !!this.checkedAt && clusterTime.lessThanOrEqual(this.checkedAt);
  }

  private async load(db: Db): Promise<void> {
    await db.client.withSession({ snapshot: true }, async session => {
      const rows = await readMasterData(db, session);
      // 드라이버가 공개하지 않은 필드라 없을 수도 있다. 그러면 이벤트마다 리로드할 뿐 결과는 같다.
      this.checkedAt = (session as { snapshotTime?: Timestamp }).snapshotTime;
      const problems = findMasterDataProblems(rows);
      if (problems.length > 0) throw new Error(`마스터 데이터 검사 실패, 기존 캐시 유지: ${problems.join(" / ")}`);
      this.data = buildBundle(rows);
    });
  }
}

/** 프로젝트 전역에서 공유하는 마스터 데이터 캐시 싱글톤.
 * @author trisakion
 */
export const masterDataCache = new MasterDataCache(buildBundle(EMPTY_ROWS));
