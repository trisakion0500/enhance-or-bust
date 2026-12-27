import type { ErrorEntry } from "../../shared-kernel/errorEntry.js";

/**
 * 우편 에러(검증 실패, Not Found, 시스템 오류) 정의. 코드 대역은 7000번대 고정.
 * @author trisakion
 * @modified trisakion 생성 이후 수정 이력 있음(상세 날짜/내용은 소급 정리 대상 밖 — git log 참고)
 * @modified 2026-12-27 trisakion UNKNOWN_CARD_TEMPLATE(7006) 추가
 */
export const MAILBOX_ERROR_MAP = {
  VALIDATION_FAILED:  { code: 7000,   httpStatus: 400,    message: "요청 값이 올바르지 않습니다." },
  NOT_FOUND:          { code: 7001,   httpStatus: 404,    message: "요청한 리소스를 찾을 수 없습니다." },
  ALREADY_CLAIMED:    { code: 7002,   httpStatus: 409,    message: "이미 수령한 우편입니다." },
  EXPIRED:            { code: 7003,   httpStatus: 409,    message: "만료된 우편입니다." },
  INVENTORY_FULL:     { code: 7004,   httpStatus: 409,    message: "인벤토리가 초과되어 더 이상 카드를 수령할 수 없습니다." },
  NOT_CLAIMED:        { code: 7005,   httpStatus: 409,    message: "수령하지 않은 우편은 삭제할 수 없습니다." },
  UNKNOWN_CARD_TEMPLATE: { code: 7006, httpStatus: 409,   message: "지급할 수 없는 카드가 포함된 우편입니다. 운영자에게 문의해주세요." },
  INTERNAL_ERROR:     { code: 7999,   httpStatus: 500,    message: "일시적인 서버 오류입니다. 잠시 후 다시 시도해주세요." },
} satisfies Record<string, ErrorEntry>;
