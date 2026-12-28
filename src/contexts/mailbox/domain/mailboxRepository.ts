import type { ClientSession } from "mongodb";
import type { Mail } from "./mail.js";

/**
 * Mailbox 영속성 포트. ClaimMail은 본질적으로 player_mailbox와 player 두 컬렉션에 걸친 트랜잭션이라,
 * 이 포트의 구현체(`MongoMailboxRepository`)가 player 컬렉션 접근까지 함께 책임진다 —
 * CLAUDE.md의 "player_mailbox 컬렉션" 절이 이미 정한 경계다.
 * @author trisakion
 * @modified trisakion 생성 이후 수정 이력 있음(상세 날짜/내용은 소급 정리 대상 밖 — git log 참고)
 */
export interface MailboxRepository {
  /**
   * (sourceType, sourceId) 유니크 인덱스로 멱등하게 삽입한다 — 이미 같은 조합으로 발송된
   * 우편이 있으면 조용히 무시한다.
   * @param mail 발송할 우편
   * @param session 다른 컬렉션과 같은 멀티도큐먼트 트랜잭션으로 묶어야 할 때만 전달
   *   (전투 승리 보상, 출석보상 캐치업 구매) — 일반 발송은 생략. 세션을 넘겼는데 false가
   *   돌아오면 중복 키 오류로 트랜잭션이 이미 중단된 상태이므로, 호출부는 예외를 던져 롤백해야 한다
   * @returns 실제로 새로 삽입됐는지 여부(false면 멱등 스킵 — 이미 발송된 건) — 호출부가 이
   *   값으로 감사 로그 중복 기록을 막는다(`mailboxService.ts`의 `sendMail()`)
   */
  insertMail(mail: Mail, session?: ClientSession): Promise<boolean>;

  /**
   * @param mailId 조회할 우편 ID
   * @returns 해당 우편, 없으면 null
   */
  findById(mailId: string): Promise<Mail | null>;

  /**
   * 멱등 스킵(`insertMail()`이 false)된 발송이 기존 우편과 같은 내용인지 비교할 때 쓴다. 이미
   * 처리된 발송인지가 기준이라 만료·수령·삭제(숨김) 여부로 거르지 않는다.
   * @param sourceType 발송 트리거 종류
   * @param sourceId 발송 트리거 인스턴스 식별자
   * @returns 해당 우편, 없으면 null
   */
  findBySource(sourceType: string, sourceId: string): Promise<Mail | null>;

  /**
   * @param playerId 조회할 플레이어 ID
   * @returns 해당 플레이어의 만료되지 않고 삭제되지 않은 우편 목록(최신순)
   */
  findByPlayer(playerId: string): Promise<Mail[]>;

  /**
   * 우편 상태 변경 + 첨부물 지급(Economy/Inventory)을 멀티도큐먼트 트랜잭션으로 원자적으로 처리한다.
   * @param mailId 수령할 우편 ID
   * @param playerId 수령을 시도하는 플레이어 ID(소유자 검증에 쓰인다)
   * @returns 수령 처리된 우편(claimedAt 채워짐)
   * @throws {BusinessException} 우편이 없거나 소유자가 아니면 MAILBOX.NOT_FOUND, 이미 수령했으면
   *   MAILBOX.ALREADY_CLAIMED, 만료됐으면 MAILBOX.EXPIRED, 카드 첨부물을 받으면 인벤토리 슬롯
   *   상한을 초과하면 MAILBOX.INVENTORY_FULL, 지급할 카드의 원형이 마스터 데이터에 없으면
   *   MAILBOX.UNKNOWN_CARD_TEMPLATE(둘 다 우편은 미수령 상태 그대로 남는다). 첨부된
   *   랜덤박스가 있으면 그 자리에서 뽑기 판정을 한다 — 상자가 없거나 비활성화됐으면
   *   RANDOM_BOX.NOT_FOUND, 확률테이블/풀이 비어있으면 RANDOM_BOX.INTERNAL_ERROR(둘 다 이
   *   경우도 우편은 미수령 상태로 남는다)
   */
  claimMail(mailId: string, playerId: string): Promise<Mail>;

  /**
   * 우편을 목록/조회에서 안 보이게 삭제(숨김) 플래그를 켠다 — 실제 문서 삭제가 아니라 `deletedAt`
   * 설정. 수령 전 우편은 첨부물을 잃을 수 있어 삭제를 막는다.
   * @param mailId 삭제할 우편 ID
   * @param playerId 삭제를 시도하는 플레이어 ID(소유자 검증에 쓰인다)
   * @throws {BusinessException} 우편이 없거나 소유자가 아니면 MAILBOX.NOT_FOUND, 아직 수령 전이면
   *   MAILBOX.NOT_CLAIMED
   */
  deleteMail(mailId: string, playerId: string): Promise<void>;

  /** (sourceType, sourceId) 유니크 인덱스와 playerId 조회용 인덱스를 생성한다. 이미 있으면 무해한 멱등 연산. */
  ensureIndexes(): Promise<void>;

  /**
   * 만료 시각이 cutoff 이전인 우편을 수령 여부와 무관하게 전부 삭제한다(만료 우편 정리 배치 전용
   * — CLAUDE.md "우편 자동삭제 금지"는 TTL 인덱스로 즉시/암묵적 삭제하지 않는다는 뜻이지, 이렇게
   * 명시적 배치가 오래된 만료건을 정리하는 것까지 막지는 않는다).
   * @param cutoff 이 시각 이전에 만료된 우편만 삭제 대상
   * @returns 실제로 삭제된 우편 수 합계와, 삭제된 우편 ID를 플레이어별로 묶은 목록(배치가 플레이어별
   *   감사 로그를 남기는 데 쓴다)
   */
  deleteExpiredBefore(cutoff: Date): Promise<{ deletedCount: number; byPlayer: { playerId: string; mailIds: string[] }[] }>;
}
