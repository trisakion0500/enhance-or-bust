import { BusinessException } from "../../../shared-kernel/businessException.js";
import { ERROR_MAP } from "../../../shared-kernel/errorMap.js";
import type { Card } from "./card.js";

/**
 * 플레이어가 보유한 카드 목록. 슬롯 상한 검증은 여기서 하지 않는다 — 우편 수령과 랜덤박스
 * 직접 뽑기가 각자의 에러로 거부하고, 합성처럼 카드가 줄어드는 경로는 검증이 필요 없어서다
 * (CLAUDE.md "Inventory 슬롯 상한 구현 노트").
 * @author trisakion
 */
export class Inventory {
  /** @param cards 보유 카드 목록(기본 빈 배열) */
  constructor(private readonly cards: Card[] = []) {}

  /** @returns 보유 카드 전체(읽기 전용 — 추가/삭제는 addCard/removeCard로만) */
  getCards(): readonly Card[] {
    return this.cards;
  }

  /**
   * @param cardId 찾을 카드 ID
   * @returns 일치하는 카드, 없으면 undefined
   */
  findCard(cardId: string): Card | undefined {
    return this.cards.find(card => card.cardId === cardId);
  }

  /** @param card 추가할 카드 */
  addCard(card: Card): void {
    this.cards.push(card);
  }

  /**
   * @param cardId 제거할 카드 ID
   * @throws {BusinessException} 이미 없는 카드면 INVENTORY.NOT_FOUND
   */
  removeCard(cardId: string): void {
    const index = this.cards.findIndex(card => card.cardId === cardId);
    if (index === -1)
      throw new BusinessException(ERROR_MAP.INVENTORY.NOT_FOUND, { cardId });
    this.cards.splice(index, 1);
  }
}
