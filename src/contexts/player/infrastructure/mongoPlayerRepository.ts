import type { ClientSession, Collection, Db, MongoServerError } from "mongodb";
import { BusinessException } from "../../../shared-kernel/businessException.js";
import { ERROR_MAP } from "../../../shared-kernel/errorMap.js";
import { COLLECTIONS } from "../../../shared-kernel/collectionNames.js";
import { Card } from "../domain/card.js";
import { Economy } from "../domain/economy.js";
import { Inventory } from "../domain/inventory.js";
import { Player } from "../domain/player.js";
import type { PlayerRepository } from "../domain/playerRepository.js";

/**
 * `Card` 엔티티의 MongoDB 저장 형태 — 필드는 같지만 메서드 없는 순수 데이터 셰이프.
 * `export`한 이유: Mailbox 컨텍스트의 ClaimMail 트랜잭션(`MongoMailboxRepository`)이
 * player 컬렉션에 카드를 직접 `$push`할 때 이 형태를 그대로 재사용한다.
 * @author trisakion
 * @modified trisakion 생성 이후 수정 이력 있음(상세 날짜/내용은 소급 정리 대상 밖 — git log 참고)
 */
export interface CardDocument {
  /** 카드 인스턴스 고유 ID */
  cardId: string;
  /** 카드 원형 ID(마스터 데이터 `CardTemplate` 참조) */
  templateId: string;
  /** 카드 레벨 */
  level: number;
  /** 현재 레벨에서 누적된 EXP */
  exp: number;
  /** 강화 단계(+0~15) */
  enhancementLevel: number;
}

/**
 * `Player` 애그리게잇의 MongoDB 저장 형태(`player` 컬렉션 문서 스키마). `export`한 이유는
 * {@link CardDocument}와 동일 — Mailbox의 ClaimMail 트랜잭션이 재사용한다.
 * @author trisakion
 * @modified trisakion 생성 이후 수정 이력 있음(상세 날짜/내용은 소급 정리 대상 밖 — git log 참고)
 * @modified 2026-09-17 trisakion createdAt/lastLoginAt 필드 추가
 */
export interface PlayerDocument {
  /** 플레이어 ID(`Player.playerId`) */
  _id: string;
  /** 낙관적 락 버전 */
  version: number;
  /** 로그인 수단 식별자(예: "google") */
  platformType: string;
  /** 로그인 플랫폼이 발급한 고유 사용자 ID */
  platformUserId: string;
  /** 닉네임 */
  name: string;
  /** 이메일(표시용) */
  email: string;
  /** 프로필 사진 URL */
  picture?: string;
  /** 보유 카드 목록 */
  inventory: CardDocument[];
  /** 보유 재화 */
  economy: { gold: number; enhancementStone: number; diamond: number };
  /** 클리어한 최대 스테이지 */
  clearedStage: number;
  /** 가입일시 */
  createdAt: Date;
  /** 마지막 로그인일시 */
  lastLoginAt: Date;
}

/**
 * `Player` 애그리게잇을 `player` 컬렉션 단일 문서에 매핑하는 MongoDB 구현체.
 * 조건부 업데이트(쿼리에 `version` 포함)로 원자성을 확보하고, 실패하면 호출부가 재조회 후
 * 재시도한다. 단일 문서 쓰기라 기본은 트랜잭션이 없고, 우편 발송과 묶이는 전투 승리 저장만
 * 호출부가 트랜잭션 세션을 넘긴다.
 * @author trisakion
 * @modified trisakion 생성 이후 수정 이력 있음(상세 날짜/내용은 소급 정리 대상 밖 — git log 참고)
 * @modified 2026-09-17 trisakion updateLastLoginAt() 추가, createdAt/lastLoginAt 매핑 반영
 * @modified 2026-12-24 trisakion save()에 선택적 session 추가(전투 보상 트랜잭션)
 */
export class MongoPlayerRepository implements PlayerRepository {
  private readonly collection: Collection<PlayerDocument>;

  /** @param db 연결된 앱 DB 핸들 — 테스트 시 가짜 Db로 교체 가능하도록 주입받는다. */
  constructor(db: Db) {
    this.collection = db.collection<PlayerDocument>(COLLECTIONS.PLAYERS);
  }

  /**
   * `(platformType, platformUserId)` 복합 unique 인덱스를 생성한다. 이미 있으면 아무 일도 안 하는
   * 멱등 연산이라 매 기동마다 호출해도 안전하다 — 부트스트랩(`index.ts`)에서 1회 호출한다.
   */
  async ensureIndexes(): Promise<void> {
    await this.collection.createIndex({ platformType: 1, platformUserId: 1 }, { unique: true });
  }

  /**
   * @param playerId 조회할 플레이어 ID
   * @returns 해당 플레이어, 없으면 null
   */
  async findById(playerId: string): Promise<Player | null> {
    const doc = await this.collection.findOne({ _id: playerId });
    return doc ? MongoPlayerRepository.toDomain(doc) : null;
  }

  /**
   * @param platformType 로그인 수단 식별자
   * @param platformUserId 해당 플랫폼이 발급한 고유 사용자 ID
   * @returns 해당 플레이어, 없으면 null
   */
  async findByPlatform(platformType: string, platformUserId: string): Promise<Player | null> {
    const doc = await this.collection.findOne({ platformType, platformUserId });
    return doc ? MongoPlayerRepository.toDomain(doc) : null;
  }

  /**
   * @param player 저장할 플레이어(이 인스턴스의 version이 기대 버전으로 쓰인다)
   * @param session 다른 컬렉션과 묶는 트랜잭션 세션(선택)
   * @throws {BusinessException} `player.version`이 DB의 현재 버전과 다르면(동시 수정 충돌) COMMON.CONFLICT
   */
  async save(player: Player, session?: ClientSession): Promise<void> {
    const doc = MongoPlayerRepository.toDocument(player);
    const result = await this.collection.updateOne(
      { _id: player.playerId, version: player.version },
      { $set: { inventory: doc.inventory, economy: doc.economy, clearedStage: doc.clearedStage }, $inc: { version: 1 } },
      { session },
    );

    if (result.matchedCount === 0)
      throw new BusinessException(ERROR_MAP.COMMON.CONFLICT, { playerId: player.playerId, expectedVersion: player.version });
  }

  /**
   * @param limit 최대 반환 개수
   * @returns 플레이어 목록(정렬 순서 보장 없음)
   */
  async findAll(limit: number): Promise<Player[]> {
    const docs = await this.collection.find({}).limit(limit).toArray();
    return docs.map(MongoPlayerRepository.toDomain);
  }

  /**
   * @param playerId 대상 플레이어
   * @param lastLoginAt 갱신할 시각
   */
  async updateLastLoginAt(playerId: string, lastLoginAt: Date): Promise<void> {
    await this.collection.updateOne({ _id: playerId }, { $set: { lastLoginAt } });
  }

  /**
   * @param player 삽입할 신규 플레이어
   */
  async create(player: Player): Promise<void> {
    const doc = MongoPlayerRepository.toDocument(player);
    try {
      await this.collection.insertOne(doc);
    } catch (err) {
      // _id 또는 (platformType, platformUserId) unique 인덱스 중복 — 동시 최초 로그인 레이스로 이미
      // 다른 요청이 생성을 마쳤다는 뜻이라 무해하게 무시한다. 이 경우 이 player.playerId는 실제로
      // 저장되지 않았을 수 있으므로, 호출부가 findByPlatform으로 실제 저장된 값을 다시 확인해야 한다.
      if ((err as MongoServerError).code !== 11000) throw err;
    }
  }

  /**
   * @param doc DB에서 읽은 원본 문서
   * @returns 매핑된 도메인 애그리게잇
   */
  private static toDomain(doc: PlayerDocument): Player {
    const cards = doc.inventory.map(c => new Card(c.cardId, c.templateId, c.level, c.exp, c.enhancementLevel));
    const inventory = new Inventory(cards);
    const economy = new Economy(doc.economy.gold, doc.economy.enhancementStone, doc.economy.diamond);
    return new Player(
      doc._id,
      doc.version,
      doc.platformType,
      doc.platformUserId,
      doc.name,
      doc.email,
      doc.picture,
      inventory,
      economy,
      doc.clearedStage,
      doc.createdAt,
      doc.lastLoginAt,
    );
  }

  /**
   * @param player 변환할 도메인 애그리게잇
   * @returns DB에 저장할 문서 형태
   */
  private static toDocument(player: Player): PlayerDocument {
    return {
      _id: player.playerId,
      version: player.version,
      platformType: player.platformType,
      platformUserId: player.platformUserId,
      name: player.name,
      email: player.email,
      picture: player.picture,
      inventory: player.inventory.getCards().map(card => ({
        cardId: card.cardId,
        templateId: card.templateId,
        level: card.level,
        exp: card.exp,
        enhancementLevel: card.enhancementLevel,
      })),
      economy: {
        gold: player.economy.gold,
        enhancementStone: player.economy.enhancementStone,
        diamond: player.economy.diamond,
      },
      clearedStage: player.clearedStage,
      createdAt: player.createdAt,
      lastLoginAt: player.lastLoginAt,
    };
  }
}
